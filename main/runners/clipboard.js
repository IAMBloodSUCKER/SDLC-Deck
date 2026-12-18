'use strict';

const childProcess = require('child_process');

const PS_CLIPBOARD_SCRIPT = [
  '[Console]::InputEncoding = [System.Text.Encoding]::UTF8',
  '$t = [Console]::In.ReadToEnd()',
  'Set-Clipboard -Value $t',
].join('; ');

function runCommand(spawnFn, command, args, { input, timeoutMs }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnFn(command, args, {
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'ignore', 'pipe'],
      });
    } catch (err) {
      resolve({ ok: false, error: err && err.message ? err.message : String(err) });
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
      finish({ ok: false, code: err && err.code, error: err && err.message ? err.message : String(err) });
    });
    child.on('close', (code) => {
      if (code === 0) finish({ ok: true });
      else finish({ ok: false, code, error: stderr.trim() || `Процесс буфера обмена завершился с кодом ${code}` });
    });
    try {
      if (child.stdin && typeof child.stdin.on === 'function') {
        child.stdin.on('error', () => {});
      }
      if (child.stdin && typeof child.stdin.end === 'function') {
        child.stdin.end(input, 'utf8');
      }
    } catch {
      // Ignore EPIPE — error/close handlers will report failure.
    }
    timer = setTimeout(() => {
      try {
        if (typeof child.kill === 'function') child.kill();
      } catch {
        // ignore
      }
      finish({ ok: false, code: 'timeout', error: 'Таймаут записи в буфер обмена' });
    }, typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : 5000);
    if (timer && typeof timer.unref === 'function') timer.unref();
  });
}

async function writeClipboard(text, options = {}) {
  if (typeof text !== 'string') {
    return { ok: false, error: 'Текст для буфера обмена должен быть строкой.' };
  }
  const platform = options.platform || process.platform;
  const spawnFn = typeof options.spawnFn === 'function' ? options.spawnFn : childProcess.spawn;
  const timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : 5000;

  if (platform === 'win32') {
    const res = await runCommand(
      spawnFn,
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', PS_CLIPBOARD_SCRIPT],
      { input: text, timeoutMs },
    );
    return res.ok ? { ok: true } : { ok: false, error: res.error || 'Не удалось записать в буфер обмена.' };
  }

  if (platform === 'darwin') {
    const res = await runCommand(spawnFn, 'pbcopy', [], { input: text, timeoutMs });
    return res.ok ? { ok: true } : { ok: false, error: res.error || 'Не удалось записать в буфер обмена (pbcopy).' };
  }

  // Linux / other POSIX: try wl-copy, then xclip.
  const attempts = [
    { command: 'wl-copy', args: [] },
    { command: 'xclip', args: ['-selection', 'clipboard'] },
  ];
  let lastError = 'Утилиты буфера обмена не найдены (wl-copy/xclip).';
  for (const attempt of attempts) {
    const res = await runCommand(spawnFn, attempt.command, attempt.args, { input: text, timeoutMs });
    if (res.ok) return { ok: true };
    lastError = res.error || lastError;
    if (res.code !== 'ENOENT') {
      // Tool exists but failed; do not silently ignore, try next as well.
      continue;
    }
  }
  return { ok: false, error: lastError };
}

module.exports = { writeClipboard, PS_CLIPBOARD_SCRIPT };
