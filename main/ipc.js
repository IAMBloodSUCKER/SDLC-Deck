'use strict';

const { AppError, toErrorPayload } = require('./errors');
const { MAX_PROMPT_BYTES } = require('./prompt');

const CHANNELS = [
  'config:get',
  'config:set',
  'agents:status',
  'agents:check',
  'tickets:list',
  'tickets:create',
  'tickets:get',
  'tickets:artifact',
  'tickets:saveArtifact',
  'tickets:delete',
  'tickets:history',
  'tickets:override',
  'tickets:openInZed',
  'prompt:build',
  'run:start',
  'run:stop',
  'runs:get',
  'runs:active',
  'app:paths',
  'app:openPath',
  'clipboard:write',
  'dialog:selectDirectory',
  'paths:check',
  'zed:testDelivery',
  'zed:confirmCalibration',
  'zed:getCalibration',
  'jira:status',
  'jira:issues',
  'jira:issue',
  'jira:transitions',
  'jira:transition',
  'jira:comment',
  'git:branch',
  'templates:read',
  'templates:reveal',
  'templates:import',
  'dialog:selectFiles',
];

const MAX_PROMPT_ERROR = 'Промт превышает допустимый размер 2 МБ.';
const MAX_MODEL_LENGTH = 200;
const MAX_TIMEOUT_SEC = 86400;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function invalidArgs(message) {
  return new AppError('invalid_args', message || 'Некорректные аргументы.');
}

function asArgsObject(args) {
  if (args === undefined || args === null) return {};
  if (!isPlainObject(args)) throw invalidArgs();
  return args;
}

function requireString(value) {
  if (typeof value !== 'string') throw invalidArgs();
  return value;
}

function optionalStringField(obj, field) {
  const value = obj[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw invalidArgs();
  return value;
}

function assertPromptSize(text) {
  if (Buffer.byteLength(text, 'utf8') > MAX_PROMPT_BYTES) {
    throw new AppError('prompt_too_large', MAX_PROMPT_ERROR);
  }
}

function buildHandlers(core) {
  const map = {
    'config:get': async () => core.getConfig(),

    'config:set': async (args) => {
      const candidate = isPlainObject(args) && args.config !== undefined && args.config !== null
        ? args.config
        : args;
      if (!isPlainObject(candidate)) throw invalidArgs();
      return core.setConfig(candidate);
    },

    'agents:status': async () => core.agentsStatus(),
    'agents:check': async () => core.agentsCheck(),

    'tickets:list': async (args) => {
      const a = asArgsObject(args);
      const out = {};
      if (a.root !== undefined && a.root !== null) {
        if (typeof a.root !== 'string') throw invalidArgs();
        if (a.root.trim()) out.root = a.root;
      }
      return core.listTickets(out);
    },

    'tickets:create': async (args) => {
      const a = asArgsObject(args);
      const out = { id: requireString(a.id) };
      const root = optionalStringField(a, 'root');
      if (root !== undefined) out.root = root;
      const template = optionalStringField(a, 'template');
      if (template !== undefined) out.template = template;
      const briefContent = optionalStringField(a, 'briefContent');
      if (briefContent !== undefined) {
        if (Buffer.byteLength(briefContent, 'utf8') > MAX_PROMPT_BYTES) {
          throw new AppError('brief_too_large', 'Бриф превышает допустимый размер 2 МБ.');
        }
        out.briefContent = briefContent;
      }
      return core.createTicket(out);
    },

    'tickets:get': async (args) => {
      const a = asArgsObject(args);
      return core.getTicket({ id: requireString(a.id) });
    },

    'tickets:artifact': async (args) => {
      const a = asArgsObject(args);
      return core.getArtifact({
        id: requireString(a.id),
        name: requireString(a.name),
      });
    },

    'tickets:saveArtifact': async (args) => {
      const a = asArgsObject(args);
      const id = requireString(a.id);
      const name = requireString(a.name);
      const content = requireString(a.content);
      if (Buffer.byteLength(content, 'utf8') > MAX_PROMPT_BYTES) {
        throw new AppError('artifact_too_large', 'Артефакт превышает допустимый размер 2 МБ.');
      }
      return core.saveArtifact({ id, name, content });
    },

    'tickets:delete': async (args) => {
      const a = asArgsObject(args);
      return core.deleteTicket({ id: requireString(a.id) });
    },

    'tickets:history': async (args) => {
      const a = asArgsObject(args);
      return core.getHistory({ id: requireString(a.id) });
    },

    'tickets:override': async (args) => {
      const a = asArgsObject(args);
      const out = {
        id: requireString(a.id),
        stage: requireString(a.stage),
        status: requireString(a.status),
      };
      const note = optionalStringField(a, 'note');
      if (note !== undefined) out.note = note;
      return core.override(out);
    },

    'tickets:openInZed': async (args) => {
      const a = asArgsObject(args);
      const out = { id: requireString(a.id) };
      const file = optionalStringField(a, 'file');
      if (file !== undefined) out.file = file;
      return core.openInZed(out);
    },

    'prompt:build': async (args) => {
      const a = asArgsObject(args);
      const out = {
        id: requireString(a.id),
        stage: requireString(a.stage),
      };
      const runner = optionalStringField(a, 'runner');
      if (runner !== undefined) out.runner = runner;
      return core.promptBuild(out);
    },

    'run:start': async (args) => {
      const a = asArgsObject(args);
      let id;
      if (a.id !== undefined && a.id !== null) {
        id = requireString(a.id);
      } else if (a.ticket !== undefined && a.ticket !== null) {
        id = requireString(a.ticket);
      } else {
        throw invalidArgs();
      }
      const out = {
        id,
        stage: requireString(a.stage),
      };
      const runner = optionalStringField(a, 'runner');
      if (runner !== undefined) out.runner = runner;
      if (a.promptText !== undefined && a.promptText !== null) {
        if (typeof a.promptText !== 'string') throw invalidArgs();
        assertPromptSize(a.promptText);
        out.promptText = a.promptText;
      }
      if (a.timeoutSec !== undefined && a.timeoutSec !== null) {
        if (
          typeof a.timeoutSec !== 'number'
          || !Number.isFinite(a.timeoutSec)
          || a.timeoutSec <= 0
          || a.timeoutSec > MAX_TIMEOUT_SEC
        ) {
          throw invalidArgs();
        }
        out.timeoutSec = a.timeoutSec;
      }
      if (a.newSession !== undefined && a.newSession !== null) {
        if (typeof a.newSession !== 'boolean') throw invalidArgs();
        out.newSession = a.newSession;
      }
      if (a.model !== undefined && a.model !== null) {
        if (typeof a.model !== 'string' || a.model.length > MAX_MODEL_LENGTH) {
          throw invalidArgs();
        }
        out.model = a.model;
      }
      if (a.auto !== undefined && a.auto !== null) {
        if (typeof a.auto !== 'boolean') throw invalidArgs();
        out.auto = a.auto;
      }
      if (a.sessionScope !== undefined && a.sessionScope !== null) {
        if (a.sessionScope !== 'ticket' && a.sessionScope !== 'stage') throw invalidArgs();
        out.sessionScope = a.sessionScope;
      }
      return core.startRun(out);
    },

    'run:stop': async (args) => {
      let runId;
      if (typeof args === 'string') runId = args;
      else if (isPlainObject(args)) runId = args.runId;
      else throw invalidArgs();
      if (typeof runId !== 'string') throw invalidArgs();
      return core.stopRun(runId);
    },

    'runs:get': async (args) => {
      let runId;
      if (typeof args === 'string') runId = args;
      else if (isPlainObject(args)) runId = args.runId;
      else throw invalidArgs();
      if (typeof runId !== 'string') throw invalidArgs();
      return core.getRun(runId);
    },

    'runs:active': async () => core.activeRuns(),
    'app:paths': async () => core.getPaths(),

    'app:openPath': async (args) => {
      const a = asArgsObject(args);
      if (a.kind === 'report') {
        if (typeof a.id !== 'string' || !a.id.trim()) throw invalidArgs();
        return core.openReport({ id: a.id });
      }
      if (typeof a.kind !== 'string' || (a.kind !== 'prompts' && a.kind !== 'templates')) {
        throw invalidArgs();
      }
      return core.openFolder({ kind: a.kind });
    },

    'clipboard:write': async (args) => {
      let text;
      if (typeof args === 'string') text = args;
      else if (isPlainObject(args)) text = args.text;
      else text = undefined;
      if (typeof text !== 'string') throw invalidArgs();
      assertPromptSize(text);
      return core.writeClipboard(text);
    },

    'dialog:selectDirectory': async (args) => {
      const a = asArgsObject(args);
      const out = {};
      const title = optionalStringField(a, 'title');
      if (title !== undefined) out.title = title;
      return core.selectDirectory(out);
    },

    'paths:check': async (args) => {
      const a = asArgsObject(args);
      if (typeof a.path !== 'string' || !a.path.trim()) {
        throw invalidArgs('Некорректный путь.');
      }
      const out = { path: a.path };
      const kind = optionalStringField(a, 'kind');
      if (kind !== undefined) out.kind = kind;
      return core.pathsCheck(out);
    },

    'zed:testDelivery': async () => core.testZedDelivery(),

    'zed:confirmCalibration': async (args) => {
      let value;
      if (typeof args === 'boolean') {
        value = args;
      } else if (isPlainObject(args) && typeof args.confirmed === 'boolean') {
        value = args.confirmed;
      } else {
        throw invalidArgs();
      }
      return core.confirmCalibration(value);
    },

    'zed:getCalibration': async () => core.getCalibration(),

    'jira:status': async () => core.jiraStatus(),
    'jira:issues': async () => core.jiraIssues(),

    'jira:issue': async (args) => {
      const a = asArgsObject(args);
      return core.jiraIssue(requireString(a.key));
    },

    'jira:transitions': async (args) => {
      const a = asArgsObject(args);
      return core.jiraTransitions(requireString(a.key));
    },

    'jira:transition': async (args) => {
      const a = asArgsObject(args);
      const out = { key: requireString(a.key) };
      if (a.transitionId !== undefined && a.transitionId !== null) {
        if (typeof a.transitionId !== 'string' && typeof a.transitionId !== 'number') {
          throw invalidArgs();
        }
        if (typeof a.transitionId === 'number' && !Number.isFinite(a.transitionId)) {
          throw invalidArgs();
        }
        out.transitionId = a.transitionId;
      }
      const stage = optionalStringField(a, 'stage');
      if (stage !== undefined) out.stage = stage;
      return core.jiraTransition(out);
    },

    'jira:comment': async (args) => {
      const a = asArgsObject(args);
      return core.jiraComment({
        key: requireString(a.key),
        text: requireString(a.text),
      });
    },

    'git:branch': async (args) => {
      const a = asArgsObject(args);
      const out = {};
      const root = optionalStringField(a, 'root');
      if (root !== undefined) out.root = root;
      return core.projectBranch(out);
    },

    'templates:read': async (args) => {
      const a = asArgsObject(args);
      const out = {};
      const name = optionalStringField(a, 'name');
      if (name !== undefined) out.name = name;
      return core.readTemplate(out);
    },

    'templates:reveal': async (args) => {
      const a = asArgsObject(args);
      const out = {};
      const name = optionalStringField(a, 'name');
      if (name !== undefined) out.name = name;
      return core.revealTemplate(out);
    },

    'templates:import': async (args) => {
      const a = asArgsObject(args);
      return core.importTemplate({ sourcePath: requireString(a.sourcePath) });
    },

    'dialog:selectFiles': async (args) => {
      const a = asArgsObject(args);
      const out = {};
      const title = optionalStringField(a, 'title');
      if (title !== undefined) out.title = title;
      return core.selectFiles(out);
    },
  };

  const handlers = {};
  for (const channel of CHANNELS) {
    const fn = map[channel];
    handlers[channel] = async function handler(args) {
      try {
        if (typeof fn !== 'function') {
          throw new AppError('internal_error', `Обработчик ${channel} не реализован.`);
        }
        return await fn(args);
      } catch (err) {
        return { error: toErrorPayload(err) };
      }
    };
  }
  return handlers;
}

function createHandlers(core) {
  return buildHandlers(core);
}

function registerIpc(ipcMain, core) {
  const handlers = createHandlers(core);
  for (const channel of CHANNELS) {
    if (typeof ipcMain.removeHandler === 'function') {
      try {
        ipcMain.removeHandler(channel);
      } catch {
        // Nothing registered yet.
      }
    }
    ipcMain.handle(channel, (_event, args) => handlers[channel](args));
  }
  return handlers;
}

module.exports = { createHandlers, registerIpc, CHANNELS };
