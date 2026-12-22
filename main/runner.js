'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const childProcess = require('child_process');

const { AppError } = require('./errors');
const { DEFAULT_CONFIG, clone } = require('./config');
const { validateTicketId, buildTicket } = require('./scanner');
const { getStage } = require('./status');
const { buildPrompt, writePromptFile, MAX_PROMPT_BYTES } = require('./prompt');
const { createSessionsStore, generateSessionId } = require('./sessions');
const zedModule = require('./runners/zed');
const opencodeModule = require('./runners/opencode');

const MAX_FINISHED_RUNS = 100;
const MAX_OUTPUT_BUFFER = 64 * 1024;
const LOG_CHUNK_LIMIT = 512 * 1024;

function capMap(map, max) {
  while (map.size > max) {
    const firstKey = map.keys().next().value;
    map.delete(firstKey);
  }
}

function sanitizeActive(record) {
  const out = {
    runId: record.runId,
    ticket: record.ticket,
    stage: record.stage,
    runner: record.runner,
    status: 'running',
    startedAt: record.startedAt,
    promptPath: record.promptPath,
    promptHash: record.promptHash,
  };
  if (record.delivery) out.delivery = record.delivery;
  if (record.sessionId) out.sessionId = record.sessionId;
  if (record.logPath) out.logPath = record.logPath;
  return out;
}

function createRunner(deps = {}) {
  const d = deps && typeof deps === 'object' ? deps : {};

  const getConfig = () => {
    if (typeof d.getConfig === 'function') {
      const cfg = d.getConfig();
      if (cfg && typeof cfg === 'object') return cfg;
    }
    return clone(DEFAULT_CONFIG);
  };
  const resolveRoot = typeof d.resolveRoot === 'function' ? d.resolveRoot : () => null;
  const getPaths = typeof d.getPaths === 'function' ? d.getPaths : () => ({});
  const sessions = d.sessions && typeof d.sessions === 'object'
    ? d.sessions
    : createSessionsStore(null);
  const spawnFn = typeof d.spawn === 'function' ? d.spawn : childProcess.spawn;
  const findExec = typeof d.findExecutable === 'function'
    ? d.findExecutable
    : opencodeModule.resolveOpenCodeExecutable;
  const platform = typeof d.platform === 'string' ? d.platform : process.platform;
  const env = d.env && typeof d.env === 'object' ? d.env : process.env;
  const nowFn = typeof d.now === 'function' ? d.now : Date.now;
  const randomFn = typeof d.random === 'function'
    ? d.random
    : () => crypto.randomBytes(4).toString('hex');
  const isCalibrated = typeof d.isCalibrated === 'function' ? d.isCalibrated : () => false;
  const deliverZedFn = typeof d.deliverZed === 'function'
    ? d.deliverZed
    : zedModule.deliverZed;
  const promptBuilder = typeof d.buildPrompt === 'function' ? d.buildPrompt : buildPrompt;
  const promptWriter = typeof d.writePromptFile === 'function' ? d.writePromptFile : writePromptFile;

  const journal = (event) => {
    if (typeof d.journal !== 'function') return;
    try {
      d.journal(event);
    } catch {
      // Journal failures must not break runs.
    }
  };
  const emit = (type, payload) => {
    if (typeof d.emit !== 'function') return;
    try {
      d.emit(type, payload);
    } catch {
      // Listener failures must not break runs.
    }
  };

  const activeByRun = new Map();
  const activeByKey = new Map();
  const finishedRuns = new Map();
  const zedTicketThreads = new Set();

  const keyFor = (ticket, stage) => `${ticket}\u0000${stage}`;

  const emitTicketChanged = (ticket, root) => {
    let currentStage = null;
    try {
      const t = buildTicket(root, ticket, { activeStage: activeStageForTicket(ticket) });
      currentStage = t.currentStage;
    } catch {
      currentStage = null;
    }
    emit('ticket-changed', { id: ticket, currentStage });
  };

  const removeActive = (record) => {
    if (activeByRun.get(record.runId) === record) activeByRun.delete(record.runId);
    const key = keyFor(record.ticket, record.stage);
    if (activeByKey.get(key) === record.runId) activeByKey.delete(key);
  };

  const storeFinished = (summary) => {
    finishedRuns.set(summary.runId, summary);
    capMap(finishedRuns, MAX_FINISHED_RUNS);
    return summary;
  };

  async function startRun(rawArgs) {
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    const id = args.id !== undefined && args.id !== null ? args.id : args.ticket;
    validateTicketId(id);
    const stage = args.stage;
    const stageInfo = typeof stage === 'string' ? getStage(stage) : null;
    if (!stageInfo) {
      throw new AppError('invalid_stage', 'Неизвестный этап.');
    }
    if (stageInfo.manual) {
      throw new AppError('manual_stage', 'Этот этап выполняется вручную, промт не требуется.');
    }

    const cfg = getConfig();
    const stageRunner = cfg && cfg.stageRunner ? cfg.stageRunner : {};
    let runner = args.runner;
    if (runner === undefined || runner === null || runner === '') {
      runner = stageRunner[stage];
    }
    if (runner !== 'zed' && runner !== 'opencode') {
      throw new AppError('invalid_runner', 'Агент не выбран или указан недопустимый агент. Доступны Zed и OpenCode.');
    }

    if (runner === 'opencode' && cfg.opencode && cfg.opencode.mode === 'server') {
      throw opencodeModule.serverUnavailableError();
    }

    const root = resolveRoot(id);
    if (typeof root !== 'string' || !root.trim()) {
      throw new AppError('ticket_not_found', `Задача ${id} не найдена в настроенных корнях.`);
    }
    const ticket = buildTicket(root, id, { activeStage: activeStageForTicket(id) });
    let stageState = null;
    if (Array.isArray(ticket.stages)) {
      stageState = ticket.stages.find((s) => s.id === stage) || null;
    }
    if (stageState) {
      if (stageState.status === 'blocked') {
        const reasons = Array.isArray(stageState.blockedBy) && stageState.blockedBy.length
          ? stageState.blockedBy.join(', ')
          : 'условия гейта не выполнены';
        throw new AppError('gate_blocked', `Этап заблокирован: ${reasons}`);
      }
      if (stageState.status === 'not_started') {
        throw new AppError('gate_blocked', 'Этап ещё недоступен: нет входных артефактов.');
      }
    }

    const key = keyFor(id, stage);
    if (activeByKey.has(key)) {
      throw new AppError('run_active', 'Этап уже выполняется. Остановите текущий запуск или дождитесь его завершения.');
    }

    const paths = getPaths() || {};
    const tmpDir = paths.tmpDir;
    let promptPath;
    let promptHash;
    let deliverText;

    if (args.promptText !== undefined) {
      if (typeof args.promptText !== 'string') {
        throw new AppError('invalid_prompt', 'Текст промта должен быть строкой.');
      }
      if (Buffer.byteLength(args.promptText, 'utf8') > MAX_PROMPT_BYTES) {
        throw new AppError('prompt_too_large', 'Промт превышает допустимый размер 2 МБ.');
      }
      const written = promptWriter({ ticketId: id, stage, promptText: args.promptText, tmpDir });
      promptPath = written.promptPath;
      promptHash = written.promptHash;
      deliverText = args.promptText;
    } else {
      const built = promptBuilder({
        ticketId: id,
        stage,
        root,
        promptsDir: paths.promptsDir || cfg.promptsDir,
        promptFiles: cfg.promptFiles,
        searchDirs: paths.searchDirs,
        tmpDir,
        economy: cfg.tokenEconomy !== false,
      });
      promptPath = built.promptPath;
      promptHash = built.promptHash;
      deliverText = built.promptText;
    }

    const runId = `r-${nowFn()}-${String(randomFn())}`;
    const startedAt = new Date().toISOString();

    if (runner === 'zed') {
      const zedCfg = cfg.zed && typeof cfg.zed === 'object' ? cfg.zed : clone(DEFAULT_CONFIG.zed);
      const command = typeof zedCfg.command === 'string' && zedCfg.command.trim()
        ? zedCfg.command.trim()
        : 'zed';
      const resolved = findExec(command, { env, platform });
      if (!resolved) {
        throw new AppError('zed_not_found', 'Zed не найден. Укажите путь в настройках.');
      }

      const record = {
        runId,
        ticket: id,
        stage,
        runner: 'zed',
        status: 'running',
        startedAt,
        promptPath,
        promptHash,
        delivery: null,
      };
      activeByRun.set(runId, record);
      activeByKey.set(key, runId);

      const zedConfig = clone(cfg);
      zedConfig.zed = { ...clone(zedCfg), command: resolved };

      const ticketScope = args.sessionScope === 'ticket' || args.reuseTicketSession === true;
      if (ticketScope && args.newSession !== true && zedTicketThreads.has(id)) {
        if (Array.isArray(zedConfig.zed.openArgs) && zedConfig.zed.openArgs[0] === '-n') {
          zedConfig.zed.openArgs = zedConfig.zed.openArgs.slice(1);
        }
        if (Array.isArray(zedConfig.zed.keySequence)) {
          zedConfig.zed.keySequence = zedConfig.zed.keySequence.filter((step) => step && step.action !== 'newThread');
        }
      }

      let result;
      try {
        result = await deliverZedFn({
          promptText: deliverText,
          config: zedConfig,
          codeRoot: root,
          ticket: id,
          taskDir: ticket.taskDir,
          promptPath,
          deps: {
            spawn: d.spawn,
            clipboard: d.clipboard,
            runDriver: d.runDriver,
            isCalibrated,
            platform,
            scriptPath: d.scriptPath,
          },
        });
      } catch (err) {
        removeActive(record);
        if (err && err.isAppError === true) throw err;
        throw new AppError(
          'zed_delivery_failed',
          `Не удалось доставить промт в Zed: ${err && err.message ? err.message : String(err)}`,
        );
      }

      if (!result || result.ok === false || result.code === 'zed_not_found') {
        removeActive(record);
        const code = result && typeof result.code === 'string' ? result.code : 'zed_delivery_failed';
        const message = result && typeof result.message === 'string'
          ? result.message
          : 'Не удалось доставить промт в Zed.';
        throw new AppError(code, message);
      }

      const delivery = result.delivery || 'clipboard';
      const finishedAt = new Date().toISOString();
      journal({
        ticket: id,
        type: 'run-started',
        stage,
        role: stageInfo.role,
        runner: 'zed',
        runId,
        delivery,
        promptHash,
      });
      emit('run-started', {
        id,
        stage,
        runner: 'zed',
        runId,
        delivery,
        promptHash,
      });
      journal({
        ticket: id,
        type: 'run-finished',
        stage,
        role: stageInfo.role,
        runner: 'zed',
        runId,
        ok: true,
        delivery,
        promptHash,
      });
      emit('run-finished', {
        id,
        stage,
        runId,
        ok: true,
        delivery,
      });
      removeActive(record);
      zedTicketThreads.add(id);
      emitTicketChanged(id, root);
      storeFinished({
        runId,
        ticket: id,
        stage,
        runner: 'zed',
        status: 'completed',
        startedAt,
        finishedAt,
        promptPath,
        promptHash,
        delivery,
        message: result.message,
      });
      return {
        runId,
        ticket: id,
        stage,
        runner: 'zed',
        status: 'started',
        delivery,
        promptPath,
        promptHash,
        message: result.message,
      };
    }

    // OpenCode CLI branch.
    const oc = cfg.opencode && typeof cfg.opencode === 'object' ? cfg.opencode : clone(DEFAULT_CONFIG.opencode);
    let timeoutSec = typeof oc.timeoutSec === 'number' && Number.isFinite(oc.timeoutSec) && oc.timeoutSec > 0
      ? oc.timeoutSec
      : 1800;
    if (args.timeoutSec !== undefined) {
      if (typeof args.timeoutSec !== 'number' || !Number.isFinite(args.timeoutSec) || args.timeoutSec <= 0) {
        throw new AppError('invalid_timeout', 'Таймаут должен быть положительным числом секунд.');
      }
      timeoutSec = args.timeoutSec;
    }

    let newSession = args.newSession === undefined ? true : Boolean(args.newSession);
    let sessionId;
    let reused = false;
    const ticketScope = args.sessionScope === 'ticket' || args.reuseTicketSession === true;
    if (!newSession) {
      const latest = sessions.findLatest({ ticket: id, stage });
      if (latest && typeof latest.sessionId === 'string' && latest.sessionId) {
        sessionId = latest.sessionId;
        reused = true;
      } else {
        sessionId = generateSessionId(id, stage, () => nowFn(), randomFn);
        newSession = true;
      }
    } else if (args.newSession === undefined && ticketScope) {
      const latest = typeof sessions.findLatestForTicket === 'function'
        ? sessions.findLatestForTicket(id, { runner: 'opencode' })
        : null;
      if (latest && typeof latest.sessionId === 'string' && latest.sessionId) {
        sessionId = latest.sessionId;
        newSession = false;
        reused = true;
      } else {
        sessionId = generateSessionId(id, stage, () => nowFn(), randomFn);
      }
    } else {
      sessionId = generateSessionId(id, stage, () => nowFn(), randomFn);
    }

    const logsDir = typeof paths.logsDir === 'string' && paths.logsDir.trim()
      ? path.resolve(paths.logsDir)
      : path.join(os.tmpdir(), 'sdlc-deck', 'logs');
    try {
      fs.mkdirSync(logsDir, { recursive: true });
    } catch {
      // Logs directory failure should not block runs.
    }
    const isoSafe = startedAt.replace(/[:.]/g, '-');
    const logPath = path.join(logsDir, `${id}-${stage}-${isoSafe}.log`);
    let logBytes = 0;

    const appendLog = (line) => {
      try {
        if (logBytes > LOG_CHUNK_LIMIT) return;
        const text = `${line}\n`;
        logBytes += Buffer.byteLength(text, 'utf8');
        fs.appendFileSync(logPath, text, 'utf8');
      } catch {
        // ignore log write errors
      }
    };

    appendLog(`time=${startedAt}`);
    appendLog(`ticket=${id}`);
    appendLog(`stage=${stage}`);
    appendLog('runner=opencode');
    appendLog(`runId=${runId}`);
    appendLog(`sessionId=${sessionId}`);
    appendLog(`promptPath=${promptPath}`);
    appendLog(`promptHash=${promptHash}`);

    sessions.add({
      sessionId,
      ticket: id,
      stage,
      runId,
      createdAt: startedAt,
      status: 'running',
      logPath,
      runner: 'opencode',
      reused,
    });

    let resolveDone;
    const donePromise = new Promise((resolve) => { resolveDone = resolve; });
    const record = {
      runId,
      ticket: id,
      stage,
      runner: 'opencode',
      status: 'running',
      startedAt,
      promptPath,
      promptHash,
      delivery: 'cli',
      sessionId,
      logPath,
      child: null,
      stopped: false,
      timedOut: false,
      spawnError: null,
      exitCode: undefined,
      exitSignal: undefined,
      finished: false,
      timeoutTimer: null,
      forceTimer: null,
      exitFallbackTimer: null,
      killPromise: null,
      outputBuffer: '',
      donePromise,
      resolveDone,
    };
    activeByRun.set(runId, record);
    activeByKey.set(key, runId);

    let spawned;
    try {
      spawned = opencodeModule.spawnOpenCode({
        config: cfg,
        ticket: id,
        stage,
        root,
        codeRoot: root,
        taskDir: ticket.taskDir,
        promptPath,
        sessionId,
        newSession,
        model: typeof args.model === 'string' ? args.model : '',
        spawnFn,
        env,
        platform,
        findExecutable: findExec,
      });
    } catch (err) {
      const errCode = err && typeof err.code === 'string' ? err.code : 'opencode_spawn_failed';
      const errMsg = err && err.message ? err.message : String(err);
      appendLog(`[spawn-error] code=${errCode} message=${errMsg}`);
      sessions.update(sessionId, {
        status: 'failed',
        finishedAt: new Date().toISOString(),
        error: errMsg,
      });
      removeActive(record);
      if (err && err.isAppError === true) throw err;
      throw new AppError('opencode_spawn_failed', `Не удалось запустить OpenCode: ${errMsg}`);
    }

    const child = spawned.child;
    record.child = child;

    const captureOutput = (chunk, stream) => {
      let text;
      try {
        text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      } catch {
        text = '';
      }
      if (!text) return;
      appendLog(stream === 'stderr' ? `[stderr] ${text}` : text);
      if (record.outputBuffer.length < MAX_OUTPUT_BUFFER) {
        record.outputBuffer += text.slice(0, MAX_OUTPUT_BUFFER - record.outputBuffer.length);
        if (record.outputBuffer.length > MAX_OUTPUT_BUFFER) {
          record.outputBuffer = record.outputBuffer.slice(0, MAX_OUTPUT_BUFFER);
        }
      }
      emit('run-output', { runId, chunk: text, stream });
    };

    const attachStream = (stream, name) => {
      if (!stream || typeof stream.on !== 'function') return;
      stream.on('data', (chunk) => captureOutput(chunk, name));
      stream.on('error', () => {});
    };
    if (child && typeof child === 'object') {
      attachStream(child.stdout, 'stdout');
      attachStream(child.stderr, 'stderr');
    }

    const finalize = () => {
      if (record.finished) return;
      record.finished = true;
      const finishedAt = new Date().toISOString();
      if (record.timeoutTimer) {
        clearTimeout(record.timeoutTimer);
        record.timeoutTimer = null;
      }
      if (record.forceTimer) {
        clearTimeout(record.forceTimer);
        record.forceTimer = null;
      }
      if (record.exitFallbackTimer) {
        clearTimeout(record.exitFallbackTimer);
        record.exitFallbackTimer = null;
      }
      if (record.killPromise && typeof record.killPromise.cancel === 'function') {
        try { record.killPromise.cancel(); } catch { /* ignore */ }
      }

      let status;
      let error = null;
      if (record.timedOut) {
        status = 'timeout';
        error = `Таймаут ${timeoutSec} с — процесс OpenCode остановлен`;
      } else if (record.stopped) {
        status = 'stopped';
        error = 'Остановлено пользователем';
      } else if (record.spawnError) {
        status = 'failed';
        error = record.spawnError.message;
      } else if (record.exitCode === 0) {
        status = 'completed';
      } else if (record.exitCode !== undefined && record.exitCode !== null) {
        status = 'failed';
        error = `OpenCode завершился с кодом ${record.exitCode}`;
      } else if (record.exitSignal) {
        status = 'failed';
        error = `OpenCode завершён сигналом ${record.exitSignal}`;
      } else {
        status = 'failed';
        error = 'OpenCode завершился с ошибкой';
      }
      const ok = status === 'completed';
      const parsedId = opencodeModule.parseSessionId(record.outputBuffer);
      const finalSessionId = parsedId || sessionId;

      appendLog(`[finish] status=${status} code=${record.exitCode === undefined ? '' : record.exitCode}${error ? ` error=${error}` : ''}`);

      const patch = { status, finishedAt };
      if (record.exitCode !== undefined) patch.exitCode = record.exitCode;
      if (error) patch.error = error;
      if (parsedId) patch.parsedSessionId = parsedId;
      sessions.update(sessionId, patch);

      removeActive(record);

      journal({
        ticket: id,
        type: 'run-finished',
        stage,
        role: stageInfo.role,
        runner: 'opencode',
        runId,
        ok,
        ...(record.exitCode !== undefined ? { exitCode: record.exitCode } : {}),
        ...(error ? { error } : {}),
        sessionId: finalSessionId,
        promptHash,
      });
      emit('run-finished', {
        id,
        stage,
        runId,
        ok,
        ...(record.exitCode !== undefined ? { exitCode: record.exitCode } : {}),
        ...(error ? { error } : {}),
        sessionId: finalSessionId,
      });
      emitTicketChanged(id, root);

      const summary = {
        runId,
        ticket: id,
        stage,
        runner: 'opencode',
        status,
        ok,
        startedAt,
        finishedAt,
        promptPath,
        promptHash,
        sessionId: finalSessionId,
        logPath,
        ...(record.exitCode !== undefined ? { exitCode: record.exitCode } : {}),
        ...(error ? { error } : {}),
      };
      storeFinished(summary);
      try {
        resolveDone(summary);
      } catch {
        // ignore
      }
    };

    record._forceFinalize = finalize;

    if (child && typeof child.on === 'function') {
      child.on('error', (err) => {
        const enoent = err && err.code === 'ENOENT';
        record.spawnError = {
          code: enoent ? 'opencode_not_found' : 'opencode_spawn_failed',
          message: enoent
            ? 'OpenCode не найден, укажите путь в настройках.'
            : `Не удалось запустить OpenCode: ${err && err.message ? err.message : String(err)}`,
        };
        finalize();
      });
      child.on('close', (code, signal) => {
        record.exitCode = code;
        record.exitSignal = signal;
        finalize();
      });
      child.on('exit', (code, signal) => {
        if (record.exitCode === undefined) record.exitCode = code;
        if (record.exitSignal === undefined) record.exitSignal = signal;
        if (!record.exitFallbackTimer && !record.finished) {
          record.exitFallbackTimer = setTimeout(() => {
            record.exitFallbackTimer = null;
            finalize();
          }, 300);
          if (typeof record.exitFallbackTimer.unref === 'function') record.exitFallbackTimer.unref();
        }
      });
    }

    record.timeoutTimer = setTimeout(() => {
      record.timeoutTimer = null;
      if (record.finished) return;
      record.timedOut = true;
      appendLog(`[timeout] timeoutSec=${timeoutSec}`);
      try {
        record.killPromise = opencodeModule.killTree(child, { spawnFn, platform });
      } catch {
        record.killPromise = null;
      }
      record.forceTimer = setTimeout(() => {
        record.forceTimer = null;
        finalize();
      }, 1300);
      if (typeof record.forceTimer.unref === 'function') record.forceTimer.unref();
    }, Math.max(1, timeoutSec * 1000));
    if (typeof record.timeoutTimer.unref === 'function') record.timeoutTimer.unref();

    journal({
      ticket: id,
      type: 'run-started',
      stage,
      role: stageInfo.role,
      runner: 'opencode',
      runId,
      delivery: 'cli',
      sessionId,
      promptHash,
    });
    emit('run-started', {
      id,
      stage,
      runner: 'opencode',
      runId,
      delivery: 'cli',
      sessionId,
    });

    return {
      runId,
      ticket: id,
      stage,
      runner: 'opencode',
      status: 'started',
      delivery: 'cli',
      sessionId,
      promptPath,
      promptHash,
      message: 'Запущено',
    };
  }

  async function stopRun(runId) {
    if (typeof runId !== 'string' || !runId.trim()) {
      throw new AppError('invalid_run', 'Некорректный идентификатор запуска.');
    }
    const record = activeByRun.get(runId);
    if (!record) {
      throw new AppError('run_not_found', 'Запуск не найден или уже завершён.');
    }
    if (record.runner === 'zed') {
      removeActive(record);
      return { runId, ok: true, stopped: true };
    }
    if (record.finished) {
      throw new AppError('run_not_found', 'Запуск не найден или уже завершён.');
    }
    record.stopped = true;
    if (record.timeoutTimer) {
      clearTimeout(record.timeoutTimer);
      record.timeoutTimer = null;
    }
    if (record.forceTimer) {
      clearTimeout(record.forceTimer);
      record.forceTimer = null;
    }
    try {
      record.killPromise = opencodeModule.killTree(record.child, { spawnFn, platform });
    } catch {
      record.killPromise = null;
    }
    let timer = null;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(resolve, 1800);
    });
    await Promise.race([record.donePromise, timeout]);
    if (timer) clearTimeout(timer);
    if (!record.finished) finalizeSafe(record);
    return { runId, ok: true, stopped: true };
  }

  // If the child never closes within the grace period, force-finalize using the stored finalizer.
  function finalizeSafe(record) {
    try {
      if (record.child && typeof record.child.kill === 'function') {
        try { record.child.kill(); } catch { /* ignore */ }
      }
      if (typeof record._forceFinalize === 'function') record._forceFinalize();
    } catch {
      // ignore
    }
  }

  function getRun(runId) {
    if (typeof runId !== 'string' || !runId.trim()) {
      throw new AppError('invalid_run', 'Некорректный идентификатор запуска.');
    }
    const active = activeByRun.get(runId);
    if (active) return sanitizeActive(active);
    const finished = finishedRuns.get(runId);
    return finished ? clone(finished) : null;
  }

  function activeRuns() {
    const out = [];
    for (const record of activeByRun.values()) {
      out.push(sanitizeActive(record));
    }
    return out;
  }

  function activeStageForTicket(ticket) {
    if (typeof ticket !== 'string' || !ticket) return null;
    for (const record of activeByRun.values()) {
      if (record.ticket === ticket) return record.stage;
    }
    return null;
  }

  async function stopAll() {
    const ids = Array.from(activeByRun.keys());
    let stopped = 0;
    await Promise.all(ids.map(async (rid) => {
      try {
        const res = await stopRun(rid);
        if (res && res.ok) stopped += 1;
      } catch {
        // ignore individual stop errors
      }
    }));
    return { ok: true, stopped };
  }

  return {
    startRun,
    stopRun,
    getRun,
    activeRuns,
    activeStageForTicket,
    stopAll,
    shutdown: stopAll,
  };
}

module.exports = { createRunner, sanitizeActive };
