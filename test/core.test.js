'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createCore } = require('../main/core');
const { ARTIFACT_WHITELIST } = require('../main/scanner');

const ROOT = path.join(__dirname, '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function assertCoreError(fn, code) {
  assert.throws(fn, (err) => {
    assert.equal(err && err.code, code);
    return true;
  });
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

    assert.equal(ticket.currentStage, 'plan');
    const stageStatus = Object.fromEntries(ticket.stages.map((s) => [s.id, s.status]));
    assert.equal(stageStatus.brief, 'done');
    assert.equal(stageStatus.plan, 'ready');
    for (const id of ['plan-review', 'code', 'code-review', 'final', 'mr']) {
      assert.equal(stageStatus[id], 'not_started', `${id} should be not_started`);
    }
    assert.equal(Object.keys(ticket.artifacts).length, ARTIFACT_WHITELIST.length);
    for (const [key, value] of Object.entries(ticket.artifacts)) {
      assert.equal(value.present, true, `${key} should be present`);
      if (key === 'brief') {
        assert.equal(value.filled, true, 'brief should be prefilled');
      } else {
        assert.equal(value.filled, false, `${key} should be unfilled`);
      }
    }
  } finally {
    await core.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(projectRoot, { recursive: true, force: true });
  }
});

test('saveArtifact: writes allowed artifact and validates input', async () => {
  const dataDir = makeTempDir('sdlc-deck-core-art-');
  const projectRoot = makeTempDir('sdlc-deck-core-art-project-');
  const core = createCore({
    configPath: path.join(dataDir, 'config.json'),
    dataDir,
    searchDirs: [ROOT],
  });
  try {
    core.setConfig({ roots: [projectRoot] });
    core.createTicket({ id: 'T-1', root: projectRoot });
    const taskDir = path.join(projectRoot, 'task', 'T-1');

    const saved = core.saveArtifact({ id: 'T-1', name: 'plan.md', content: '# План\n\n1. Шаг\n' });
    assert.equal(saved.id, 'T-1');
    assert.equal(saved.name, 'plan.md');
    assert.equal(saved.content, '# План\n\n1. Шаг\n');
    assert.equal(saved.size, Buffer.byteLength('# План\n\n1. Шаг\n', 'utf8'));
    assert.equal(typeof saved.mtime, 'string');
    assert.equal(fs.readFileSync(path.join(taskDir, 'plan.md'), 'utf8'), '# План\n\n1. Шаг\n');

    assertCoreError(
      () => core.saveArtifact({ id: 'T-1', name: 'map-diff.md', content: 'diff' }),
      'invalid_artifact',
    );
    assertCoreError(
      () => core.saveArtifact({ id: 'T-1', name: 'plan.md', content: 5 }),
      'invalid_args',
    );
    assertCoreError(
      () => core.saveArtifact({ id: 'T-1', name: 'plan.md', content: 'x'.repeat(2 * 1024 * 1024 + 1) }),
      'artifact_too_large',
    );
    assertCoreError(
      () => core.saveArtifact({ id: 'T-404', name: 'plan.md', content: 'x' }),
      'ticket_not_found',
    );
    assert.equal(fs.readFileSync(path.join(taskDir, 'plan.md'), 'utf8'), '# План\n\n1. Шаг\n');
  } finally {
    await core.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(projectRoot, { recursive: true, force: true });
  }
});

test('deleteTicket: removes task directory and reports missing tickets', async () => {
  const dataDir = makeTempDir('sdlc-deck-core-del-');
  const projectRoot = makeTempDir('sdlc-deck-core-del-project-');
  const core = createCore({
    configPath: path.join(dataDir, 'config.json'),
    dataDir,
    searchDirs: [ROOT],
  });
  try {
    core.setConfig({ roots: [projectRoot] });
    core.createTicket({ id: 'T-1', root: projectRoot });
    core.createTicket({ id: 'T-2', root: projectRoot });
    const taskDir = path.join(projectRoot, 'task', 'T-1');
    assert.equal(fs.existsSync(taskDir), true);

    const deleted = await core.deleteTicket({ id: 'T-1' });
    assert.equal(deleted.ok, true);
    assert.equal(deleted.id, 'T-1');
    assert.equal(deleted.root, path.resolve(projectRoot));
    assert.equal(deleted.taskDir, taskDir);
    assert.equal(fs.existsSync(taskDir), false);
    assert.equal(fs.existsSync(path.join(projectRoot, 'task', 'T-2')), true);

    await assert.rejects(() => core.deleteTicket({ id: 'T-1' }), (err) => err && err.code === 'ticket_not_found');
    await assert.rejects(() => core.deleteTicket({ id: '../bad' }), (err) => err && err.code === 'invalid_ticket');
  } finally {
    await core.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(projectRoot, { recursive: true, force: true });
  }
});

test('ensureAllDirs: creates user dirs and task folders only for existing roots', async () => {
  const dataDir = makeTempDir('sdlc-deck-core-dirs-');
  const projectRoot = makeTempDir('sdlc-deck-core-dirs-project-');
  const missingRoot = path.join(dataDir, 'missing-root');
  const core = createCore({
    configPath: path.join(dataDir, 'config.json'),
    dataDir,
    searchDirs: [ROOT],
  });
  try {
    for (const dir of [
      path.join(dataDir, 'tmp'),
      path.join(dataDir, 'logs'),
      path.join(dataDir, 'prompts'),
      path.join(dataDir, 'templates'),
      path.join(dataDir, 'templates', 'artifacts'),
    ]) {
      assert.equal(fs.existsSync(dir), true, `${dir} should exist`);
      assert.equal(fs.statSync(dir).isDirectory(), true, `${dir} should be a directory`);
    }
    core.setConfig({ roots: [projectRoot, missingRoot] });
    assert.equal(fs.statSync(path.join(projectRoot, 'task')).isDirectory(), true);
    assert.equal(fs.existsSync(path.join(missingRoot, 'task')), false);
    assert.equal(fs.existsSync(missingRoot), false);
  } finally {
    await core.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(projectRoot, { recursive: true, force: true });
  }
});

test('createTicket: writes edited briefContent with <TICKET> substituted', async () => {
  const dataDir = makeTempDir('sdlc-deck-core-brief-');
  const projectRoot = makeTempDir('sdlc-deck-core-brief-project-');
  const core = createCore({
    configPath: path.join(dataDir, 'config.json'),
    dataDir,
    searchDirs: [ROOT],
  });
  try {
    core.setConfig({ roots: [projectRoot] });
    core.createTicket({
      id: 'T-9',
      root: projectRoot,
      briefContent: '# Свой бриф <TICKET>\n\nЦель: сделать <TICKET>.\n',
    });
    const brief = fs.readFileSync(path.join(projectRoot, 'task', 'T-9', 'brief.md'), 'utf8');
    assert.equal(brief, '# Свой бриф T-9\n\nЦель: сделать T-9.\n');
    assert.ok(!brief.includes('<TICKET>'));

    assertCoreError(
      () => core.createTicket({ id: 'T-10', root: projectRoot, briefContent: 5 }),
      'invalid_args',
    );
    assertCoreError(
      () => core.createTicket({
        id: 'T-10',
        root: projectRoot,
        briefContent: 'x'.repeat(2 * 1024 * 1024 + 1),
      }),
      'brief_too_large',
    );
  } finally {
    await core.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(projectRoot, { recursive: true, force: true });
  }
});

test('createCore: migrates legacy default brief but keeps custom briefs', async () => {
  const legacyBrief = [
    '# Бриф задачи <TICKET>',
    '',
    '## Цель',
    'Кратко опиши, что нужно сделать.',
    '',
    '## Контекст',
    'Ссылка на источник задачи: <ссылка>',
    '',
    '## Пункт 1',
    'Опиши требования.',
    '',
    '## Критерии готовности',
    '- [ ] ...',
    '',
  ].join('\r\n');
  const dataDir = makeTempDir('sdlc-deck-core-migrate-');
  const templatesDir = path.join(dataDir, 'templates');
  fs.mkdirSync(templatesDir, { recursive: true });
  fs.writeFileSync(path.join(templatesDir, 'brief.md'), legacyBrief, 'utf8');
  const core = createCore({
    configPath: path.join(dataDir, 'config.json'),
    dataDir,
    searchDirs: [ROOT],
  });
  try {
    const expected = fs.readFileSync(path.join(ROOT, 'templates', 'brief.md'), 'utf8');
    assert.equal(fs.readFileSync(path.join(templatesDir, 'brief.md'), 'utf8'), expected);
  } finally {
    await core.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  const dataDir2 = makeTempDir('sdlc-deck-core-migrate-custom-');
  const templatesDir2 = path.join(dataDir2, 'templates');
  fs.mkdirSync(templatesDir2, { recursive: true });
  fs.writeFileSync(path.join(templatesDir2, 'brief.md'), '# Мой кастомный <TICKET>\n', 'utf8');
  const core2 = createCore({
    configPath: path.join(dataDir2, 'config.json'),
    dataDir: dataDir2,
    searchDirs: [ROOT],
  });
  try {
    assert.equal(
      fs.readFileSync(path.join(templatesDir2, 'brief.md'), 'utf8'),
      '# Мой кастомный <TICKET>\n',
    );
  } finally {
    await core2.shutdown();
    fs.rmSync(dataDir2, { recursive: true, force: true });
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

test('projectBranch reads current git branch via spawn and handles detached/missing repos', async () => {
  const dataDir = makeTempDir('sdlc-deck-core-branch-');
  const projectRoot = makeTempDir('sdlc-deck-core-branch-project-');
  const makeChild = (stdout, code = 0) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    process.nextTick(() => {
      if (stdout) child.stdout.emit('data', Buffer.from(stdout));
      child.emit('close', code);
    });
    return child;
  };
  const spawnCalls = [];
  let childFactory = () => makeChild('feature/demo\n');
  const core = createCore({
    configPath: path.join(dataDir, 'config.json'),
    dataDir,
    searchDirs: [ROOT],
    deps: {
      spawn: (cmd, args, options) => {
        spawnCalls.push({ cmd, args, options });
        return childFactory();
      },
    },
  });
  try {
    assert.deepEqual(await core.projectBranch(), { branch: null, detached: false, root: null });
    assert.equal(spawnCalls.length, 0);

    core.setConfig({ roots: [projectRoot] });
    assert.deepEqual(await core.projectBranch(), {
      branch: 'feature/demo',
      detached: false,
      root: path.resolve(projectRoot),
    });
    assert.equal(spawnCalls.length, 1);
    assert.equal(spawnCalls[0].cmd, 'git');
    assert.ok(spawnCalls[0].args.includes('--abbrev-ref'));
    assert.ok(spawnCalls[0].args.includes(path.resolve(projectRoot)));
    assert.equal(spawnCalls[0].options.shell, false);

    childFactory = () => makeChild('HEAD\n');
    assert.deepEqual(await core.projectBranch(), {
      branch: null,
      detached: true,
      root: path.resolve(projectRoot),
    });

    childFactory = () => makeChild('feature/x\n', 1);
    assert.deepEqual(await core.projectBranch(), {
      branch: null,
      detached: false,
      root: path.resolve(projectRoot),
    });
  } finally {
    await core.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(projectRoot, { recursive: true, force: true });
  }
});

test('readTemplate reads defaults and custom templates and rejects bad names', async () => {
  const dataDir = makeTempDir('sdlc-deck-core-tpl-');
  const core = createCore({
    configPath: path.join(dataDir, 'config.json'),
    dataDir,
    searchDirs: [ROOT],
  });
  try {
    const templatesDir = path.join(dataDir, 'templates');
    const def = core.readTemplate();
    assert.equal(def.name, 'brief.md');
    assert.equal(def.path, path.join(templatesDir, 'brief.md'));
    assert.equal(def.dir, templatesDir);
    assert.match(def.content, /<TICKET>/);
    assert.ok(def.size > 0);
    assert.equal(typeof def.mtime, 'number');

    fs.writeFileSync(path.join(templatesDir, 'custom.md'), '# Custom\n', 'utf8');
    const custom = core.readTemplate({ name: 'custom.md' });
    assert.equal(custom.name, 'custom.md');
    assert.equal(custom.content, '# Custom\n');

    assertCoreError(() => core.readTemplate({ name: 'nope.md' }), 'template_not_found');
    assertCoreError(() => core.readTemplate({ name: '../x.md' }), 'invalid_args');
  } finally {
    await core.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('importTemplate copies markdown briefs into templates and supports ticket creation', async () => {
  const dataDir = makeTempDir('sdlc-deck-core-import-');
  const projectRoot = makeTempDir('sdlc-deck-core-import-project-');
  const sourceDir = makeTempDir('sdlc-deck-core-import-src-');
  const core = createCore({
    configPath: path.join(dataDir, 'config.json'),
    dataDir,
    searchDirs: [ROOT],
  });
  try {
    const templatesDir = path.join(dataDir, 'templates');
    const sourcePath = path.join(sourceDir, 'my-brief.md');
    fs.writeFileSync(sourcePath, '# My <TICKET>\n', 'utf8');

    const imported = core.importTemplate({ sourcePath });
    assert.equal(imported.ok, true);
    assert.equal(imported.name, 'my-brief.md');
    assert.equal(imported.path, path.join(templatesDir, 'my-brief.md'));
    assert.equal(imported.dir, templatesDir);
    assert.ok(imported.templates.includes('my-brief.md'));
    assert.equal(fs.readFileSync(imported.path, 'utf8'), '# My <TICKET>\n');

    core.setConfig({ roots: [projectRoot] });
    core.createTicket({ id: 'T-7', root: projectRoot, template: 'my-brief.md' });
    const brief = fs.readFileSync(path.join(projectRoot, 'task', 'T-7', 'brief.md'), 'utf8');
    assert.equal(brief, '# My T-7\n');

    assertCoreError(() => core.importTemplate({ sourcePath }), 'conflict');

    const notMd = path.join(sourceDir, 'notes.txt');
    fs.writeFileSync(notMd, 'x', 'utf8');
    assertCoreError(() => core.importTemplate({ sourcePath: notMd }), 'invalid_args');

    assertCoreError(
      () => core.importTemplate({ sourcePath: path.join(sourceDir, 'missing.md') }),
      'path_not_found',
    );
  } finally {
    await core.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(projectRoot, { recursive: true, force: true });
    fs.rmSync(sourceDir, { recursive: true, force: true });
  }
});

test('revealTemplate calls revealPath with template path or directory', async () => {
  const dataDir = makeTempDir('sdlc-deck-core-reveal-');
  const revealed = [];
  const core = createCore({
    configPath: path.join(dataDir, 'config.json'),
    dataDir,
    searchDirs: [ROOT],
    deps: { revealPath: (target) => revealed.push(target) },
  });
  try {
    const templatesDir = path.join(dataDir, 'templates');
    assert.deepEqual(core.revealTemplate({ name: 'brief.md' }), {
      ok: true,
      path: path.join(templatesDir, 'brief.md'),
      dir: templatesDir,
      name: 'brief.md',
    });
    assert.deepEqual(core.revealTemplate({}), {
      ok: true,
      path: templatesDir,
      dir: templatesDir,
      name: null,
    });
    assert.deepEqual(revealed, [path.join(templatesDir, 'brief.md'), templatesDir]);
    assertCoreError(() => core.revealTemplate({ name: 'missing.md' }), 'template_not_found');
    assertCoreError(() => core.revealTemplate({ name: '../x.md' }), 'invalid_args');
  } finally {
    await core.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('revealTemplate reports open_unavailable without a revealPath dependency', async () => {
  const dataDir = makeTempDir('sdlc-deck-core-reveal2-');
  const core = createCore({
    configPath: path.join(dataDir, 'config.json'),
    dataDir,
    searchDirs: [ROOT],
  });
  try {
    assertCoreError(() => core.revealTemplate({ name: 'brief.md' }), 'open_unavailable');
  } finally {
    await core.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('selectFiles normalizes dialog results and signals unavailability', async () => {
  const dataDir = makeTempDir('sdlc-deck-core-files-');
  const plainDir = makeTempDir('sdlc-deck-core-files-plain-');
  let nextResult = ['a', '', null, 'b'];
  const core = createCore({
    configPath: path.join(dataDir, 'config.json'),
    dataDir,
    searchDirs: [ROOT],
    deps: { selectFiles: async () => nextResult },
  });
  const plainCore = createCore({
    configPath: path.join(plainDir, 'config.json'),
    dataDir: plainDir,
    searchDirs: [ROOT],
  });
  try {
    assert.deepEqual(await core.selectFiles(), ['a', 'b']);
    nextResult = null;
    assert.deepEqual(await core.selectFiles(), []);
    nextResult = 'single.md';
    assert.deepEqual(await core.selectFiles(), ['single.md']);

    await assert.rejects(
      () => plainCore.selectFiles(),
      (err) => {
        assert.equal(err && err.code, 'dialog_unavailable');
        return true;
      },
    );
  } finally {
    await core.shutdown();
    await plainCore.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(plainDir, { recursive: true, force: true });
  }
});

test('testZedDelivery stores lastResult and auto-confirms calibration on gui-auto', async () => {
  const dataDir = makeTempDir('sdlc-deck-core-zed-');
  const guiResult = {
    delivery: 'gui-auto',
    ok: true,
    message: 'Промт отправлен в Zed (GUI-автоматизация)',
    steps: [{ name: 'keys:enter', status: 'ok' }],
  };
  let nextResult = guiResult;
  const core = createCore({
    configPath: path.join(dataDir, 'config.json'),
    dataDir,
    searchDirs: [ROOT],
    deps: { deliverZed: async () => nextResult },
  });
  try {
    const first = await core.testZedDelivery();
    assert.deepEqual(first.result, guiResult);
    assert.equal(first.calibration.confirmed, true);
    assert.deepEqual(first.calibration.lastResult, guiResult);
    assert.equal(typeof first.calibration.ts, 'string');

    const clipResult = {
      delivery: 'clipboard',
      ok: true,
      reason: 'not_calibrated',
      message: 'Промт в буфере. Вставь его в чат агента Zed',
      steps: [],
    };
    nextResult = clipResult;
    const second = await core.testZedDelivery();
    assert.deepEqual(second.result, clipResult);
    assert.deepEqual(second.calibration.lastResult, clipResult);
    assert.equal(second.calibration.confirmed, true, 'existing confirmation is preserved');
  } finally {
    await core.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('testZedDelivery leaves calibration unconfirmed when delivery is not gui-auto', async () => {
  const dataDir = makeTempDir('sdlc-deck-core-zed2-');
  const clipResult = {
    delivery: 'clipboard',
    ok: true,
    reason: 'not_calibrated',
    message: 'Промт в буфере. Вставь его в чат агента Zed',
    steps: [],
  };
  const core = createCore({
    configPath: path.join(dataDir, 'config.json'),
    dataDir,
    searchDirs: [ROOT],
    deps: { deliverZed: async () => clipResult },
  });
  try {
    const res = await core.testZedDelivery();
    assert.equal(res.calibration.confirmed, false);
    assert.deepEqual(res.calibration.lastResult, clipResult);
  } finally {
    await core.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('regenerateReport writes markdown and PDF when renderPdf is provided', async () => {
  const dataDir = makeTempDir('sdlc-deck-core-pdf-');
  const projectRoot = makeTempDir('sdlc-deck-core-pdf-project-');
  const pdfBytes = Buffer.from('%PDF-1.4\ntest\n');
  let seenHtml = '';
  const core = createCore({
    configPath: path.join(dataDir, 'config.json'),
    dataDir,
    searchDirs: [ROOT],
    deps: {
      renderPdf: async (html) => {
        seenHtml = html;
        return pdfBytes;
      },
    },
  });
  try {
    core.setConfig({ roots: [projectRoot] });
    core.createTicket({ id: 'T-1', root: projectRoot });
    const taskDir = path.join(projectRoot, 'task', 'T-1');

    const res = await core.regenerateReport(projectRoot, 'T-1');
    assert.equal(res.written, true);
    assert.equal(res.pdfWritten, true);
    assert.equal(res.pdfError, null);
    assert.equal(res.pdfPath, path.join(taskDir, 'report.pdf'));
    assert.ok(fs.existsSync(path.join(taskDir, 'report.md')));
    assert.deepEqual(fs.readFileSync(res.pdfPath), pdfBytes);
    assert.ok(seenHtml.includes('<!DOCTYPE html>'));
    assert.ok(seenHtml.includes('Отчёт по задаче T-1'));
  } finally {
    await core.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(projectRoot, { recursive: true, force: true });
  }
});

test('regenerateReport skips PDF without renderPdf and tolerates renderer errors', async () => {
  const dataDir = makeTempDir('sdlc-deck-core-pdf2-');
  const projectRoot = makeTempDir('sdlc-deck-core-pdf2-project-');
  const core = createCore({
    configPath: path.join(dataDir, 'config.json'),
    dataDir,
    searchDirs: [ROOT],
  });
  const failing = createCore({
    configPath: path.join(dataDir, 'config2.json'),
    dataDir,
    searchDirs: [ROOT],
    deps: {
      renderPdf: async () => {
        throw new Error('boom');
      },
    },
  });
  try {
    core.setConfig({ roots: [projectRoot] });
    core.createTicket({ id: 'T-1', root: projectRoot });
    const taskDir = path.join(projectRoot, 'task', 'T-1');

    const noPdf = await core.regenerateReport(projectRoot, 'T-1');
    assert.equal(noPdf.pdfPath, null);
    assert.equal(noPdf.pdfWritten, false);
    assert.equal(noPdf.pdfError, 'unavailable');
    assert.ok(fs.existsSync(path.join(taskDir, 'report.md')));
    assert.equal(fs.existsSync(path.join(taskDir, 'report.pdf')), false);

    failing.setConfig({ roots: [projectRoot] });
    const failed = await failing.regenerateReport(projectRoot, 'T-1');
    assert.equal(failed.pdfPath, null);
    assert.equal(failed.pdfWritten, false);
    assert.equal(failed.pdfError, 'boom');
    assert.equal(fs.existsSync(path.join(taskDir, 'report.pdf')), false);
  } finally {
    await core.shutdown();
    await failing.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(projectRoot, { recursive: true, force: true });
  }
});

test('openReport generates missing PDF, opens it, and validates tickets', async () => {
  const dataDir = makeTempDir('sdlc-deck-core-open-');
  const projectRoot = makeTempDir('sdlc-deck-core-open-project-');
  const opened = [];
  const core = createCore({
    configPath: path.join(dataDir, 'config.json'),
    dataDir,
    searchDirs: [ROOT],
    deps: {
      renderPdf: async () => Buffer.from('%PDF-1.4 open\n'),
      openPath: async (p) => {
        opened.push(p);
        return '';
      },
    },
  });
  const noPdfCore = createCore({
    configPath: path.join(dataDir, 'config2.json'),
    dataDir,
    searchDirs: [ROOT],
  });
  try {
    core.setConfig({ roots: [projectRoot] });
    core.createTicket({ id: 'T-1', root: projectRoot });
    const pdfPath = path.join(projectRoot, 'task', 'T-1', 'report.pdf');

    const res = await core.openReport({ id: 'T-1' });
    assert.deepEqual(res, { ok: true, path: pdfPath });
    assert.equal(fs.existsSync(pdfPath), true);
    assert.deepEqual(opened, [pdfPath]);

    await assert.rejects(
      () => core.openReport({ id: 'T-404' }),
      (err) => {
        assert.equal(err && err.code, 'ticket_not_found');
        return true;
      },
    );
    await assert.rejects(
      () => core.openReport({ id: 'bad id' }),
      (err) => {
        assert.equal(err && err.code, 'invalid_ticket');
        return true;
      },
    );

    noPdfCore.setConfig({ roots: [projectRoot] });
    fs.rmSync(pdfPath, { force: true });
    await assert.rejects(
      () => noPdfCore.openReport({ id: 'T-1' }),
      (err) => {
        assert.equal(err && err.code, 'report_not_found');
        return true;
      },
    );
    assert.equal(fs.existsSync(pdfPath), false);
  } finally {
    await core.shutdown();
    await noPdfCore.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(projectRoot, { recursive: true, force: true });
  }
});
