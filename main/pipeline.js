'use strict';

const { AppError } = require('./errors');

const FATAL_START_CODES = new Set([
  'zed_not_found',
  'invalid_runner',
  'gate_blocked',
  'manual_stage',
  'run_active',
  'invalid_stage',
  'ticket_not_found',
  'opencode_not_found',
  'opencode_server_unavailable',
  'invalid_args',
  'invalid_prompt',
  'prompt_too_large',
]);

const DEFAULT_OPTIONS = {
  maxAttempts: 3,
  maxSteps: 40,
  stageWaitSec: 3600,
  pollMs: 1500,
  backoffMs: 1000,
};

function toMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function artifactMs(artifact) {
  if (!artifact || !artifact.present) return 0;
  return toMs(artifact.mtime);
}

function stageVerdict(ticket, id) {
  const stages = Array.isArray(ticket?.stages) ? ticket.stages : [];
  const found = stages.find((s) => s && s.id === id);
  return found && typeof found.verdict === 'string' ? found.verdict : null;
}

function positiveInt(value, fallback) {
  const n = Number(value);
  if (Number.isFinite(n) && n > 0) return Math.floor(n);
  return fallback;
}

function positiveNum(value, fallback) {
  const n = Number(value);
  if (Number.isFinite(n) && n > 0) return n;
  return fallback;
}

function fatalFromSummary(summary) {
  const text = `${summary && summary.error ? summary.error : ''} ${summary && summary.message ? summary.message : ''}`;
  if (!text) return null;
  if (/OpenCode\s+не\s+найден/iu.test(text)) {
    return {
      code: 'opencode_not_found',
      message: summary.error || summary.message || 'OpenCode не найден, укажите путь в настройках.',
    };
  }
  if (/Zed\s+не\s+найден/iu.test(text)) {
    return {
      code: 'zed_not_found',
      message: summary.error || summary.message || 'Zed не найден. Укажите путь в настройках.',
    };
  }
  return null;
}

function resolveNextStage(ticket) {
  const artifacts = ticket && ticket.artifacts ? ticket.artifacts : {};
  const brief = artifacts.brief;
  const plan = artifacts.plan;
  const planReview = artifacts.planReview;
  const implementerReport = artifacts.implementerReport;
  const requests = artifacts.requests;
  const reviewReport = artifacts.reviewReport;
  const mapDiff = artifacts.mapDiff;
  const finalReview = artifacts.finalReview;

  if (!brief || !brief.filled) {
    return { stage: null, code: 'brief_empty' };
  }
  if (!plan || !plan.filled) {
    return { stage: 'plan', code: null };
  }
  if (!planReview || !planReview.filled) {
    return { stage: 'plan-review', code: null };
  }

  const planMs = artifactMs(plan);
  const planReviewMs = artifactMs(planReview);
  const planVerdict = stageVerdict(ticket, 'plan-review') || (planReview && planReview.verdict) || null;
  if (planVerdict === 'ПЕРЕДЕЛАТЬ') {
    return { stage: planMs > planReviewMs ? 'plan-review' : 'plan', code: null };
  }
  if (planVerdict !== 'ПЛАН ОК') {
    return { stage: 'plan-review', code: null };
  }

  if (!implementerReport || !implementerReport.filled) {
    return { stage: 'code', code: null };
  }
  if (!reviewReport || !reviewReport.filled) {
    return { stage: 'code-review', code: null };
  }

  const reviewMs = artifactMs(reviewReport);
  const codeNewest = Math.max(
    artifactMs(implementerReport),
    requests && requests.filled ? artifactMs(requests) : 0
  );
  const codeVerdict = stageVerdict(ticket, 'code-review') || (reviewReport && reviewReport.verdict) || null;
  if (codeVerdict === 'НА ДОРАБОТКУ') {
    return { stage: codeNewest > reviewMs ? 'code-review' : 'code', code: null };
  }
  if (codeVerdict !== 'ГОТОВО') {
    return { stage: 'code-review', code: null };
  }
  if (codeNewest > reviewMs) {
    return { stage: 'code-review', code: null };
  }

  const mapMs = artifactMs(mapDiff);
  if (!mapDiff || !mapDiff.filled) {
    return { stage: 'map', code: null };
  }
  if (reviewMs > mapMs) {
    return { stage: 'map', code: null };
  }

  const finalReviewArt = finalReview;
  const finalVerdict = stageVerdict(ticket, 'final');
  const finalNewest = Math.max(mapMs, reviewMs, codeNewest);
  const finalMs = artifactMs(finalReviewArt);
  if (!finalReviewArt || !finalReviewArt.filled) {
    return { stage: 'final', code: null };
  }
  if (finalNewest > finalMs) {
    return { stage: 'final', code: null };
  }
  if (finalVerdict === 'НЕЛЬЗЯ В MR') {
    return { stage: 'code', code: null };
  }
  if (finalVerdict !== 'МОЖНО В MR') {
    return { stage: 'final', code: null };
  }
  return { stage: 'mr', code: null };
}

function createPipeline(rawDeps) {
  const deps = rawDeps && typeof rawDeps === 'object' ? rawDeps : {};
  const runner = deps.runner;
  const getConfig = typeof deps.getConfig === 'function' ? deps.getConfig : () => ({});
  const resolveRoot = typeof deps.resolveRoot === 'function' ? deps.resolveRoot : () => null;
  const buildTicket = typeof deps.buildTicket === 'function' ? deps.buildTicket : () => null;
  const validateTicketId = typeof deps.validateTicketId === 'function' ? deps.validateTicketId : () => {};
  const getStage = typeof deps.getStage === 'function' ? deps.getStage : () => null;
  const emit = typeof deps.emit === 'function' ? deps.emit : () => {};
  const regenerateReport = typeof deps.regenerateReport === 'function' ? deps.regenerateReport : null;
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const sleep = typeof deps.sleep === 'function'
    ? deps.sleep
    : (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const rawOptions = deps.options && typeof deps.options === 'object' ? deps.options : {};
  const options = {
    maxAttempts: positiveInt(rawOptions.maxAttempts, DEFAULT_OPTIONS.maxAttempts),
    maxSteps: positiveInt(rawOptions.maxSteps, DEFAULT_OPTIONS.maxSteps),
    stageWaitSec: positiveNum(rawOptions.stageWaitSec, DEFAULT_OPTIONS.stageWaitSec),
    pollMs: positiveNum(rawOptions.pollMs, DEFAULT_OPTIONS.pollMs),
    backoffMs: positiveNum(rawOptions.backoffMs, DEFAULT_OPTIONS.backoffMs),
  };

  const pipelines = new Map();

  function isoNow() {
    return new Date(now()).toISOString();
  }

  function runnerActiveStage(id) {
    try {
      if (runner && typeof runner.activeStageForTicket === 'function') {
        return runner.activeStageForTicket(id) || null;
      }
    } catch {
      // ignore
    }
    return null;
  }

  function makeTicket(root, id) {
    try {
      return buildTicket(root, id, { activeStage: runnerActiveStage(id) });
    } catch {
      return null;
    }
  }

  function ticketSignature(ticket) {
    if (!ticket) return '';
    try {
      const artifacts = ticket.artifacts && typeof ticket.artifacts === 'object' ? ticket.artifacts : {};
      const keys = Object.keys(artifacts).sort();
      const artifactSig = keys.map((key) => {
        const a = artifacts[key] || {};
        return [
          key,
          Boolean(a.present),
          Boolean(a.filled),
          a.mtime || '',
          a.verdict || '',
        ];
      });
      const stages = Array.isArray(ticket.stages) ? ticket.stages : [];
      const stageSig = stages.map((s) => [
        s && s.id,
        s && s.status,
        s && (s.verdict || ''),
      ]);
      let next = null;
      try {
        const resolved = resolveNextStage(ticket);
        next = resolved ? resolved.stage : null;
      } catch {
        next = null;
      }
      return JSON.stringify({
        currentStage: ticket.currentStage || null,
        lastModified: ticket.lastModified || null,
        stages: stageSig,
        artifacts: artifactSig,
        next,
      });
    } catch {
      return '';
    }
  }

  function safeEmit(type, payload) {
    try {
      emit(type, payload);
    } catch {
      // ignore
    }
  }

  async function safeSleep(ms, record) {
    if (record && record.stopRequested) return false;
    try {
      await sleep(ms);
    } catch {
      // ignore
    }
    return !(record && record.stopRequested);
  }

  function buildEvent(record) {
    const event = {
      id: record.id,
      status: record.status,
      stage: record.stage,
      steps: record.steps,
      attempt: record.attempts[record.stage] || 0,
      message: record.message,
    };
    if (record.code) event.code = record.code;
    if (record.runId) event.runId = record.runId;
    if (record.startedAt) event.startedAt = record.startedAt;
    if (record.finishedAt) event.finishedAt = record.finishedAt;
    return event;
  }

  function finish(record, status, message, code) {
    record.running = false;
    record.status = status;
    record.message = message;
    if (code) record.code = code;
    record.finishedAt = isoNow();
    safeEmit('pipeline-status', buildEvent(record));
    const result = {
      ticket: record.id,
      stage: record.stage,
      runner: 'pipeline',
      status,
      message,
    };
    if (code) result.code = code;
    return result;
  }

  function storeFinished(id, stage, status, message, code) {
    const record = {
      id,
      root: null,
      running: false,
      stopRequested: false,
      runId: null,
      status,
      stage,
      steps: 0,
      attempts: {},
      startedAt: isoNow(),
      message,
      finishedAt: isoNow(),
    };
    if (code) record.code = code;
    pipelines.set(id, record);
    safeEmit('pipeline-status', buildEvent(record));
    const result = {
      ticket: id,
      stage,
      runner: 'pipeline',
      status,
      message,
    };
    if (code) result.code = code;
    return result;
  }

  async function safeRegenerate(root, id, ticket) {
    if (!regenerateReport || !root) return;
    try {
      await regenerateReport(root, id, ticket);
    } catch {
      // ignore
    }
  }

  async function tryStopRun(runId) {
    if (!runId || !runner || typeof runner.stopRun !== 'function') return;
    try {
      await runner.stopRun(runId);
    } catch {
      // ignore
    }
  }

  async function waitForStage(record, ctx) {
    const { stage, runnerName, runId, root, id, beforeSig } = ctx;
    const deadline = now() + options.stageWaitSec * 1000;

    if (runnerName === 'opencode' && runId) {
      while (true) {
        if (record.stopRequested) {
          await tryStopRun(runId);
          return { stopped: true };
        }
        let summary = null;
        let done = false;
        try {
          summary = runner.getRun(runId);
        } catch {
          done = true;
        }
        if (!done && !summary) done = true;
        if (done) {
          const fatal = fatalFromSummary(summary || {});
          if (fatal) return { stopped: false, fatal };
          return { stopped: false };
        }
        const status = summary.status || 'completed';
        if (status !== 'running') {
          const fatal = fatalFromSummary(summary);
          if (fatal) return { stopped: false, fatal };
          return { stopped: false };
        }
        if (now() >= deadline) {
          await tryStopRun(runId);
          return { timedOut: true };
        }
        const ok = await safeSleep(options.pollMs, record);
        if (!ok) {
          await tryStopRun(runId);
          return { stopped: true };
        }
      }
    }

    while (true) {
      if (record.stopRequested) return { stopped: true };
      const ticket = makeTicket(root, id);
      if (ticket && ticketSignature(ticket) !== beforeSig) {
        return { stopped: false };
      }
      if (now() >= deadline) {
        return { timedOut: true };
      }
      const ok = await safeSleep(options.pollMs, record);
      if (!ok) return { stopped: true };
    }
  }

  async function runLoop(record) {
    const { id, root } = record;
    while (true) {
      if (record.stopRequested) {
        return finish(record, 'stopped', 'Остановлено пользователем.');
      }

      const ticket = makeTicket(root, id);
      if (!ticket || !ticket.exists) {
        return finish(record, 'failed', 'Не удалось прочитать задачу.', 'ticket_error');
      }

      const next = resolveNextStage(ticket);
      if (!next.stage) {
        const message = next.code === 'brief_empty'
          ? 'Заполните бриф задачи.'
          : 'Не удалось определить следующий этап.';
        return finish(record, 'failed', message, next.code || 'brief_empty');
      }
      if (next.stage === 'mr') {
        await safeRegenerate(root, id, ticket);
        return finish(record, 'done', 'Пайплайн завершён.');
      }

      const stage = next.stage;
      const stageInfo = getStage(stage);
      if (!stageInfo) {
        return finish(record, 'failed', `Неизвестный этап: ${stage}.`, 'invalid_stage');
      }
      if (stageInfo.manual) {
        return finish(record, 'failed', `Этап ${stage} выполняется вручную.`, 'manual_stage');
      }

      const stageState = (ticket.stages || []).find((s) => s && s.id === stage);
      if (stageState && (stageState.status === 'blocked' || stageState.status === 'not_started')) {
        const blockedBy = Array.isArray(stageState.blockedBy) && stageState.blockedBy.length
          ? ` (ожидает: ${stageState.blockedBy.join(', ')})`
          : '';
        return finish(
          record,
          'failed',
          `Этап ${stage} ещё недоступен${blockedBy}.`,
          'gate_blocked'
        );
      }

      if (record.steps >= options.maxSteps) {
        return finish(record, 'failed', 'Превышен лимит шагов автопайплайна.', 'steps_exhausted');
      }
      if ((record.attempts[stage] || 0) >= options.maxAttempts) {
        return finish(
          record,
          'failed',
          `Этап ${stage} не завершён после ${options.maxAttempts} попыток.`,
          'attempts_exhausted'
        );
      }

      const cfg = getConfig() || {};
      const stageRunner = cfg.stageRunner && cfg.stageRunner[stage];
      const runnerName = stageRunner === 'zed' || stageRunner === 'opencode' ? stageRunner : null;
      if (!runnerName) {
        return finish(
          record,
          'failed',
          'Агент не выбран или указан недопустимый агент. Доступны Zed и OpenCode.',
          'invalid_runner'
        );
      }

      record.attempts[stage] = (record.attempts[stage] || 0) + 1;
      record.steps += 1;
      record.stage = stage;
      record.runId = null;
      const beforeSig = ticketSignature(ticket);

      let res = null;
      try {
        res = await runner.startRun({ id, stage, runner: runnerName, sessionScope: 'ticket' });
      } catch (err) {
        const code = err && err.code;
        if (code && FATAL_START_CODES.has(code)) {
          return finish(record, 'failed', (err && err.message) || 'Не удалось запустить этап.', code);
        }
        if (record.stopRequested) {
          return finish(record, 'stopped', 'Остановлено пользователем.');
        }
        record.message = `Ошибка запуска этапа ${stage}: ${(err && err.message) || 'неизвестная ошибка'}. Повторная попытка.`;
        safeEmit('pipeline-status', buildEvent(record));
        const ok = await safeSleep(options.backoffMs * record.attempts[stage], record);
        if (!ok) {
          return finish(record, 'stopped', 'Остановлено пользователем.');
        }
        continue;
      }

      const runId = typeof res?.runId === 'string' && res.runId ? res.runId : null;
      record.runId = runId;
      record.message = `Выполняется этап ${stage} (${runnerName}).`;
      safeEmit('pipeline-status', buildEvent(record));

      const waitRes = await waitForStage(record, {
        stage,
        runnerName,
        runId,
        root,
        id,
        beforeSig,
      });

      if (record.stopRequested || (waitRes && waitRes.stopped)) {
        return finish(record, 'stopped', 'Остановлено пользователем.');
      }
      if (waitRes && waitRes.fatal) {
        return finish(record, 'failed', waitRes.fatal.message, waitRes.fatal.code);
      }
      if (waitRes && waitRes.timedOut) {
        record.message = `Этап ${stage} не завершился за отведённое время.`;
        safeEmit('pipeline-status', buildEvent(record));
      }

      const after = makeTicket(root, id);
      if (!after || !after.exists) {
        return finish(record, 'failed', 'Не удалось прочитать задачу.', 'ticket_error');
      }
      await safeRegenerate(root, id, after);

      if (record.stopRequested) {
        return finish(record, 'stopped', 'Остановлено пользователем.');
      }

      const nextAfter = resolveNextStage(after);
      if (!nextAfter || nextAfter.stage !== stage) {
        const upcoming = nextAfter && nextAfter.stage ? nextAfter.stage : 'mr';
        record.message = `Этап ${stage} завершён. Следующий этап: ${upcoming}.`;
        safeEmit('pipeline-status', buildEvent(record));
        continue;
      }

      if (record.steps >= options.maxSteps) {
        return finish(record, 'failed', 'Превышен лимит шагов автопайплайна.', 'steps_exhausted');
      }
      if ((record.attempts[stage] || 0) >= options.maxAttempts) {
        return finish(
          record,
          'failed',
          `Этап ${stage} не завершён после ${options.maxAttempts} попыток.`,
          'attempts_exhausted'
        );
      }

      const attempt = record.attempts[stage] || 0;
      record.message = `Этап ${stage} не завершён. Повторная попытка (${attempt + 1}/${options.maxAttempts}).`;
      safeEmit('pipeline-status', buildEvent(record));
      const ok = await safeSleep(options.backoffMs * attempt, record);
      if (!ok) {
        return finish(record, 'stopped', 'Остановлено пользователем.');
      }
    }
  }

  async function start(rawArgs) {
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    const id = args.id !== undefined && args.id !== null ? args.id : args.ticket;
    validateTicketId(id);

    const existing = pipelines.get(id);
    if (existing && existing.running) {
      throw new AppError('pipeline_active', 'Автопайплайн для задачи уже выполняется.');
    }

    let root = null;
    try {
      root = resolveRoot(id);
    } catch {
      root = null;
    }
    if (!root) {
      throw new AppError('ticket_not_found', `Задача ${id} не найдена в рабочей папке.`);
    }

    const ticket = makeTicket(root, id);
    if (!ticket || !ticket.exists) {
      throw new AppError('ticket_not_found', `Задача ${id} не найдена в рабочей папке.`);
    }

    const next = resolveNextStage(ticket);
    if (!next.stage) {
      const message = next.code === 'brief_empty'
        ? 'Заполните бриф задачи.'
        : 'Не удалось определить следующий этап.';
      return storeFinished(id, ticket.currentStage || 'brief', 'failed', message, next.code || 'brief_empty');
    }
    if (next.stage === 'mr') {
      await safeRegenerate(root, id, ticket);
      return storeFinished(id, 'mr', 'done', 'Задача уже готова.');
    }

    const stageInfo = getStage(next.stage);
    if (!stageInfo) {
      return storeFinished(id, next.stage, 'failed', `Неизвестный этап: ${next.stage}.`, 'invalid_stage');
    }
    if (stageInfo.manual) {
      return storeFinished(id, next.stage, 'failed', `Этап ${next.stage} выполняется вручную.`, 'manual_stage');
    }

    const record = {
      id,
      root,
      running: true,
      stopRequested: false,
      runId: null,
      status: 'running',
      stage: next.stage,
      steps: 0,
      attempts: {},
      startedAt: isoNow(),
      message: 'Автопайплайн запущен',
      promise: null,
    };
    pipelines.set(id, record);
    safeEmit('pipeline-status', buildEvent(record));

    record.promise = runLoop(record).catch((err) => {
      const message = (err && err.message) || 'Внутренняя ошибка автопайплайна.';
      return finish(record, 'failed', message, 'internal_error');
    });

    return {
      ticket: id,
      stage: next.stage,
      runner: 'pipeline',
      status: 'started',
      message: 'Автопайплайн запущен',
    };
  }

  async function stop(id) {
    const record = pipelines.get(id);
    if (!record || !record.running) return { ok: true, stopped: false };
    record.stopRequested = true;
    if (record.runId) {
      await tryStopRun(record.runId);
    }
    return { ok: true, stopped: true };
  }

  async function stopByRun(runId) {
    if (!runId) return { ok: true, stopped: false };
    for (const record of pipelines.values()) {
      if (record.running && record.runId === runId) {
        return stop(record.id);
      }
    }
    return { ok: true, stopped: false };
  }

  async function stopAll() {
    const ids = [];
    for (const record of pipelines.values()) {
      if (record.running) ids.push(record.id);
    }
    await Promise.all(ids.map((id) => stop(id)));
    await Promise.all(ids.map((id) => {
      const record = pipelines.get(id);
      if (record && record.promise) {
        return record.promise.catch(() => null);
      }
      return Promise.resolve(null);
    }));
    return { ok: true, stopped: ids.length };
  }

  function status(id) {
    const record = pipelines.get(id);
    if (!record) return null;
    const out = {
      id: record.id,
      running: Boolean(record.running),
      status: record.status,
      stage: record.stage,
      attempt: record.attempts[record.stage] || 0,
      steps: record.steps,
      runId: record.runId || null,
      message: record.message,
    };
    if (record.startedAt) out.startedAt = record.startedAt;
    if (record.finishedAt) out.finishedAt = record.finishedAt;
    if (record.code) out.code = record.code;
    return out;
  }

  function isRunning(id) {
    const record = pipelines.get(id);
    return Boolean(record && record.running);
  }

  function currentRunId(id) {
    const record = pipelines.get(id);
    if (!record || !record.running) return null;
    return record.runId || null;
  }

  function wait(id) {
    const record = pipelines.get(id);
    if (!record || !record.promise) return Promise.resolve(null);
    return record.promise.catch(() => null);
  }

  return {
    start,
    stop,
    stopByRun,
    stopAll,
    status,
    isRunning,
    currentRunId,
    wait,
  };
}

module.exports = { createPipeline, resolveNextStage };
