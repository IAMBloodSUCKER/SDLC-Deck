'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { spawnSync } = require('child_process');

const {
  appendEvent,
  readEvents,
  getOverrides,
  parseGitLine,
  readGitLog,
  getHistory,
} = require('../main/history');

function makeTempDir(prefix = 'sdlc-deck-history-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeSpawn({ stdout = '', stderr = '', code = 0, error = null, emitClose = true, onStart } = {}) {
  const calls = [];
  const childRef = { child: null, killed: false };
  const spawnFn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = { ended: false, end() { this.ended = true; } };
    child.kill = () => { childRef.killed = true; };
    childRef.child = child;
    setImmediate(() => {
      if (typeof onStart === 'function') onStart(child);
      if (error) {
        child.emit('error', error);
        return;
      }
      if (stdout) child.stdout.emit('data', Buffer.from(stdout, 'utf8'));
      if (stderr) child.stderr.emit('data', Buffer.from(stderr, 'utf8'));
      if (emitClose) child.emit('close', code);
    });
    return child;
  };
  return { spawnFn, calls, childRef };
}

test('appendEvent: creates directory, appends JSON line, sets ts and returns copy', () => {
  const dir = makeTempDir();
  try {
    const file = path.join(dir, 'nested', 'events.jsonl');
    const input = { type: 'override', ticket: 'T-1', stage: 'plan', status: 'ready' };
    const ev = appendEvent(file, input);
    assert.equal(input.ts, undefined);
    assert.equal(typeof ev.ts, 'string');
    assert.equal(ev.ticket, 'T-1');
    assert.ok(!Number.isNaN(Date.parse(ev.ts)));

    const withTs = appendEvent(file, { type: 'note', ts: '2026-01-01T00:00:00.000Z' });
    assert.equal(withTs.ts, '2026-01-01T00:00:00.000Z');

    const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
    assert.equal(lines.length, 2);
    assert.equal(JSON.parse(lines[0]).type, 'override');
    assert.equal(JSON.parse(lines[1]).ts, '2026-01-01T00:00:00.000Z');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readEvents: missing file returns [], filters ticket and computes tsMs', () => {
  const dir = makeTempDir();
  try {
    const file = path.join(dir, 'events.jsonl');
    assert.deepEqual(readEvents(file), []);

    const content = [
      '{"type":"override","ticket":"T-1","ts":"2026-01-01T00:00:00.000Z"}',
      '',
      'not json at all',
      '[]',
      'null',
      '"string"',
      '{"type":"override","ticket":"T-2","ts":"bad-date","tsMs":123}',
      '{"type":"override","ticket":"T-1","ts":"bad-date","tsMs":456}',
      '{"type":"event","ticket":"T-1"}',
    ].join('\n');
    fs.writeFileSync(file, content, 'utf8');

    const all = readEvents(file);
    assert.equal(all.length, 4);
    assert.equal(all[0].tsMs, Date.parse('2026-01-01T00:00:00.000Z'));
    assert.equal(all[1].tsMs, 123);
    assert.equal(all[2].tsMs, 456);
    assert.equal(all[3].tsMs, 0);

    const t1 = readEvents(file, { ticket: 'T-1' });
    assert.equal(t1.length, 3);
    assert.ok(t1.every((e) => e.ticket === 'T-1'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('getOverrides: keeps the last override per ticket and stage', () => {
  const dir = makeTempDir();
  try {
    const file = path.join(dir, 'events.jsonl');
    appendEvent(file, { type: 'override', ticket: 'T-1', stage: 'plan', status: 'ready' });
    appendEvent(file, { type: 'other', ticket: 'T-1', stage: 'plan', status: 'done' });
    appendEvent(file, { type: 'override', ticket: 'T-1', stage: 'plan', status: 'blocked' });
    appendEvent(file, { type: 'override', ticket: 'T-1', stage: 'code', status: 'done' });
    appendEvent(file, { type: 'override', ticket: 'T-2', stage: 'final', status: 'ready' });
    appendEvent(file, { type: 'override', stage: 'plan', status: 'ready' });

    const overrides = getOverrides(file);
    assert.equal(overrides['T-1'].plan.status, 'blocked');
    assert.equal(overrides['T-1'].code.status, 'done');
    assert.equal(overrides['T-2'].final.status, 'ready');
    assert.deepEqual(Object.keys(overrides).sort(), ['T-1', 'T-2']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('parseGitLine: parses hash, date, author, subject and keeps pipes in subject', () => {
  const parsed = parseGitLine('abc123|2026-01-02 03:04:05 +0000|Иван|Fix | pipe in subject');
  assert.equal(parsed.hash, 'abc123');
  assert.equal(parsed.date, '2026-01-02 03:04:05 +0000');
  assert.equal(parsed.author, 'Иван');
  assert.equal(parsed.subject, 'Fix | pipe in subject');
  assert.equal(parsed.tsMs, Date.parse('2026-01-02 03:04:05 +0000'));

  const badDate = parseGitLine('h|not a date|a|s');
  assert.equal(badDate.tsMs, 0);

  assert.equal(parseGitLine('no pipes here'), null);
  assert.equal(parseGitLine('h|date|author'), null);
});

test('readGitLog: invalid arguments return [] without spawning', async () => {
  let called = false;
  const spawn = () => { called = true; return null; };
  assert.deepEqual(await readGitLog({ root: '', ticket: 'T-1', spawn }), []);
  assert.deepEqual(await readGitLog({ root: 'C:\\x', ticket: '', spawn }), []);
  assert.deepEqual(await readGitLog({ spawn }), []);
  assert.equal(called, false);
});

test('readGitLog: invokes git with safe args and parses stdout', async () => {
  const { spawnFn, calls, childRef } = makeFakeSpawn({
    stdout: [
      'aaa111|2026-01-01 10:00:00 +0000|Alice|Initial',
      'bbb222|2026-01-02 11:00:00 +0000|Bob|Second | with pipe',
      '',
      'malformed line',
    ].join('\n'),
  });
  const root = path.resolve('C:\\projects\\demo');
  const items = await readGitLog({ root, ticket: 'T-1', spawn: spawnFn });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, 'git');
  assert.deepEqual(calls[0].args, [
    '-C', root, '--no-pager', 'log', '--date=iso',
    '--pretty=format:%h|%ad|%an|%s', '--', 'task/T-1',
  ]);
  assert.equal(calls[0].opts.shell, false);
  assert.equal(calls[0].opts.windowsHide, true);
  assert.deepEqual(calls[0].opts.stdio, ['ignore', 'pipe', 'pipe']);
  assert.equal(childRef.child.stdin.ended, true);
  assert.equal(items.length, 2);
  assert.equal(items[0].hash, 'aaa111');
  assert.equal(items[1].subject, 'Second | with pipe');
});

test('readGitLog: returns [] on non-zero exit, spawn error, throw or bad child', async () => {
  const code1 = makeFakeSpawn({ stdout: 'aaa|2026-01-01|A|B', code: 1 });
  assert.deepEqual(await readGitLog({ root: 'C:\\x', ticket: 'T-1', spawn: code1.spawnFn }), []);

  const errored = makeFakeSpawn({ error: new Error('ENOENT') });
  assert.deepEqual(await readGitLog({ root: 'C:\\x', ticket: 'T-1', spawn: errored.spawnFn }), []);

  const throwing = () => { throw new Error('boom'); };
  assert.deepEqual(await readGitLog({ root: 'C:\\x', ticket: 'T-1', spawn: throwing }), []);

  const badChild = () => ({});
  assert.deepEqual(await readGitLog({ root: 'C:\\x', ticket: 'T-1', spawn: badChild }), []);
});

test('readGitLog: times out and kills child', async () => {
  const { spawnFn, childRef } = makeFakeSpawn({ emitClose: false });
  const items = await readGitLog({ root: 'C:\\x', ticket: 'T-1', spawn: spawnFn, timeoutMs: 30 });
  assert.deepEqual(items, []);
  assert.equal(childRef.killed, true);
});

test('getHistory: merges event and git items sorted by tsMs, filters ticket', async () => {
  const dir = makeTempDir();
  try {
    const file = path.join(dir, 'events.jsonl');
    appendEvent(file, { type: 'override', ticket: 'T-1', stage: 'plan', ts: '2026-01-01T00:00:00.000Z' });
    appendEvent(file, { type: 'override', ticket: 'T-2', stage: 'plan', ts: '2026-01-01T00:00:00.000Z' });
    appendEvent(file, { type: 'override', ticket: 'T-1', stage: 'code', ts: '2026-01-03T00:00:00.000Z' });

    const { spawnFn } = makeFakeSpawn({
      stdout: 'abc|2026-01-02 00:00:00 +0000|Автор|Коммит',
    });
    const history = await getHistory({ eventsFile: file, root: 'C:\\x', ticket: 'T-1', spawn: spawnFn });
    assert.equal(history.length, 3);
    assert.equal(history[0].kind, 'event');
    assert.equal(history[0].stage, 'plan');
    assert.equal(history[1].kind, 'git');
    assert.equal(history[1].type, 'git');
    assert.equal(history[1].subject, 'Коммит');
    assert.equal(history[2].kind, 'event');
    assert.equal(history[2].stage, 'code');
    assert.ok(history.every((h) => h.ticket === undefined || h.ticket === 'T-1'));

    const eventsOnly = await getHistory({ eventsFile: file, ticket: 'T-1' });
    assert.equal(eventsOnly.length, 2);
    assert.ok(eventsOnly.every((h) => h.kind === 'event'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readGitLog: real git repository returns commit for task path', async () => {
  const dir = makeTempDir('sdlc-deck-git-');
  try {
    const git = (args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
    const init = git(['init', '-q']);
    if (init.error || init.status !== 0) {
      // Git is not available in this environment; skip this integration check.
      return;
    }
    const commitBase = ['-c', 'user.name=Test User', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'];
    assert.equal(git([...commitBase, 'commit', '--allow-empty', '-m', 'Initial commit']).status, 0);

    fs.mkdirSync(path.join(dir, 'task', 'T-1'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'task', 'T-1', 'brief.md'), 'brief', 'utf8');
    assert.equal(git(['add', 'task/T-1/brief.md']).status, 0);
    assert.equal(git([...commitBase, 'commit', '-m', 'Add brief']).status, 0);

    const items = await readGitLog({ root: dir, ticket: 'T-1' });
    assert.equal(items.length, 1);
    assert.equal(items[0].subject, 'Add brief');
    assert.equal(items[0].author, 'Test User');
    assert.ok(/^[0-9a-f]+$/.test(items[0].hash));
    assert.ok(items[0].tsMs > 0);

    const noTask = await readGitLog({ root: dir, ticket: 'T-999' });
    assert.deepEqual(noTask, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
