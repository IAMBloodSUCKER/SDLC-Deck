'use strict';

const fs = require('fs');
const path = require('path');
const { STAGE_IDS, getStage } = require('./status');

const DEFAULT_CONFIG = {
  roots: [],
  promptsDir: '',
  templatesDir: '',
  stageRunner: {
    brief: 'none',
    plan: 'zed',
    'plan-review': 'opencode',
    code: 'zed',
    'code-review': 'opencode',
    map: 'zed',
    final: 'opencode',
    mr: 'none',
  },
  promptFiles: {},
  confirmRun: true,
  tokenEconomy: true,
  zed: {
    command: 'zed',
    openArgs: ['-n', '{codeRoot}'],
    autoSubmit: true,
    newWindow: true,
    focusWindow: true,
    stepDelayMs: 150,
    focusDelayMs: 600,
    timeoutSec: 30,
    keySequence: [
      { action: 'keys', keys: ['ctrl+shift+i'] },
      { action: 'newThread', keys: ['ctrl+n'] },
      { action: 'pasteClipboard' },
      { action: 'keys', keys: ['enter'] },
    ],
    platformDrivers: {
      win32: 'powershell',
      darwin: 'osascript',
      linux: 'xdotool',
    },
  },
  opencode: {
    mode: 'cli',
    command: 'opencode',
    argsTemplate: ['run', '--file', '{promptPath}'],
    cwd: '{codeRoot}',
    newSessionArgs: [],
    timeoutSec: 1800,
    env: {},
    server: {
      host: '127.0.0.1',
      port: 4096,
      startArgs: [],
      sessionCreate: {},
      sessionSend: {},
    },
  },
  jira: {
    enabled: false,
    boardId: '',
    projectKey: '',
    autoTransition: false,
    statusMap: {},
  },
  ui: {
    theme: 'auto',
  },
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function deepMerge(base, patch) {
  if (!isPlainObject(base) || !isPlainObject(patch)) return patch === undefined ? clone(base) : clone(patch);
  const out = clone(base);
  for (const [key, value] of Object.entries(patch)) {
    if (Array.isArray(value)) {
      out[key] = value.slice();
    } else if (isPlainObject(value) && isPlainObject(out[key])) {
      out[key] = deepMerge(out[key], value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function cleanString(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback;
}

function sanitizeStringArray(value, fallback) {
  if (!Array.isArray(value)) return fallback.slice();
  return value.filter((item) => typeof item === 'string');
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

const VALID_RUNNERS = new Set(['none', 'zed', 'opencode']);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const VALID_THEMES = new Set(['auto', 'light', 'dark']);
const VALID_ACTIONS = new Set(['keys', 'newThread', 'pasteClipboard', 'sleep']);

function sanitizeKeySequence(raw, fallback) {
  if (!Array.isArray(raw)) return clone(fallback);
  const out = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    if (!VALID_ACTIONS.has(item.action)) continue;
    if (item.action === 'keys' || item.action === 'newThread') {
      if (!Array.isArray(item.keys)) continue;
      const keys = item.keys.filter((k) => typeof k === 'string' && k.trim());
      if (!keys.length) continue;
      out.push({ action: item.action, keys: keys.map((k) => k.trim()) });
    } else if (item.action === 'pasteClipboard') {
      out.push({ action: 'pasteClipboard' });
    } else if (item.action === 'sleep') {
      if (!isFiniteNumber(item.ms) || item.ms < 0) continue;
      out.push({ action: 'sleep', ms: item.ms });
    }
  }
  if (!out.length) return clone(fallback);
  return out;
}

function sanitizeConfig(raw) {
  const input = isPlainObject(raw) ? raw : {};

  const config = {
    roots: Array.isArray(input.roots)
      ? input.roots
        .filter((r) => typeof r === 'string' && r.trim())
        .map((r) => r.trim())
      : [],
    promptsDir: typeof input.promptsDir === 'string' ? input.promptsDir.trim() : '',
    templatesDir: typeof input.templatesDir === 'string' ? input.templatesDir.trim() : '',
    stageRunner: clone(DEFAULT_CONFIG.stageRunner),
    promptFiles: {},
    confirmRun: typeof input.confirmRun === 'boolean' ? input.confirmRun : DEFAULT_CONFIG.confirmRun,
    tokenEconomy: typeof input.tokenEconomy === 'boolean' ? input.tokenEconomy : DEFAULT_CONFIG.tokenEconomy,
    zed: clone(DEFAULT_CONFIG.zed),
    opencode: clone(DEFAULT_CONFIG.opencode),
    jira: clone(DEFAULT_CONFIG.jira),
    ui: clone(DEFAULT_CONFIG.ui),
  };

  // stageRunner
  if (isPlainObject(input.stageRunner)) {
    for (const stageId of STAGE_IDS) {
      const stage = getStage(stageId);
      const value = input.stageRunner[stageId];
      if (stage && stage.manual) {
        config.stageRunner[stageId] = 'none';
        continue;
      }
      if (typeof value === 'string' && VALID_RUNNERS.has(value)) {
        config.stageRunner[stageId] = value;
      }
    }
  }

  // promptFiles
  if (isPlainObject(input.promptFiles)) {
    for (const [stageId, value] of Object.entries(input.promptFiles)) {
      if (!STAGE_IDS.includes(stageId)) continue;
      if (typeof value !== 'string') continue;
      const trimmed = value.trim();
      if (!trimmed || trimmed.includes('\0')) continue;
      config.promptFiles[stageId] = trimmed;
    }
  }

  // zed
  if (isPlainObject(input.zed)) {
    const z = input.zed;
    if (typeof z.command === 'string' && z.command.trim()) config.zed.command = z.command.trim();
    if (Array.isArray(z.openArgs)) {
      config.zed.openArgs = z.openArgs.filter((a) => typeof a === 'string');
    }
    if (typeof z.autoSubmit === 'boolean') config.zed.autoSubmit = z.autoSubmit;
    if (typeof z.newWindow === 'boolean') config.zed.newWindow = z.newWindow;
    if (typeof z.focusWindow === 'boolean') config.zed.focusWindow = z.focusWindow;
    if (isFiniteNumber(z.stepDelayMs) && z.stepDelayMs >= 0) config.zed.stepDelayMs = z.stepDelayMs;
    if (isFiniteNumber(z.focusDelayMs) && z.focusDelayMs >= 0) config.zed.focusDelayMs = z.focusDelayMs;
    if (isFiniteNumber(z.timeoutSec) && z.timeoutSec > 0) config.zed.timeoutSec = z.timeoutSec;
    config.zed.keySequence = sanitizeKeySequence(z.keySequence, DEFAULT_CONFIG.zed.keySequence);
    if (isPlainObject(z.platformDrivers)) {
      const drivers = {};
      for (const key of ['win32', 'darwin', 'linux']) {
        const value = z.platformDrivers[key];
        drivers[key] = typeof value === 'string' && value.trim()
          ? value.trim()
          : DEFAULT_CONFIG.zed.platformDrivers[key];
      }
      config.zed.platformDrivers = drivers;
    }
  }

  // opencode
  if (isPlainObject(input.opencode)) {
    const o = input.opencode;
    if (o.mode === 'cli' || o.mode === 'server') config.opencode.mode = o.mode;
    if (typeof o.command === 'string' && o.command.trim()) config.opencode.command = o.command.trim();
    if (Array.isArray(o.argsTemplate)) {
      config.opencode.argsTemplate = o.argsTemplate.filter((a) => typeof a === 'string');
    }
    if (typeof o.cwd === 'string' && o.cwd.trim()) config.opencode.cwd = o.cwd.trim();
    if (Array.isArray(o.newSessionArgs)) {
      config.opencode.newSessionArgs = o.newSessionArgs.filter((a) => typeof a === 'string');
    }
    if (isFiniteNumber(o.timeoutSec) && o.timeoutSec > 0) config.opencode.timeoutSec = o.timeoutSec;
    if (isPlainObject(o.env)) {
      const env = {};
      for (const [key, value] of Object.entries(o.env)) {
        if (typeof key === 'string' && key && typeof value === 'string') env[key] = value;
      }
      config.opencode.env = env;
    }
    if (isPlainObject(o.server)) {
      const s = o.server;
      if (typeof s.host === 'string' && LOOPBACK_HOSTS.has(s.host.trim().toLowerCase())) {
        config.opencode.server.host = s.host.trim().toLowerCase();
      } else {
        config.opencode.server.host = DEFAULT_CONFIG.opencode.server.host;
      }
      if (typeof s.port === 'number' && Number.isInteger(s.port) && s.port >= 1 && s.port <= 65535) {
        config.opencode.server.port = s.port;
      }
      if (Array.isArray(s.startArgs)) {
        config.opencode.server.startArgs = s.startArgs.filter((a) => typeof a === 'string');
      }
      if (isPlainObject(s.sessionCreate)) config.opencode.server.sessionCreate = clone(s.sessionCreate);
      if (isPlainObject(s.sessionSend)) config.opencode.server.sessionSend = clone(s.sessionSend);
    }
  }

  // jira — strict whitelist, secrets are never stored or returned.
  if (isPlainObject(input.jira)) {
    const j = input.jira;
    if (typeof j.enabled === 'boolean') config.jira.enabled = j.enabled;
    if (typeof j.boardId === 'string') config.jira.boardId = j.boardId.trim();
    if (typeof j.projectKey === 'string') config.jira.projectKey = j.projectKey.trim();
    if (typeof j.autoTransition === 'boolean') config.jira.autoTransition = j.autoTransition;
    if (isPlainObject(j.statusMap)) {
      const statusMap = {};
      for (const [key, value] of Object.entries(j.statusMap)) {
        if (typeof key === 'string' && typeof value === 'string' && value.trim()) {
          statusMap[key] = value.trim();
        }
      }
      config.jira.statusMap = statusMap;
    }
  }

  // ui
  if (isPlainObject(input.ui)) {
    if (typeof input.ui.theme === 'string' && VALID_THEMES.has(input.ui.theme)) {
      config.ui.theme = input.ui.theme;
    }
  }

  return config;
}

function getConfigPath({ env = process.env, userDataDir } = {}) {
  const overridden = env && typeof env.SDLC_DECK_CONFIG === 'string' ? env.SDLC_DECK_CONFIG.trim() : '';
  if (overridden) return path.resolve(overridden);
  if (typeof userDataDir !== 'string' || !userDataDir.trim()) {
    throw new Error('userDataDir is required');
  }
  return path.join(path.resolve(userDataDir), 'config.json');
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function loadConfig({ configPath } = {}) {
  if (typeof configPath !== 'string' || !configPath) {
    return sanitizeConfig({});
  }
  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw);
    return sanitizeConfig(parsed);
  } catch {
    return sanitizeConfig({});
  }
}

function atomicWrite(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  fs.writeFileSync(tmp, data, 'utf8');
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    try {
      fs.unlinkSync(filePath);
    } catch {
      // ignore if file does not exist
    }
    fs.renameSync(tmp, filePath);
  }
}

function saveConfig({ configPath, config } = {}) {
  const sanitized = sanitizeConfig(config);
  if (typeof configPath !== 'string' || !configPath) {
    return sanitized;
  }
  atomicWrite(configPath, `${JSON.stringify(sanitized, null, 2)}\n`);
  return sanitized;
}

function needsSetup(config, resolved = {}) {
  const cfg = config || {};
  const roots = Array.isArray(cfg.roots) ? cfg.roots.filter((r) => typeof r === 'string' && r.trim()) : [];
  const hasRoots = roots.length > 0;
  const promptsResolved = resolved && Object.prototype.hasOwnProperty.call(resolved, 'promptsDir')
    ? resolved.promptsDir
    : (typeof cfg.promptsDir === 'string' && cfg.promptsDir.trim() ? cfg.promptsDir : null);
  const templatesResolved = resolved && Object.prototype.hasOwnProperty.call(resolved, 'templatesDir')
    ? resolved.templatesDir
    : (typeof cfg.templatesDir === 'string' && cfg.templatesDir.trim() ? cfg.templatesDir : null);
  return !(hasRoots && Boolean(promptsResolved) && Boolean(templatesResolved));
}

module.exports = {
  DEFAULT_CONFIG,
  clone,
  deepMerge,
  sanitizeConfig,
  getConfigPath,
  ensureDir,
  loadConfig,
  saveConfig,
  atomicWrite,
  needsSetup,
};
