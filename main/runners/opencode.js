'use strict';

const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');
const { AppError } = require('../errors');

const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD';

function stripQuotes(value) {
  if (typeof value !== 'string') return '';
  let v = value.trim();
  if (v.length >= 2 && ((v[0] === '"' && v[v.length - 1] === '"') || (v[0] === "'" && v[v.length - 1] === "'"))) {
    v = v.slice(1, -1);
  }
  return v;
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isExecutable(p, platform) {
  if (!isFile(p)) return false;
  if (platform === 'win32') return true;
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function parsePathExt(env) {
  const raw = env && typeof env.PATHEXT === 'string' && env.PATHEXT.trim()
    ? env.PATHEXT
    : DEFAULT_PATHEXT;
  const out = [];
  for (const part of raw.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const ext = trimmed.startsWith('.') ? trimmed : `.${trimmed}`;
    if (!out.includes(ext)) out.push(ext);
  }
  return out.length ? out : DEFAULT_PATHEXT.split(';');
}

function commandCandidatesInDir(dir, command, platform, env) {
  const base = path.join(dir, command);
  if (platform !== 'win32') return [base];
  const baseName = path.basename(command);
  if (/\.[A-Za-z0-9]+$/.test(baseName)) return [base];
  const exts = parsePathExt(env);
  const candidates = [];
  // Try PATHEXT variants first (e.g. zed.exe) so Windows picks the real
  // executable over extension-less shebang shims, then the exact name.
  for (const ext of exts) candidates.push(base + ext.toLowerCase());
  candidates.push(base);
  return candidates;
}

function findExecutable(command, { env = process.env, platform = process.platform } = {}) {
  const cleaned = stripQuotes(command);
  if (!cleaned || cleaned.includes('\0')) return null;
  const plat = platform || process.platform;
  const envObj = env || {};

  const hasPathSep = cleaned.includes('/') || cleaned.includes('\\') || /^[A-Za-z]:/.test(cleaned);
  if (hasPathSep) {
    const resolved = path.resolve(cleaned);
    for (const candidate of commandCandidatesInDir(path.dirname(resolved), path.basename(resolved), plat, envObj)) {
      if (isExecutable(candidate, plat)) return candidate;
    }
    return null;
  }

  const rawPath = envObj.PATH || envObj.Path || envObj.path || '';
  const sep = plat === 'win32' ? ';' : ':';
  const dirs = String(rawPath).split(sep);
  for (const rawDir of dirs) {
    const dir = stripQuotes(rawDir);
    if (!dir) continue;
    for (const candidate of commandCandidatesInDir(dir, cleaned, plat, envObj)) {
      if (isExecutable(candidate, plat)) return candidate;
    }
  }
  return null;
}

const OPENCODE_COMMAND_RE = /^opencode(-cli)?(\.(exe|cmd|bat))?$/i;

function findOpenCodeCli(command, { env = {}, platform = process.platform } = {}) {
  const cleaned = stripQuotes(command);
  if (!cleaned || cleaned.includes('\0')) return null;
  if (cleaned.includes('/') || cleaned.includes('\\') || /^[A-Za-z]:/.test(cleaned)) return null;
  const plat = platform || process.platform;
  if (!OPENCODE_COMMAND_RE.test(path.basename(cleaned))) return null;
  const envObj = env && typeof env === 'object' ? env : {};
  const candidates = [];
  if (plat === 'win32') {
    const localAppData = stripQuotes(envObj.LOCALAPPDATA || envObj.LocalAppData || '');
    const appData = stripQuotes(envObj.APPDATA || envObj.AppData || '');
    const userProfile = stripQuotes(envObj.USERPROFILE || envObj.UserProfile || '');
    const programFiles = stripQuotes(envObj.ProgramFiles || envObj['ProgramFiles'] || '');
    if (localAppData) {
      candidates.push(path.join(localAppData, 'Programs', 'ai.opencode.desktop', 'resources', 'opencode-cli.exe'));
      candidates.push(path.join(localAppData, 'Programs', 'opencode', 'opencode.exe'));
      candidates.push(path.join(localAppData, 'opencode', 'bin', 'opencode.exe'));
    }
    if (appData) {
      candidates.push(path.join(appData, 'npm', 'opencode.cmd'));
      candidates.push(path.join(appData, 'npm', 'opencode.exe'));
    }
    if (userProfile) {
      candidates.push(path.join(userProfile, '.opencode', 'bin', 'opencode.exe'));
      candidates.push(path.join(userProfile, '.bun', 'bin', 'opencode.exe'));
      candidates.push(path.join(userProfile, 'scoop', 'shims', 'opencode.exe'));
    }
    if (programFiles) candidates.push(path.join(programFiles, 'opencode', 'opencode.exe'));
  } else {
    const home = stripQuotes(envObj.HOME || '');
    if (home) {
      candidates.push(path.join(home, '.opencode', 'bin', 'opencode'));
      candidates.push(path.join(home, '.bun', 'bin', 'opencode'));
      candidates.push(path.join(home, '.local', 'bin', 'opencode'));
    }
    candidates.push('/usr/local/bin/opencode');
    candidates.push('/opt/homebrew/bin/opencode');
  }
  for (const candidate of candidates) {
    if (isExecutable(candidate, plat)) return candidate;
  }
  return null;
}

function resolveOpenCodeExecutable(command, {
  env = process.env,
  platform = process.platform,
  findExecutable: findExecOverride,
} = {}) {
  const finder = typeof findExecOverride === 'function' ? findExecOverride : findExecutable;
  const plat = platform || process.platform;
  const envObj = env || process.env;
  const found = finder(command, { env: envObj, platform: plat });
  if (found) return found;
  return findOpenCodeCli(command, { env: envObj, platform: plat });
}

const TOKEN_RE = /\{(promptPath|ticket|stage|codeRoot|taskDir|model|sessionId)\}/g;

function substituteArg(arg, vars) {
  if (typeof arg !== 'string') return '';
  const values = vars || {};
  return arg.replace(TOKEN_RE, (_m, name) => {
    const v = values[name];
    return v === undefined || v === null ? '' : String(v);
  });
}

function buildArgs({ argsTemplate, newSessionArgs, vars, newSession } = {}) {
  const out = [];
  if (Array.isArray(argsTemplate)) {
    for (const arg of argsTemplate) out.push(substituteArg(arg, vars));
  }
  if (newSession === true && Array.isArray(newSessionArgs)) {
    for (const arg of newSessionArgs) out.push(substituteArg(arg, vars));
  }
  return out;
}

function parseSessionId(output) {
  if (typeof output !== 'string' || !output) return null;
  const patterns = [
    /"?(?:sessionId|session_id)"?\s*[:=]\s*["']?([A-Za-z0-9_.:-]+)/i,
    /\b(ses_[A-Za-z0-9_-]+)/,
    /\bsession(?:\s*id)?\s*[:=]\s*["']?([A-Za-z0-9_.:-]+)/i,
  ];
  for (const re of patterns) {
    const m = output.match(re);
    if (m && m[1]) {
      const value = m[1].trim();
      if (value) return value;
    }
  }
  return null;
}

function serverUnavailableError() {
  return new AppError(
    'opencode_server_unavailable',
    'Режим server для OpenCode недоступен: API сервера не подтверждён локальной справкой. Используйте режим cli.',
  );
}

function killTree(child, { spawnFn, platform } = {}) {
  let resolveFn;
  const promise = new Promise((resolve) => { resolveFn = resolve; });
  if (!child || typeof child !== 'object') {
    resolveFn({ ok: true });
    return promise;
  }
  const plat = platform || process.platform;
  let done = false;
  let timer = null;
  const finish = () => {
    if (done) return;
    done = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    resolveFn({ ok: true });
  };
  promise.cancel = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
  timer = setTimeout(finish, plat === 'win32' ? 2500 : 2200);

  const pid = typeof child.pid === 'number' && Number.isFinite(child.pid) ? child.pid : null;

  if (plat === 'win32' && pid) {
    try {
      const spawn = typeof spawnFn === 'function' ? spawnFn : childProcess.spawn;
      const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
        shell: false,
        windowsHide: true,
        stdio: 'ignore',
      });
      if (killer && typeof killer.once === 'function') {
        killer.once('close', finish);
        killer.once('error', finish);
      } else if (killer && typeof killer.on === 'function') {
        killer.on('close', finish);
        killer.on('error', finish);
      }
    } catch {
      // fall through to child.kill below
    }
    try {
      if (typeof child.kill === 'function') child.kill();
    } catch {
      // ignore
    }
    return promise;
  }

  if (plat !== 'win32' && child.exitCode != null) {
    finish();
    return promise;
  }

  try {
    if (typeof child.kill === 'function') {
      child.kill(plat === 'win32' ? undefined : 'SIGTERM');
    }
  } catch {
    // ignore
  }

  if (typeof child.once === 'function') {
    child.once('exit', finish);
    child.once('close', finish);
    child.once('error', finish);
  } else if (typeof child.on === 'function') {
    child.on('exit', finish);
    child.on('close', finish);
    child.on('error', finish);
  } else {
    setImmediate(finish);
  }
  return promise;
}

function spawnOpenCode({
  config,
  ticket,
  stage,
  root,
  codeRoot,
  taskDir,
  promptPath,
  sessionId,
  newSession,
  model,
  spawnFn,
  env,
  platform,
  findExecutable: findExecOverride,
} = {}) {
  const cfg = config && typeof config === 'object' ? config : {};
  const oc = cfg.opencode && typeof cfg.opencode === 'object' ? cfg.opencode : {};
  if (oc.mode === 'server') {
    throw serverUnavailableError();
  }
  const plat = platform || process.platform;
  const envObj = env || process.env;
  const command = typeof oc.command === 'string' && oc.command.trim() ? oc.command.trim() : 'opencode';
  const finder = typeof findExecOverride === 'function' ? findExecOverride : resolveOpenCodeExecutable;
  const resolved = finder(command, { env: envObj, platform: plat });
  if (!resolved) {
    throw new AppError('opencode_not_found', 'OpenCode не найден, укажите путь в настройках.');
  }

  const resolvedCodeRoot = path.resolve(codeRoot || root || process.cwd());
  const cwdTemplate = typeof oc.cwd === 'string' && oc.cwd.trim() ? oc.cwd.trim() : '{codeRoot}';
  const vars = {
    promptPath: promptPath || '',
    ticket: ticket || '',
    stage: stage || '',
    codeRoot: resolvedCodeRoot,
    taskDir: taskDir || '',
    model: model || '',
    sessionId: sessionId || '',
  };
  const cwdRaw = substituteArg(cwdTemplate, vars);
  const cwd = path.resolve(resolvedCodeRoot, cwdRaw || resolvedCodeRoot);
  let cwdOk = false;
  try {
    cwdOk = fs.statSync(cwd).isDirectory();
  } catch {
    cwdOk = false;
  }
  if (!cwdOk) {
    throw new AppError('opencode_cwd_not_found', `Папка запуска OpenCode не найдена: ${cwd}`);
  }

  const args = buildArgs({
    argsTemplate: oc.argsTemplate,
    newSessionArgs: oc.newSessionArgs,
    vars,
    newSession,
  });

  const mergedEnv = { ...envObj, ...(oc.env && typeof oc.env === 'object' ? oc.env : {}) };
  const spawn = typeof spawnFn === 'function' ? spawnFn : childProcess.spawn;
  let child;
  try {
    child = spawn(resolved, args, {
      cwd,
      env: mergedEnv,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    throw new AppError('opencode_spawn_failed', `Не удалось запустить OpenCode: ${err && err.message ? err.message : String(err)}`);
  }
  if (!child) {
    throw new AppError('opencode_spawn_failed', 'Не удалось запустить OpenCode: процесс не создан.');
  }
  return { child, command: resolved, args, cwd };
}

module.exports = {
  findExecutable,
  findOpenCodeCli,
  resolveOpenCodeExecutable,
  buildArgs,
  parseSessionId,
  serverUnavailableError,
  killTree,
  spawnOpenCode,
};
