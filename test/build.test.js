'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { DEFAULT_CONFIG, sanitizeConfig } = require('../main/config');
const { parseVerdict } = require('../main/verdict');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

test('package.json has expected metadata, scripts and dependencies', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.name, 'sdlc-deck');
  assert.equal(pkg.version, '1.0.3');
  assert.equal(pkg.private, true);
  assert.equal(pkg.main, 'main/main.js');
  assert.equal(pkg.license, 'MIT');
  assert.ok(/[А-Яа-яЁё]/.test(pkg.description));
  assert.equal(pkg.scripts.start, 'electron .');
  assert.equal(pkg.scripts.test, 'node --test');
  assert.ok(pkg.scripts.dist.includes('electron-builder'));
  assert.ok(pkg.scripts.dist.includes('--publish never'));
  assert.ok(pkg.scripts['dist:win'].includes('--win'));
  assert.ok(pkg.dependencies.chokidar);
  assert.ok(pkg.devDependencies.electron);
  assert.ok(pkg.devDependencies['electron-builder']);
});

test('electron-builder.yml configures portable builds and asar unpack', () => {
  const yml = read('electron-builder.yml');
  for (const token of [
    'appId: com.sdlcdeck.app',
    'productName: SDLC Deck',
    'output: dist',
    'main/**',
    'renderer/**',
    'prompts/**',
    'templates/**',
    'package.json',
    'asar: true',
    'asarUnpack:',
    'main/drivers/**',
    'portable',
    'nsis',
    'artifactName: sdlc-deck-${version}-portable.exe',
    'oneClick: false',
    'perMachine: false',
    'allowToChangeInstallationDirectory: true',
    'AppImage',
    '- dmg',
  ]) {
    assert.ok(yml.includes(token), `electron-builder.yml should include ${token}`);
  }
});

test('release workflow builds on 3 OSes and publishes on v* tags', () => {
  const wf = read('.github/workflows/release.yml');
  for (const token of [
    'name: Release',
    "'v*'",
    'workflow_dispatch',
    'contents: write',
    'windows-latest',
    'ubuntu-latest',
    'macos-latest',
    'actions/checkout@v4',
    'actions/setup-node@v4',
    'node-version: 20',
    'cache: npm',
    'npm ci',
    'npm test',
    'npm run dist',
    'softprops/action-gh-release@v2',
    "startsWith(github.ref, 'refs/tags/v')",
    'files: dist/*',
    'generate_release_notes: true',
  ]) {
    assert.ok(wf.includes(token), `release.yml should include ${token}`);
  }
});

test('config.example.json matches the sanitized default config', () => {
  const raw = read('config.example.json');
  const parsed = JSON.parse(raw);
  assert.deepEqual(sanitizeConfig(parsed), sanitizeConfig(DEFAULT_CONFIG));
  for (const bad of ['http://', 'https://', 'C:\\Users\\', 'C:/Users/', 'Maksim', '"token"', 'apiToken', 'password', 'secret']) {
    assert.ok(!raw.toLowerCase().includes(bad.toLowerCase()), `config.example.json should not include ${bad}`);
  }
});

test('prompts, templates and docs are present', () => {
  const roles = [
    'implementer.md',
    'plan-reviewer.md',
    'sdd-reviewer.md',
    'map-keeper.md',
    'final-reviewer.md',
  ];
  for (const role of roles) {
    const text = read(path.join('prompts', role));
    assert.ok(text.trim().length > 50, `${role} should not be empty`);
    assert.ok(/[А-Яа-яЁё]/.test(text), `${role} should contain Russian text`);
    assert.ok(!text.includes('http://'));
    assert.ok(!text.includes('https://'));
  }
  const brief = read(path.join('templates', 'brief.md'));
  assert.ok(brief.includes('<TICKET>'));
  const preflight = read(path.join('docs', 'preflight.md'));
  assert.ok(preflight.trim().length > 50);
});

test('templates/artifacts provides placeholder templates for every non-brief artifact', () => {
  const dir = path.join(ROOT, 'templates', 'artifacts');
  const expected = [
    'final-review.md',
    'implementer-report.md',
    'jira-log.md',
    'map-diff.md',
    'plan-review.md',
    'plan.md',
    'requests.http',
    'review-report.md',
  ];
  const actual = fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => e.name)
    .sort();
  assert.deepEqual(actual, expected);
  for (const name of expected) {
    const text = fs.readFileSync(path.join(dir, name), 'utf8');
    assert.ok(text.length > 20, `${name} should not be empty`);
    assert.ok(/[А-Яа-яЁё]/.test(text), `${name} should contain Russian text`);
    assert.ok(text.includes('<TICKET>'), `${name} should contain a ticket placeholder`);
    assert.ok(text.includes('ЗАПОЛНИ'), `${name} should contain a fill instruction`);
    assert.ok(!text.includes('http://'), `${name} should not contain http URLs`);
    assert.ok(!text.includes('https://'), `${name} should not contain https URLs`);
    for (const kind of ['plan', 'code', 'final']) {
      assert.equal(parseVerdict(text, kind), null, `${name} should not contain a ${kind} verdict`);
    }
  }
});

test('README.md is a Russian user guide replacing the stub', () => {
  const readme = read('README.md');
  assert.ok(readme.trim().length > 1500, 'README should be substantial');
  assert.ok(/[А-Яа-яЁё]/.test(readme));
  for (const token of [
    'SDLC Deck',
    'Zed',
    'OpenCode',
    'npm test',
    'npm run dist',
    'SDLC_DECK_CONFIG',
    '%APPDATA%',
    'task/',
    'GitHub Releases',
    'DOWNLOAD',
    'https://github.com/IAMBloodSUCKER/SDLC-Deck/releases/latest',
    'templates/artifacts',
    'ЗАПОЛНИ',
  ]) {
    assert.ok(readme.includes(token), `README should mention ${token}`);
  }
  assert.ok(!readme.includes('http://'), 'README should not contain http URLs');
});
