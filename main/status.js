'use strict';

const { detectReturn } = require('./verdict');

const STAGES = [
  {
    id: 'brief',
    title: 'Бриф',
    role: 'human',
    inputs: [],
    outputs: ['brief.md'],
    manual: true,
  },
  {
    id: 'plan',
    title: 'План',
    role: 'implementer',
    inputs: ['brief.md'],
    outputs: ['plan.md'],
    manual: false,
  },
  {
    id: 'plan-review',
    title: 'Ревью плана',
    role: 'plan-reviewer',
    inputs: ['brief.md', 'plan.md'],
    outputs: ['plan-review.md'],
    manual: false,
  },
  {
    id: 'code',
    title: 'Код',
    role: 'implementer',
    inputs: ['brief.md', 'plan.md', 'plan-review.md'],
    outputs: ['requests.http', 'implementer-report.md'],
    manual: false,
  },
  {
    id: 'code-review',
    title: 'Ревью кода',
    role: 'sdd-reviewer',
    inputs: ['brief.md', 'plan.md', 'plan-review.md', 'implementer-report.md', 'requests.http'],
    outputs: ['review-report.md'],
    manual: false,
  },
  {
    id: 'map',
    title: 'Карта',
    role: 'map-keeper',
    inputs: ['review-report.md'],
    outputs: ['map-diff.md'],
    manual: false,
  },
  {
    id: 'final',
    title: 'Финал',
    role: 'final-reviewer',
    inputs: [
      'brief.md',
      'plan.md',
      'plan-review.md',
      'implementer-report.md',
      'review-report.md',
      'map-diff.md',
      'requests.http',
      'jira-log.md',
    ],
    outputs: ['final-review.md'],
    manual: false,
  },
  {
    id: 'mr',
    title: 'MR',
    role: 'human',
    inputs: [],
    outputs: [],
    manual: true,
  },
];

const STAGE_IDS = STAGES.map((s) => s.id);
const STAGE_BY_ID = new Map(STAGES.map((s) => [s.id, s]));

function getStage(id) {
  return STAGE_BY_ID.get(id) || null;
}

function verdictKindForStage(id) {
  if (id === 'plan-review') return 'plan';
  if (id === 'code-review') return 'code';
  if (id === 'final') return 'final';
  return null;
}

function makeStage(id, status, blockedBy, verdict, artifacts) {
  const def = STAGE_BY_ID.get(id);
  return {
    id: def.id,
    title: def.title,
    role: def.role,
    status,
    blockedBy: blockedBy || [],
    verdict: verdict === undefined ? null : verdict,
    artifacts: artifacts || [],
  };
}

function computeStages(facts = {}) {
  const {
    briefFilled = false,
    planPresent = false,
    planReviewPresent = false,
    planVerdict = null,
    requestsPresent = false,
    implementerReportPresent = false,
    reviewReportPresent = false,
    codeVerdict = null,
    mapDiffPresent = false,
    finalReviewPresent = false,
    finalVerdict = null,
    activeStage = null,
  } = facts;

  const running = (id) => (activeStage === id ? 'running' : 'ready');
  const artifacts = {};
  artifacts.brief = briefFilled ? ['brief.md'] : [];
  artifacts.plan = planPresent ? ['plan.md'] : [];
  artifacts['plan-review'] = planReviewPresent ? ['plan-review.md'] : [];
  artifacts.code = [];
  if (requestsPresent) artifacts.code.push('requests.http');
  if (implementerReportPresent) artifacts.code.push('implementer-report.md');
  artifacts['code-review'] = reviewReportPresent ? ['review-report.md'] : [];
  artifacts.map = mapDiffPresent ? ['map-diff.md'] : [];
  artifacts.final = finalReviewPresent ? ['final-review.md'] : [];
  artifacts.mr = [];

  const stages = [];

  // brief
  stages.push(makeStage(
    'brief',
    briefFilled ? 'done' : 'not_started',
    [],
    null,
    briefFilled ? ['brief.md'] : (facts.briefPresent ? ['brief.md'] : artifacts.brief),
  ));

  // plan
  let planStatus;
  if (!briefFilled) planStatus = 'not_started';
  else if (planPresent) planStatus = 'done';
  else planStatus = running('plan');
  stages.push(makeStage('plan', planStatus, [], null, artifacts.plan));

  // plan-review
  let planReviewStatus;
  let planReviewBlocked = [];
  if (!planPresent) planReviewStatus = 'not_started';
  else if (planReviewPresent) planReviewStatus = planVerdict === 'ПЕРЕДЕЛАТЬ' ? 'returned' : 'done';
  else planReviewStatus = running('plan-review');
  stages.push(makeStage('plan-review', planReviewStatus, planReviewBlocked, planVerdict, artifacts['plan-review']));

  // code
  let codeStatus;
  let codeBlocked = [];
  if (!briefFilled || !planPresent) codeStatus = 'not_started';
  else if (planVerdict !== 'ПЛАН ОК') {
    codeStatus = 'blocked';
    codeBlocked = ['нужен вердикт ПЛАН ОК'];
  } else if (implementerReportPresent) codeStatus = 'done';
  else codeStatus = running('code');
  stages.push(makeStage('code', codeStatus, codeBlocked, null, artifacts.code));

  // code-review
  let codeReviewStatus;
  if (!implementerReportPresent) codeReviewStatus = 'not_started';
  else if (reviewReportPresent) codeReviewStatus = codeVerdict === 'НА ДОРАБОТКУ' ? 'returned' : 'done';
  else codeReviewStatus = running('code-review');
  stages.push(makeStage('code-review', codeReviewStatus, [], codeVerdict, artifacts['code-review']));

  // map
  let mapStatus;
  let mapBlocked = [];
  if (!reviewReportPresent) mapStatus = 'not_started';
  else if (codeVerdict !== 'ГОТОВО') {
    mapStatus = 'blocked';
    mapBlocked = ['нужен вердикт ГОТОВО'];
  } else if (mapDiffPresent) mapStatus = 'done';
  else mapStatus = running('map');
  stages.push(makeStage('map', mapStatus, mapBlocked, null, artifacts.map));

  // final
  const finalArtifactPresent = Boolean(finalReviewPresent) || finalVerdict !== null;
  let finalStatus;
  if (!mapDiffPresent) finalStatus = 'not_started';
  else if (finalArtifactPresent) finalStatus = finalVerdict === 'НЕЛЬЗЯ В MR' ? 'returned' : 'done';
  else finalStatus = running('final');
  stages.push(makeStage('final', finalStatus, [], finalVerdict, artifacts.final));

  // mr
  let mrStatus;
  let mrBlocked = [];
  if (!finalArtifactPresent) mrStatus = 'not_started';
  else if (finalVerdict === 'МОЖНО В MR') mrStatus = 'ready';
  else {
    mrStatus = 'blocked';
    mrBlocked = ['нужен вердикт МОЖНО В MR'];
  }
  stages.push(makeStage('mr', mrStatus, mrBlocked, null, artifacts.mr));

  // currentStage
  const undon = stages.find((s) => s.status !== 'done');
  let currentStage;
  if (!undon) {
    currentStage = 'mr';
  } else if (undon.status === 'returned') {
    currentStage = detectReturn(undon.verdict) || undon.id;
  } else {
    currentStage = undon.id;
  }

  return { stages, currentStage };
}

module.exports = {
  STAGES,
  STAGE_IDS,
  getStage,
  verdictKindForStage,
  computeStages,
};
