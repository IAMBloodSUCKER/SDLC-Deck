'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  TICKET_RE,
  ARTIFACT_WHITELIST,
  ARTIFACT_KEYS,
  MAX_ARTIFACT_BYTES,
  validateTicketId,
  validateArtifactName,
  safeTaskDir,
  safeArtifactPath,
  artifactPathFor,
  readArtifact,
  buildTicket,
  listTickets,
  findTicketRoot,
  getTemplatesInfo,
} = require('../main/scanner');

const FILLED_BRIEF = [
  '# TASK-1: Задача для проверки сканера',
  '',
  'Нужно сделать полезную функцию, которая обрабатывает входные данные и возвращает',
  'корректный результат. Требования описаны достаточно подробно, чтобы пройти проверку',
  'минимальной длины и не содержать шаблонных заглушек.',
].join('\n');

function makeTempRoot(prefix = 'sdlc-deck-scanner-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function ticketDir(root, id) {
  return path.join(root, 'task', id);
}

function writeTicketFile(root, id, name, content) {
  const dir = ticketDir(root, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), content, 'utf8');
}

function copyPrefilledTemplates(root, id) {
  const ticketTemplates = path.join(__dirname, '..', 'templates');
  const brief = fs.readFileSync(path.join(ticketTemplates, 'brief.md'), 'utf8');
  writeTicketFile(root, id, 'brief.md', brief.split('<TICKET>').join(id));
  const artifactsDir = path.join(ticketTemplates, 'artifacts');
  for (const entry of fs.readdirSync(artifactsDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const text = fs.readFileSync(path.join(artifactsDir, entry.name), 'utf8');
    writeTicketFile(root, id, entry.name, text.split('<TICKET>').join(id));
  }
}

test('constants: whitelist and max size', () => {
  assert.equal(ARTIFACT_WHITELIST.length, 9);
  assert.equal(ARTIFACT_WHITELIST.length, Object.keys(ARTIFACT_KEYS).length);
  assert.equal(MAX_ARTIFACT_BYTES, 2 * 1024 * 1024);
  assert.ok(TICKET_RE instanceof RegExp);
});

test('validateTicketId: accepts valid identifiers', () => {
  for (const id of ['T-1', 'ABC_123', 'a.b-c_9', 'x'.repeat(64)]) {
    assert.equal(validateTicketId(id), id);
  }
});

test('validateTicketId: rejects invalid identifiers', () => {
  const bad = ['', 'x'.repeat(65), '../T-1', 'a/b', 'a\\b', 'T 1', '-T1', '.T1', '_T1', 'T:1', null, undefined, 42];
  for (const id of bad) {
    assert.throws(() => validateTicketId(id), (err) => err.code === 'invalid_ticket');
  }
  assert.throws(() => validateTicketId('T\0-1'), (err) => err.code === 'invalid_ticket');
});

test('validateArtifactName: accepts all whitelisted names', () => {
  for (const name of ARTIFACT_WHITELIST) {
    assert.equal(validateArtifactName(name), name);
  }
});

test('validateArtifactName: rejects traversal, absolute, encoded and unknown names', () => {
  const bad = [
    '',
    null,
    'unknown.md',
    '../brief.md',
    'a/brief.md',
    'a\\brief.md',
    '/etc/passwd',
    'C:\\Windows\\win.ini',
    '~brief.md',
    '%2e%2e/brief.md',
    'brief%2f.md',
    'a%5cbrief.md',
    'brief.md\0',
  ];
  for (const name of bad) {
    assert.throws(() => validateArtifactName(name), (err) => err.code === 'invalid_artifact');
  }
});

test('safeTaskDir: resolves task dir and validates arguments', () => {
  const root = path.resolve('C:\\projects\\demo');
  assert.equal(safeTaskDir(root, 'T-1'), path.join(root, 'task', 'T-1'));
  assert.throws(() => safeTaskDir('', 'T-1'), (err) => err.code === 'root_not_allowed');
  assert.throws(() => safeTaskDir(123, 'T-1'), (err) => err.code === 'root_not_allowed');
  assert.throws(() => safeTaskDir(root, '../bad'), (err) => err.code === 'invalid_ticket');
});

test('safeArtifactPath and artifactPathFor: resolve inside task dir and block traversal', () => {
  const root = path.resolve('C:\\projects\\demo');
  const expected = path.join(root, 'task', 'T-1', 'brief.md');
  assert.equal(safeArtifactPath(root, 'T-1', 'brief.md'), expected);
  assert.equal(artifactPathFor(root, 'T-1', 'brief.md'), expected);
  assert.throws(() => safeArtifactPath(root, 'T-1', '../plan.md'), (err) => err.code === 'invalid_artifact');
  assert.throws(() => safeArtifactPath(root, 'T-1', 'missing.md'), (err) => err.code === 'invalid_artifact');
});

test('readArtifact: returns content, size and ISO mtime', () => {
  const root = makeTempRoot();
  try {
    const text = 'Привет, артефакт!';
    writeTicketFile(root, 'T-1', 'plan.md', text);
    const art = readArtifact(root, 'T-1', 'plan.md');
    assert.equal(art.id, 'T-1');
    assert.equal(art.name, 'plan.md');
    assert.equal(art.content, text);
    assert.equal(art.size, Buffer.byteLength(text, 'utf8'));
    assert.ok(!Number.isNaN(Date.parse(art.mtime)));
    assert.equal(new Date(art.mtime).toISOString(), art.mtime);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('readArtifact: missing file and directory produce artifact_not_found', () => {
  const root = makeTempRoot();
  try {
    assert.throws(() => readArtifact(root, 'T-1', 'plan.md'), (err) => err.code === 'artifact_not_found');
    writeTicketFile(root, 'T-1', 'brief.md', 'x');
    // A directory named like an artifact is not a regular file.
    fs.mkdirSync(path.join(ticketDir(root, 'T-1'), 'plan.md'), { recursive: true });
    assert.throws(() => readArtifact(root, 'T-1', 'plan.md'), (err) => err.code === 'artifact_not_found');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('readArtifact: oversized file produces artifact_too_large with size', () => {
  const root = makeTempRoot();
  try {
    writeTicketFile(root, 'T-1', 'plan.md', '0123456789');
    assert.throws(
      () => readArtifact(root, 'T-1', 'plan.md', { maxBytes: 5 }),
      (err) => err.code === 'artifact_too_large' && /10 байт/.test(err.message),
    );
    const ok = readArtifact(root, 'T-1', 'plan.md', { maxBytes: 10 });
    assert.equal(ok.content, '0123456789');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('buildTicket: nonexistent ticket gives empty not_started ticket', () => {
  const root = makeTempRoot();
  try {
    const ticket = buildTicket(root, 'T-1');
    assert.equal(ticket.id, 'T-1');
    assert.equal(ticket.root, path.resolve(root));
    assert.equal(ticket.taskDir, path.join(path.resolve(root), 'task', 'T-1'));
    assert.equal(ticket.exists, false);
    assert.equal(ticket.briefFirstLine, '');
    assert.equal(ticket.lastModified, null);
    assert.equal(ticket.currentStage, 'brief');
    assert.equal(ticket.stages.length, 8);
    assert.equal(ticket.stages[0].status, 'not_started');
    assert.equal(ticket.artifacts.brief.present, false);
    assert.equal(ticket.artifacts.brief.filled, false);
    assert.equal(ticket.artifacts.plan.present, false);
    assert.equal(ticket.artifacts.plan.verdict, undefined);
    assert.deepEqual(ticket.artifacts.planReview, { present: false, verdict: null });
    assert.deepEqual(ticket.artifacts.reviewReport, { present: false, verdict: null });
    assert.deepEqual(ticket.artifacts.finalReview, { present: false });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('buildTicket: brief filled marks brief done, briefFirstLine and lastModified set', () => {
  const root = makeTempRoot();
  try {
    writeTicketFile(root, 'T-1', 'brief.md', `\n\n   ${FILLED_BRIEF}\n`);
    const ticket = buildTicket(root, 'T-1');
    assert.equal(ticket.exists, true);
    assert.equal(ticket.artifacts.brief.present, true);
    assert.equal(ticket.artifacts.brief.filled, true);
    assert.equal(ticket.artifacts.brief.size, Buffer.byteLength(`\n\n   ${FILLED_BRIEF}\n`, 'utf8'));
    assert.equal(ticket.briefFirstLine, '# TASK-1: Задача для проверки сканера');
    assert.equal(ticket.stages[0].status, 'done');
    assert.equal(ticket.stages[1].status, 'ready');
    assert.equal(ticket.currentStage, 'plan');
    assert.ok(ticket.lastModified);
    assert.equal(new Date(ticket.lastModified).toISOString(), ticket.lastModified);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('buildTicket: activeStage makes the ready stage running', () => {
  const root = makeTempRoot();
  try {
    writeTicketFile(root, 'T-1', 'brief.md', FILLED_BRIEF);
    const ticket = buildTicket(root, 'T-1', { activeStage: 'plan' });
    assert.equal(ticket.stages[1].id, 'plan');
    assert.equal(ticket.stages[1].status, 'running');
    assert.equal(ticket.currentStage, 'plan');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('buildTicket: full positive flow ends with mr ready', () => {
  const root = makeTempRoot();
  try {
    writeTicketFile(root, 'T-1', 'brief.md', FILLED_BRIEF);
    writeTicketFile(root, 'T-1', 'plan.md', '# План\n\n1. Шаг');
    writeTicketFile(root, 'T-1', 'plan-review.md', '## Ревью\n\nВердикт: ПЛАН ОК\n');
    writeTicketFile(root, 'T-1', 'requests.http', 'GET http://localhost/health\n');
    writeTicketFile(root, 'T-1', 'implementer-report.md', '# Отчёт\n\nГотово.');
    writeTicketFile(root, 'T-1', 'review-report.md', '## Ревью кода\n\nВердикт: ГОТОВО\n');
    writeTicketFile(root, 'T-1', 'map-diff.md', 'diff --git a b\n');
    writeTicketFile(root, 'T-1', 'final-review.md', '## Финал\n\nВердикт: МОЖНО В MR\n');

    const ticket = buildTicket(root, 'T-1');
    const byId = Object.fromEntries(ticket.stages.map((s) => [s.id, s]));

    assert.equal(byId.brief.status, 'done');
    assert.equal(byId.plan.status, 'done');
    assert.equal(byId['plan-review'].status, 'done');
    assert.equal(byId['plan-review'].verdict, 'ПЛАН ОК');
    assert.equal(byId.code.status, 'done');
    assert.deepEqual(byId.code.artifacts, ['requests.http', 'implementer-report.md']);
    assert.equal(byId['code-review'].status, 'done');
    assert.equal(byId['code-review'].verdict, 'ГОТОВО');
    assert.equal(byId.map.status, 'done');
    assert.equal(byId.final.status, 'done');
    assert.equal(byId.final.verdict, 'МОЖНО В MR');
    // mr is a manual stage: ready when final verdict is positive.
    assert.equal(byId.mr.status, 'ready');
    assert.equal(ticket.currentStage, 'mr');

    assert.equal(ticket.artifacts.plan.present, true);
    assert.equal(ticket.artifacts.planReview.verdict, 'ПЛАН ОК');
    assert.equal(ticket.artifacts.reviewReport.verdict, 'ГОТОВО');
    assert.equal(ticket.artifacts.finalReview.present, true);
    assert.equal(ticket.artifacts.requests.present, true);
    assert.equal(ticket.artifacts.implementerReport.present, true);
    assert.equal(ticket.artifacts.mapDiff.present, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('buildTicket: finalVerdict falls back to review-report.md when final-review.md is absent', () => {
  const root = makeTempRoot();
  try {
    writeTicketFile(root, 'T-1', 'brief.md', FILLED_BRIEF);
    writeTicketFile(root, 'T-1', 'plan.md', '# План');
    writeTicketFile(root, 'T-1', 'plan-review.md', 'Вердикт: ПЛАН ОК');
    writeTicketFile(root, 'T-1', 'implementer-report.md', '# Отчёт');
    writeTicketFile(root, 'T-1', 'review-report.md', 'Вердикт: ГОТОВО\n\nДополнительно: МОЖНО В MR');
    writeTicketFile(root, 'T-1', 'map-diff.md', 'diff');

    const ticket = buildTicket(root, 'T-1');
    const byId = Object.fromEntries(ticket.stages.map((s) => [s.id, s]));

    assert.equal(ticket.artifacts.finalReview.present, false);
    assert.equal(ticket.artifacts.reviewReport.verdict, 'ГОТОВО');
    assert.equal(byId.final.status, 'done');
    assert.equal(byId.final.verdict, 'МОЖНО В MR');
    assert.equal(byId.mr.status, 'ready');
    assert.equal(ticket.currentStage, 'mr');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('buildTicket: negative plan verdict returns to plan and blocks code', () => {
  const root = makeTempRoot();
  try {
    writeTicketFile(root, 'T-1', 'brief.md', FILLED_BRIEF);
    writeTicketFile(root, 'T-1', 'plan.md', '# План');
    writeTicketFile(root, 'T-1', 'plan-review.md', 'Вердикт: ПЕРЕДЕЛАТЬ');

    const ticket = buildTicket(root, 'T-1');
    const byId = Object.fromEntries(ticket.stages.map((s) => [s.id, s]));

    assert.equal(byId.brief.status, 'done');
    assert.equal(byId.plan.status, 'done');
    assert.equal(byId['plan-review'].status, 'returned');
    assert.equal(byId.code.status, 'blocked');
    assert.ok(byId.code.blockedBy.includes('нужен вердикт ПЛАН ОК'));
    assert.equal(ticket.currentStage, 'plan');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('buildTicket: negative code verdict returns to code and blocks map', () => {
  const root = makeTempRoot();
  try {
    writeTicketFile(root, 'T-1', 'brief.md', FILLED_BRIEF);
    writeTicketFile(root, 'T-1', 'plan.md', '# План');
    writeTicketFile(root, 'T-1', 'plan-review.md', 'Вердикт: ПЛАН ОК');
    writeTicketFile(root, 'T-1', 'implementer-report.md', '# Отчёт');
    writeTicketFile(root, 'T-1', 'review-report.md', 'Вердикт: НА ДОРАБОТКУ');

    const ticket = buildTicket(root, 'T-1');
    const byId = Object.fromEntries(ticket.stages.map((s) => [s.id, s]));

    assert.equal(byId['code-review'].status, 'returned');
    assert.equal(byId.map.status, 'blocked');
    assert.ok(byId.map.blockedBy.includes('нужен вердикт ГОТОВО'));
    assert.equal(ticket.currentStage, 'code');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('buildTicket: prefilled brief is filled, other template artifacts remain unfilled', () => {
  const root = makeTempRoot();
  try {
    copyPrefilledTemplates(root, 'T-1');
    const ticket = buildTicket(root, 'T-1');
    assert.equal(ticket.currentStage, 'plan');
    const byId = Object.fromEntries(ticket.stages.map((s) => [s.id, s]));
    assert.equal(byId.brief.status, 'done');
    assert.equal(byId.plan.status, 'ready');
    for (const id of ['plan-review', 'code', 'code-review', 'map', 'final', 'mr']) {
      assert.equal(byId[id].status, 'not_started', `${id} should be not_started`);
    }
    for (const [key, value] of Object.entries(ticket.artifacts)) {
      assert.equal(value.present, true, `${key} should be present`);
      if (key === 'brief') {
        assert.equal(value.filled, true, 'brief should be filled');
      } else {
        assert.equal(value.filled, false, `${key} should be unfilled`);
      }
    }
    assert.equal(ticket.artifacts.plan.verdict, undefined);
    assert.equal(ticket.artifacts.planReview.verdict, null);
    assert.equal(ticket.artifacts.reviewReport.verdict, null);
    assert.equal(ticket.artifacts.finalReview.verdict, undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('buildTicket: placeholder plan-review blocks code and keeps plan-review ready', () => {
  const root = makeTempRoot();
  try {
    writeTicketFile(root, 'T-1', 'brief.md', FILLED_BRIEF);
    writeTicketFile(root, 'T-1', 'plan.md', '# План');
    writeTicketFile(root, 'T-1', 'plan-review.md', '<!-- ЗАПОЛНИ -->\nВердикт: ПЛАН ОК\n');

    const ticket = buildTicket(root, 'T-1');
    const byId = Object.fromEntries(ticket.stages.map((s) => [s.id, s]));

    assert.equal(byId['plan-review'].status, 'ready');
    assert.equal(byId['plan-review'].verdict, null);
    assert.equal(byId.code.status, 'blocked');
    assert.equal(ticket.artifacts.planReview.present, true);
    assert.equal(ticket.artifacts.planReview.filled, false);
    assert.equal(ticket.artifacts.planReview.verdict, null);
    assert.equal(ticket.currentStage, 'plan-review');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('buildTicket: placeholder final-review falls back to filled review-report verdict', () => {
  const root = makeTempRoot();
  try {
    writeTicketFile(root, 'T-1', 'brief.md', FILLED_BRIEF);
    writeTicketFile(root, 'T-1', 'plan.md', '# План');
    writeTicketFile(root, 'T-1', 'plan-review.md', 'Вердикт: ПЛАН ОК');
    writeTicketFile(root, 'T-1', 'implementer-report.md', '# Отчёт');
    writeTicketFile(root, 'T-1', 'review-report.md', 'Вердикт: ГОТОВО\n\nДополнительно: МОЖНО В MR');
    writeTicketFile(root, 'T-1', 'map-diff.md', 'diff');
    writeTicketFile(root, 'T-1', 'final-review.md', '<!-- ЗАПОЛНИ -->\nВердикт: НЕЛЬЗЯ В MR\n');

    const ticket = buildTicket(root, 'T-1');
    const byId = Object.fromEntries(ticket.stages.map((s) => [s.id, s]));

    assert.equal(ticket.artifacts.finalReview.present, true);
    assert.equal(ticket.artifacts.finalReview.filled, false);
    assert.equal(byId.final.verdict, 'МОЖНО В MR');
    assert.equal(byId.mr.status, 'ready');
    assert.equal(ticket.currentStage, 'mr');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('listTickets: sorts valid directories and skips files and invalid names', () => {
  const root = makeTempRoot();
  try {
    fs.mkdirSync(ticketDir(root, 'T-2'), { recursive: true });
    fs.mkdirSync(ticketDir(root, 'T-1'), { recursive: true });
    fs.mkdirSync(path.join(root, 'task', 'bad name'), { recursive: true });
    fs.writeFileSync(path.join(root, 'task', 'file.txt'), 'x');
    writeTicketFile(root, 'T-1', 'brief.md', FILLED_BRIEF);

    assert.deepEqual(listTickets(root).map((t) => t.id), ['T-1', 'T-2']);
    assert.deepEqual(listTickets(root).map((t) => t.exists), [true, true]);

    const withString = listTickets(root, { activeStage: 'plan' });
    const t1 = withString.find((t) => t.id === 'T-1');
    assert.equal(t1.stages.find((s) => s.id === 'plan').status, 'running');

    const withFn = listTickets(root, { activeStage: (id) => (id === 'T-2' ? 'brief' : null) });
    const t2 = withFn.find((t) => t.id === 'T-2');
    assert.equal(t2.currentStage, 'brief');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('listTickets: invalid or missing roots return empty list', () => {
  assert.deepEqual(listTickets(''), []);
  assert.deepEqual(listTickets(null), []);
  const root = makeTempRoot();
  try {
    assert.deepEqual(listTickets(root), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('findTicketRoot: searches configured roots in order', () => {
  const rootA = makeTempRoot();
  const rootB = makeTempRoot();
  try {
    fs.mkdirSync(ticketDir(rootB, 'T-7'), { recursive: true });
    assert.equal(findTicketRoot([rootA, rootB], 'T-7'), path.resolve(rootB));
    assert.equal(findTicketRoot([rootA, rootB], 'T-8'), null);
    assert.equal(findTicketRoot(['', null, rootA, rootB], 'T-7'), path.resolve(rootB));
    assert.equal(findTicketRoot('not-an-array', 'T-7'), null);
    assert.throws(() => findTicketRoot([rootA], '../bad'), (err) => err.code === 'invalid_ticket');
  } finally {
    fs.rmSync(rootA, { recursive: true, force: true });
    fs.rmSync(rootB, { recursive: true, force: true });
  }
});

test('getTemplatesInfo: reports directory state and sorted markdown templates', () => {
  assert.deepEqual(getTemplatesInfo(''), { dir: null, exists: false, templates: [] });
  assert.deepEqual(getTemplatesInfo(null), { dir: null, exists: false, templates: [] });

  const dir = makeTempRoot();
  try {
    const missing = getTemplatesInfo(path.join(dir, 'nope'));
    assert.equal(missing.exists, false);
    assert.deepEqual(missing.templates, []);

    fs.writeFileSync(path.join(dir, 'z.md'), 'z');
    fs.writeFileSync(path.join(dir, 'a.md'), 'a');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'ignore');
    fs.mkdirSync(path.join(dir, 'sub.md'));

    const info = getTemplatesInfo(dir);
    assert.equal(info.dir, path.resolve(dir));
    assert.equal(info.exists, true);
    assert.deepEqual(info.templates, ['a.md', 'z.md']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
