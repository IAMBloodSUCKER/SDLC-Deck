'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const os = require('node:os');

const {
  validateKeySequence,
  buildOpenArgs,
  resolveDriverScriptPath,
  runWindowsDriver,
  deliverZed,
} = require('../main/runners/zed');

function makeFakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = {
    on() { child.stdinOn = true; },
    end(data, enc) {
      child.stdinData = data;
      child.stdinEncoding = enc;
    },
  };
  child.kill = () => { child.killed = true; };
  return child;
}

function spawnCapture(child, emitFn) {
  const calls = [];
  const fn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    if (emitFn) setImmediate(() => emitFn(child));
    return child;
  };
  fn.calls = calls;
  fn.child = child;
  return fn;
}

function zedOpenSpawn(emit) {
  const child = new EventEmitter();
  child.kill = () => { child.killed = true; };
  const calls = [];
  const fn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    if (emit) setImmediate(() => emit(child));
    return child;
  };
  fn.calls = calls;
  fn.child = child;
  return fn;
}

const tmpRoot = path.join(os.tmpdir(), 'sdlc-zed-root');
const resolvedTmpRoot = path.resolve(tmpRoot);
const taskDir = path.join(tmpRoot, 'task', 'T-1');
const promptPath = path.join(os.tmpdir(), 'sdlc-zed-prompt.md');

function baseInput(overrides = {}) {
  return {
    promptText: 'PROMPT',
    config: { zed: { command: 'zed', openArgs: ['-n', '{codeRoot}'] } },
    codeRoot: tmpRoot,
    ticket: 'T-1',
    taskDir,
    promptPath,
    ...overrides,
  };
}

function baseDeps(overrides = {}) {
  const spawn = zedOpenSpawn((child) => child.emit('close', 0));
  return {
    platform: 'win32',
    clipboard: async () => ({ ok: true }),
    isCalibrated: () => true,
    runDriver: async () => ({ ok: true }),
    spawn,
    ...overrides,
  };
}

test('validateKeySequence: rejects empty and non-array sequences', () => {
  for (const seq of [undefined, null, 'ctrl+a', 5, {}]) {
    assert.deepEqual(validateKeySequence(seq), {
      ok: false,
      errors: ['Последовательность клавиш пуста.'],
      actions: [],
    });
  }
  assert.deepEqual(validateKeySequence([]), {
    ok: false,
    errors: ['Последовательность клавиш пуста.'],
    actions: [],
  });
});

test('validateKeySequence: rejects invalid action items', () => {
  for (const item of [null, [], 'x', 5]) {
    assert.deepEqual(validateKeySequence([item]), {
      ok: false,
      errors: ['Шаг 1: некорректное описание действия.'],
      actions: [],
    });
  }
});

test('validateKeySequence: validates keys and newThread arguments', () => {
  assert.deepEqual(validateKeySequence([{ action: 'keys' }]).errors, ['Шаг 1: не заданы клавиши.']);
  assert.deepEqual(validateKeySequence([{ action: 'keys', keys: [] }]).errors, ['Шаг 1: не заданы клавиши.']);
  assert.deepEqual(validateKeySequence([{ action: 'newThread', keys: 'ctrl+n' }]).errors, ['Шаг 1: не заданы клавиши.']);
  assert.deepEqual(validateKeySequence([{ action: 'keys', keys: [42] }]).errors, ['Шаг 1: сочетание клавиш должно быть строкой.']);
  assert.deepEqual(validateKeySequence([{ action: 'keys', keys: [''] }]).errors, ['Шаг 1: Пустое сочетание клавиш.']);
  assert.deepEqual(validateKeySequence([{ action: 'keys', keys: ['   '] }]).errors, ['Шаг 1: Пустое сочетание клавиш.']);
  assert.deepEqual(validateKeySequence([{ action: 'keys', keys: ['ctrl+qq'] }]).errors, ['Шаг 1: Неизвестная клавиша: qq']);
  assert.deepEqual(validateKeySequence([{ action: 'keys', keys: ['foo+a'] }]).errors, ['Шаг 1: Неизвестный модификатор: foo']);
});

test('validateKeySequence: accepts valid actions and trims combos', () => {
  const res = validateKeySequence([
    { action: 'keys', keys: [' ctrl+a ', 'CTRL+SHIFT+F1'] },
    { action: 'newThread', keys: ['ctrl+shift+p'] },
    { action: 'pasteClipboard' },
    { action: 'sleep', ms: 0 },
    { action: 'sleep', ms: 100 },
  ]);
  assert.deepEqual(res, {
    ok: true,
    errors: [],
    actions: [
      { action: 'keys', keys: ['ctrl+a', 'CTRL+SHIFT+F1'] },
      { action: 'newThread', keys: ['ctrl+shift+p'] },
      { action: 'pasteClipboard' },
      { action: 'sleep', ms: 0 },
      { action: 'sleep', ms: 100 },
    ],
  });
});

test('validateKeySequence: validates sleep delay', () => {
  for (const ms of [-1, '5', NaN, Infinity, undefined]) {
    const res = validateKeySequence([{ action: 'sleep', ms }]);
    assert.equal(res.ok, false);
    assert.deepEqual(res.errors, ['Шаг 1: задержка должна быть неотрицательным числом.']);
    assert.deepEqual(res.actions, []);
  }
});

test('validateKeySequence: reports unknown action and step index', () => {
  assert.deepEqual(validateKeySequence([{ action: 'x' }]), {
    ok: false,
    errors: ['Шаг 1: неизвестное действие «x».'],
    actions: [],
  });
  const res = validateKeySequence([
    { action: 'pasteClipboard' },
    { action: 'keys', keys: ['ctrl+qq'] },
  ]);
  assert.equal(res.ok, false);
  assert.deepEqual(res.errors, ['Шаг 2: Неизвестная клавиша: qq']);
  assert.deepEqual(res.actions, [{ action: 'pasteClipboard' }]);
});

test('buildOpenArgs: substitutes tokens and handles non-arrays', () => {
  assert.deepEqual(buildOpenArgs('not-an-array', { codeRoot: '/r' }), []);
  assert.deepEqual(buildOpenArgs(undefined), []);
  assert.deepEqual(
    buildOpenArgs(
      ['-n', '{codeRoot}', '{ticket}', '{taskDir}', '{promptPath}', '{unknown}', '{ticket}-{codeRoot}'],
      { codeRoot: '/root', ticket: 'T-7', taskDir: '/root/task/T-7', promptPath: '/tmp/p.md' },
    ),
    ['-n', '/root', 'T-7', '/root/task/T-7', '/tmp/p.md', '{unknown}', 'T-7-/root'],
  );
  assert.deepEqual(
    buildOpenArgs(['{ticket}', '{codeRoot}'], { ticket: undefined, codeRoot: null }),
    ['', 'null'],
  );
  assert.deepEqual(buildOpenArgs([42, null, undefined, '{ticket}'], { ticket: 'T' }), ['42', 'null', 'undefined', 'T']);
});

test('resolveDriverScriptPath: maps asar to asar.unpacked', () => {
  const win = 'C:\\app\\resources\\app.asar\\main\\drivers\\send-keys-win.ps1';
  const expectedWin = 'C:\\app\\resources\\app.asar.unpacked\\main\\drivers\\send-keys-win.ps1';
  assert.equal(resolveDriverScriptPath(win), expectedWin);
  assert.equal(
    resolveDriverScriptPath('/opt/app/resources/app.asar/main/drivers/send-keys-win.ps1'),
    '/opt/app/resources/app.asar.unpacked/main/drivers/send-keys-win.ps1',
  );
  assert.equal(resolveDriverScriptPath('app.asar'), 'app.asar.unpacked');
  assert.equal(
    resolveDriverScriptPath('/app/resources/app.asar.unpacked/main/x.ps1'),
    '/app/resources/app.asar.unpacked/main/x.ps1',
  );
  assert.equal(resolveDriverScriptPath('/app/resources/app.asarx/main/x.ps1'), '/app/resources/app.asarx/main/x.ps1');
  assert.equal(resolveDriverScriptPath(''), '');
  assert.equal(resolveDriverScriptPath(null), null);
  assert.equal(resolveDriverScriptPath(42), 42);
});

test('runWindowsDriver: spawns PowerShell with sanitized default payload', async () => {
  const child = makeFakeChild();
  const spawnFn = spawnCapture(child, (c) => c.emit('close', 0));
  const res = await runWindowsDriver({
    promptText: 'SECRET PROMPT SHOULD NOT LEAK',
    spawnFn,
    scriptPath: 'C:\\tmp\\driver.ps1',
  });
  assert.deepEqual(res, { ok: true });
  assert.equal(spawnFn.calls.length, 1);
  const call = spawnFn.calls[0];
  assert.equal(call.cmd, 'powershell.exe');
  assert.deepEqual(call.args, [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'C:\\tmp\\driver.ps1',
  ]);
  assert.deepEqual(call.opts, { shell: false, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
  const sent = JSON.parse(child.stdinData);
  assert.deepEqual(sent, {
    processNames: ['Zed', 'zed'],
    focusWindow: true,
    focusDelayMs: 600,
    stepDelayMs: 150,
    actions: [],
  });
  assert.equal(child.stdinEncoding, 'utf8');
  assert.equal('promptText' in sent, false);
  assert.equal(child.stdinData.includes('SECRET'), false);
});

test('runWindowsDriver: uses default script path and default config', async () => {
  const child = makeFakeChild();
  const spawnFn = spawnCapture(child, (c) => c.emit('close', 0));
  const res = await runWindowsDriver({ spawnFn });
  assert.deepEqual(res, { ok: true });
  const call = spawnFn.calls[0];
  assert.equal(call.cmd, 'powershell.exe');
  const expectedScript = path.join(__dirname, '..', 'main', 'drivers', 'send-keys-win.ps1');
  assert.equal(call.args[5], expectedScript);
});

test('runWindowsDriver: sanitizes custom payload and delays', async () => {
  const child = makeFakeChild();
  const spawnFn = spawnCapture(child, (c) => c.emit('close', 0));
  const res = await runWindowsDriver({
    payload: {
      processNames: ['MyZed', '', 5],
      focusWindow: false,
      focusDelayMs: -1,
      stepDelayMs: '9',
      actions: [
        { action: 'keys', keys: ['a', 2] },
        { action: 'pasteClipboard' },
        { action: 'sleep', ms: '250' },
        { action: 'bad' },
        null,
        { action: 'newThread', keys: null },
      ],
    },
    spawnFn,
    scriptPath: 'X',
  });
  assert.deepEqual(res, { ok: true });
  const sent = JSON.parse(child.stdinData);
  assert.deepEqual(sent, {
    processNames: ['MyZed'],
    focusWindow: false,
    focusDelayMs: 600,
    stepDelayMs: 150,
    actions: [
      { action: 'keys', keys: ['a', '2'] },
      { action: 'pasteClipboard' },
      { action: 'sleep', ms: 250 },
      { action: 'newThread', keys: [] },
    ],
  });

  const child2 = makeFakeChild();
  const spawnFn2 = spawnCapture(child2, (c) => c.emit('close', 0));
  await runWindowsDriver({ payload: { processNames: [] }, spawnFn: spawnFn2, scriptPath: 'X' });
  assert.deepEqual(JSON.parse(child2.stdinData).processNames, ['Zed', 'zed']);

  const child3 = makeFakeChild();
  const spawnFn3 = spawnCapture(child3, (c) => c.emit('close', 0));
  await runWindowsDriver({ payload: { processNames: 'Zed' }, spawnFn: spawnFn3, scriptPath: 'X' });
  assert.deepEqual(JSON.parse(child3.stdinData).processNames, ['Zed', 'zed']);
});

test('runWindowsDriver: respects platformDrivers.win32', async () => {
  for (const [cfg, expected] of [
    [{ platformDrivers: { win32: 'pwsh' } }, 'pwsh'],
    [{ platformDrivers: { win32: 'powershell' } }, 'powershell.exe'],
    [{}, 'powershell.exe'],
    [{ platformDrivers: {} }, 'powershell.exe'],
  ]) {
    const child = makeFakeChild();
    const spawnFn = spawnCapture(child, (c) => c.emit('close', 0));
    await runWindowsDriver({ config: cfg, spawnFn, scriptPath: 'X' });
    assert.equal(spawnFn.calls[0].cmd, expected);
  }
});

test('runWindowsDriver: maps exit codes and stderr', async () => {
  {
    const child = makeFakeChild();
    const spawnFn = spawnCapture(child, (c) => {
      c.stderr.emit('data', ' focus err \n');
      c.emit('close', 2);
    });
    const res = await runWindowsDriver({ spawnFn, scriptPath: 'X' });
    assert.deepEqual(res, { ok: false, code: 'focus_failed', error: 'focus err' });
  }
  {
    const child = makeFakeChild();
    const spawnFn = spawnCapture(child, (c) => c.emit('close', 2));
    const res = await runWindowsDriver({ spawnFn, scriptPath: 'X' });
    assert.deepEqual(res, { ok: false, code: 'focus_failed', error: 'Не удалось активировать окно Zed.' });
  }
  {
    const child = makeFakeChild();
    const spawnFn = spawnCapture(child, (c) => c.emit('close', 3));
    const res = await runWindowsDriver({ spawnFn, scriptPath: 'X' });
    assert.deepEqual(res, { ok: false, code: 'process_not_found', error: 'Окно Zed не найдено.' });
  }
  {
    const child = makeFakeChild();
    const spawnFn = spawnCapture(child, (c) => {
      c.stderr.emit('data', 'no window');
      c.emit('close', 3);
    });
    const res = await runWindowsDriver({ spawnFn, scriptPath: 'X' });
    assert.deepEqual(res, { ok: false, code: 'process_not_found', error: 'no window' });
  }
  {
    const child = makeFakeChild();
    const spawnFn = spawnCapture(child, (c) => c.emit('close', 1));
    const res = await runWindowsDriver({ spawnFn, scriptPath: 'X' });
    assert.deepEqual(res, { ok: false, code: 'driver_failed', error: 'Драйвер клавиш завершился с кодом 1.' });
  }
  {
    const child = makeFakeChild();
    const spawnFn = spawnCapture(child, (c) => {
      c.stderr.emit('data', 'boom');
      c.emit('close', 1);
    });
    const res = await runWindowsDriver({ spawnFn, scriptPath: 'X' });
    assert.deepEqual(res, { ok: false, code: 'driver_failed', error: 'boom' });
  }
});

test('runWindowsDriver: handles spawn errors and invalid children', async () => {
  {
    const child = makeFakeChild();
    const spawnFn = spawnCapture(child, (c) => c.emit('error', Object.assign(new Error('no exe'), { code: 'ENOENT' })));
    const res = await runWindowsDriver({ spawnFn, scriptPath: 'X' });
    assert.deepEqual(res, { ok: false, code: 'driver_not_found', error: 'no exe' });
  }
  {
    const child = makeFakeChild();
    const spawnFn = spawnCapture(child, (c) => c.emit('error', Object.assign(new Error('denied'), { code: 'EACCES' })));
    const res = await runWindowsDriver({ spawnFn, scriptPath: 'X' });
    assert.deepEqual(res, { ok: false, code: 'driver_error', error: 'denied' });
  }
  {
    const spawnFn = () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); };
    const res = await runWindowsDriver({ spawnFn, scriptPath: 'X' });
    assert.deepEqual(res, { ok: false, code: 'driver_not_found', error: 'missing' });
  }
  {
    const spawnFn = () => { throw new Error('bad'); };
    const res = await runWindowsDriver({ spawnFn, scriptPath: 'X' });
    assert.deepEqual(res, { ok: false, code: 'driver_error', error: 'bad' });
  }
  {
    const res = await runWindowsDriver({ spawnFn: () => ({}), scriptPath: 'X' });
    assert.deepEqual(res, { ok: true });
  }
});

test('runWindowsDriver: times out and kills the child', async () => {
  const child = makeFakeChild();
  const spawnFn = spawnCapture(child, null);
  const keepAlive = setTimeout(() => {}, 200);
  try {
    const res = await runWindowsDriver({ spawnFn, scriptPath: 'X', timeoutMs: 20 });
    assert.deepEqual(res, { ok: false, code: 'driver_timeout', error: 'Таймаут работы драйвера клавиш.' });
    assert.equal(child.killed, true);
  } finally {
    clearTimeout(keepAlive);
  }
});

test('deliverZed: returns clipboard_failed when clipboard write fails', async () => {
  const message = 'Не удалось скопировать промт в буфер обмена. Проверьте утилиты буфера обмена (PowerShell/pbcopy/wl-copy/xclip).';

  const res = await deliverZed(baseInput({
    deps: baseDeps({ clipboard: async () => ({ ok: false, error: 'no clip' }) }),
  }));
  assert.deepEqual(res, {
    delivery: 'clipboard',
    ok: false,
    code: 'clipboard_failed',
    reason: 'clipboard_error',
    message,
    error: 'no clip',
    steps: [{ name: 'clipboard', status: 'failed', error: 'no clip' }],
  });

  const res2 = await deliverZed(baseInput({
    deps: baseDeps({ clipboard: async () => ({ ok: false }) }),
  }));
  assert.deepEqual(res2, {
    delivery: 'clipboard',
    ok: false,
    code: 'clipboard_failed',
    reason: 'clipboard_error',
    message,
    error: undefined,
    steps: [{ name: 'clipboard', status: 'failed', error: 'Ошибка буфера обмена' }],
  });

  const res3 = await deliverZed(baseInput({
    deps: baseDeps({ clipboard: async () => { throw new Error('clip boom'); } }),
  }));
  assert.equal(res3.ok, false);
  assert.equal(res3.code, 'clipboard_failed');
  assert.equal(res3.error, 'clip boom');
  assert.deepEqual(res3.steps, [{ name: 'clipboard', status: 'failed', error: 'clip boom' }]);

  const res4 = await deliverZed(baseInput({
    deps: baseDeps({ clipboard: async () => null }),
  }));
  assert.equal(res4.ok, true);
  assert.equal(res4.delivery, 'gui-auto');
  assert.deepEqual(res4.steps[0], { name: 'clipboard', status: 'ok' });
});

test('deliverZed: supports clipboard object dependency', async () => {
  const seen = [];
  const deps = baseDeps({
    clipboard: {
      writeClipboard: async (text, opts) => {
        seen.push([text, opts]);
        return { ok: true };
      },
    },
  });
  const res = await deliverZed(baseInput({ deps }));
  assert.equal(res.ok, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0][0], 'PROMPT');
  assert.equal(seen[0][1].platform, 'win32');
  assert.equal(typeof seen[0][1].spawnFn, 'function');
});

test('deliverZed: reports zed_not_found on async ENOENT spawn error', async () => {
  const spawn = zedOpenSpawn((child) => child.emit('error', Object.assign(new Error('open enoent'), { code: 'ENOENT' })));
  const res = await deliverZed(baseInput({ deps: baseDeps({ spawn }) }));
  assert.deepEqual(res, {
    delivery: 'clipboard',
    ok: false,
    code: 'zed_not_found',
    reason: 'spawn_error',
    message: 'Zed не найден. Укажите путь в настройках.',
    error: 'open enoent',
    steps: [
      { name: 'clipboard', status: 'ok' },
      { name: 'open-zed', status: 'failed', error: 'Zed не найден' },
    ],
  });
});

test('deliverZed: falls back to clipboard on non-ENOENT open errors', async () => {
  {
    const spawn = zedOpenSpawn((child) => child.emit('error', Object.assign(new Error('open other'), { code: 'EACCES' })));
    const res = await deliverZed(baseInput({ deps: baseDeps({ spawn }) }));
    assert.deepEqual(res, {
      delivery: 'clipboard',
      ok: true,
      reason: 'spawn_error',
      message: 'Промт в буфере. Вставь его в чат агента Zed',
      error: 'open other',
      steps: [
        { name: 'clipboard', status: 'ok' },
        { name: 'open-zed', status: 'failed', error: 'open other' },
      ],
    });
  }
  {
    const spawn = zedOpenSpawn((child) => child.emit('close', 1));
    const res = await deliverZed(baseInput({ deps: baseDeps({ spawn }) }));
    assert.deepEqual(res, {
      delivery: 'clipboard',
      ok: true,
      reason: 'zed_exit_code',
      message: 'Промт в буфере. Вставь его в чат агента Zed',
      error: 'Zed завершился с кодом 1.',
      steps: [
        { name: 'clipboard', status: 'ok' },
        { name: 'open-zed', status: 'failed', error: 'Zed завершился с кодом 1.' },
      ],
    });
  }
});

test('deliverZed: falls back on sync spawn throw without ENOENT detection', async () => {
  for (const err of [Object.assign(new Error('spawn boom'), { code: 'ENOENT' }), new Error('spawn boom')]) {
    const spawn = () => { throw err; };
    const res = await deliverZed(baseInput({ deps: baseDeps({ spawn }) }));
    assert.deepEqual(res, {
      delivery: 'clipboard',
      ok: true,
      reason: 'spawn_error',
      message: 'Промт в буфере. Вставь его в чат агента Zed',
      error: 'spawn boom',
      steps: [
        { name: 'clipboard', status: 'ok' },
        { name: 'open-zed', status: 'failed', error: 'spawn boom' },
      ],
    });
  }
});

test('deliverZed: treats non-event child as successful open', async () => {
  const res = await deliverZed(baseInput({ deps: baseDeps({ spawn: () => ({}) }) }));
  assert.equal(res.ok, true);
  assert.equal(res.delivery, 'gui-auto');
  assert.deepEqual(res.steps.slice(0, 2), [
    { name: 'clipboard', status: 'ok' },
    { name: 'open-zed', status: 'ok' },
  ]);
});

test('deliverZed: respects autoSubmit=false without calling driver', async () => {
  let driverCalled = false;
  const deps = baseDeps({
    runDriver: async () => {
      driverCalled = true;
      return { ok: true };
    },
  });
  const input = baseInput();
  input.config = { zed: { command: 'zed', openArgs: ['-n', '{codeRoot}'], autoSubmit: false } };
  const res = await deliverZed({ ...input, deps });
  assert.deepEqual(res, {
    delivery: 'clipboard',
    ok: true,
    reason: 'auto_submit_disabled',
    message: 'Промт в буфере. Вставь его в чат агента Zed',
    steps: [
      { name: 'clipboard', status: 'ok' },
      { name: 'open-zed', status: 'ok' },
      { name: 'driver', status: 'skipped' },
    ],
  });
  assert.equal(driverCalled, false);
});

test('deliverZed: runs driver regardless of calibration', async () => {
  for (const isCalibrated of [() => false, undefined, false]) {
    let driverCalled = false;
    const deps = baseDeps({
      isCalibrated,
      runDriver: async () => {
        driverCalled = true;
        return { ok: true };
      },
    });
    const res = await deliverZed(baseInput({ deps }));
    assert.equal(driverCalled, true);
    assert.deepEqual(res, {
      delivery: 'gui-auto',
      ok: true,
      message: 'Промт отправлен в Zed (GUI-автоматизация)',
      steps: [
        { name: 'clipboard', status: 'ok' },
        { name: 'open-zed', status: 'ok' },
        { name: 'keys:ctrl+shift+i', status: 'ok' },
        { name: 'newThread:ctrl+n', status: 'ok' },
        { name: 'pasteClipboard', status: 'ok' },
        { name: 'keys:enter', status: 'ok' },
      ],
    });
  }
});

test('deliverZed: skips driver on invalid keySequence', async () => {
  let driverCalled = false;
  const input = baseInput();
  input.config = { zed: { keySequence: [{ action: 'keys', keys: ['bogus'] }] } };
  const res = await deliverZed({
    ...input,
    deps: baseDeps({
      runDriver: async () => {
        driverCalled = true;
        return { ok: true };
      },
    }),
  });
  assert.deepEqual(res, {
    delivery: 'clipboard',
    ok: true,
    reason: 'invalid_key_sequence',
    message: 'Промт в буфере. Вставь его в чат агента Zed',
    error: 'Шаг 1: Неизвестная клавиша: bogus',
    steps: [
      { name: 'clipboard', status: 'ok' },
      { name: 'open-zed', status: 'ok' },
      { name: 'driver', status: 'skipped', error: 'Шаг 1: Неизвестная клавиша: bogus' },
    ],
  });
  assert.equal(driverCalled, false);
});

test('deliverZed: skips driver on unsupported platform without driver override', async () => {
  const deps = baseDeps({ platform: 'linux' });
  delete deps.runDriver;
  const res = await deliverZed(baseInput({ deps }));
  assert.deepEqual(res, {
    delivery: 'clipboard',
    ok: true,
    reason: 'unsupported_platform',
    message: 'Промт в буфере. Вставь его в чат агента Zed',
    steps: [
      { name: 'clipboard', status: 'ok' },
      { name: 'open-zed', status: 'ok' },
      { name: 'driver', status: 'skipped' },
    ],
  });
});

test('deliverZed: sends prompt via GUI automation with custom config', async () => {
  const spawn = zedOpenSpawn((child) => child.emit('close', 0));
  const runDriverCalls = [];
  const runDriver = async (a, b) => {
    runDriverCalls.push([a, b]);
    return { ok: true };
  };
  const keySequence = [
    { action: 'newThread', keys: ['ctrl+n', 'ctrl+shift+p'] },
    { action: 'pasteClipboard' },
    { action: 'sleep', ms: 50 },
    { action: 'keys', keys: ['enter'] },
  ];
  const customConfig = {
    zed: {
      command: 'C:/Zed/zed.exe',
      openArgs: ['--new-window', '{codeRoot}', '{ticket}', '{taskDir}', '{promptPath}'],
      timeoutSec: 2,
      keySequence,
    },
  };
  const input = baseInput({
    config: customConfig,
    deps: {
      ...baseDeps({ spawn, runDriver }),
      scriptPath: '/app/resources/app.asar/main/drivers/send-keys-win.ps1',
    },
  });
  const res = await deliverZed(input);
  assert.deepEqual(res, {
    delivery: 'gui-auto',
    ok: true,
    message: 'Промт отправлен в Zed (GUI-автоматизация)',
    steps: [
      { name: 'clipboard', status: 'ok' },
      { name: 'open-zed', status: 'ok' },
      { name: 'newThread:ctrl+n,ctrl+shift+p', status: 'ok' },
      { name: 'pasteClipboard', status: 'ok' },
      { name: 'sleep:50', status: 'ok' },
      { name: 'keys:enter', status: 'ok' },
    ],
  });
  assert.equal(spawn.calls.length, 1);
  const openCall = spawn.calls[0];
  assert.equal(openCall.cmd, 'C:/Zed/zed.exe');
  assert.deepEqual(openCall.args, ['--new-window', resolvedTmpRoot, 'T-1', taskDir, promptPath]);
  assert.deepEqual(openCall.opts, { shell: false, windowsHide: true, stdio: 'ignore' });

  assert.equal(runDriverCalls.length, 1);
  assert.equal(runDriverCalls[0][0], runDriverCalls[0][1]);
  const driverInput = runDriverCalls[0][0];
  assert.equal(driverInput.platform, 'win32');
  assert.equal(driverInput.spawnFn, spawn);
  assert.equal(driverInput.timeoutMs, 2000);
  assert.equal(driverInput.focusWindow, true);
  assert.equal(driverInput.focusDelayMs, 600);
  assert.equal(driverInput.stepDelayMs, 150);
  assert.equal(driverInput.scriptPath, '/app/resources/app.asar.unpacked/main/drivers/send-keys-win.ps1');
  assert.deepEqual(driverInput.payload, {
    processNames: ['Zed', 'zed'],
    focusWindow: true,
    focusDelayMs: 600,
    stepDelayMs: 150,
    actions: [
      { action: 'newThread', keys: ['ctrl+n', 'ctrl+shift+p'] },
      { action: 'pasteClipboard' },
      { action: 'sleep', ms: 50 },
      { action: 'keys', keys: ['enter'] },
    ],
  });
  assert.deepEqual(driverInput.config, {
    command: 'C:/Zed/zed.exe',
    openArgs: ['--new-window', '{codeRoot}', '{ticket}', '{taskDir}', '{promptPath}'],
    autoSubmit: true,
    newWindow: true,
    focusWindow: true,
    stepDelayMs: 150,
    focusDelayMs: 600,
    timeoutSec: 2,
    keySequence,
    platformDrivers: { win32: 'powershell', darwin: 'osascript', linux: 'xdotool' },
  });
});

test('deliverZed: uses default driver script path and default command', async () => {
  const spawn = zedOpenSpawn((child) => child.emit('close', 0));
  const calls = [];
  const runDriver = async (arg) => {
    calls.push(arg);
    return { ok: true };
  };
  const input = baseInput({ config: { zed: { openArgs: [] } }, deps: baseDeps({ spawn, runDriver }) });
  const res = await deliverZed(input);
  assert.equal(res.delivery, 'gui-auto');
  const expected = path.join(__dirname, '..', 'main', 'drivers', 'send-keys-win.ps1');
  assert.equal(calls[0].scriptPath, expected);
  assert.equal(spawn.calls[0].cmd, 'zed');
  assert.deepEqual(spawn.calls[0].args, []);
});

test('deliverZed: falls back to clipboard when driver fails', async () => {
  {
    const res = await deliverZed(baseInput({
      deps: baseDeps({ runDriver: async () => ({ ok: false, code: 'focus_failed', error: 'no focus' }) }),
    }));
    assert.deepEqual(res, {
      delivery: 'clipboard',
      ok: true,
      reason: 'focus_failed',
      message: 'Промт в буфере. Вставь его в чат агента Zed',
      error: 'no focus',
      steps: [
        { name: 'clipboard', status: 'ok' },
        { name: 'open-zed', status: 'ok' },
        { name: 'keys:ctrl+shift+i', status: 'failed', error: 'no focus' },
        { name: 'newThread:ctrl+n', status: 'failed', error: 'no focus' },
        { name: 'pasteClipboard', status: 'failed', error: 'no focus' },
        { name: 'keys:enter', status: 'failed', error: 'no focus' },
      ],
    });
  }
  {
    const res = await deliverZed(baseInput({
      deps: baseDeps({ runDriver: async () => ({ ok: false }) }),
    }));
    assert.equal(res.ok, true);
    assert.equal(res.delivery, 'clipboard');
    assert.equal(res.reason, 'driver_failed');
    assert.equal(res.error, 'Ошибка драйвера клавиш');
  }
  {
    const res = await deliverZed(baseInput({
      deps: baseDeps({ runDriver: async () => { throw new Error('driver exploded'); } }),
    }));
    assert.equal(res.delivery, 'clipboard');
    assert.equal(res.ok, true);
    assert.equal(res.reason, 'driver_error');
    assert.equal(res.error, 'driver exploded');
  }
  for (const bad of [null, 'nope']) {
    const res = await deliverZed(baseInput({
      deps: baseDeps({ runDriver: async () => bad }),
    }));
    assert.equal(res.delivery, 'clipboard');
    assert.equal(res.reason, 'driver_failed');
    assert.equal(res.error, 'Драйвер не вернул результат.');
  }
});

test('deliverZed: reports zed_timeout when open hangs', async () => {
  const spawn = zedOpenSpawn(null);
  const input = baseInput();
  input.config = { zed: { openArgs: [], timeoutSec: 0.02 } };
  const keepAlive = setTimeout(() => {}, 200);
  try {
    const res = await deliverZed({ ...input, deps: baseDeps({ spawn }) });
    assert.deepEqual(res, {
      delivery: 'clipboard',
      ok: true,
      reason: 'zed_timeout',
      message: 'Промт в буфере. Вставь его в чат агента Zed',
      error: 'Таймаут запуска Zed.',
      steps: [
        { name: 'clipboard', status: 'ok' },
        { name: 'open-zed', status: 'failed', error: 'Таймаут запуска Zed.' },
      ],
    });
    assert.equal(spawn.child.killed, true);
  } finally {
    clearTimeout(keepAlive);
  }
});
