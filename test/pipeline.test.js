'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createPipeline, resolveNextStage } = require('../main/pipeline');

const ALL_STAGES = ['brief', 'plan', 'plan-review', 'code', 'code-review', 'map', 'final', 'mr'];

function art(filled, mtime, verdict) {
  return {
    present: Boolean(filled),
    filled: Boolean(filled),
    mtime: mtime || null,
    verdict: verdict || null,
  };
}

function makeTicket(overrides = {}) {
  const stages = ALL_STAGES.map((id) => ({ id, status: 'ready', verdict: null }));
  return {
    exists: true,
    id: 'T-1',
    currentStage: 'plan',
    lastModified: '2026-01-01T00:00:00.000Z',
    artifacts: {
      brief: art(true, '2026-01-01T00:00:00.000Z'),
      plan: art(false),
      planReview: art(false),
      requests: art(false),
      implementerReport: art(false),
      reviewReport: art(false),
      mapDiff: art(false),
      finalReview: art(false),
      jiraLog: art(false),
    },
    stages,
    ...overrides,
  };
}

function setStageVerdict(ticket, id, verdict) {
  const stage = ticket.stages.find((s) => s.id === id);
  if (stage) stage.verdict = verdict;
}

function makeHarness({
  ticket = makeTicket(),
  runner = {},
  options = {},
  config,
  getStage,
  regenerateReport,
  validateTicketId,
  resolveRoot,
} = {}) {
  let clock = Date.parse('2026-02-01T00:00:00.000Z');
  const tick = () => {
    clock += 60 * 1000;
    return new Date(clock).toISOString();
  };
  const events = [];
  const regen = [];
  const state = { ticket };

  const baseRunner = {
    activeStageForTicket: () => null,
    startRun: async () => ({ runId: 'r1' }),
    getRun: () => ({ status: 'completed' }),
    stopRun: async () => ({ ok: true }),
  };

  const pipeline = createPipeline({
    runner: { ...baseRunner, ...runner },
    getConfig: typeof config === 'function' ? config : () => (config || { stageRunner: {} }),
    resolveRoot: resolveRoot || (() => '/root'),
    buildTicket: () => state.ticket,
    validateTicketId: validateTicketId || (() => {}),
    getStage: getStage || ((stage) => ({ id: stage, title: stage, manual: false })),
    emit: (type, payload) => events.push({ type, payload }),
    regenerateReport: regenerateReport || (async (root, id, t) => { regen.push({ root, id, t }); }),
    now: () => clock,
    sleep: async (ms) => { clock += Number(ms) || 1; },
    options: { backoffMs: 10, pollMs: 10, stageWaitSec: 60, ...options },
  });

  return { pipeline, state, events, regen, tick, clockRef: () => clock };
}

const opencodeConfig = {
  stageRunner: {
    plan: 'opencode',
    'plan-review': 'opencode',
    code: 'opencode',
    'code-review': 'opencode',
    map: 'opencode',
    final: 'opencode',
  },
};

test('resolveNextStage handles brief_empty and linear progression', () => {
  assert.deepEqual(resolveNextStage({ artifacts: {} }), { stage: null, code: 'brief_empty' });
  assert.deepEqual(
    resolveNextStage({ artifacts: { brief: art(false) } }),
    { stage: null, code: 'brief_empty' }
  );

  const ticket = makeTicket();
  assert.equal(resolveNextStage(ticket).stage, 'plan');

  ticket.artifacts.plan = art(true, '2026-01-01T00:01:00.000Z');
  assert.equal(resolveNextStage(ticket).stage, 'plan-review');

  ticket.artifacts.planReview = art(true, '2026-01-01T00:02:00.000Z', 'ПЛАН ОК');
  assert.equal(resolveNextStage(ticket).stage, 'code');

  ticket.artifacts.implementerReport = art(true, '2026-01-01T00:03:00.000Z');
  assert.equal(resolveNextStage(ticket).stage, 'code-review');

  ticket.artifacts.reviewReport = art(true, '2026-01-01T00:04:00.000Z', 'ГОТОВО');
  assert.equal(resolveNextStage(ticket).stage, 'map');

  ticket.artifacts.mapDiff = art(true, '2026-01-01T00:05:00.000Z');
  assert.equal(resolveNextStage(ticket).stage, 'final');

  ticket.artifacts.finalReview = art(true, '2026-01-01T00:06:00.000Z');
  setStageVerdict(ticket, 'final', 'МОЖНО В MR');
  assert.equal(resolveNextStage(ticket).stage, 'mr');
});

test('resolveNextStage handles return verdicts and stale artifacts', () => {
  const ticket = makeTicket();
  ticket.artifacts.plan = art(true, '2026-01-01T00:05:00.000Z');
  ticket.artifacts.planReview = art(true, '2026-01-01T00:04:00.000Z', 'ПЕРЕДЕЛАТЬ');
  // plan is newer than plan-review => review the updated plan
  assert.equal(resolveNextStage(ticket).stage, 'plan-review');
  ticket.artifacts.plan = art(true, '2026-01-01T00:03:00.000Z');
  // plan-review newer => redo plan
  assert.equal(resolveNextStage(ticket).stage, 'plan');

  // code review return: review newer => code
  const codeTicket = makeTicket();
  codeTicket.artifacts.plan = art(true, '2026-01-01T00:01:00.000Z');
  codeTicket.artifacts.planReview = art(true, '2026-01-01T00:02:00.000Z', 'ПЛАН ОК');
  codeTicket.artifacts.implementerReport = art(true, '2026-01-01T00:03:00.000Z');
  codeTicket.artifacts.reviewReport = art(true, '2026-01-01T00:04:00.000Z', 'НА ДОРАБОТКУ');
  assert.equal(resolveNextStage(codeTicket).stage, 'code');
  // implementer report newer than review => review again
  codeTicket.artifacts.implementerReport = art(true, '2026-01-01T00:05:00.000Z');
  assert.equal(resolveNextStage(codeTicket).stage, 'code-review');

  // code review ready but implementer newer => re-review
  codeTicket.artifacts.reviewReport = art(true, '2026-01-01T00:06:00.000Z', 'ГОТОВО');
  codeTicket.artifacts.mapDiff = art(true, '2026-01-01T00:07:00.000Z');
  codeTicket.artifacts.finalReview = art(true, '2026-01-01T00:08:00.000Z');
  setStageVerdict(codeTicket, 'final', 'НЕЛЬЗЯ В MR');
  assert.equal(resolveNextStage(codeTicket).stage, 'code');

  setStageVerdict(codeTicket, 'final', 'МОЖНО В MR');
  codeTicket.artifacts.mapDiff = art(true, '2026-01-01T00:09:00.000Z');
  // map newer than final review => redo final
  assert.equal(resolveNextStage(codeTicket).stage, 'final');
});

test('pipeline passes all stages to mr, one ticket-scoped session per stage', async () => {
  const ticket = makeTicket();
  const calls = [];
  let n = 0;
  const { pipeline, regen } = makeHarness({
    ticket,
    config: opencodeConfig,
    runner: {
      startRun: async (args) => {
        calls.push(args);
        const t = new Date(Date.parse('2026-02-01T00:00:00.000Z') + (++n) * 60000).toISOString();
        if (args.stage === 'plan') {
          ticket.artifacts.plan = art(true, t);
        } else if (args.stage === 'plan-review') {
          ticket.artifacts.planReview = art(true, t, 'ПЛАН ОК');
        } else if (args.stage === 'code') {
          ticket.artifacts.implementerReport = art(true, t);
        } else if (args.stage === 'code-review') {
          ticket.artifacts.reviewReport = art(true, t, 'ГОТОВО');
        } else if (args.stage === 'map') {
          ticket.artifacts.mapDiff = art(true, t);
        } else if (args.stage === 'final') {
          ticket.artifacts.finalReview = art(true, t);
          setStageVerdict(ticket, 'final', 'МОЖНО В MR');
        }
        return { runId: `r-${n}` };
      },
    },
  });
  const started = await pipeline.start({ id: 'T-1' });
  assert.equal(started.status, 'started');
  assert.equal(started.runner, 'pipeline');
  const result = await pipeline.wait('T-1');
  assert.equal(result.status, 'done');
  assert.equal(result.ticket, 'T-1');
  assert.deepEqual(calls.map((c) => c.stage), [
    'plan', 'plan-review', 'code', 'code-review', 'map', 'final',
  ]);
  for (const call of calls) {
    assert.equal(call.sessionScope, 'ticket');
    assert.equal(call.runner, 'opencode');
  }
  assert.ok(regen.length >= 6);
  assert.equal(pipeline.status('T-1').status, 'done');
  assert.equal(pipeline.isRunning('T-1'), false);
});

test('pipeline retries a failed stage until it completes', async () => {
  const ticket = makeTicket();
  let planAttempts = 0;
  const fillStage = {
    plan: () => { ticket.artifacts.plan = art(true, '2026-02-01T01:00:00.000Z'); },
    'plan-review': () => { ticket.artifacts.planReview = art(true, '2026-02-01T01:02:00.000Z', 'ПЛАН ОК'); },
    code: () => { ticket.artifacts.implementerReport = art(true, '2026-02-01T01:03:00.000Z'); },
    'code-review': () => { ticket.artifacts.reviewReport = art(true, '2026-02-01T01:04:00.000Z', 'ГОТОВО'); },
    map: () => { ticket.artifacts.mapDiff = art(true, '2026-02-01T01:05:00.000Z'); },
    final: () => {
      ticket.artifacts.finalReview = art(true, '2026-02-01T01:06:00.000Z');
      setStageVerdict(ticket, 'final', 'МОЖНО В MR');
    },
  };
  const { pipeline } = makeHarness({
    ticket,
    config: opencodeConfig,
    options: { maxAttempts: 3 },
    runner: {
      startRun: async (args) => {
        if (args.stage === 'plan') {
          planAttempts += 1;
          if (planAttempts === 1) throw new Error('temporary failure');
        }
        if (fillStage[args.stage]) fillStage[args.stage]();
        return { runId: `r-${args.stage}` };
      },
      getRun: () => ({ status: 'completed' }),
    },
  });
  await pipeline.start({ id: 'T-1' });
  const result = await pipeline.wait('T-1');
  assert.equal(result.status, 'done');
  assert.equal(planAttempts, 2);
  assert.equal(pipeline.status('T-1').status, 'done');
});

test('pipeline retries when stage does not advance and stops at attempts_exhausted', async () => {
  const ticket = makeTicket();
  const { pipeline } = makeHarness({
    ticket,
    config: opencodeConfig,
    options: { maxAttempts: 2 },
    runner: {
      startRun: async () => ({ runId: 'r1' }),
      getRun: () => ({ status: 'completed' }),
    },
  });
  await pipeline.start({ id: 'T-1' });
  const result = await pipeline.wait('T-1');
  assert.equal(result.status, 'failed');
  assert.equal(result.code, 'attempts_exhausted');
  assert.equal(pipeline.status('T-1').attempt, 2);
  assert.equal(pipeline.status('T-1').steps, 2);
});

test('pipeline stops at steps_exhausted when maxSteps is reached', async () => {
  const ticket = makeTicket();
  const { pipeline } = makeHarness({
    ticket,
    config: opencodeConfig,
    options: { maxSteps: 1, maxAttempts: 5 },
    runner: {
      startRun: async () => {
        ticket.artifacts.plan = art(true, '2026-02-01T01:00:00.000Z');
        return { runId: 'r1' };
      },
      getRun: () => ({ status: 'completed' }),
    },
  });
  await pipeline.start({ id: 'T-1' });
  const result = await pipeline.wait('T-1');
  assert.equal(result.status, 'failed');
  assert.equal(result.code, 'steps_exhausted');
});

test('pipeline reports brief_empty without starting a runner', async () => {
  const ticket = makeTicket();
  ticket.artifacts.brief = art(false);
  let called = false;
  const { pipeline } = makeHarness({
    ticket,
    config: opencodeConfig,
    runner: {
      startRun: async () => {
        called = true;
        return { runId: 'r1' };
      },
    },
  });
  const result = await pipeline.start({ id: 'T-1' });
  assert.equal(result.status, 'failed');
  assert.equal(result.code, 'brief_empty');
  assert.equal(called, false);
  assert.equal(pipeline.status('T-1').status, 'failed');
});

test('pipeline reports done immediately when already at mr', async () => {
  const ticket = makeTicket();
  ticket.artifacts.plan = art(true, '2026-01-01T00:01:00.000Z');
  ticket.artifacts.planReview = art(true, '2026-01-01T00:02:00.000Z', 'ПЛАН ОК');
  ticket.artifacts.implementerReport = art(true, '2026-01-01T00:03:00.000Z');
  ticket.artifacts.reviewReport = art(true, '2026-01-01T00:04:00.000Z', 'ГОТОВО');
  ticket.artifacts.mapDiff = art(true, '2026-01-01T00:05:00.000Z');
  ticket.artifacts.finalReview = art(true, '2026-01-01T00:06:00.000Z');
  setStageVerdict(ticket, 'final', 'МОЖНО В MR');
  const { pipeline, regen } = makeHarness({ ticket, config: opencodeConfig });
  const result = await pipeline.start({ id: 'T-1' });
  assert.equal(result.status, 'done');
  assert.equal(result.stage, 'mr');
  assert.equal(regen.length, 1);
});

test('pipeline rejects invalid stage, manual stage and blocked gate', async () => {
  const t1 = makeTicket();
  const h1 = makeHarness({ ticket: t1, config: opencodeConfig, getStage: () => null });
  assert.equal((await h1.pipeline.start({ id: 'T-1' })).code, 'invalid_stage');

  const t2 = makeTicket();
  const h2 = makeHarness({
    ticket: t2,
    config: opencodeConfig,
    getStage: (stage) => ({ id: stage, manual: true }),
  });
  assert.equal((await h2.pipeline.start({ id: 'T-1' })).code, 'manual_stage');

  const t3 = makeTicket();
  t3.stages.find((s) => s.id === 'plan').status = 'blocked';
  t3.stages.find((s) => s.id === 'plan').blockedBy = ['brief'];
  const h3 = makeHarness({ ticket: t3, config: opencodeConfig });
  await h3.pipeline.start({ id: 'T-1' });
  const res3 = await h3.pipeline.wait('T-1');
  assert.equal(res3.status, 'failed');
  assert.equal(res3.code, 'gate_blocked');
});

test('pipeline fails with invalid_runner when no agent is configured', async () => {
  const ticket = makeTicket();
  const { pipeline } = makeHarness({ ticket, config: { stageRunner: {} } });
  await pipeline.start({ id: 'T-1' });
  const result = await pipeline.wait('T-1');
  assert.equal(result.status, 'failed');
  assert.equal(result.code, 'invalid_runner');
});

test('pipeline propagates opencode_not_found from run summary', async () => {
  const ticket = makeTicket();
  const { pipeline } = makeHarness({
    ticket,
    config: opencodeConfig,
    runner: {
      startRun: async () => ({ runId: 'r1' }),
      getRun: () => ({ status: 'failed', error: 'OpenCode не найден, укажите путь в настройках.' }),
    },
  });
  await pipeline.start({ id: 'T-1' });
  const result = await pipeline.wait('T-1');
  assert.equal(result.status, 'failed');
  assert.equal(result.code, 'opencode_not_found');
});

test('pipeline waits for Zed by ticket signature change', async () => {
  const ticket = makeTicket();
  const calls = [];
  const { pipeline } = makeHarness({
    ticket,
    config: { stageRunner: { plan: 'zed' } },
    runner: {
      startRun: async (args) => {
        calls.push(args);
        // Zed work is reflected on disk only; ticket signature changes.
        ticket.artifacts.plan = art(true, '2026-02-01T01:00:00.000Z');
        return { runId: 'z1' };
      },
    },
  });
  await pipeline.start({ id: 'T-1' });
  const result = await pipeline.wait('T-1');
  // plan advances to plan-review, but plan-review has no runner configured.
  assert.equal(result.status, 'failed');
  assert.equal(result.code, 'invalid_runner');
  assert.equal(calls[0].runner, 'zed');
  assert.equal(calls[0].stage, 'plan');
});

test('pipeline times out a stage and stops its run', async () => {
  const ticket = makeTicket();
  const stopped = [];
  const { pipeline } = makeHarness({
    ticket,
    config: opencodeConfig,
    options: { stageWaitSec: 0.004, pollMs: 1, maxAttempts: 1 },
    runner: {
      startRun: async () => ({ runId: 'r-timeout' }),
      getRun: () => ({ status: 'running' }),
      stopRun: async (runId) => {
        stopped.push(runId);
        return { ok: true };
      },
    },
  });
  await pipeline.start({ id: 'T-1' });
  const result = await pipeline.wait('T-1');
  assert.equal(result.status, 'failed');
  assert.ok(stopped.includes('r-timeout'));
});

test('pipeline stops by ticket id and by run id', async () => {
  const ticket = makeTicket();
  const stopped = [];
  const runner = {
    startRun: async () => ({ runId: 'r-stop' }),
    getRun: () => ({ status: 'running' }),
    stopRun: async (runId) => {
      stopped.push(runId);
      return { ok: true };
    },
  };
  const { pipeline } = makeHarness({ ticket, config: opencodeConfig, runner });
  await pipeline.start({ id: 'T-1' });
  assert.equal(pipeline.isRunning('T-1'), true);
  assert.equal(pipeline.currentRunId('T-1'), 'r-stop');
  // stopByRun with current run id should find the pipeline
  const byRun = await pipeline.stopByRun('r-stop');
  assert.equal(byRun.stopped, true);
  const result = await pipeline.wait('T-1');
  assert.equal(result.status, 'stopped');
  assert.ok(stopped.includes('r-stop'));

  const t2 = makeTicket();
  const h2 = makeHarness({
    ticket: t2,
    config: opencodeConfig,
    runner: {
      startRun: async () => ({ runId: 'r-stop2' }),
      getRun: () => ({ status: 'running' }),
      stopRun: async () => ({ ok: true }),
    },
  });
  await h2.pipeline.start({ id: 'T-1' });
  const direct = await h2.pipeline.stop('T-1');
  assert.equal(direct.stopped, true);
  assert.equal((await h2.pipeline.wait('T-1')).status, 'stopped');
});

test('pipeline stopAll stops every active pipeline', async () => {
  const ticket = makeTicket();
  const { pipeline } = makeHarness({
    ticket,
    config: opencodeConfig,
    runner: {
      startRun: async () => ({ runId: 'r-all' }),
      getRun: () => ({ status: 'running' }),
      stopRun: async () => ({ ok: true }),
    },
  });
  await pipeline.start({ id: 'T-1' });
  const res = await pipeline.stopAll();
  assert.equal(res.stopped, 1);
  assert.equal((await pipeline.wait('T-1')).status, 'stopped');
});

test('pipeline rejects a second start for an active ticket', async () => {
  const ticket = makeTicket();
  const { pipeline } = makeHarness({
    ticket,
    config: opencodeConfig,
    runner: {
      startRun: async () => ({ runId: 'r1' }),
      getRun: () => ({ status: 'running' }),
      stopRun: async () => ({ ok: true }),
    },
  });
  await pipeline.start({ id: 'T-1' });
  await assert.rejects(
    () => pipeline.start({ id: 'T-1' }),
    (err) => err && err.code === 'pipeline_active'
  );
  await pipeline.stopAll();
});

test('pipeline validates ticket id and missing root', async () => {
  const h1 = makeHarness({
    validateTicketId: (id) => {
      if (typeof id !== 'string' || !id.trim()) {
        const err = new Error('Некорректный идентификатор задачи.');
        err.code = 'invalid_args';
        throw err;
      }
    },
  });
  await assert.rejects(
    () => h1.pipeline.start({ id: '' }),
    (err) => err && err.code === 'invalid_args'
  );
  const h2 = makeHarness({ resolveRoot: () => null });
  await assert.rejects(
    () => h2.pipeline.start({ id: 'T-1' }),
    (err) => err && err.code === 'ticket_not_found'
  );
});
