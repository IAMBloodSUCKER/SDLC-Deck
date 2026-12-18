'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createRunner, sanitizeActive } = require('../main/runner');
const { DEFAULT_CONFIG, clone } = require('../main/config');
const { createSessionsStore } = require('../main/sessions');
const { AppError } = require('../main/errors');
const { hashPrompt } = require('../main/prompt');
const { serverUnavailableError } = require('../main/runners/opencode');

const FILLED_BRIEF = [
  '# TASK-1: Задача для проверки сканера',
  '',
  'Нужно сделать полезную функцию, которая обрабатывает входные данные и возвращает',
  'корректный результат. Требования описаны достаточно подробно, чтобы пройти проверку',
  'минимальной длины и не содержать шаблонных заглушек.',
].join('\n');

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sdlc-deck-runner-'));
  const root = path.join(base, 'project');
  const taskDir = path.join(root, 'task', 'T-1');
  fs.mkdirSync(taskDir, { recursive: true });
  fs.writeFileSync(path.join(taskDir, 'brief.md'), FILLED_BRIEF, 'utf8');
  const root2 = path.join(base, 'project2');
  const taskDir2 = path.join(root2, 'task', 'T-2');
  fs.mkdirSync(taskDir2, { recursive: true });
  fs.writeFileSync(path.join(taskDir2, 'brief.md'), FILLED_BRIEF, 'utf8');
  fs.writeFileSync(path.join(taskDir2, 'plan.md'), '# План', 'utf8');
  fs.writeFileSync(path.join(taskDir2, 'plan-review.md'), 'Без явного вердикта', 'utf8');
  const tmpDir = path.join(base, 'tmp');
  fs.mkdirSync(tmpDir, { recursive: true });
  const paths = { tmpDir, logsDir: path.join(base, 'logs'), searchDirs: [root] };
  const sessionsFile = path.join(base, 'sessions.json');
  return {
    base,
    root,
    root2,
    taskDir,
    tmpDir,
    paths,
    sessionsFile,
    sessions: createSessionsStore(sessionsFile),
    runners: [],
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(pred, timeoutMs = 8000, intervalMs = 20) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await pred()) return;
    if (Date.now() > deadline) throw new Error('waitFor timeout');
    await sleep(intervalMs);
  }
}

async function waitForFinished(runner, runId, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const r = runner.getRun(runId);
    if (r && r.status !== 'running') return r;
    if (Date.now() > deadline) {
      throw new Error(`timeout waiting for run ${runId}; last=${JSON.stringify(r)}`);
    }
    await sleep(20);
  }
}

async function rejectsWith(promise, code, message) {
  await assert.rejects(promise, (err) => {
    assert.ok(err instanceof AppError, `expected AppError, got ${err}`);
    assert.equal(err.code, code);
    if (message !== undefined) assert.equal(err.message, message);
    return true;
  });
}

function makeRunner(s, options = {}) {
  const cfg = clone(DEFAULT_CONFIG);
  if (typeof options.configure === 'function') options.configure(cfg);
  const journalEvents = [];
  const events = [];
  const deps = {
    getConfig: () => cfg,
    resolveRoot: (id) => (id === 'T-1' ? s.root : id === 'T-2' ? s.root2 : null),
    getPaths: () => s.paths,
    sessions: s.sessions,
    journal: (e) => journalEvents.push(e),
    emit: (type, payload) => events.push({ type, payload }),
    ...(options.deps || {}),
  };
  const runner = createRunner(deps);
  s.runners.push(runner);
  return { runner, cfg, deps, journalEvents, events };
}

async function cleanup(s) {
  for (const runner of s.runners) {
    try {
      await runner.stopAll();
    } catch {
      // ignore
    }
  }
  await sleep(120);
  try {
    fs.rmSync(s.base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {
    // ignore
  }
}

async function withSetup(fn) {
  const s = setup();
  try {
    await fn(s);
  } finally {
    await cleanup(s);
  }
}

const FAKE_OC_SCRIPT = [
  "'use strict';",
  "const fs = require('fs');",
  "if (process.env.FAKE_ARGV_FILE) fs.writeFileSync(process.env.FAKE_ARGV_FILE, JSON.stringify(process.argv.slice(2)), 'utf8');",
  "if (process.env.FAKE_CWD_FILE) fs.writeFileSync(process.env.FAKE_CWD_FILE, process.cwd(), 'utf8');",
  "if (process.env.FAKE_OUT) process.stdout.write(process.env.FAKE_OUT);",
  "console.log('sessionId: ses_test_1');",
  "if (process.env.FAKE_MODE === 'fail') process.exitCode = 3;",
  "if (process.env.FAKE_MODE === 'hang') setInterval(() => {}, 1000);",
  '',
].join('\n');

function makeFakeOcScript(base) {
  const scriptPath = path.join(base, 'fake-oc.js');
  fs.writeFileSync(scriptPath, FAKE_OC_SCRIPT, 'utf8');
  return scriptPath;
}

function configureOc(cfg, scriptPath, env, overrides = {}) {
  cfg.opencode = {
    ...clone(DEFAULT_CONFIG.opencode),
    mode: 'cli',
    command: process.execPath,
    argsTemplate: [
      scriptPath,
      'run',
      '--file', '{promptPath}',
      '--ticket', '{ticket}',
      '--stage', '{stage}',
      '--code-root', '{codeRoot}',
      '--session', '{sessionId}',
      '--task', '{taskDir}',
    ],
    cwd: '{codeRoot}',
    newSessionArgs: ['--new-session'],
    timeoutSec: 5,
    env,
    ...overrides,
  };
}

function makeFakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.pid = 4242;
  child.exitCode = null;
  child.killed = false;
  child.kill = () => {
    child.killed = true;
  };
  return child;
}

function findLogFile(s, prefix) {
  const entries = fs.readdirSync(s.paths.logsDir);
  const name = entries.find((n) => n.startsWith(prefix));
  assert.ok(name, `no log file starting with ${prefix} in ${entries.join(', ')}`);
  return path.join(s.paths.logsDir, name);
}

test('runner: validates arguments, stages, gates, runner, prompt and timeout', async () => {
  await withSetup(async (s) => {
    const t = makeRunner(s);

    await rejectsWith(
      t.runner.startRun({ id: 'bad/id', stage: 'plan', runner: 'zed' }),
      'invalid_ticket',
      'Некорректный идентификатор задачи.',
    );
    await rejectsWith(
      t.runner.startRun({ stage: 'plan', runner: 'zed' }),
      'invalid_ticket',
      'Некорректный идентификатор задачи.',
    );
    await rejectsWith(
      t.runner.startRun({ id: 'T-1', stage: 'nope' }),
      'invalid_stage',
      'Неизвестный этап.',
    );
    await rejectsWith(
      t.runner.startRun({ id: 'T-1', stage: 'brief' }),
      'manual_stage',
      'Этот этап выполняется вручную, промт не требуется.',
    );
    await rejectsWith(
      t.runner.startRun({ id: 'T-1', stage: 'mr' }),
      'manual_stage',
      'Этот этап выполняется вручную, промт не требуется.',
    );
    await rejectsWith(
      t.runner.startRun({ id: 'T-1', stage: 'plan', runner: 'codex' }),
      'invalid_runner',
      'Агент не выбран или указан недопустимый агент. Доступны Zed и OpenCode.',
    );

    const noRunner = makeRunner(s, { configure: (cfg) => { cfg.stageRunner = {}; } });
    await rejectsWith(
      noRunner.runner.startRun({ id: 'T-1', stage: 'plan' }),
      'invalid_runner',
      'Агент не выбран или указан недопустимый агент. Доступны Zed и OpenCode.',
    );

    const serverMode = makeRunner(s, { configure: (cfg) => { cfg.opencode.mode = 'server'; } });
    await rejectsWith(
      serverMode.runner.startRun({ id: 'T-1', stage: 'plan', runner: 'opencode' }),
      'opencode_server_unavailable',
      serverUnavailableError().message,
    );

    await rejectsWith(
      t.runner.startRun({ id: 'T-9', stage: 'plan', runner: 'zed', promptText: 'x' }),
      'ticket_not_found',
      'Задача T-9 не найдена в настроенных корнях.',
    );
    await rejectsWith(
      t.runner.startRun({ id: 'T-1', stage: 'plan-review', runner: 'zed', promptText: 'x' }),
      'gate_blocked',
      'Этап ещё недоступен: нет входных артефактов.',
    );
    await rejectsWith(
      t.runner.startRun({ id: 'T-2', stage: 'code', runner: 'zed', promptText: 'x' }),
      'gate_blocked',
      'Этап заблокирован: нужен вердикт ПЛАН ОК',
    );
    await rejectsWith(
      t.runner.startRun({ id: 'T-1', stage: 'plan', runner: 'zed', promptText: 123 }),
      'invalid_prompt',
      'Текст промта должен быть строкой.',
    );
    await rejectsWith(
      t.runner.startRun({
        id: 'T-1',
        stage: 'plan',
        runner: 'zed',
        promptText: 'a'.repeat(2 * 1024 * 1024 + 1),
      }),
      'prompt_too_large',
      'Промт превышает допустимый размер 2 МБ.',
    );

    const ocScript = path.join(s.base, 'unused-oc.js');
    const ocRunner = makeRunner(s, {
      configure: (cfg) => configureOc(cfg, ocScript, {}),
      deps: { findExecutable: (cmd) => cmd },
    });
    for (const badTimeout of [0, -1, 'x', NaN, null]) {
      await rejectsWith(
        ocRunner.runner.startRun({
          id: 'T-1',
          stage: 'plan',
          runner: 'opencode',
          promptText: 'hello',
          timeoutSec: badTimeout,
        }),
        'invalid_timeout',
        'Таймаут должен быть положительным числом секунд.',
      );
    }
    assert.deepEqual(ocRunner.runner.activeRuns(), []);
    assert.deepEqual(ocRunner.journalEvents, []);
    assert.deepEqual(ocRunner.events, []);
    assert.deepEqual(s.sessions.list(), []);

    const missingZed = makeRunner(s, {
      configure: (cfg) => { cfg.zed.command = 'C:/Zed/zed.exe'; },
      deps: { findExecutable: () => null },
    });
    await rejectsWith(
      missingZed.runner.startRun({ id: 'T-1', stage: 'plan', runner: 'zed', promptText: 'hello' }),
      'zed_not_found',
      'Zed не найден. Укажите путь в настройках.',
    );
    assert.deepEqual(missingZed.runner.activeRuns(), []);
    assert.deepEqual(missingZed.journalEvents, []);
    assert.deepEqual(missingZed.events, []);

    assert.deepEqual(t.runner.activeRuns(), []);
    assert.deepEqual(t.journalEvents, []);
    assert.deepEqual(t.events, []);
  });
});

test('runner: zed success records journal, events, summary and delivers exact input', async () => {
  await withSetup(async (s) => {
    const findCalls = [];
    let deliverInput = null;
    const isCalibratedRef = () => true;
    const t = makeRunner(s, {
      configure: (cfg) => { cfg.zed.command = 'C:/Zed/zed.exe'; },
      deps: {
        findExecutable: (cmd, opts) => {
          findCalls.push({ cmd, opts });
          return 'C:/Zed/zed.exe';
        },
        deliverZed: async (input) => {
          deliverInput = input;
          return { delivery: 'clipboard', ok: true, message: 'Готово' };
        },
        isCalibrated: isCalibratedRef,
        platform: 'win32',
        now: () => 111,
        random: () => 'rnd',
      },
    });

    const res = await t.runner.startRun({
      id: 'T-1',
      stage: 'plan',
      runner: 'zed',
      promptText: 'hello',
    });
    const promptPath = path.join(s.tmpDir, 'prompt-T-1-plan.md');
    const promptHash = hashPrompt('hello');

    assert.deepEqual(res, {
      runId: 'r-111-rnd',
      ticket: 'T-1',
      stage: 'plan',
      runner: 'zed',
      status: 'started',
      delivery: 'clipboard',
      promptPath,
      promptHash,
      message: 'Готово',
    });
    assert.equal(fs.readFileSync(promptPath, 'utf8'), 'hello');

    assert.equal(findCalls.length, 1);
    assert.equal(findCalls[0].cmd, 'C:/Zed/zed.exe');
    assert.equal(findCalls[0].opts.env, process.env);
    assert.equal(findCalls[0].opts.platform, 'win32');
    assert.deepEqual(Object.keys(findCalls[0].opts).sort(), ['env', 'platform']);

    assert.deepEqual(deliverInput, {
      promptText: 'hello',
      config: clone(t.cfg),
      codeRoot: s.root,
      ticket: 'T-1',
      taskDir: s.taskDir,
      promptPath,
      deps: {
        spawn: undefined,
        clipboard: undefined,
        runDriver: undefined,
        isCalibrated: isCalibratedRef,
        platform: 'win32',
        scriptPath: undefined,
      },
    });

    assert.deepEqual(t.journalEvents, [
      {
        ticket: 'T-1',
        type: 'run-started',
        stage: 'plan',
        role: 'implementer',
        runner: 'zed',
        runId: 'r-111-rnd',
        delivery: 'clipboard',
        promptHash,
      },
      {
        ticket: 'T-1',
        type: 'run-finished',
        stage: 'plan',
        role: 'implementer',
        runner: 'zed',
        runId: 'r-111-rnd',
        ok: true,
        delivery: 'clipboard',
        promptHash,
      },
    ]);

    assert.deepEqual(t.events, [
      {
        type: 'run-started',
        payload: {
          id: 'T-1',
          stage: 'plan',
          runner: 'zed',
          runId: 'r-111-rnd',
          delivery: 'clipboard',
          promptHash,
        },
      },
      {
        type: 'run-finished',
        payload: {
          id: 'T-1',
          stage: 'plan',
          runId: 'r-111-rnd',
          ok: true,
          delivery: 'clipboard',
        },
      },
      { type: 'ticket-changed', payload: { id: 'T-1', currentStage: 'plan' } },
    ]);

    const summary = t.runner.getRun(res.runId);
    assert.equal(summary.status, 'completed');
    assert.equal(summary.message, 'Готово');
    assert.equal(summary.delivery, 'clipboard');
    assert.equal(summary.runId, res.runId);
    assert.equal(summary.ticket, 'T-1');
    assert.equal(summary.stage, 'plan');
    assert.equal(summary.runner, 'zed');
    assert.equal(summary.promptPath, promptPath);
    assert.equal(summary.promptHash, promptHash);
    assert.match(summary.startedAt, ISO_RE);
    assert.match(summary.finishedAt, ISO_RE);
    assert.equal('ok' in summary, false);
    assert.deepEqual(Object.keys(summary).sort(), [
      'delivery',
      'finishedAt',
      'message',
      'promptHash',
      'promptPath',
      'runId',
      'runner',
      'stage',
      'startedAt',
      'status',
      'ticket',
    ]);
    assert.deepEqual(t.runner.activeRuns(), []);
    assert.equal(t.runner.activeStageForTicket('T-1'), null);
  });
});

test('runner: zed delivery failures remove active run and map errors', async () => {
  await withSetup(async (s) => {
    const cases = [
      {
        name: 'throw Error',
        deliver: async () => { throw new Error('boom'); },
        code: 'zed_delivery_failed',
        message: 'Не удалось доставить промт в Zed: boom',
      },
      {
        name: 'throw AppError',
        deliver: async () => { throw new AppError('custom', 'custom msg'); },
        code: 'custom',
        message: 'custom msg',
      },
      {
        name: 'result code',
        deliver: async () => ({ ok: false, code: 'clipboard_failed', message: 'нет буфера' }),
        code: 'clipboard_failed',
        message: 'нет буфера',
      },
      {
        name: 'result ok false',
        deliver: async () => ({ ok: false }),
        code: 'zed_delivery_failed',
        message: 'Не удалось доставить промт в Zed.',
      },
      {
        name: 'result code zed_not_found',
        deliver: async () => ({ ok: true, delivery: 'clipboard', code: 'zed_not_found', message: 'Zed нет' }),
        code: 'zed_not_found',
        message: 'Zed нет',
      },
      {
        name: 'result null',
        deliver: async () => null,
        code: 'zed_delivery_failed',
        message: 'Не удалось доставить промт в Zed.',
      },
    ];

    for (const c of cases) {
      const t = makeRunner(s, {
        configure: (cfg) => { cfg.zed.command = 'C:/Zed/zed.exe'; },
        deps: {
          findExecutable: () => 'C:/Zed/zed.exe',
          deliverZed: c.deliver,
        },
      });
      await rejectsWith(
        t.runner.startRun({ id: 'T-1', stage: 'plan', runner: 'zed', promptText: 'hello' }),
        c.code,
        c.message,
      );
      assert.deepEqual(t.runner.activeRuns(), [], c.name);
      assert.equal(t.runner.activeStageForTicket('T-1'), null, c.name);
      assert.deepEqual(t.journalEvents, [], c.name);
      assert.deepEqual(t.events, [], c.name);
    }
  });
});

test('runner: duplicate active run is rejected and zed stopRun removes active run', async () => {
  await withSetup(async (s) => {
    let resolveDeliver = null;
    const t = makeRunner(s, {
      configure: (cfg) => { cfg.zed.command = 'C:/Zed/zed.exe'; },
      deps: {
        findExecutable: () => 'C:/Zed/zed.exe',
        now: () => 222,
        random: () => 'z',
        deliverZed: () => new Promise((resolve) => { resolveDeliver = resolve; }),
      },
    });

    const p1 = t.runner.startRun({ id: 'T-1', stage: 'plan', runner: 'zed', promptText: 'hello' });
    await waitFor(() => t.runner.activeRuns().length === 1);

    const runId = 'r-222-z';
    const active = t.runner.activeRuns();
    assert.equal(active.length, 1);
    const startedAt = active[0].startedAt;
    assert.match(startedAt, ISO_RE);
    assert.deepEqual(active[0], {
      runId,
      ticket: 'T-1',
      stage: 'plan',
      runner: 'zed',
      status: 'running',
      startedAt,
      promptPath: path.join(s.tmpDir, 'prompt-T-1-plan.md'),
      promptHash: hashPrompt('hello'),
    });
    assert.equal(t.runner.activeStageForTicket('T-1'), 'plan');
    assert.deepEqual(t.runner.getRun(runId), active[0]);

    await rejectsWith(
      t.runner.startRun({ id: 'T-1', stage: 'plan', runner: 'zed', promptText: 'hello' }),
      'run_active',
      'Этап уже выполняется. Остановите текущий запуск или дождитесь его завершения.',
    );

    assert.deepEqual(await t.runner.stopRun(runId), { runId, ok: true, stopped: true });
    assert.deepEqual(t.runner.activeRuns(), []);
    assert.equal(t.runner.activeStageForTicket('T-1'), null);
    assert.equal(t.runner.getRun(runId), null);

    resolveDeliver({ delivery: 'gui-auto', ok: true, message: 'sent' });
    const res = await p1;
    assert.equal(res.status, 'started');
    assert.equal(res.delivery, 'gui-auto');
    assert.equal(res.message, 'sent');
    const summary = t.runner.getRun(runId);
    assert.equal(summary.status, 'completed');
    assert.equal(summary.delivery, 'gui-auto');
    assert.equal(summary.message, 'sent');
    assert.ok(t.journalEvents.some((e) => e.type === 'run-started' && e.delivery === 'gui-auto'));
    assert.ok(t.events.some((e) => e.type === 'run-started' && e.payload.delivery === 'gui-auto'));
  });
});

test('runner: stopRun/getRun/stopAll validation and sanitizeActive', async () => {
  await withSetup(async (s) => {
    const t = makeRunner(s);

    for (const bad of ['', '  ', null, 42]) {
      await rejectsWith(
        t.runner.stopRun(bad),
        'invalid_run',
        'Некорректный идентификатор запуска.',
      );
      assert.throws(
        () => t.runner.getRun(bad),
        (err) => err instanceof AppError
          && err.code === 'invalid_run'
          && err.message === 'Некорректный идентификатор запуска.',
      );
    }

    await rejectsWith(
      t.runner.stopRun('missing'),
      'run_not_found',
      'Запуск не найден или уже завершён.',
    );
    assert.equal(t.runner.getRun('missing'), null);

    assert.equal(t.runner.shutdown, t.runner.stopAll);
    assert.deepEqual(await t.runner.stopAll(), { ok: true, stopped: 0 });

    assert.deepEqual(
      sanitizeActive({
        runId: 'r1',
        ticket: 'T-1',
        stage: 'plan',
        runner: 'opencode',
        status: 'weird',
        startedAt: 't0',
        promptPath: '/p',
        promptHash: 'h',
        delivery: 'cli',
        sessionId: 'sess',
        logPath: 'log',
      }),
      {
        runId: 'r1',
        ticket: 'T-1',
        stage: 'plan',
        runner: 'opencode',
        status: 'running',
        startedAt: 't0',
        promptPath: '/p',
        promptHash: 'h',
        delivery: 'cli',
        sessionId: 'sess',
        logPath: 'log',
      },
    );

    const minimal = sanitizeActive({
      runId: 'r2',
      ticket: 'T-1',
      stage: 'plan',
      runner: 'opencode',
      status: 'weird',
      startedAt: 't0',
      promptPath: '/p',
      promptHash: 'h',
    });
    assert.deepEqual(minimal, {
      runId: 'r2',
      ticket: 'T-1',
      stage: 'plan',
      runner: 'opencode',
      status: 'running',
      startedAt: 't0',
      promptPath: '/p',
      promptHash: 'h',
    });
    assert.equal('delivery' in minimal, false);
    assert.equal('sessionId' in minimal, false);
    assert.equal('logPath' in minimal, false);

    const falsy = sanitizeActive({
      runId: 'r3',
      ticket: 'T-1',
      stage: 'plan',
      runner: 'opencode',
      status: 'running',
      startedAt: 't0',
      promptPath: '/p',
      promptHash: 'h',
      delivery: '',
      sessionId: null,
      logPath: undefined,
    });
    assert.equal('delivery' in falsy, false);
    assert.equal('sessionId' in falsy, false);
    assert.equal('logPath' in falsy, false);
  });
});

test('runner: opencode CLI run succeeds, logs output, parses session and stores summary', async () => {
  await withSetup(async (s) => {
    const scriptPath = makeFakeOcScript(s.base);
    const argvFile = path.join(s.base, 'argv.json');
    const cwdFile = path.join(s.base, 'cwd.txt');
    const t = makeRunner(s, {
      configure: (cfg) => configureOc(cfg, scriptPath, {
        FAKE_ARGV_FILE: argvFile,
        FAKE_CWD_FILE: cwdFile,
        FAKE_OUT: 'PARTIAL_OUT\n',
      }),
      deps: {
        findExecutable: (cmd) => cmd,
        now: () => 3333,
        random: () => 'sessrand',
      },
    });

    const res = await t.runner.startRun({
      id: 'T-1',
      stage: 'plan',
      runner: 'opencode',
      promptText: 'PROMPT_SECRET',
    });
    const promptPath = path.join(s.tmpDir, 'prompt-T-1-plan.md');
    const promptHash = hashPrompt('PROMPT_SECRET');
    const sessionId = 'oc-T-1-plan-3333-sessrand';
    const runId = 'r-3333-sessrand';

    assert.deepEqual(res, {
      runId,
      ticket: 'T-1',
      stage: 'plan',
      runner: 'opencode',
      status: 'started',
      delivery: 'cli',
      sessionId,
      promptPath,
      promptHash,
      message: 'Запущено',
    });
    assert.equal(fs.readFileSync(promptPath, 'utf8'), 'PROMPT_SECRET');

    const summary = await waitForFinished(t.runner, res.runId);
    assert.equal(summary.status, 'completed');
    assert.equal(summary.ok, true);
    assert.equal(summary.exitCode, 0);
    assert.equal(summary.sessionId, 'ses_test_1');
    assert.equal(summary.ticket, 'T-1');
    assert.equal(summary.stage, 'plan');
    assert.equal(summary.runner, 'opencode');
    assert.equal(summary.runId, runId);
    assert.equal(summary.promptPath, promptPath);
    assert.equal(summary.promptHash, promptHash);
    assert.equal('error' in summary, false);
    assert.match(summary.startedAt, ISO_RE);
    assert.match(summary.finishedAt, ISO_RE);
    assert.equal(path.dirname(summary.logPath), path.resolve(s.paths.logsDir));
    const logBase = path.basename(summary.logPath);
    assert.ok(logBase.startsWith('T-1-plan-'), logBase);
    assert.ok(logBase.endsWith('.log'), logBase);

    const argv = JSON.parse(fs.readFileSync(argvFile, 'utf8'));
    assert.deepEqual(argv, [
      'run',
      '--file', promptPath,
      '--ticket', 'T-1',
      '--stage', 'plan',
      '--code-root', path.resolve(s.root),
      '--session', sessionId,
      '--task', s.taskDir,
      '--new-session',
    ]);
    assert.equal(
      fs.readFileSync(cwdFile, 'utf8').trim().toLowerCase(),
      fs.realpathSync(s.root).toLowerCase(),
    );

    const log = fs.readFileSync(summary.logPath, 'utf8');
    assert.ok(log.includes(`time=${summary.startedAt}`));
    assert.ok(log.includes('ticket=T-1'));
    assert.ok(log.includes('stage=plan'));
    assert.ok(log.includes('runner=opencode'));
    assert.ok(log.includes(`runId=${res.runId}`));
    assert.ok(log.includes(`sessionId=${sessionId}`));
    assert.ok(log.includes(`promptPath=${promptPath}`));
    assert.ok(log.includes(`promptHash=${promptHash}`));
    assert.ok(log.includes('PARTIAL_OUT'));
    assert.ok(log.includes('sessionId: ses_test_1'));
    assert.ok(log.includes('[finish] status=completed code=0'));

    const list = s.sessions.list();
    assert.equal(list.length, 1);
    const entry = list[0];
    assert.equal(entry.sessionId, sessionId);
    assert.equal(entry.ticket, 'T-1');
    assert.equal(entry.stage, 'plan');
    assert.equal(entry.runId, res.runId);
    assert.equal(entry.status, 'completed');
    assert.equal(entry.parsedSessionId, 'ses_test_1');
    assert.equal(entry.exitCode, 0);
    assert.equal(entry.reused, false);
    assert.equal(entry.runner, 'opencode');
    assert.equal(entry.logPath, summary.logPath);
    assert.match(entry.createdAt, ISO_RE);
    assert.match(entry.finishedAt, ISO_RE);
    assert.equal('error' in entry, false);
    assert.equal(s.sessions.findLatest({ ticket: 'T-1', stage: 'plan' }).sessionId, sessionId);

    assert.deepEqual(t.journalEvents, [
      {
        ticket: 'T-1',
        type: 'run-started',
        stage: 'plan',
        role: 'implementer',
        runner: 'opencode',
        runId,
        delivery: 'cli',
        sessionId,
        promptHash,
      },
      {
        ticket: 'T-1',
        type: 'run-finished',
        stage: 'plan',
        role: 'implementer',
        runner: 'opencode',
        runId,
        ok: true,
        exitCode: 0,
        sessionId: 'ses_test_1',
        promptHash,
      },
    ]);

    assert.deepEqual(t.events[0], {
      type: 'run-started',
      payload: {
        id: 'T-1',
        stage: 'plan',
        runner: 'opencode',
        runId,
        delivery: 'cli',
        sessionId,
      },
    });
    const outputEvents = t.events.filter((e) => e.type === 'run-output');
    assert.ok(outputEvents.length > 0);
    for (const ev of outputEvents) {
      assert.deepEqual(Object.keys(ev.payload).sort(), ['chunk', 'runId', 'stream']);
      assert.equal(ev.payload.runId, runId);
      assert.equal(ev.payload.stream, 'stdout');
      assert.equal(typeof ev.payload.chunk, 'string');
    }
    const combined = outputEvents.map((e) => e.payload.chunk).join('');
    assert.ok(combined.includes('PARTIAL_OUT'));
    assert.ok(combined.includes('ses_test_1'));
    assert.deepEqual(t.events[t.events.length - 2], {
      type: 'run-finished',
      payload: {
        id: 'T-1',
        stage: 'plan',
        runId,
        ok: true,
        exitCode: 0,
        sessionId: 'ses_test_1',
      },
    });
    assert.deepEqual(t.events[t.events.length - 1], {
      type: 'ticket-changed',
      payload: { id: 'T-1', currentStage: 'plan' },
    });
    assert.deepEqual(t.runner.activeRuns(), []);
    assert.equal(t.runner.activeStageForTicket('T-1'), null);
  });
});

test('runner: opencode session is reused when newSession is false and regenerated when true', async () => {
  await withSetup(async (s) => {
    const scriptPath = makeFakeOcScript(s.base);
    const seq = ['q1', 'q2', 'q3', 'q4', 'q5'];
    const t = makeRunner(s, {
      configure: (cfg) => configureOc(cfg, scriptPath, {}),
      deps: {
        findExecutable: (cmd) => cmd,
        now: () => 1111,
        random: () => seq.shift(),
      },
    });

    const argv1 = path.join(s.base, 'argv1.json');
    t.cfg.opencode.env = { FAKE_ARGV_FILE: argv1 };
    const res1 = await t.runner.startRun({
      id: 'T-1',
      stage: 'plan',
      runner: 'opencode',
      promptText: 'p1',
      newSession: false,
    });
    assert.equal(res1.runId, 'r-1111-q1');
    assert.equal(res1.sessionId, 'oc-T-1-plan-1111-q2');
    await waitForFinished(t.runner, res1.runId);
    const args1 = JSON.parse(fs.readFileSync(argv1, 'utf8'));
    assert.equal(args1[args1.length - 1], '--new-session');
    assert.equal(s.sessions.list().length, 1);
    assert.equal(s.sessions.list()[0].reused, false);

    const argv2 = path.join(s.base, 'argv2.json');
    t.cfg.opencode.env = { FAKE_ARGV_FILE: argv2 };
    const res2 = await t.runner.startRun({
      id: 'T-1',
      stage: 'plan',
      runner: 'opencode',
      promptText: 'p2',
      newSession: false,
    });
    assert.equal(res2.runId, 'r-1111-q3');
    assert.equal(res2.sessionId, 'oc-T-1-plan-1111-q2');
    await waitForFinished(t.runner, res2.runId);
    const args2 = JSON.parse(fs.readFileSync(argv2, 'utf8'));
    assert.equal(args2.includes('--new-session'), false);
    const list2 = s.sessions.list();
    assert.equal(list2.length, 2);
    assert.equal(list2[1].reused, true);
    assert.equal(list2[1].sessionId, 'oc-T-1-plan-1111-q2');

    const argv3 = path.join(s.base, 'argv3.json');
    t.cfg.opencode.env = { FAKE_ARGV_FILE: argv3 };
    const res3 = await t.runner.startRun({
      id: 'T-1',
      stage: 'plan',
      runner: 'opencode',
      promptText: 'p3',
      newSession: true,
    });
    assert.equal(res3.runId, 'r-1111-q4');
    assert.equal(res3.sessionId, 'oc-T-1-plan-1111-q5');
    await waitForFinished(t.runner, res3.runId);
    const args3 = JSON.parse(fs.readFileSync(argv3, 'utf8'));
    assert.equal(args3[args3.length - 1], '--new-session');
    const list3 = s.sessions.list();
    assert.equal(list3.length, 3);
    assert.equal(list3[2].reused, false);
    assert.equal(list3[2].sessionId, 'oc-T-1-plan-1111-q5');
  });
});

test('runner: opencode non-zero exit reports failure with exit code and parsed session', async () => {
  await withSetup(async (s) => {
    const scriptPath = makeFakeOcScript(s.base);
    const t = makeRunner(s, {
      configure: (cfg) => configureOc(cfg, scriptPath, { FAKE_MODE: 'fail' }),
      deps: {
        findExecutable: (cmd) => cmd,
        now: () => 4444,
        random: () => 'failrand',
      },
    });

    const res = await t.runner.startRun({
      id: 'T-1',
      stage: 'plan',
      runner: 'opencode',
      promptText: 'p',
    });
    const summary = await waitForFinished(t.runner, res.runId);
    assert.equal(summary.status, 'failed');
    assert.equal(summary.ok, false);
    assert.equal(summary.exitCode, 3);
    assert.equal(summary.error, 'OpenCode завершился с кодом 3');
    assert.equal(summary.sessionId, 'ses_test_1');

    const log = fs.readFileSync(summary.logPath, 'utf8');
    assert.ok(log.includes('[finish] status=failed code=3 error=OpenCode завершился с кодом 3'));

    const entry = s.sessions.list()[0];
    assert.equal(entry.status, 'failed');
    assert.equal(entry.exitCode, 3);
    assert.equal(entry.error, 'OpenCode завершился с кодом 3');
    assert.equal(entry.parsedSessionId, 'ses_test_1');

    assert.deepEqual(t.journalEvents[1], {
      ticket: 'T-1',
      type: 'run-finished',
      stage: 'plan',
      role: 'implementer',
      runner: 'opencode',
      runId: res.runId,
      ok: false,
      exitCode: 3,
      error: 'OpenCode завершился с кодом 3',
      sessionId: 'ses_test_1',
      promptHash: res.promptHash,
    });
    const finishEvents = t.events.filter((e) => e.type === 'run-finished');
    assert.equal(finishEvents.length, 1);
    assert.deepEqual(finishEvents[0].payload, {
      id: 'T-1',
      stage: 'plan',
      runId: res.runId,
      ok: false,
      exitCode: 3,
      error: 'OpenCode завершился с кодом 3',
      sessionId: 'ses_test_1',
    });
  });
});

test('runner: opencode timeout stops the process and marks the run as timeout', async () => {
  await withSetup(async (s) => {
    const scriptPath = makeFakeOcScript(s.base);
    const t = makeRunner(s, {
      configure: (cfg) => configureOc(cfg, scriptPath, { FAKE_MODE: 'hang' }, { timeoutSec: 0.25 }),
      deps: {
        findExecutable: (cmd) => cmd,
        now: () => 5555,
        random: () => 'timeoutrand',
      },
    });

    const res = await t.runner.startRun({
      id: 'T-1',
      stage: 'plan',
      runner: 'opencode',
      promptText: 'p',
    });
    const summary = await waitForFinished(t.runner, res.runId, 12000);
    assert.equal(summary.status, 'timeout');
    assert.equal(summary.ok, false);
    assert.equal(summary.error, 'Таймаут 0.25 с — процесс OpenCode остановлен');

    const log = fs.readFileSync(summary.logPath, 'utf8');
    assert.ok(log.includes('[timeout] timeoutSec=0.25'));
    assert.ok(log.includes('[finish] status=timeout'));

    const entry = s.sessions.list()[0];
    assert.equal(entry.status, 'timeout');
    assert.equal(entry.error, 'Таймаут 0.25 с — процесс OpenCode остановлен');
    assert.deepEqual(t.runner.activeRuns(), []);
  });
});

test('runner: stopRun stops a hanging opencode process and marks run as stopped', async () => {
  await withSetup(async (s) => {
    const scriptPath = makeFakeOcScript(s.base);
    const t = makeRunner(s, {
      configure: (cfg) => configureOc(cfg, scriptPath, { FAKE_MODE: 'hang' }, { timeoutSec: 5 }),
      deps: {
        findExecutable: (cmd) => cmd,
        now: () => 6666,
        random: () => 'stoprand',
      },
    });

    const res = await t.runner.startRun({
      id: 'T-1',
      stage: 'plan',
      runner: 'opencode',
      promptText: 'p',
    });
    await waitFor(() => t.runner.activeRuns().length === 1);

    assert.deepEqual(await t.runner.stopRun(res.runId), {
      runId: res.runId,
      ok: true,
      stopped: true,
    });
    const summary = t.runner.getRun(res.runId);
    assert.equal(summary.status, 'stopped');
    assert.equal(summary.ok, false);
    assert.equal(summary.error, 'Остановлено пользователем');

    const log = fs.readFileSync(summary.logPath, 'utf8');
    assert.ok(log.includes('[finish] status=stopped'));

    const entry = s.sessions.list()[0];
    assert.equal(entry.status, 'stopped');
    assert.deepEqual(t.runner.activeRuns(), []);
  });
});

test('runner: opencode async child error events finalize without exit code', async () => {
  await withSetup(async (s) => {
    const cases = [
      {
        name: 'ENOENT',
        err: Object.assign(new Error('nope'), { code: 'ENOENT' }),
        expected: 'OpenCode не найден, укажите путь в настройках.',
        logLine: '[finish] status=failed code= error=OpenCode не найден, укажите путь в настройках.',
      },
      {
        name: 'EACCES',
        err: Object.assign(new Error('boom'), { code: 'EACCES' }),
        expected: 'Не удалось запустить OpenCode: boom',
        logLine: '[finish] status=failed code= error=Не удалось запустить OpenCode: boom',
      },
    ];

    for (const c of cases) {
      const child = makeFakeChild();
      const t = makeRunner(s, {
        configure: (cfg) => configureOc(cfg, path.join(s.base, 'unused-oc.js'), {}),
        deps: {
          findExecutable: () => 'oc-bin',
          spawn: () => {
            setImmediate(() => child.emit('error', c.err));
            return child;
          },
          now: () => 7777,
          random: () => c.name.toLowerCase(),
        },
      });

      const res = await t.runner.startRun({
        id: 'T-1',
        stage: 'plan',
        runner: 'opencode',
        promptText: 'p',
      });
      const summary = await waitForFinished(t.runner, res.runId);
      assert.equal(summary.status, 'failed', c.name);
      assert.equal(summary.ok, false, c.name);
      assert.equal(summary.error, c.expected, c.name);
      assert.equal('exitCode' in summary, false, c.name);

      const log = fs.readFileSync(summary.logPath, 'utf8');
      assert.ok(log.includes(c.logLine), `${c.name}: ${log}`);
      assert.equal(log.includes('[spawn-error]'), false, c.name);

      const entry = s.sessions.list().find((e) => e.runId === res.runId);
      assert.equal(entry.status, 'failed', c.name);
      assert.equal(entry.error, c.expected, c.name);
      assert.equal('exitCode' in entry, false, c.name);
      assert.deepEqual(t.runner.activeRuns(), [], c.name);
    }
  });
});

test('runner: opencode sync spawn throw records spawn-error and rethrows AppError', async () => {
  await withSetup(async (s) => {
    const t = makeRunner(s, {
      configure: (cfg) => configureOc(cfg, path.join(s.base, 'unused-oc.js'), {}),
      deps: {
        findExecutable: () => 'oc-bin',
        spawn: () => { throw new Error('boom'); },
      },
    });

    await rejectsWith(
      t.runner.startRun({ id: 'T-1', stage: 'plan', runner: 'opencode', promptText: 'p' }),
      'opencode_spawn_failed',
      'Не удалось запустить OpenCode: boom',
    );
    assert.deepEqual(t.runner.activeRuns(), []);
    assert.deepEqual(t.journalEvents, []);
    assert.deepEqual(t.events, []);

    const list = s.sessions.list();
    assert.equal(list.length, 1);
    assert.equal(list[0].status, 'failed');
    assert.equal(list[0].error, 'Не удалось запустить OpenCode: boom');
    assert.match(list[0].finishedAt, ISO_RE);

    const logFile = findLogFile(s, 'T-1-plan-');
    const log = fs.readFileSync(logFile, 'utf8');
    assert.ok(log.includes('[spawn-error] code=opencode_spawn_failed message=Не удалось запустить OpenCode: boom'));
  });
});

test('runner: opencode missing executable records opencode_not_found', async () => {
  await withSetup(async (s) => {
    const t = makeRunner(s, {
      configure: (cfg) => configureOc(cfg, path.join(s.base, 'unused-oc.js'), {}),
      deps: { findExecutable: () => null },
    });

    await rejectsWith(
      t.runner.startRun({ id: 'T-1', stage: 'plan', runner: 'opencode', promptText: 'p' }),
      'opencode_not_found',
      'OpenCode не найден, укажите путь в настройках.',
    );
    assert.deepEqual(t.runner.activeRuns(), []);
    assert.deepEqual(t.journalEvents, []);
    assert.deepEqual(t.events, []);

    const list = s.sessions.list();
    assert.equal(list.length, 1);
    assert.equal(list[0].status, 'failed');
    assert.equal(list[0].error, 'OpenCode не найден, укажите путь в настройках.');

    const logFile = findLogFile(s, 'T-1-plan-');
    const log = fs.readFileSync(logFile, 'utf8');
    assert.ok(log.includes('[spawn-error] code=opencode_not_found message=OpenCode не найден, укажите путь в настройках.'));
  });
});
