'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  DEFAULT_CONFIG,
  clone,
  deepMerge,
  sanitizeConfig,
  getConfigPath,
  loadConfig,
  saveConfig,
  needsSetup,
} = require('../main/config');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sdlc-deck-test-'));
}

test('default config shape matches example', () => {
  const example = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.example.json'), 'utf8'));
  assert.deepEqual(sanitizeConfig(example), sanitizeConfig(DEFAULT_CONFIG));
  assert.equal(DEFAULT_CONFIG.stageRunner.brief, 'none');
  assert.equal(DEFAULT_CONFIG.stageRunner.plan, 'zed');
  assert.equal(DEFAULT_CONFIG.stageRunner['plan-review'], 'opencode');
  assert.equal(DEFAULT_CONFIG.stageRunner.mr, 'none');
  assert.equal(DEFAULT_CONFIG.confirmRun, true);
  assert.equal(DEFAULT_CONFIG.tokenEconomy, true);
  assert.equal(DEFAULT_CONFIG.opencode.mode, 'cli');
  assert.equal(DEFAULT_CONFIG.jira.enabled, false);
  assert.equal(DEFAULT_CONFIG.ui.theme, 'auto');
  assert.equal(DEFAULT_CONFIG.zed.keySequence.length, 4);
});

test('deepMerge and clone do not share references', () => {
  const a = { x: { y: 1 }, arr: [1] };
  const b = deepMerge(a, { x: { z: 2 } });
  assert.deepEqual(b, { x: { y: 1, z: 2 }, arr: [1] });
  a.x.y = 99;
  assert.equal(clone(b).x.y, 1);
});

test('sanitizeConfig strips unknown keys and jira secrets', () => {
  const out = sanitizeConfig({
    evil: true,
    jira: {
      enabled: true,
      boardId: ' 7 ',
      projectKey: ' ABC ',
      autoTransition: true,
      statusMap: { plan: ' In Progress ', bad: '', n: 5 },
      token: 'SECRET',
      apiToken: 'SECRET2',
      password: 'pw',
    },
    zed: { command: '  /usr/bin/zed  ', openArgs: ['-n', 5, '{codeRoot}'], bogus: 1 },
  });
  assert.equal('evil' in out, false);
  assert.equal(out.jira.enabled, true);
  assert.equal(out.jira.boardId, '7');
  assert.equal(out.jira.projectKey, 'ABC');
  assert.deepEqual(out.jira.statusMap, { plan: 'In Progress' });
  assert.equal('token' in out.jira, false);
  assert.equal('apiToken' in out.jira, false);
  assert.equal('password' in out.jira, false);
  assert.equal(out.zed.command, '/usr/bin/zed');
  assert.deepEqual(out.zed.openArgs, ['-n', '{codeRoot}']);
  assert.equal('bogus' in out.zed, false);
  assert.equal(JSON.stringify(out).includes('SECRET'), false);
});

test('sanitizeConfig forces manual stages to none and validates runners', () => {
  const out = sanitizeConfig({
    stageRunner: {
      brief: 'zed',
      plan: 'opencode',
      'plan-review': 'hacker',
      code: 'none',
      'code-review': 'zed',
      map: 'opencode',
      final: 'zed',
      mr: 'opencode',
    },
  });
  assert.equal(out.stageRunner.brief, 'none');
  assert.equal(out.stageRunner.mr, 'none');
  assert.equal(out.stageRunner.plan, 'opencode');
  assert.equal(out.stageRunner['plan-review'], 'opencode');
  assert.equal(out.stageRunner.code, 'none');
  assert.equal(out.stageRunner['code-review'], 'zed');
});

test('sanitizeConfig promptFiles whitelist and trimming', () => {
  const out = sanitizeConfig({
    promptFiles: {
      plan: ' custom/plan.md ',
      'plan-review': '',
      code: 'a\0b',
      bogus: 'x.md',
      final: 5,
    },
  });
  assert.deepEqual(out.promptFiles, { plan: 'custom/plan.md' });
});

test('sanitizeConfig opencode loopback host and port bounds', () => {
  const ok = sanitizeConfig({ opencode: { server: { host: ' LOCALHOST ', port: 8080 } } });
  assert.equal(ok.opencode.server.host, 'localhost');
  assert.equal(ok.opencode.server.port, 8080);

  const bad = sanitizeConfig({ opencode: { server: { host: 'evil.example', port: 70000 } } });
  assert.equal(bad.opencode.server.host, '127.0.0.1');
  assert.equal(bad.opencode.server.port, 4096);

  const neg = sanitizeConfig({ opencode: { server: { host: '::1', port: -1 } } });
  assert.equal(neg.opencode.server.host, '::1');
  assert.equal(neg.opencode.server.port, 4096);

  const frac = sanitizeConfig({ opencode: { server: { port: 1.5 } } });
  assert.equal(frac.opencode.server.port, 4096);
});

test('sanitizeConfig keySequence invalid falls back to default', () => {
  const out = sanitizeConfig({
    zed: {
      keySequence: [
        { action: 'hack', keys: ['x'] },
        { action: 'keys', keys: [] },
        { action: 'sleep', ms: -1 },
      ],
    },
  });
  assert.deepEqual(out.zed.keySequence, DEFAULT_CONFIG.zed.keySequence);

  const mixed = sanitizeConfig({
    zed: {
      keySequence: [
        { action: 'sleep', ms: 10 },
        { action: 'pasteClipboard', bogus: true },
        { action: 'keys', keys: [' ctrl+a '] },
      ],
    },
  });
  assert.deepEqual(mixed.zed.keySequence, [
    { action: 'sleep', ms: 10 },
    { action: 'pasteClipboard' },
    { action: 'keys', keys: ['ctrl+a'] },
  ]);
});

test('sanitizeConfig ui theme and misc scalars', () => {
  assert.equal(sanitizeConfig({ ui: { theme: 'dark' } }).ui.theme, 'dark');
  assert.equal(sanitizeConfig({ ui: { theme: 'neon' } }).ui.theme, 'auto');
  assert.equal(sanitizeConfig({ confirmRun: false }).confirmRun, false);
  assert.equal(sanitizeConfig({ confirmRun: 'no' }).confirmRun, true);
  assert.equal(sanitizeConfig({ tokenEconomy: false }).tokenEconomy, false);
  assert.equal(sanitizeConfig({ tokenEconomy: 'no' }).tokenEconomy, true);
  assert.deepEqual(sanitizeConfig({ roots: ['  C:\\a ', '', 5, 'C:\\b'] }).roots, ['C:\\a', 'C:\\b']);
});

test('load/save roundtrip and invalid JSON fallback', () => {
  const dir = tmpDir();
  try {
    const configPath = path.join(dir, 'nested', 'config.json');
    const saved = saveConfig({ configPath, config: { roots: ['/project'], jira: { enabled: true, token: 'LEAK' } } });
    assert.deepEqual(saved.roots, ['/project']);
    assert.equal(fs.existsSync(configPath), true);
    const loaded = loadConfig({ configPath });
    assert.deepEqual(loaded.roots, ['/project']);
    assert.equal(JSON.stringify(loaded).includes('LEAK'), false);
    assert.equal(fs.readFileSync(configPath, 'utf8').endsWith('\n'), true);

    fs.writeFileSync(configPath, '{ broken json', 'utf8');
    assert.deepEqual(loadConfig({ configPath }), sanitizeConfig({}));
    assert.deepEqual(loadConfig({ configPath: path.join(dir, 'missing.json') }), sanitizeConfig({}));
    assert.deepEqual(loadConfig({}), sanitizeConfig({}));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('getConfigPath env override and userDataDir requirement', () => {
  const envPath = getConfigPath({ env: { SDLC_DECK_CONFIG: '  ./my.json ' }, userDataDir: '/ignored' });
  assert.equal(path.isAbsolute(envPath), true);
  assert.equal(envPath.endsWith('my.json'), true);

  const p = getConfigPath({ env: {}, userDataDir: 'C:\\data' });
  assert.equal(path.basename(p), 'config.json');
  assert.throws(() => getConfigPath({ env: {} }), /userDataDir is required/);
});

test('needsSetup logic', () => {
  assert.equal(needsSetup({}), true);
  assert.equal(needsSetup({ roots: ['/a'], promptsDir: '/p', templatesDir: '/t' }), false);
  assert.equal(needsSetup({ roots: ['/a'] }), true);
  assert.equal(needsSetup({ roots: [], promptsDir: '/p', templatesDir: '/t' }), true);
  assert.equal(needsSetup({ roots: ['/a'] }, { promptsDir: '/p', templatesDir: '/t' }), false);
  assert.equal(needsSetup({ roots: ['/a'], promptsDir: '/p', templatesDir: '/t' }, { promptsDir: null }), true);
});

test('config.example has no personal paths or external URLs', () => {
  const raw = fs.readFileSync(path.join(__dirname, '..', 'config.example.json'), 'utf8');
  assert.equal(/https?:\/\//i.test(raw), false);
  assert.equal(/[A-Za-z]:\\\\Users/i.test(raw), false);
  assert.equal(/JIRA_API_TOKEN|apiToken|password/i.test(raw), false);
});
