'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createCore } = require('../main/core');
const { ARTIFACT_WHITELIST } = require('../main/scanner');

const ROOT = path.join(__dirname, '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('createTicket: prefills brief and every artifact template without filling them', async () => {
  const dataDir = makeTempDir('sdlc-deck-core-data-');
  const projectRoot = makeTempDir('sdlc-deck-core-project-');
  const core = createCore({
    configPath: path.join(dataDir, 'config.json'),
    dataDir,
    searchDirs: [ROOT],
  });
  try {
    core.setConfig({ roots: [projectRoot] });
    const ticket = core.createTicket({ id: 'T-1', root: projectRoot });

    const taskDir = path.join(projectRoot, 'task', 'T-1');
    for (const name of ARTIFACT_WHITELIST) {
      const file = path.join(taskDir, name);
      assert.equal(fs.existsSync(file), true, `${name} should be created`);
      const text = fs.readFileSync(file, 'utf8');
      assert.ok(text.includes('T-1'), `${name} should have the ticket id substituted`);
      assert.ok(!text.includes('<TICKET>'), `${name} should not keep <TICKET>`);
    }

    const brief = fs.readFileSync(path.join(taskDir, 'brief.md'), 'utf8');
    assert.ok(brief.includes('# Бриф задачи T-1'));
    const plan = fs.readFileSync(path.join(taskDir, 'plan.md'), 'utf8');
    assert.ok(plan.includes('T-1'));
    assert.ok(plan.includes('ЗАПОЛНИ'));

    assert.equal(ticket.currentStage, 'brief');
    for (const stage of ticket.stages) {
      assert.equal(stage.status, 'not_started', `${stage.id} should be not_started`);
    }
    assert.equal(Object.keys(ticket.artifacts).length, ARTIFACT_WHITELIST.length);
    for (const [key, value] of Object.entries(ticket.artifacts)) {
      assert.equal(value.present, true, `${key} should be present`);
      assert.equal(value.filled, false, `${key} should be unfilled`);
    }
  } finally {
    await core.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(projectRoot, { recursive: true, force: true });
  }
});

test('createCore: seeding merges bundled templates without overwriting user files', async () => {
  const dataDir = makeTempDir('sdlc-deck-core-seed-');
  const templatesDir = path.join(dataDir, 'templates');
  fs.mkdirSync(templatesDir, { recursive: true });
  fs.writeFileSync(path.join(templatesDir, 'brief.md'), '# Мой бриф\n', 'utf8');
  const core = createCore({
    configPath: path.join(dataDir, 'config.json'),
    dataDir,
    searchDirs: [ROOT],
  });
  try {
    assert.equal(fs.readFileSync(path.join(templatesDir, 'brief.md'), 'utf8'), '# Мой бриф\n');
    assert.equal(fs.existsSync(path.join(templatesDir, 'artifacts', 'plan.md')), true);
    assert.equal(fs.existsSync(path.join(templatesDir, 'artifacts', 'final-review.md')), true);
  } finally {
    await core.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
