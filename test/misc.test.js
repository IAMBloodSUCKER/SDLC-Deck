'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const assert = require('node:assert/strict');

const { writeClipboard, PS_CLIPBOARD_SCRIPT } = require('../main/runners/clipboard');
const { createSessionsStore, generateSessionId, atomicWriteFile } = require('../main/sessions');
const { createStateStore } = require('../main/state');
const { AppError, appError, toErrorPayload } = require('../main/errors');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function fakeClipboardChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = new EventEmitter();
  child.stdinData = undefined;
  child.stdinEncoding = undefined;
  child.stdin.end = (data, encoding) => {
    child.stdinData = data;
    child.stdinEncoding = encoding;
  };
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    return true;
  };
  return child;
}

test('writeClipboard: rejects non-string input', async () => {
  assert.deepEqual(await writeClipboard(123), {
    ok: false,
    error: 'Текст для буфера обмена должен быть строкой.',
  });
  assert.deepEqual(await writeClipboard(null), {
    ok: false,
    error: 'Текст для буфера обмена должен быть строкой.',
  });
});

test('writeClipboard: uses PowerShell on win32 and pipes UTF-8 input', async () => {
  const calls = [];
  let child;
  const spawnFn = (command, args, opts) => {
    calls.push([command, args, opts]);
    child = fakeClipboardChild();
    setImmediate(() => {
      child.emit('close', 0, null);
    });
    return child;
  };
  const res = await writeClipboard('hello', { platform: 'win32', spawnFn });
  assert.deepEqual(res, { ok: true });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], [
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', PS_CLIPBOARD_SCRIPT],
    { shell: false, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] },
  ]);
  assert.equal(child.stdinData, 'hello');
  assert.equal(child.stdinEncoding, 'utf8');
});

test('writeClipboard: reports trimmed stderr on failure and fallback message without stderr', async () => {
  let first;
  const spawnFirst = () => {
    first = fakeClipboardChild();
    setImmediate(() => {
      first.stderr.emit('data', Buffer.from(' bad\n'));
      first.emit('close', 1, null);
    });
    return first;
  };
  assert.deepEqual(await writeClipboard('t', { platform: 'win32', spawnFn: spawnFirst }), {
    ok: false,
    error: 'bad',
  });

  let second;
  const spawnSecond = () => {
    second = fakeClipboardChild();
    setImmediate(() => {
      second.emit('close', 1, null);
    });
    return second;
  };
  assert.deepEqual(await writeClipboard('t', { platform: 'win32', spawnFn: spawnSecond }), {
    ok: false,
    error: 'Процесс буфера обмена завершился с кодом 1',
  });
});

test('writeClipboard: handles child errors, sync spawn throws and non-event children', async () => {
  const spawnError = () => {
    const child = fakeClipboardChild();
    setImmediate(() => {
      const err = new Error('nope');
      err.code = 'ENOENT';
      child.emit('error', err);
    });
    return child;
  };
  assert.deepEqual(await writeClipboard('t', { platform: 'win32', spawnFn: spawnError }), {
    ok: false,
    error: 'nope',
  });

  assert.deepEqual(
    await writeClipboard('t', {
      platform: 'win32',
      spawnFn: () => {
        throw new Error('boom');
      },
    }),
    { ok: false, error: 'boom' },
  );

  assert.deepEqual(await writeClipboard('t', { platform: 'win32', spawnFn: () => ({}) }), {
    ok: true,
  });
});

test('writeClipboard: times out and kills the child', async () => {
  const keepAlive = setTimeout(() => {}, 200);
  try {
    const child = fakeClipboardChild();
    const res = await writeClipboard('t', {
      platform: 'win32',
      spawnFn: () => child,
      timeoutMs: 15,
    });
    assert.deepEqual(res, { ok: false, error: 'Таймаут записи в буфер обмена' });
    assert.equal(child.killed, true);
  } finally {
    clearTimeout(keepAlive);
  }
});

test('writeClipboard: uses pbcopy on darwin', async () => {
  const calls = [];
  const spawnFn = (command, args, opts) => {
    calls.push([command, args, opts]);
    const child = fakeClipboardChild();
    setImmediate(() => child.emit('close', 0, null));
    return child;
  };
  assert.deepEqual(await writeClipboard('hi', { platform: 'darwin', spawnFn }), { ok: true });
  assert.equal(calls[0][0], 'pbcopy');
  assert.deepEqual(calls[0][1], []);
});

test('writeClipboard: tries wl-copy then xclip on Linux', async () => {
  const calls = [];
  const spawnFn = (command, args) => {
    calls.push([command, args]);
    const child = fakeClipboardChild();
    setImmediate(() => {
      if (command === 'wl-copy') {
        const err = new Error('missing');
        err.code = 'ENOENT';
        child.emit('error', err);
      } else {
        child.emit('close', 0, null);
      }
    });
    return child;
  };
  assert.deepEqual(await writeClipboard('hi', { platform: 'linux', spawnFn }), { ok: true });
  assert.deepEqual(
    calls.map((c) => c[0]),
    ['wl-copy', 'xclip'],
  );
  assert.deepEqual(calls[1][1], ['-selection', 'clipboard']);
});

test('writeClipboard: returns last error when both Linux tools fail', async () => {
  const spawnError = () => {
    const child = fakeClipboardChild();
    setImmediate(() => {
      const err = new Error('e2');
      child.emit('error', err);
    });
    return child;
  };
  assert.deepEqual(
    await writeClipboard('hi', { platform: 'linux', spawnFn: spawnError }),
    { ok: false, error: 'e2' },
  );

  const spawnFail = () => {
    const child = fakeClipboardChild();
    setImmediate(() => child.emit('close', 1, null));
    return child;
  };
  assert.deepEqual(
    await writeClipboard('hi', { platform: 'linux', spawnFn: spawnFail }),
    { ok: false, error: 'Процесс буфера обмена завершился с кодом 1' },
  );

  assert.deepEqual(
    await writeClipboard('hi', {
      platform: 'linux',
      spawnFn: () => {
        throw new Error('boom');
      },
    }),
    { ok: false, error: 'boom' },
  );
});

test('sessions: stores, loads, updates and persists JSON arrays', () => {
  const dir = makeTempDir('sdlc-deck-sessions-');
  try {
    const file = path.join(dir, 'nested', 'sessions.json');
    assert.deepEqual(createSessionsStore(null).list(), []);

    const store = createSessionsStore(file);
    assert.deepEqual(store.list(), []);
    const s1 = { sessionId: 's1', ticket: 'T-1', stage: 'plan', createdAt: '2026-01-01T00:00:00.000Z' };
    const s2 = { sessionId: 's2', ticket: 'T-1', stage: 'plan', createdAt: '2026-01-02T00:00:00.000Z' };
    assert.equal(store.add(s1), s1);
    store.add(s2);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), [s1, s2]);

    const copy = store.list();
    copy.push({ sessionId: 'x' });
    assert.equal(store.list().length, 2);

    const updated = store.update('s2', { status: 'completed' });
    assert.deepEqual(updated, { ...s2, status: 'completed' });
    assert.equal(store.update('missing', { status: 'x' }), null);

    const reloaded = createSessionsStore(file);
    assert.deepEqual(reloaded.list(), [s1, { ...s2, status: 'completed' }]);

    reloaded.save([{ sessionId: 'only' }]);
    assert.deepEqual(reloaded.list(), [{ sessionId: 'only' }]);
    reloaded.save('nope');
    assert.deepEqual(reloaded.list(), [{ sessionId: 'only' }]);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), [{ sessionId: 'only' }]);

    assert.deepEqual(reloaded.load(), [{ sessionId: 'only' }]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sessions: handles corrupt, non-array and filtered files', () => {
  const dir = makeTempDir('sdlc-deck-sessions-');
  try {
    const corrupt = path.join(dir, 'corrupt.json');
    fs.writeFileSync(corrupt, '{not json', 'utf8');
    assert.deepEqual(createSessionsStore(corrupt).list(), []);

    const nonArray = path.join(dir, 'object.json');
    fs.writeFileSync(nonArray, '{"a":1}', 'utf8');
    assert.deepEqual(createSessionsStore(nonArray).list(), []);

    const mixed = path.join(dir, 'mixed.json');
    fs.writeFileSync(mixed, JSON.stringify([{ sessionId: 'a' }, null, 'x', 5, { sessionId: 'b' }]), 'utf8');
    assert.deepEqual(createSessionsStore(mixed).list(), [{ sessionId: 'a' }, { sessionId: 'b' }]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sessions: update touches the last matching entry and findLatest picks newest', () => {
  const store = createSessionsStore(null);
  store.add({ sessionId: 'dup', ticket: 'T-1', stage: 'plan', createdAt: 'a', n: 1 });
  store.add({ sessionId: 'dup', ticket: 'T-1', stage: 'plan', createdAt: 'b', n: 2 });
  const updated = store.update('dup', { done: true });
  assert.deepEqual(updated, { sessionId: 'dup', ticket: 'T-1', stage: 'plan', createdAt: 'b', n: 2, done: true });
  assert.deepEqual(store.list()[0], { sessionId: 'dup', ticket: 'T-1', stage: 'plan', createdAt: 'a', n: 1 });

  store.add({ sessionId: 'tie', ticket: 'T-2', stage: 'code', createdAt: 'same', n: 3 });
  store.add({ sessionId: 'tie2', ticket: 'T-2', stage: 'code', createdAt: 'same', n: 4 });
  store.add({ sessionId: 'other', ticket: 'T-2', stage: 'plan', createdAt: 'zzz', n: 5 });
  const latest = store.findLatest({ ticket: 'T-2', stage: 'code' });
  assert.deepEqual(latest, { sessionId: 'tie2', ticket: 'T-2', stage: 'code', createdAt: 'same', n: 4 });
  latest.n = 99;
  assert.equal(store.findLatest({ ticket: 'T-2', stage: 'code' }).n, 4);
  assert.equal(store.findLatest({ ticket: 'T-9', stage: 'code' }), null);
  assert.equal(store.findLatest(), null);
});

test('generateSessionId: builds ids from ticket, stage, time and random', () => {
  assert.equal(generateSessionId('T-1', 'plan', () => 1000, () => 'abcd'), 'oc-T-1-plan-1000-abcd');
  assert.equal(generateSessionId('T-1', 'plan', () => 1000, () => 255), 'oc-T-1-plan-1000-ff');
  assert.equal(generateSessionId('T-1', 'plan', 5, () => 'r'), 'oc-T-1-plan-5-r');
  assert.match(generateSessionId('T-1', 'p', () => 7), /^oc-T-1-p-7-[0-9a-f]+$/);
});

test('atomicWriteFile: writes content and creates parent directories', () => {
  const dir = makeTempDir('sdlc-deck-atomic-');
  try {
    const file = path.join(dir, 'a', 'b', 'file.txt');
    atomicWriteFile(file, 'one');
    assert.equal(fs.readFileSync(file, 'utf8'), 'one');
    atomicWriteFile(file, 'two');
    assert.equal(fs.readFileSync(file, 'utf8'), 'two');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('state: defaults, sanitization and persistence', () => {
  const dir = makeTempDir('sdlc-deck-state-');
  try {
    const file = path.join(dir, 'state.json');
    const store = createStateStore(file);
    assert.deepEqual(store.get(), {
      zedCalibration: { confirmed: false, lastResult: null, ts: null },
    });

    const saved = store.setZedCalibration({
      confirmed: true,
      lastResult: { ok: true, steps: [{ name: 'x' }] },
      ts: '2026-01-01T00:00:00.000Z',
    });
    assert.deepEqual(saved, {
      confirmed: true,
      lastResult: { ok: true, steps: [{ name: 'x' }] },
      ts: '2026-01-01T00:00:00.000Z',
    });

    const kept = store.setZedCalibration({ confirmed: false });
    assert.deepEqual(kept, {
      confirmed: false,
      lastResult: { ok: true, steps: [{ name: 'x' }] },
      ts: '2026-01-01T00:00:00.000Z',
    });

    assert.deepEqual(store.setZedCalibration({ lastResult: null }), {
      confirmed: false,
      lastResult: null,
      ts: '2026-01-01T00:00:00.000Z',
    });
    assert.deepEqual(store.setZedCalibration({ ts: '' }), {
      confirmed: false,
      lastResult: null,
      ts: null,
    });

    assert.deepEqual(store.setZedCalibration({ confirmed: 'true', lastResult: [1, 2], ts: 123 }), {
      confirmed: false,
      lastResult: [1, 2],
      ts: null,
    });

    const clone = store.getZedCalibration();
    clone.lastResult.push(3);
    assert.deepEqual(store.getZedCalibration().lastResult, [1, 2]);

    const full = store.save({ zedCalibration: { confirmed: true, lastResult: { a: 1 }, ts: 't' } });
    assert.deepEqual(full, { zedCalibration: { confirmed: true, lastResult: { a: 1 }, ts: 't' } });
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), full);

    const replaced = store.save({ zedCalibration: { confirmed: true } });
    assert.deepEqual(replaced, { zedCalibration: { confirmed: true, lastResult: null, ts: null } });

    const ignored = store.save('nope');
    assert.deepEqual(ignored, { zedCalibration: { confirmed: true, lastResult: null, ts: null } });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('state: reloads from disk and falls back to defaults on bad data', () => {
  const dir = makeTempDir('sdlc-deck-state-');
  try {
    const file = path.join(dir, 'state.json');
    fs.writeFileSync(file, '{oops', 'utf8');
    const store = createStateStore(file);
    assert.deepEqual(store.get(), { zedCalibration: { confirmed: false, lastResult: null, ts: null } });

    fs.writeFileSync(
      file,
      JSON.stringify({ zedCalibration: { confirmed: true, lastResult: { ok: true }, ts: 'ts1' } }),
      'utf8',
    );
    assert.deepEqual(store.reload(), {
      zedCalibration: { confirmed: true, lastResult: { ok: true }, ts: 'ts1' },
    });

    fs.writeFileSync(file, '[]', 'utf8');
    assert.deepEqual(createStateStore(file).get(), {
      zedCalibration: { confirmed: false, lastResult: null, ts: null },
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AppError: defaults, extras and reserved fields', () => {
  const plain = new AppError();
  assert.equal(plain.name, 'AppError');
  assert.equal(plain.code, 'internal_error');
  assert.equal(plain.message, 'Внутренняя ошибка');
  assert.equal(plain.isAppError, true);

  const withExtra = new AppError('my_code', 'my message', {
    a: 1,
    b: undefined,
    code: 'other',
    message: 'other',
    name: 'other',
    isAppError: false,
  });
  assert.equal(withExtra.code, 'my_code');
  assert.equal(withExtra.message, 'my message');
  assert.equal(withExtra.name, 'AppError');
  assert.equal(withExtra.isAppError, true);
  assert.equal(withExtra.a, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(withExtra, 'b'), false);

  const viaHelper = appError('c', 'm');
  assert.ok(viaHelper instanceof AppError);
  assert.equal(viaHelper.code, 'c');
});

test('toErrorPayload: maps AppError, JiraError and unknown errors', () => {
  assert.deepEqual(toErrorPayload(new AppError('c', 'm')), { code: 'c', message: 'm' });
  assert.deepEqual(toErrorPayload({ isAppError: true, code: 'c' }), { code: 'c', message: 'Ошибка' });
  assert.deepEqual(toErrorPayload({ name: 'JiraError', code: 5 }), {
    code: 'internal_error',
    message: '[object Object]',
  });
  assert.deepEqual(toErrorPayload(null), { code: 'internal_error', message: 'null' });
  assert.deepEqual(toErrorPayload(new Error('plain')), { code: 'internal_error', message: 'plain' });
  assert.deepEqual(toErrorPayload('oops'), { code: 'internal_error', message: 'oops' });
  assert.deepEqual(toErrorPayload({ isAppError: true, code: 'c', message: '' }), {
    code: 'c',
    message: 'Ошибка',
  });
  assert.deepEqual(toErrorPayload({ name: 'JiraError', code: 'jira_down', message: 'down' }), {
    code: 'jira_down',
    message: 'down',
  });
});
