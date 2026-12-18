'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  STAGES,
  STAGE_IDS,
  getStage,
  verdictKindForStage,
  computeStages,
} = require('../main/status');

test('8 stages in fixed order with roles and artifacts', () => {
  assert.deepEqual(STAGE_IDS, [
    'brief', 'plan', 'plan-review', 'code',
    'code-review', 'map', 'final', 'mr',
  ]);
  assert.equal(STAGES.length, 8);
  const roles = Object.fromEntries(STAGES.map((s) => [s.id, s.role]));
  assert.deepEqual(roles, {
    brief: 'human',
    plan: 'implementer',
    'plan-review': 'plan-reviewer',
    code: 'implementer',
    'code-review': 'sdd-reviewer',
    map: 'map-keeper',
    final: 'final-reviewer',
    mr: 'human',
  });
  assert.equal(getStage('plan').title, 'План');
  assert.equal(getStage('brief').manual, true);
  assert.equal(getStage('mr').manual, true);
  assert.equal(getStage('code').manual, false);
  assert.deepEqual(getStage('code').outputs, ['requests.http', 'implementer-report.md']);
  assert.equal(getStage('nope'), null);
});

test('verdictKindForStage', () => {
  assert.equal(verdictKindForStage('plan-review'), 'plan');
  assert.equal(verdictKindForStage('code-review'), 'code');
  assert.equal(verdictKindForStage('final'), 'final');
  assert.equal(verdictKindForStage('plan'), null);
  assert.equal(verdictKindForStage('brief'), null);
});

test('empty facts: only brief is current, rest not_started', () => {
  const { stages, currentStage } = computeStages({});
  assert.equal(stages.length, 8);
  assert.equal(currentStage, 'brief');
  for (const s of stages) assert.equal(s.status, 'not_started');
});

test('brief filled: plan ready or running', () => {
  const ready = computeStages({ briefFilled: true });
  assert.equal(ready.currentStage, 'plan');
  assert.equal(ready.stages[0].status, 'done');
  assert.equal(ready.stages[1].status, 'ready');

  const running = computeStages({ briefFilled: true, activeStage: 'plan' });
  assert.equal(running.stages[1].status, 'running');
});

test('plan present: plan-review ready', () => {
  const r = computeStages({ briefFilled: true, planPresent: true });
  assert.equal(r.stages[1].status, 'done');
  assert.equal(r.stages[2].status, 'ready');
  assert.equal(r.currentStage, 'plan-review');
});

test('plan review verdict gates code and returns', () => {
  const blocked = computeStages({
    briefFilled: true,
    planPresent: true,
    planReviewPresent: true,
  });
  assert.equal(blocked.stages[2].status, 'done');
  assert.equal(blocked.stages[3].status, 'blocked');
  assert.deepEqual(blocked.stages[3].blockedBy, ['нужен вердикт ПЛАН ОК']);
  assert.equal(blocked.currentStage, 'code');

  const returned = computeStages({
    briefFilled: true,
    planPresent: true,
    planReviewPresent: true,
    planVerdict: 'ПЕРЕДЕЛАТЬ',
  });
  assert.equal(returned.stages[2].status, 'returned');
  assert.equal(returned.stages[2].verdict, 'ПЕРЕДЕЛАТЬ');
  assert.equal(returned.currentStage, 'plan');

  const ok = computeStages({
    briefFilled: true,
    planPresent: true,
    planReviewPresent: true,
    planVerdict: 'ПЛАН ОК',
  });
  assert.equal(ok.stages[2].status, 'done');
  assert.equal(ok.stages[3].status, 'ready');
  assert.equal(ok.currentStage, 'code');
});

test('code stage done when implementer report present, artifacts listed', () => {
  const r = computeStages({
    briefFilled: true,
    planPresent: true,
    planReviewPresent: true,
    planVerdict: 'ПЛАН ОК',
    requestsPresent: true,
    implementerReportPresent: true,
    activeStage: 'code-review',
  });
  assert.equal(r.stages[3].status, 'done');
  assert.deepEqual(r.stages[3].artifacts, ['requests.http', 'implementer-report.md']);
  assert.equal(r.stages[4].status, 'running');
  assert.equal(r.currentStage, 'code-review');
});

test('code review verdict gates map and returns to code', () => {
  const blocked = computeStages({
    briefFilled: true,
    planPresent: true,
    planReviewPresent: true,
    planVerdict: 'ПЛАН ОК',
    implementerReportPresent: true,
    reviewReportPresent: true,
  });
  assert.equal(blocked.stages[4].status, 'done');
  assert.equal(blocked.stages[5].status, 'blocked');
  assert.deepEqual(blocked.stages[5].blockedBy, ['нужен вердикт ГОТОВО']);

  const returned = computeStages({
    briefFilled: true,
    planPresent: true,
    planReviewPresent: true,
    planVerdict: 'ПЛАН ОК',
    implementerReportPresent: true,
    reviewReportPresent: true,
    codeVerdict: 'НА ДОРАБОТКУ',
  });
  assert.equal(returned.stages[4].status, 'returned');
  assert.equal(returned.currentStage, 'code');

  const ok = computeStages({
    briefFilled: true,
    planPresent: true,
    planReviewPresent: true,
    planVerdict: 'ПЛАН ОК',
    implementerReportPresent: true,
    reviewReportPresent: true,
    codeVerdict: 'ГОТОВО',
  });
  assert.equal(ok.stages[5].status, 'ready');
  assert.equal(ok.currentStage, 'map');
});

test('map, final, mr progression and final return', () => {
  const base = {
    briefFilled: true,
    planPresent: true,
    planReviewPresent: true,
    planVerdict: 'ПЛАН ОК',
    implementerReportPresent: true,
    reviewReportPresent: true,
    codeVerdict: 'ГОТОВО',
    mapDiffPresent: true,
  };
  const finalReady = computeStages(base);
  assert.equal(finalReady.stages[5].status, 'done');
  assert.equal(finalReady.stages[6].status, 'ready');
  assert.equal(finalReady.stages[7].status, 'not_started');
  assert.equal(finalReady.currentStage, 'final');

  const finalReturned = computeStages({ ...base, finalVerdict: 'НЕЛЬЗЯ В MR' });
  assert.equal(finalReturned.stages[6].status, 'returned');
  assert.equal(finalReturned.stages[7].status, 'blocked');
  assert.deepEqual(finalReturned.stages[7].blockedBy, ['нужен вердикт МОЖНО В MR']);
  assert.equal(finalReturned.currentStage, 'code');

  const finalOk = computeStages({
    ...base,
    finalReviewPresent: true,
    finalVerdict: 'МОЖНО В MR',
  });
  assert.equal(finalOk.stages[6].status, 'done');
  assert.equal(finalOk.stages[7].status, 'ready');
  assert.deepEqual(finalOk.stages[6].artifacts, ['final-review.md']);
  assert.equal(finalOk.currentStage, 'mr');
});

test('all stages done => currentStage mr', () => {
  const r = computeStages({
    briefFilled: true,
    planPresent: true,
    planReviewPresent: true,
    planVerdict: 'ПЛАН ОК',
    implementerReportPresent: true,
    reviewReportPresent: true,
    codeVerdict: 'ГОТОВО',
    mapDiffPresent: true,
    finalReviewPresent: true,
    finalVerdict: 'МОЖНО В MR',
  });
  assert.equal(r.stages.slice(0, 7).every((s) => s.status === 'done'), true);
  assert.equal(r.stages[7].status, 'ready');
  assert.equal(r.currentStage, 'mr');
});
