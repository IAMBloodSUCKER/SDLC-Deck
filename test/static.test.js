'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

test('index.html CSP matches main.js CSP', () => {
  const html = read('renderer/index.html');
  const mainSrc = read('main/main.js');
  const mainMatch = mainSrc.match(/const CSP = "([^"]+)";/);
  assert.ok(mainMatch, 'CSP constant should be in main.js');
  const metaMatch = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
  assert.ok(metaMatch, 'CSP meta should be in index.html');
  assert.equal(metaMatch[1], mainMatch[1]);
  assert.ok(metaMatch[1].includes("default-src 'self'"));
  assert.ok(metaMatch[1].includes("script-src 'self'"));
  assert.ok(metaMatch[1].includes("connect-src 'none'"));
  assert.ok(metaMatch[1].includes("object-src 'none'"));
});

test('index.html has 8 stage columns in order with titles and card containers', () => {
  const html = read('renderer/index.html');
  const sections = [...html.matchAll(/<section class="column" data-stage="([^"]+)">[\s\S]*?<h2>([^<]+)<\/h2>/g)]
    .map((m) => ({ id: m[1], title: m[2].trim() }));
  assert.deepEqual(sections.map((s) => s.id), [
    'brief', 'plan', 'plan-review', 'code', 'code-review', 'map', 'final', 'mr',
  ]);
  assert.deepEqual(sections.map((s) => s.title), [
    'Бриф', 'План', 'Ревью плана', 'Код', 'Ревью кода', 'Карта', 'Финал', 'MR',
  ]);
  for (const id of sections.map((s) => s.id)) {
    assert.ok(html.includes(`data-count="${id}"`), `count container for ${id}`);
    assert.ok(html.includes(`data-cards="${id}"`), `cards container for ${id}`);
  }
});

test('index.html scripts and styles are local and ordered', () => {
  const html = read('renderer/index.html');
  const srcs = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);
  assert.deepEqual(srcs, ['guide.js', 'app.js']);
  assert.ok(html.includes('<link rel="stylesheet" href="styles.css">'));
  assert.ok(html.includes('<title>SDLC Deck</title>'));
  const css = read('renderer/styles.css');
  assert.ok(css.trim().length > 0);
});

test('main.js has security flags and guards', () => {
  const src = read('main/main.js');
  for (const token of [
    'contextIsolation: true',
    'nodeIntegration: false',
    'sandbox: true',
    'webSecurity: true',
    "preload: path.join(__dirname, 'preload.js')",
    "action: 'deny'",
    'will-navigate',
    'will-attach-webview',
    'preventDefault',
    'loadFile(INDEX_HTML)',
    'onHeadersReceived',
    "'Content-Security-Policy'",
    'registerIpc(ipcMain, core)',
    'core.shutdown()',
    'SDLC_DECK_CONFIG',
    'before-quit',
    'web-contents-created',
    'pathToFileURL',
    "app.setName('sdlc-deck')",
  ]) {
    assert.ok(src.includes(token), `main.js should include ${token}`);
  }
  for (const bad of [
    'nodeIntegration: true',
    'contextIsolation: false',
    'webSecurity: false',
    'sandbox: false',
    'shell: true',
    'enableRemoteModule',
    'allowRunningInsecureContent',
    'http://',
    'https://',
  ]) {
    assert.ok(!src.includes(bad), `main.js should not include ${bad}`);
  }
});

test('app.js uses window.api and contains no forbidden constructs', () => {
  const src = read('renderer/app.js');
  assert.ok(src.trim().length > 1000);
  assert.ok(src.includes('window.api'));
  for (const bad of ['innerHTML', 'require(', 'process.', 'http://', 'https://']) {
    assert.ok(!src.includes(bad), `app.js should not include ${bad}`);
  }
});

test('guide.js exposes 6 pages with valid structure and SVGs', () => {
  const src = read('renderer/guide.js');
  for (const bad of ['innerHTML', 'require(', 'process.', 'http://', 'https://']) {
    assert.ok(!src.includes(bad), `guide.js should not include ${bad}`);
  }
  const { GUIDE_PAGES } = require('../renderer/guide.js');
  assert.ok(Array.isArray(GUIDE_PAGES));
  assert.equal(GUIDE_PAGES.length, 6);
  assert.deepEqual(GUIDE_PAGES.map((p) => p.id), [
    'start', 'basics', 'agents', 'stages', 'runners', 'safety',
  ]);
  for (const page of GUIDE_PAGES) {
    assert.equal(typeof page.title, 'string');
    assert.ok(/[А-Яа-яЁё]/.test(page.title), `title of ${page.id} should be Russian`);
    assert.ok(Array.isArray(page.blocks) && page.blocks.length > 0);
    for (const block of page.blocks) {
      assert.ok(['p', 'example', 'remember'].includes(block.type), `block type in ${page.id}`);
      assert.equal(typeof block.text, 'string');
      assert.ok(block.text.trim().length > 0);
    }
    assert.equal(typeof page.svg, 'string');
    assert.ok(page.svg.includes('<svg'));
    assert.ok(page.svg.includes('</svg>'));
  }
  const allText = JSON.stringify(GUIDE_PAGES);
  for (const keyword of ['Модель', 'Агент', 'этап', 'Zed', 'OpenCode', 'Безопасность']) {
    assert.ok(allText.includes(keyword), `guide should mention ${keyword}`);
  }
});

test('guide.js safety page documents storage paths, env vars and Jira', () => {
  const { GUIDE_PAGES } = require('../renderer/guide.js');
  const safety = GUIDE_PAGES.find((p) => p.id === 'safety');
  const text = JSON.stringify(safety);
  assert.ok(safety.title.includes('Безопасность'));
  for (const token of [
    '%APPDATA%\\sdlc-deck',
    '~/.config/sdlc-deck',
    'SDLC_DECK_CONFIG',
    'JIRA_BASE_URL',
    'JIRA_EMAIL',
    'JIRA_API_TOKEN',
    'os.tmpdir()/sdlc-deck',
    'git',
  ]) {
    assert.ok(text.includes(token.replace(/\\/g, '\\\\')) || text.includes(token), `safety page should include ${token}`);
  }
  assert.ok(text.includes('не редактирует') || text.includes('не трогает'));
});
