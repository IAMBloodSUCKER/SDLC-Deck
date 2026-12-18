'use strict';

const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');
const { DEFAULT_CONFIG, deepMerge, clone } = require('../config');
const { writeClipboard } = require('./clipboard');

const MODIFIERS = new Set([
  'ctrl', 'control', 'shift', 'alt', 'option', 'meta', 'win', 'cmd', 'command', 'super',
]);

const NAMED_KEYS = new Set([
  'enter', 'return', 'esc', 'escape', 'tab', 'space', 'backspace', 'delete', 'del',
  'insert', 'ins', 'home', 'end', 'pageup', 'pgup', 'pagedown', 'pgdn',
  'up', 'down', 'left', 'right', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright',
  'minus', 'equal', 'comma', 'period', 'slash', 'backtick', 'semicolon', 'quote',
  'lbracket', 'rbracket', 'backslash',
]);

const SYMBOL_KEYS = new Set(['-', '=', ',', '.', '/', '`', ';', "'", '[', ']', '\\']);

function isValidKeyName(name) {
  if (!name) return false;
  const lower = name.toLowerCase();
  if (NAMED_KEYS.has(lower)) return true;
  if (/^f([1-9]|1[0-2])$/.test(lower)) return true;
  if (lower.length === 1) {
    if (/[a-z0-9]/.test(lower)) return true;
    if (SYMBOL_KEYS.has(lower)) return true;
  }
  return false;
}

function validateCombo(combo) {
  if (typeof combo !== 'string' || !combo.trim()) {
    return 'Пустое сочетание клавиш.';
  }
  const parts = combo.split('+').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return 'Пустое сочетание клавиш.';
  const keyName = parts[parts.length - 1];
  if (!isValidKeyName(keyName)) {
    return `Неизвестная клавиша: ${keyName}`;
  }
  for (let i = 0; i < parts.length - 1; i++) {
    if (!MODIFIERS.has(parts[i].toLowerCase())) {
      return `Неизвестный модификатор: ${parts[i]}`;
    }
  }
  return null;
}

function validateKeySequence(seq) {
  const errors = [];
  const actions = [];
  if (!Array.isArray(seq) || seq.length === 0) {
    errors.push('Последовательность клавиш пуста.');
    return { ok: false, errors, actions };
  }
  for (let i = 0; i < seq.length; i++) {
    const item = seq[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(`Шаг ${i + 1}: некорректное описание действия.`);
      continue;
    }
    const action = item.action;
    if (action === 'keys' || action === 'newThread') {
      if (!Array.isArray(item.keys) || item.keys.length === 0) {
        errors.push(`Шаг ${i + 1}: не заданы клавиши.`);
        continue;
      }
      let stepOk = true;
      const keys = [];
      for (const combo of item.keys) {
        if (typeof combo !== 'string') {
          errors.push(`Шаг ${i + 1}: сочетание клавиш должно быть строкой.`);
          stepOk = false;
          continue;
        }
        const err = validateCombo(combo);
        if (err) {
          errors.push(`Шаг ${i + 1}: ${err}`);
          stepOk = false;
        } else {
          keys.push(combo.trim());
        }
      }
      if (stepOk && keys.length) actions.push({ action, keys });
    } else if (action === 'pasteClipboard') {
      actions.push({ action: 'pasteClipboard' });
    } else if (action === 'sleep') {
      if (typeof item.ms !== 'number' || !Number.isFinite(item.ms) || item.ms < 0) {
        errors.push(`Шаг ${i + 1}: задержка должна быть неотрицательным числом.`);
        continue;
      }
      actions.push({ action: 'sleep', ms: item.ms });
    } else {
      errors.push(`Шаг ${i + 1}: неизвестное действие «${String(action)}».`);
    }
  }
  const ok = errors.length === 0 && actions.length > 0;
  return { ok, errors, actions };
}

function substituteTemplate(text, vars) {
  if (typeof text !== 'string') return '';
  const values = vars || {};
  return text
    .split('{codeRoot}').join(values.codeRoot !== undefined ? String(values.codeRoot) : '')
    .split('{ticket}').join(values.ticket !== undefined ? String(values.ticket) : '')
    .split('{taskDir}').join(values.taskDir !== undefined ? String(values.taskDir) : '')
    .split('{promptPath}').join(values.promptPath !== undefined ? String(values.promptPath) : '');
}

function buildOpenArgs(template, vars) {
  const list = Array.isArray(template) ? template : [];
  return list.map((arg) => substituteTemplate(String(arg), vars));
}

function resolveDriverScriptPath(p) {
  if (typeof p !== 'string' || !p) return p;
  if (p.includes('.asar.unpacked')) return p;
  return p.replace(/\.asar(?=[\\/]|$)/, '.asar.unpacked');
}

function defaultScriptPath() {
  return path.join(__dirname, '..', 'drivers', 'send-keys-win.ps1');
}

function cleanPayload(input) {
  const src = input && input.payload && typeof input.payload === 'object' ? input.payload : input;
  const processNames = Array.isArray(src && src.processNames)
    ? src.processNames.filter((n) => typeof n === 'string' && n).map((n) => n)
    : ['Zed', 'zed'];
  const focusDelayMs = typeof src.focusDelayMs === 'number' && Number.isFinite(src.focusDelayMs) && src.focusDelayMs >= 0
    ? src.focusDelayMs : 600;
  const stepDelayMs = typeof src.stepDelayMs === 'number' && Number.isFinite(src.stepDelayMs) && src.stepDelayMs >= 0
    ? src.stepDelayMs : 150;
  const actions = Array.isArray(src.actions) ? src.actions.map((a) => {
    if (!a || typeof a !== 'object') return null;
    if (a.action === 'keys' || a.action === 'newThread') {
      return { action: a.action, keys: Array.isArray(a.keys) ? a.keys.map(String) : [] };
    }
    if (a.action === 'pasteClipboard') return { action: 'pasteClipboard' };
    if (a.action === 'sleep') return { action: 'sleep', ms: Number(a.ms) || 0 };
    return null;
  }).filter(Boolean) : [];
  return {
    processNames: processNames.length ? processNames : ['Zed', 'zed'],
    focusWindow: src.focusWindow !== false,
    focusDelayMs,
    stepDelayMs,
    actions,
  };
}

function runWindowsDriver(input) {
  return new Promise((resolve) => {
    const opts = input && typeof input === 'object' ? input : {};
    const cfg = opts.config || {};
    const platformDrivers = (cfg && cfg.platformDrivers) || DEFAULT_CONFIG.zed.platformDrivers;
    const rawCommand = (platformDrivers && platformDrivers.win32) || 'powershell';
    const command = rawCommand === 'powershell' ? 'powershell.exe' : rawCommand;
    const scriptPath = opts.scriptPath || defaultScriptPath();
    const spawnFn = typeof opts.spawnFn === 'function' ? opts.spawnFn : childProcess.spawn;
    const timeoutMs = typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 ? opts.timeoutMs : 30000;
    const payload = cleanPayload(opts);

    let child;
    try {
      child = spawnFn(
        command,
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
        { shell: false, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] },
      );
    } catch (err) {
      resolve({
        ok: false,
        code: err && err.code === 'ENOENT' ? 'driver_not_found' : 'driver_error',
        error: err && err.message ? err.message : String(err),
      });
      return;
    }
    if (!child || typeof child.on !== 'function') {
      resolve({ ok: true });
      return;
    }

    let settled = false;
    let stderr = '';
    let timer = null;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(res);
    };

    if (child.stderr && typeof child.stderr.on === 'function') {
      child.stderr.on('data', (chunk) => {
        if (stderr.length < 2000) stderr += String(chunk);
      });
    } else if (child.stderr && typeof child.stderr.resume === 'function') {
      child.stderr.resume();
    }

    child.on('error', (err) => {
      finish({
        ok: false,
        code: err && err.code === 'ENOENT' ? 'driver_not_found' : 'driver_error',
        error: err && err.message ? err.message : String(err),
      });
    });
    child.on('close', (code) => {
      if (code === 0) {
        finish({ ok: true });
      } else if (code === 2) {
        finish({ ok: false, code: 'focus_failed', error: stderr.trim() || 'Не удалось активировать окно Zed.' });
      } else if (code === 3) {
        finish({ ok: false, code: 'process_not_found', error: stderr.trim() || 'Окно Zed не найдено.' });
      } else {
        finish({ ok: false, code: 'driver_failed', error: stderr.trim() || `Драйвер клавиш завершился с кодом ${code}.` });
      }
    });

    try {
      if (child.stdin && typeof child.stdin.on === 'function') {
        child.stdin.on('error', () => {});
      }
      if (child.stdin && typeof child.stdin.end === 'function') {
        // Only fixed actions/delays/process names are sent — never prompt text.
        child.stdin.end(JSON.stringify(payload), 'utf8');
      }
    } catch {
      // error/close handlers report failures
    }

    timer = setTimeout(() => {
      try {
        if (typeof child.kill === 'function') child.kill();
      } catch {
        // ignore
      }
      finish({ ok: false, code: 'driver_timeout', error: 'Таймаут работы драйвера клавиш.' });
    }, timeoutMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  });
}

function spawnZedOpen(spawnFn, command, args, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnFn(command, args, { shell: false, windowsHide: true, stdio: 'ignore' });
    } catch (err) {
      resolve({ ok: false, reason: 'spawn_error', code: err && err.code, error: err && err.message ? err.message : String(err) });
      return;
    }
    if (!child || typeof child.on !== 'function') {
      resolve({ ok: true });
      return;
    }
    let settled = false;
    let timer = null;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(res);
    };
    child.on('error', (err) => {
      const enoent = err && err.code === 'ENOENT';
      finish({
        ok: false,
        reason: enoent ? 'spawn_error' : 'spawn_error',
        enoent,
        code: err && err.code,
        error: err && err.message ? err.message : String(err),
      });
    });
    child.on('close', (code) => {
      if (code === 0) finish({ ok: true });
      else finish({ ok: false, reason: 'zed_exit_code', code, error: `Zed завершился с кодом ${code}.` });
    });
    timer = setTimeout(() => {
      try {
        if (typeof child.kill === 'function') child.kill();
      } catch {
        // ignore
      }
      finish({ ok: false, reason: 'zed_timeout', error: 'Таймаут запуска Zed.' });
    }, typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : 30000);
    if (timer && typeof timer.unref === 'function') timer.unref();
  });
}

function stepNamesFor(actions) {
  const steps = [];
  for (const action of actions) {
    if (action.action === 'keys' || action.action === 'newThread') {
      steps.push(`${action.action}:${(action.keys || []).join(',')}`);
    } else if (action.action === 'sleep') {
      steps.push(`sleep:${action.ms}`);
    } else {
      steps.push(String(action.action));
    }
  }
  return steps;
}

function makeSteps(names, status, error) {
  return names.map((name) => {
    const step = { name, status };
    if (error && status === 'failed') step.error = error;
    return step;
  });
}

async function deliverZed(input = {}) {
  const { promptText, config, codeRoot, ticket, taskDir, promptPath } = input;
  const deps = input.deps && typeof input.deps === 'object' ? input.deps : {};
  const platform = deps.platform || process.platform;
  const zedCfg = deepMerge(DEFAULT_CONFIG.zed, (config && config.zed) || {});
  const spawnFn = typeof deps.spawn === 'function'
    ? deps.spawn
    : (typeof deps.spawnFn === 'function' ? deps.spawnFn : childProcess.spawn);
  const steps = [];

  const clipboardFn = typeof deps.clipboard === 'function'
    ? deps.clipboard
    : (deps.clipboard && typeof deps.clipboard.writeClipboard === 'function'
      ? (text) => deps.clipboard.writeClipboard(text, { platform, spawnFn })
      : (text) => writeClipboard(text, { platform, spawnFn }));

  let clipRes;
  try {
    clipRes = await clipboardFn(promptText);
  } catch (err) {
    clipRes = { ok: false, error: err && err.message ? err.message : String(err) };
  }
  if (clipRes === undefined || clipRes === null) clipRes = { ok: true };
  if (clipRes && clipRes.ok === false) {
    steps.push({ name: 'clipboard', status: 'failed', error: clipRes.error || 'Ошибка буфера обмена' });
    return {
      delivery: 'clipboard',
      ok: false,
      code: 'clipboard_failed',
      reason: 'clipboard_error',
      message: 'Не удалось скопировать промт в буфер обмена. Проверьте утилиты буфера обмена (PowerShell/pbcopy/wl-copy/xclip).',
      error: clipRes.error || undefined,
      steps,
    };
  }
  steps.push({ name: 'clipboard', status: 'ok' });

  const resolvedCodeRoot = path.resolve(codeRoot || process.cwd());
  const vars = {
    codeRoot: resolvedCodeRoot,
    ticket: ticket || '',
    taskDir: taskDir || '',
    promptPath: promptPath || '',
  };
  const args = buildOpenArgs(zedCfg.openArgs, vars);
  const command = zedCfg.command || 'zed';
  const timeoutMs = typeof zedCfg.timeoutSec === 'number' && zedCfg.timeoutSec > 0
    ? zedCfg.timeoutSec * 1000 : 30000;

  const openRes = await spawnZedOpen(spawnFn, command, args, timeoutMs);
  if (!openRes.ok) {
    if (openRes.enoent) {
      steps.push({ name: 'open-zed', status: 'failed', error: 'Zed не найден' });
      return {
        delivery: 'clipboard',
        ok: false,
        code: 'zed_not_found',
        reason: 'spawn_error',
        message: 'Zed не найден. Укажите путь в настройках.',
        error: openRes.error,
        steps,
      };
    }
    steps.push({ name: 'open-zed', status: 'failed', error: openRes.error || openRes.reason });
    return {
      delivery: 'clipboard',
      ok: true,
      reason: openRes.reason || 'spawn_error',
      message: 'Промт в буфере. Вставь его в чат агента Zed',
      error: openRes.error,
      steps,
    };
  }
  steps.push({ name: 'open-zed', status: 'ok' });

  const clipboardFallback = (reason, extraSteps, error) => ({
    delivery: 'clipboard',
    ok: true,
    reason,
    message: 'Промт в буфере. Вставь его в чат агента Zed',
    ...(error ? { error } : {}),
    steps: extraSteps,
  });

  if (zedCfg.autoSubmit === false) {
    return clipboardFallback('auto_submit_disabled', steps.concat([{ name: 'driver', status: 'skipped' }]));
  }

  const isCalibrated = typeof deps.isCalibrated === 'function' ? deps.isCalibrated() : Boolean(deps.isCalibrated);
  if (!isCalibrated) {
    return clipboardFallback('not_calibrated', steps.concat([{ name: 'driver', status: 'skipped' }]));
  }

  const validation = validateKeySequence(zedCfg.keySequence);
  if (!validation.ok) {
    return clipboardFallback(
      'invalid_key_sequence',
      steps.concat([{ name: 'driver', status: 'skipped', error: validation.errors.join(' ') }]),
      validation.errors.join(' '),
    );
  }

  const hasDriver = typeof deps.runDriver === 'function';
  if (platform !== 'win32' && !hasDriver) {
    return clipboardFallback('unsupported_platform', steps.concat([{ name: 'driver', status: 'skipped' }]));
  }

  const actions = validation.actions;
  const actionSteps = stepNamesFor(actions);
  const payload = {
    processNames: ['Zed', 'zed'],
    focusWindow: zedCfg.focusWindow !== false,
    focusDelayMs: zedCfg.focusDelayMs,
    stepDelayMs: zedCfg.stepDelayMs,
    actions,
  };

  const driverInput = {
    ...payload,
    payload,
    config: zedCfg,
    scriptPath: resolveDriverScriptPath(deps.scriptPath || defaultScriptPath()),
    platform,
    spawnFn,
    timeoutMs,
  };

  let driverRes;
  try {
    if (hasDriver) {
      driverRes = await deps.runDriver(driverInput, driverInput);
    } else {
      driverRes = await runWindowsDriver(driverInput);
    }
  } catch (err) {
    driverRes = { ok: false, code: 'driver_error', error: err && err.message ? err.message : String(err) };
  }
  if (!driverRes || typeof driverRes !== 'object') {
    driverRes = { ok: false, code: 'driver_failed', error: 'Драйвер не вернул результат.' };
  }

  if (driverRes.ok) {
    const okSteps = steps.concat(makeSteps(actionSteps, 'ok'));
    return {
      delivery: 'gui-auto',
      ok: true,
      message: 'Промт отправлен в Zed (GUI-автоматизация)',
      steps: okSteps,
    };
  }

  const errText = driverRes.error || 'Ошибка драйвера клавиш';
  const failedSteps = steps.concat(makeSteps(actionSteps, 'failed', errText));
  return {
    delivery: 'clipboard',
    ok: true,
    reason: driverRes.code || 'driver_failed',
    message: 'Промт в буфере. Вставь его в чат агента Zed',
    error: errText,
    steps: failedSteps,
  };
}

module.exports = {
  validateKeySequence,
  buildOpenArgs,
  resolveDriverScriptPath,
  runWindowsDriver,
  deliverZed,
};
