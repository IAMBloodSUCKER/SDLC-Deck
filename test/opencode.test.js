'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  findExecutable,
  findOpenCodeCli,
  resolveOpenCodeExecutable,
  buildArgs,
  parseSessionId,
  serverUnavailableError,
  killTree,
  spawnOpenCode,
} = require('../main/runners/opencode');
const { AppError } = require('../main/errors');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function touch(file) {
  fs.writeFileSync(file, '', 'utf8');
  return file;
}

test('findExecutable: resolves Windows extensions from PATHEXT', () => {
  const dir = makeTempDir('sdlc-deck-oc-fe-');
  try {
    touch(path.join(dir, 'tool.exe'));
    assert.equal(
      findExecutable(path.join(dir, 'tool'), { env: { PATH: '', PATHEXT: '.EXE' }, platform: 'win32' }),
      path.join(dir, 'tool.exe'),
    );
    assert.equal(
      findExecutable(path.join(dir, 'tool.exe'), { env: { PATH: '', PATHEXT: '.EXE' }, platform: 'win32' }),
      path.join(dir, 'tool.exe'),
    );
    assert.equal(
      findExecutable(path.join(dir, 'missing'), { env: { PATH: '', PATHEXT: '.EXE' }, platform: 'win32' }),
      null,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('findExecutable: handles extension-less files and quoted paths on Windows', () => {
  const dir = makeTempDir('sdlc-deck-oc-fe-');
  try {
    touch(path.join(dir, 'tool'));
    assert.equal(
      findExecutable(`  "${path.join(dir, 'tool')}"  `, { env: {}, platform: 'win32' }),
      path.join(dir, 'tool'),
    );
    assert.equal(
      findExecutable(`'${path.join(dir, 'tool')}'`, { env: {}, platform: 'win32' }),
      path.join(dir, 'tool'),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('findExecutable: rejects empty and NUL-containing commands', () => {
  assert.equal(findExecutable('', { env: {}, platform: 'win32' }), null);
  assert.equal(findExecutable('   ', { env: {}, platform: 'win32' }), null);
  assert.equal(findExecutable(null, { env: {}, platform: 'win32' }), null);
  assert.equal(findExecutable(undefined, { env: {}, platform: 'win32' }), null);
  assert.equal(findExecutable(42, { env: {}, platform: 'win32' }), null);
  assert.equal(findExecutable('a\0b', { env: {}, platform: 'win32' }), null);
});

test('findExecutable: searches PATH / Path / path and skips empty or quoted dirs', () => {
  const dir = makeTempDir('sdlc-deck-oc-fe-');
  const other = makeTempDir('sdlc-deck-oc-fe-');
  try {
    touch(path.join(dir, 'tool.exe'));
    assert.equal(
      findExecutable('tool', { env: { PATH: dir, PATHEXT: '.EXE' }, platform: 'win32' }),
      path.join(dir, 'tool.exe'),
    );
    assert.equal(
      findExecutable('tool', { env: { Path: dir, PATHEXT: '.EXE' }, platform: 'win32' }),
      path.join(dir, 'tool.exe'),
    );
    assert.equal(
      findExecutable('tool', { env: { path: dir, PATHEXT: '.EXE' }, platform: 'win32' }),
      path.join(dir, 'tool.exe'),
    );
    assert.equal(
      findExecutable('tool', {
        env: { PATH: `;${other};"${dir}";;`, PATHEXT: '.EXE' },
        platform: 'win32',
      }),
      path.join(dir, 'tool.exe'),
    );
    assert.equal(
      findExecutable('tool', { env: { PATH: other, PATHEXT: '.EXE' }, platform: 'win32' }),
      null,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
  }
});

test('findExecutable: explicit extension restricts to exact file and default PATHEXT applies', () => {
  const dir = makeTempDir('sdlc-deck-oc-fe-');
  try {
    touch(path.join(dir, 'tool.cmd'));
    assert.equal(
      findExecutable('tool.cmd', { env: { PATH: dir, PATHEXT: '.EXE' }, platform: 'win32' }),
      path.join(dir, 'tool.cmd'),
    );
    assert.equal(
      findExecutable('tool', { env: { PATH: dir }, platform: 'win32' }),
      path.join(dir, 'tool.cmd'),
    );
    assert.equal(
      findExecutable('tool', { env: { PATH: dir, PATHEXT: '.EXE' }, platform: 'win32' }),
      null,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('findExecutable: path-separator commands are not searched in PATH', () => {
  const dir = makeTempDir('sdlc-deck-oc-fe-');
  try {
    touch(path.join(dir, 'tool.exe'));
    assert.equal(
      findExecutable('./tool', { env: { PATH: dir, PATHEXT: '.EXE' }, platform: 'win32' }),
      null,
    );
    assert.equal(
      findExecutable('C:\\nope\\tool', { env: { PATH: dir, PATHEXT: '.EXE' }, platform: 'win32' }),
      null,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('findExecutable: non-Windows requires executable permission and colon-separated PATH', { skip: process.platform === 'win32' }, () => {
  const dir = makeTempDir('sdlc-deck-oc-fe-');
  const other = makeTempDir('sdlc-deck-oc-fe-');
  try {
    const bin = touch(path.join(dir, 'tool'));
    fs.chmodSync(bin, 0o644);
    assert.equal(
      findExecutable('tool', { env: { PATH: dir }, platform: 'linux' }),
      null,
    );
    fs.chmodSync(bin, 0o755);
    assert.equal(
      findExecutable('tool', { env: { PATH: `${other}:${dir}` }, platform: 'linux' }),
      bin,
    );
    assert.equal(
      findExecutable('missing', { env: { PATH: dir }, platform: 'linux' }),
      null,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
  }
});

test('findExecutable: prefers PATHEXT variant over extension-less file on Windows', () => {
  const dir = makeTempDir('sdlc-deck-oc-ext-');
  try {
    touch(path.join(dir, 'zed'));
    touch(path.join(dir, 'zed.exe'));
    assert.equal(
      findExecutable(path.join(dir, 'zed'), { env: { PATH: '', PATHEXT: '.EXE' }, platform: 'win32' }),
      path.join(dir, 'zed.exe'),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('findOpenCodeCli: finds CLI bundled with OpenCode GUI', () => {
  const local = makeTempDir('sdlc-deck-oc-local-');
  try {
    const cli = path.join(local, 'Programs', 'ai.opencode.desktop', 'resources', 'opencode-cli.exe');
    fs.mkdirSync(path.dirname(cli), { recursive: true });
    touch(cli);
    const env = { LOCALAPPDATA: local, PATH: '', PATHEXT: '.EXE' };
    assert.equal(findOpenCodeCli('opencode', { env, platform: 'win32' }), cli);
    assert.equal(
      resolveOpenCodeExecutable('opencode', {
        env,
        platform: 'win32',
        findExecutable: () => null,
      }),
      cli,
    );
    assert.equal(findOpenCodeCli('my-oc', { env, platform: 'win32' }), null);
    assert.equal(findOpenCodeCli(cli, { env, platform: 'win32' }), null);
    assert.equal(findOpenCodeCli('opencode', { env: {}, platform: 'win32' }), null);
  } finally {
    fs.rmSync(local, { recursive: true, force: true });
  }
});

test('resolveOpenCodeExecutable: uses finder result before fallback', () => {
  const calls = [];
  const result = resolveOpenCodeExecutable('opencode', {
    env: { LOCALAPPDATA: 'x' },
    platform: 'win32',
    findExecutable: (cmd, opts) => {
      calls.push([cmd, opts]);
      return 'found-oc';
    },
  });
  assert.equal(result, 'found-oc');
  assert.deepEqual(calls, [['opencode', { env: { LOCALAPPDATA: 'x' }, platform: 'win32' }]]);
});

test('buildArgs: substitutes supported tokens and preserves unknown braces', () => {
  const args = buildArgs({
    argsTemplate: [
      'run',
      '--prompt={promptPath}',
      '--ticket={ticket}',
      '--stage={stage}',
      '--root={codeRoot}',
      '--model={model}',
      '--session={sessionId}',
      '--unknown={foo}',
    ],
    vars: {
      promptPath: '/tmp/p.md',
      ticket: 'T-1',
      stage: 'plan',
      codeRoot: '/repo',
      model: 'm1',
      sessionId: 'ses_1',
    },
  });
  assert.deepEqual(args, [
    'run',
    '--prompt=/tmp/p.md',
    '--ticket=T-1',
    '--stage=plan',
    '--root=/repo',
    '--model=m1',
    '--session=ses_1',
    '--unknown={foo}',
  ]);
});

test('buildArgs: handles non-arrays, non-string args, and missing vars', () => {
  assert.deepEqual(buildArgs({ argsTemplate: 'nope', vars: {} }), []);
  assert.deepEqual(buildArgs(), []);
  assert.deepEqual(
    buildArgs({
      argsTemplate: [123, null, 'a={ticket}', 'b={model}', 'c={stage}'],
      vars: { ticket: 'T-1', stage: undefined, model: null },
    }),
    ['', '', 'a=T-1', 'b=', 'c='],
  );
});

test('buildArgs: appends newSessionArgs only when newSession is exactly true', () => {
  const base = {
    argsTemplate: ['run', '{ticket}'],
    newSessionArgs: ['--new-session', '--tag={ticket}'],
    vars: { ticket: 'T-1' },
  };
  assert.deepEqual(buildArgs({ ...base, newSession: true }), [
    'run',
    'T-1',
    '--new-session',
    '--tag=T-1',
  ]);
  assert.deepEqual(buildArgs({ ...base, newSession: false }), ['run', 'T-1']);
  assert.deepEqual(buildArgs({ ...base }), ['run', 'T-1']);
  assert.deepEqual(
    buildArgs({ ...base, newSession: true, newSessionArgs: 'nope' }),
    ['run', 'T-1'],
  );
});

test('parseSessionId: extracts session ids from common outputs', () => {
  assert.equal(parseSessionId('sessionId: abc'), 'abc');
  assert.equal(parseSessionId('session_id="xyz-1"'), 'xyz-1');
  assert.equal(parseSessionId('{"sessionId": "q"}'), 'q');
  assert.equal(parseSessionId('created ses_AbC-123 done'), 'ses_AbC-123');
  assert.equal(parseSessionId('Session ID: foo.bar:baz'), 'foo.bar:baz');
  assert.equal(parseSessionId('session: s1'), 's1');
  assert.equal(parseSessionId('no identifiers here'), null);
  assert.equal(parseSessionId(''), null);
  assert.equal(parseSessionId(null), null);
  assert.equal(parseSessionId(123), null);
  assert.equal(parseSessionId('ses_first sessionId: second'), 'second');
});

test('serverUnavailableError: returns AppError with expected code and message', () => {
  const err = serverUnavailableError();
  assert.ok(err instanceof AppError);
  assert.equal(err.code, 'opencode_server_unavailable');
  assert.equal(
    err.message,
    'Режим server для OpenCode недоступен: API сервера не подтверждён локальной справкой. Используйте режим cli.',
  );
});

test('killTree: returns ok immediately for non-process values', async () => {
  assert.deepEqual(await killTree(null), { ok: true });
  assert.deepEqual(await killTree('x'), { ok: true });
  assert.deepEqual(await killTree(42), { ok: true });
});

test('killTree: finishes immediately on non-Windows when process already exited', async () => {
  let killed = false;
  const child = {
    exitCode: 0,
    kill() {
      killed = true;
    },
  };
  assert.deepEqual(await killTree(child, { platform: 'linux' }), { ok: true });
  assert.equal(killed, false);
});

test('killTree: sends SIGTERM on non-Windows and resolves after exit', async () => {
  const calls = [];
  const child = new EventEmitter();
  child.exitCode = null;
  child.pid = 123;
  child.kill = (...args) => {
    calls.push(args);
  };
  const promise = killTree(child, { platform: 'linux' });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, [['SIGTERM']]);
  child.emit('exit', null, 'SIGTERM');
  assert.deepEqual(await promise, { ok: true });
});

test('killTree: invokes taskkill on Windows and resolves after killer closes', async () => {
  const calls = [];
  let killer;
  const spawnFn = (command, args, opts) => {
    calls.push([command, args, opts]);
    killer = new EventEmitter();
    return killer;
  };
  const child = new EventEmitter();
  child.pid = 4242;
  child.exitCode = null;
  let childKilled = false;
  child.kill = () => {
    childKilled = true;
  };
  const promise = killTree(child, { spawnFn, platform: 'win32' });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], [
    'taskkill',
    ['/pid', '4242', '/T', '/F'],
    { shell: false, windowsHide: true, stdio: 'ignore' },
  ]);
  assert.equal(childKilled, true);
  await new Promise((r) => setImmediate(r));
  killer.emit('close', 0);
  assert.deepEqual(await promise, { ok: true });
});

test('killTree: resolves when taskkill emits an error and supports cancel', async () => {
  let killer;
  const spawnFn = () => {
    killer = new EventEmitter();
    return killer;
  };
  const child = new EventEmitter();
  child.pid = 99;
  child.exitCode = null;
  child.kill = () => {};
  const promise = killTree(child, { spawnFn, platform: 'win32' });
  assert.equal(typeof promise.cancel, 'function');
  promise.cancel();
  await new Promise((r) => setImmediate(r));
  killer.emit('error', new Error('boom'));
  assert.deepEqual(await promise, { ok: true });
});

test('killTree: resolves on Windows child close without pid', async () => {
  const child = new EventEmitter();
  child.exitCode = null;
  child.kill = () => {};
  let spawnCalled = false;
  const promise = killTree(child, {
    spawnFn: () => {
      spawnCalled = true;
      return new EventEmitter();
    },
    platform: 'win32',
  });
  assert.equal(spawnCalled, false);
  await new Promise((r) => setImmediate(r));
  child.emit('close', 0, null);
  assert.deepEqual(await promise, { ok: true });
});

test('spawnOpenCode: rejects server mode', () => {
  assert.throws(
    () => spawnOpenCode({ config: { opencode: { mode: 'server' } } }),
    (err) => err instanceof AppError && err.code === 'opencode_server_unavailable',
  );
});

test('spawnOpenCode: reports missing executable', () => {
  assert.throws(
    () =>
      spawnOpenCode({
        config: { opencode: { mode: 'cli', command: 'opencode' } },
        findExecutable: () => null,
      }),
    (err) =>
      err instanceof AppError &&
      err.code === 'opencode_not_found' &&
      err.message === 'OpenCode не найден, укажите путь в настройках.',
  );
});

test('spawnOpenCode: reports missing cwd', () => {
  const dir = makeTempDir('sdlc-deck-oc-cwd-');
  try {
    const missing = path.join(dir, 'nope');
    assert.throws(
      () =>
        spawnOpenCode({
          config: { opencode: { mode: 'cli', command: 'oc', cwd: '{codeRoot}/nope' } },
          codeRoot: dir,
          findExecutable: () => 'resolved-oc',
          spawnFn: () => new EventEmitter(),
        }),
      (err) =>
        err instanceof AppError &&
        err.code === 'opencode_cwd_not_found' &&
        err.message === `Папка запуска OpenCode не найдена: ${missing}`,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('spawnOpenCode: builds args, env, cwd and spawns without shell', () => {
  const dir = makeTempDir('sdlc-deck-oc-spawn-');
  try {
    fs.mkdirSync(path.join(dir, 'sub'));
    const finderCalls = [];
    const spawnCalls = [];
    const child = new EventEmitter();
    const env = { PATH: 'x', KEEP: '1' };
    const result = spawnOpenCode({
      config: {
        opencode: {
          mode: 'cli',
          command: ' my-oc ',
          argsTemplate: ['run', '--file', '{promptPath}', '--ticket', '{ticket}', '--foo={unknown}'],
          newSessionArgs: ['--new-session', '--tag={ticket}'],
          cwd: '{codeRoot}/sub',
          env: { FOO: 'BAR' },
        },
      },
      root: dir,
      codeRoot: dir,
      ticket: 'T-1',
      stage: 'plan',
      taskDir: path.join(dir, 'task', 'T-1'),
      promptPath: '/tmp/p.md',
      sessionId: 'ses_1',
      model: 'm1',
      newSession: true,
      platform: 'win32',
      env,
      findExecutable: (cmd, opts) => {
        finderCalls.push([cmd, opts]);
        return 'resolved-oc';
      },
      spawnFn: (command, args, opts) => {
        spawnCalls.push([command, args, opts]);
        return child;
      },
    });
    assert.deepEqual(finderCalls, [['my-oc', { env, platform: 'win32' }]]);
    assert.equal(spawnCalls.length, 1);
    const expectedArgs = [
      'run',
      '--file',
      '/tmp/p.md',
      '--ticket',
      'T-1',
      '--foo={unknown}',
      '--new-session',
      '--tag=T-1',
    ];
    const expectedOpts = {
      cwd: path.resolve(dir, 'sub'),
      env: { PATH: 'x', KEEP: '1', FOO: 'BAR' },
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    };
    assert.equal(spawnCalls[0][0], 'resolved-oc');
    assert.deepEqual(spawnCalls[0][1], expectedArgs);
    assert.deepEqual(spawnCalls[0][2], expectedOpts);
    assert.deepEqual(result, {
      child,
      command: 'resolved-oc',
      args: expectedArgs,
      cwd: path.resolve(dir, 'sub'),
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('spawnOpenCode: uses defaults and omits newSessionArgs unless true', () => {
  const dir = makeTempDir('sdlc-deck-oc-def-');
  try {
    const calls = [];
    spawnOpenCode({
      config: { opencode: { mode: 'cli', argsTemplate: ['run', '{model}'] } },
      codeRoot: dir,
      findExecutable: (cmd) => (cmd === 'opencode' ? 'oc-bin' : null),
      spawnFn: (command, args, opts) => {
        calls.push([command, args, opts]);
        return new EventEmitter();
      },
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], 'oc-bin');
    assert.deepEqual(calls[0][1], ['run', '']);
    assert.equal(calls[0][2].cwd, path.resolve(dir));
    assert.deepEqual(calls[0][2].stdio, ['ignore', 'pipe', 'pipe']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('spawnOpenCode: wraps synchronous spawn failures', () => {
  const dir = makeTempDir('sdlc-deck-oc-throw-');
  try {
    assert.throws(
      () =>
        spawnOpenCode({
          config: { opencode: { mode: 'cli', argsTemplate: [] } },
          codeRoot: dir,
          findExecutable: () => 'oc-bin',
          spawnFn: () => {
            throw new Error('boom');
          },
        }),
      (err) =>
        err instanceof AppError &&
        err.code === 'opencode_spawn_failed' &&
        err.message === 'Не удалось запустить OpenCode: boom',
    );
    assert.throws(
      () =>
        spawnOpenCode({
          config: { opencode: { mode: 'cli', argsTemplate: [] } },
          codeRoot: dir,
          findExecutable: () => 'oc-bin',
          spawnFn: () => null,
        }),
      (err) =>
        err instanceof AppError &&
        err.code === 'opencode_spawn_failed' &&
        err.message === 'Не удалось запустить OpenCode: процесс не создан.',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
