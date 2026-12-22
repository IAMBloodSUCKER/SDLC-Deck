'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createHandlers, registerIpc, CHANNELS } = require('../main/ipc');
const { AppError } = require('../main/errors');

const BIG = 'x'.repeat(2 * 1024 * 1024 + 1);

function makeCore(overrides = {}) {
  const calls = [];
  const handler = (name) => (...args) => {
    calls.push({ name, args });
    if (overrides[name]) return overrides[name](...args);
    return { name, args };
  };
  const core = {};
  for (const name of [
    'getConfig', 'setConfig', 'agentsStatus', 'agentsCheck', 'listTickets', 'createTicket',
    'getTicket', 'getArtifact', 'saveArtifact', 'deleteTicket', 'getHistory', 'override', 'openInZed', 'promptBuild',
    'startRun', 'stopRun', 'getRun', 'activeRuns', 'getPaths', 'openFolder', 'openReport', 'writeClipboard',
    'selectDirectory', 'pathsCheck', 'testZedDelivery', 'confirmCalibration', 'getCalibration',
    'jiraStatus', 'jiraIssues', 'jiraIssue', 'jiraTransitions', 'jiraTransition', 'jiraComment',
    'projectBranch', 'readTemplate', 'revealTemplate', 'importTemplate', 'selectFiles',
  ]) {
    core[name] = handler(name);
  }
  return { core, calls };
}

async function invoke(handlers, channel, args) {
  return handlers[channel](args);
}

test('CHANNELS has exactly 37 expected channels in order', () => {
  assert.equal(CHANNELS.length, 37);
  assert.deepEqual(CHANNELS, [
    'config:get', 'config:set', 'agents:status', 'agents:check', 'tickets:list',
    'tickets:create', 'tickets:get', 'tickets:artifact', 'tickets:saveArtifact',
    'tickets:delete', 'tickets:history',
    'tickets:override', 'tickets:openInZed', 'prompt:build', 'run:start', 'run:stop',
    'runs:get', 'runs:active', 'app:paths', 'app:openPath', 'clipboard:write', 'dialog:selectDirectory',
    'paths:check', 'zed:testDelivery', 'zed:confirmCalibration', 'zed:getCalibration',
    'jira:status', 'jira:issues', 'jira:issue', 'jira:transitions', 'jira:transition',
    'jira:comment', 'git:branch', 'templates:read', 'templates:reveal', 'templates:import',
    'dialog:selectFiles',
  ]);
});

test('handlers return core results directly for valid args', async () => {
  const { core, calls } = makeCore();
  const h = createHandlers(core);

  assert.deepEqual(await invoke(h, 'config:get'), { name: 'getConfig', args: [] });
  assert.deepEqual(await invoke(h, 'config:set', { config: { a: 1 } }), { name: 'setConfig', args: [{ a: 1 }] });
  assert.deepEqual(await invoke(h, 'config:set', { a: 2 }), { name: 'setConfig', args: [{ a: 2 }] });
  assert.deepEqual(await invoke(h, 'agents:status'), { name: 'agentsStatus', args: [] });
  assert.deepEqual(await invoke(h, 'agents:check'), { name: 'agentsCheck', args: [] });
  assert.deepEqual(await invoke(h, 'tickets:list'), { name: 'listTickets', args: [{}] });
  assert.deepEqual(await invoke(h, 'tickets:list', { root: '  ' }), { name: 'listTickets', args: [{}] });
  assert.deepEqual(await invoke(h, 'tickets:list', { root: 'R' }), { name: 'listTickets', args: [{ root: 'R' }] });
  assert.deepEqual(await invoke(h, 'tickets:create', { id: 'T-1' }), { name: 'createTicket', args: [{ id: 'T-1' }] });
  assert.deepEqual(await invoke(h, 'tickets:create', { id: 'T-1', root: 'r', template: 't' }), {
    name: 'createTicket', args: [{ id: 'T-1', root: 'r', template: 't' }],
  });
  assert.deepEqual(await invoke(h, 'tickets:create', { id: 'T-1', root: 'r', briefContent: 'x' }), {
    name: 'createTicket', args: [{ id: 'T-1', root: 'r', briefContent: 'x' }],
  });
  assert.deepEqual(await invoke(h, 'tickets:get', { id: 'T-1' }), { name: 'getTicket', args: [{ id: 'T-1' }] });
  assert.deepEqual(await invoke(h, 'tickets:artifact', { id: 'T-1', name: 'brief.md' }), {
    name: 'getArtifact', args: [{ id: 'T-1', name: 'brief.md' }],
  });
  assert.deepEqual(await invoke(h, 'tickets:saveArtifact', { id: 'T-1', name: 'brief.md', content: 'x' }), {
    name: 'saveArtifact', args: [{ id: 'T-1', name: 'brief.md', content: 'x' }],
  });
  assert.deepEqual(await invoke(h, 'tickets:delete', { id: 'T-1' }), {
    name: 'deleteTicket', args: [{ id: 'T-1' }],
  });
  assert.deepEqual(await invoke(h, 'tickets:history', { id: 'T-1' }), { name: 'getHistory', args: [{ id: 'T-1' }] });
  assert.deepEqual(await invoke(h, 'tickets:override', { id: 'T-1', stage: 'plan', status: 'done' }), {
    name: 'override', args: [{ id: 'T-1', stage: 'plan', status: 'done' }],
  });
  assert.deepEqual(await invoke(h, 'tickets:override', { id: 'T-1', stage: 'plan', status: 'done', note: 'n' }), {
    name: 'override', args: [{ id: 'T-1', stage: 'plan', status: 'done', note: 'n' }],
  });
  assert.deepEqual(await invoke(h, 'tickets:openInZed', { id: 'T-1' }), {
    name: 'openInZed', args: [{ id: 'T-1' }],
  });
  assert.deepEqual(await invoke(h, 'tickets:openInZed', { id: 'T-1', file: 'plan.md' }), {
    name: 'openInZed', args: [{ id: 'T-1', file: 'plan.md' }],
  });
  assert.deepEqual(await invoke(h, 'prompt:build', { id: 'T-1', stage: 'plan' }), {
    name: 'promptBuild', args: [{ id: 'T-1', stage: 'plan' }],
  });
  assert.deepEqual(await invoke(h, 'prompt:build', { id: 'T-1', stage: 'plan', runner: 'zed' }), {
    name: 'promptBuild', args: [{ id: 'T-1', stage: 'plan', runner: 'zed' }],
  });
  const runArgs = {
    id: 'T-1', stage: 'plan', runner: 'opencode', promptText: 'hi', timeoutSec: 10,
    newSession: false, model: 'm',
  };
  assert.deepEqual(await invoke(h, 'run:start', runArgs), {
    name: 'startRun', args: [{
      id: 'T-1', stage: 'plan', runner: 'opencode', promptText: 'hi', timeoutSec: 10,
      newSession: false, model: 'm',
    }],
  });
  assert.deepEqual(await invoke(h, 'run:start', { ticket: 'T-1', stage: 'plan', promptText: null, timeoutSec: null, newSession: null, model: null }), {
    name: 'startRun', args: [{ id: 'T-1', stage: 'plan' }],
  });
  assert.deepEqual(await invoke(h, 'run:start', { id: 'T-1', stage: 'plan', auto: true, sessionScope: 'ticket' }), {
    name: 'startRun', args: [{ id: 'T-1', stage: 'plan', auto: true, sessionScope: 'ticket' }],
  });
  assert.deepEqual(await invoke(h, 'run:start', { id: 'T-1', stage: 'plan', auto: null, sessionScope: null }), {
    name: 'startRun', args: [{ id: 'T-1', stage: 'plan' }],
  });
  assert.deepEqual(await invoke(h, 'run:stop', 'r-1'), { name: 'stopRun', args: ['r-1'] });
  assert.deepEqual(await invoke(h, 'run:stop', { runId: 'r-1' }), { name: 'stopRun', args: ['r-1'] });
  assert.deepEqual(await invoke(h, 'runs:get', 'r-1'), { name: 'getRun', args: ['r-1'] });
  assert.deepEqual(await invoke(h, 'runs:get', { runId: 'r-1' }), { name: 'getRun', args: ['r-1'] });
  assert.deepEqual(await invoke(h, 'runs:active'), { name: 'activeRuns', args: [] });
  assert.deepEqual(await invoke(h, 'app:paths'), { name: 'getPaths', args: [] });
  assert.deepEqual(await invoke(h, 'app:openPath', { kind: 'prompts' }), { name: 'openFolder', args: [{ kind: 'prompts' }] });
  assert.deepEqual(await invoke(h, 'app:openPath', { kind: 'templates' }), { name: 'openFolder', args: [{ kind: 'templates' }] });
  assert.deepEqual(await invoke(h, 'app:openPath', { kind: 'report', id: 'T-1' }), { name: 'openReport', args: [{ id: 'T-1' }] });
  assert.deepEqual(await invoke(h, 'clipboard:write', 'text'), { name: 'writeClipboard', args: ['text'] });
  assert.deepEqual(await invoke(h, 'clipboard:write', { text: 'text' }), { name: 'writeClipboard', args: ['text'] });
  assert.deepEqual(await invoke(h, 'dialog:selectDirectory'), { name: 'selectDirectory', args: [{}] });
  assert.deepEqual(await invoke(h, 'dialog:selectDirectory', { title: 'Pick' }), { name: 'selectDirectory', args: [{ title: 'Pick' }] });
  assert.deepEqual(await invoke(h, 'paths:check', { path: 'C:/x' }), { name: 'pathsCheck', args: [{ path: 'C:/x' }] });
  assert.deepEqual(await invoke(h, 'paths:check', { path: 'C:/x', kind: 'dir' }), { name: 'pathsCheck', args: [{ path: 'C:/x', kind: 'dir' }] });
  assert.deepEqual(await invoke(h, 'zed:testDelivery'), { name: 'testZedDelivery', args: [] });
  assert.deepEqual(await invoke(h, 'zed:confirmCalibration', true), { name: 'confirmCalibration', args: [true] });
  assert.deepEqual(await invoke(h, 'zed:confirmCalibration', { confirmed: false }), { name: 'confirmCalibration', args: [false] });
  assert.deepEqual(await invoke(h, 'zed:getCalibration'), { name: 'getCalibration', args: [] });
  assert.deepEqual(await invoke(h, 'jira:status'), { name: 'jiraStatus', args: [] });
  assert.deepEqual(await invoke(h, 'jira:issues'), { name: 'jiraIssues', args: [] });
  assert.deepEqual(await invoke(h, 'jira:issue', { key: 'K-1' }), { name: 'jiraIssue', args: ['K-1'] });
  assert.deepEqual(await invoke(h, 'jira:transitions', { key: 'K-1' }), { name: 'jiraTransitions', args: ['K-1'] });
  assert.deepEqual(await invoke(h, 'jira:transition', { key: 'K-1' }), { name: 'jiraTransition', args: [{ key: 'K-1' }] });
  assert.deepEqual(await invoke(h, 'jira:transition', { key: 'K-1', transitionId: 11, stage: 'code' }), {
    name: 'jiraTransition', args: [{ key: 'K-1', transitionId: 11, stage: 'code' }],
  });
  assert.deepEqual(await invoke(h, 'jira:transition', { key: 'K-1', transitionId: '21' }), {
    name: 'jiraTransition', args: [{ key: 'K-1', transitionId: '21' }],
  });
  assert.deepEqual(await invoke(h, 'jira:comment', { key: 'K-1', text: 'note' }), {
    name: 'jiraComment', args: [{ key: 'K-1', text: 'note' }],
  });
  assert.deepEqual(await invoke(h, 'git:branch'), { name: 'projectBranch', args: [{}] });
  assert.deepEqual(await invoke(h, 'git:branch', { root: 'r' }), { name: 'projectBranch', args: [{ root: 'r' }] });
  assert.deepEqual(await invoke(h, 'templates:read'), { name: 'readTemplate', args: [{}] });
  assert.deepEqual(await invoke(h, 'templates:read', { name: 'brief.md' }), {
    name: 'readTemplate', args: [{ name: 'brief.md' }],
  });
  assert.deepEqual(await invoke(h, 'templates:reveal'), { name: 'revealTemplate', args: [{}] });
  assert.deepEqual(await invoke(h, 'templates:reveal', { name: 'brief.md' }), {
    name: 'revealTemplate', args: [{ name: 'brief.md' }],
  });
  assert.deepEqual(await invoke(h, 'templates:import', { sourcePath: 'C:/a.md' }), {
    name: 'importTemplate', args: [{ sourcePath: 'C:/a.md' }],
  });
  assert.deepEqual(await invoke(h, 'dialog:selectFiles'), { name: 'selectFiles', args: [{}] });
  assert.deepEqual(await invoke(h, 'dialog:selectFiles', { title: 'Pick' }), {
    name: 'selectFiles', args: [{ title: 'Pick' }],
  });
  assert.ok(calls.length >= 40);
});

test('handlers wrap AppError and unexpected errors into error payloads', async () => {
  const { core } = makeCore({
    getConfig: () => { throw new AppError('custom_code', 'Custom message'); },
    agentsStatus: () => { throw new Error('boom'); },
    agentsCheck: () => { throw new AppError('empty_msg', ''); },
  });
  const h = createHandlers(core);
  assert.deepEqual(await h['config:get'](), { error: { code: 'custom_code', message: 'Custom message' } });
  assert.deepEqual(await h['agents:status'](), { error: { code: 'internal_error', message: 'boom' } });
  assert.deepEqual(await h['agents:check'](), { error: { code: 'empty_msg', message: 'Внутренняя ошибка' } });
});

test('IPC validation rejects invalid arguments', async () => {
  const { core } = makeCore();
  const h = createHandlers(core);
  const expectInvalid = async (channel, args, message) => {
    const res = await h[channel](args);
    assert.ok(res && res.error, `${channel} should return error`);
    assert.equal(res.error.code, 'invalid_args', `${channel} code`);
    if (message) assert.equal(res.error.message, message);
  };

  await expectInvalid('config:set', null);
  await expectInvalid('config:set', []);
  await expectInvalid('config:set', 'str');
  await expectInvalid('config:set', { config: 'x' });
  await expectInvalid('tickets:list', []);
  await expectInvalid('tickets:list', 'r');
  await expectInvalid('tickets:list', { root: 5 });
  await expectInvalid('tickets:create', {});
  await expectInvalid('tickets:create', { id: 'T-1', root: 5 });
  await expectInvalid('tickets:create', { id: 'T-1', template: [] });
  await expectInvalid('tickets:create', { id: 'T-1', briefContent: 5 });
  await expectInvalid('tickets:get', {});
  await expectInvalid('tickets:get', { id: 1 });
  await expectInvalid('tickets:artifact', { id: 'T-1' });
  await expectInvalid('tickets:artifact', { name: 'brief.md' });
  await expectInvalid('tickets:saveArtifact', { id: 'T-1', name: 'brief.md' });
  await expectInvalid('tickets:saveArtifact', { id: 'T-1', name: 'brief.md', content: 5 });
  await expectInvalid('tickets:saveArtifact', { id: 1, name: 'brief.md', content: 'x' });
  await expectInvalid('tickets:delete', {});
  await expectInvalid('tickets:delete', { id: 1 });
  await expectInvalid('tickets:history', {});
  await expectInvalid('tickets:override', { id: 'T-1', stage: 'plan' });
  await expectInvalid('tickets:override', { id: 'T-1', stage: 'plan', status: 'done', note: 1 });
  await expectInvalid('tickets:openInZed', {});
  await expectInvalid('prompt:build', { id: 'T-1' });
  await expectInvalid('prompt:build', { id: 'T-1', stage: 'plan', runner: 1 });
  await expectInvalid('run:start', { stage: 'plan' });
  await expectInvalid('run:start', { id: 'T-1' });
  await expectInvalid('run:start', { id: 'T-1', stage: 'plan', promptText: 5 });
  await expectInvalid('run:start', { id: 'T-1', stage: 'plan', timeoutSec: 0 });
  await expectInvalid('run:start', { id: 'T-1', stage: 'plan', timeoutSec: -1 });
  await expectInvalid('run:start', { id: 'T-1', stage: 'plan', timeoutSec: 86401 });
  await expectInvalid('run:start', { id: 'T-1', stage: 'plan', timeoutSec: NaN });
  await expectInvalid('run:start', { id: 'T-1', stage: 'plan', timeoutSec: Infinity });
  await expectInvalid('run:start', { id: 'T-1', stage: 'plan', timeoutSec: '5' });
  await expectInvalid('run:start', { id: 'T-1', stage: 'plan', newSession: 'yes' });
  await expectInvalid('run:start', { id: 'T-1', stage: 'plan', model: 5 });
  await expectInvalid('run:start', { id: 'T-1', stage: 'plan', model: 'x'.repeat(201) });
  await expectInvalid('run:start', { id: 'T-1', stage: 'plan', auto: 'yes' });
  await expectInvalid('run:start', { id: 'T-1', stage: 'plan', sessionScope: 5 });
  await expectInvalid('run:start', { id: 'T-1', stage: 'plan', sessionScope: 'bad' });
  await expectInvalid('run:stop', 5);
  await expectInvalid('run:stop', null);
  await expectInvalid('run:stop', {});
  await expectInvalid('run:stop', { runId: 5 });
  await expectInvalid('runs:get', []);
  await expectInvalid('runs:get', { runId: undefined });
  await expectInvalid('clipboard:write', 5);
  await expectInvalid('clipboard:write', { text: 5 });
  await expectInvalid('clipboard:write', {});
  await expectInvalid('dialog:selectDirectory', []);
  await expectInvalid('dialog:selectDirectory', { title: 5 });
  await expectInvalid('app:openPath', {});
  await expectInvalid('app:openPath', { kind: 5 });
  await expectInvalid('app:openPath', { kind: 'x' });
  await expectInvalid('app:openPath', { kind: 'report' });
  await expectInvalid('app:openPath', { kind: 'report', id: 5 });
  await expectInvalid('app:openPath', { kind: 'report', id: '   ' });
  await expectInvalid('paths:check', {});
  await expectInvalid('paths:check', { path: '   ' }, 'Некорректный путь.');
  await expectInvalid('paths:check', { path: 5 }, 'Некорректный путь.');
  await expectInvalid('paths:check', { path: 'C:/x', kind: 5 });
  await expectInvalid('zed:confirmCalibration', 'yes');
  await expectInvalid('zed:confirmCalibration', { confirmed: 'yes' });
  await expectInvalid('jira:issue', {});
  await expectInvalid('jira:transitions', {});
  await expectInvalid('jira:transition', {});
  await expectInvalid('jira:transition', { key: 'K', transitionId: NaN });
  await expectInvalid('jira:transition', { key: 'K', transitionId: Infinity });
  await expectInvalid('jira:transition', { key: 'K', transitionId: true });
  await expectInvalid('jira:transition', { key: 'K', stage: 5 });
  await expectInvalid('jira:comment', { key: 'K' });
  await expectInvalid('jira:comment', { text: 'hi' });
  await expectInvalid('git:branch', []);
  await expectInvalid('git:branch', { root: 5 });
  await expectInvalid('templates:read', []);
  await expectInvalid('templates:read', { name: 5 });
  await expectInvalid('templates:reveal', []);
  await expectInvalid('templates:reveal', { name: 5 });
  await expectInvalid('templates:import', {});
  await expectInvalid('templates:import', { sourcePath: 5 });
  await expectInvalid('dialog:selectFiles', []);
  await expectInvalid('dialog:selectFiles', { title: 5 });
});

test('IPC enforces 2 MB limits on run:start, clipboard:write and tickets:create', async () => {
  const { core } = makeCore();
  const h = createHandlers(core);
  const runRes = await h['run:start']({ id: 'T-1', stage: 'plan', promptText: BIG });
  assert.deepEqual(runRes, { error: { code: 'prompt_too_large', message: 'Промт превышает допустимый размер 2 МБ.' } });
  const clipRes = await h['clipboard:write'](BIG);
  assert.deepEqual(clipRes, { error: { code: 'prompt_too_large', message: 'Промт превышает допустимый размер 2 МБ.' } });
  const briefRes = await h['tickets:create']({ id: 'T-1', briefContent: BIG });
  assert.deepEqual(briefRes, { error: { code: 'brief_too_large', message: 'Бриф превышает допустимый размер 2 МБ.' } });
  const artifactRes = await h['tickets:saveArtifact']({ id: 'T-1', name: 'brief.md', content: BIG });
  assert.deepEqual(artifactRes, { error: { code: 'artifact_too_large', message: 'Артефакт превышает допустимый размер 2 МБ.' } });
  const okModel = await h['run:start']({ id: 'T-1', stage: 'plan', model: 'x'.repeat(200), timeoutSec: 86400 });
  assert.ok(!okModel.error);
  const okBig = await h['run:start']({ id: 'T-1', stage: 'plan', promptText: 'x'.repeat(2 * 1024 * 1024) });
  assert.ok(!okBig.error);
});

test('registerIpc removes then handles every channel and delegates args', async () => {
  const { core } = makeCore();
  const ops = [];
  const registered = new Map();
  const ipcMain = {
    removeHandler(channel) {
      ops.push(['remove', channel]);
    },
    handle(channel, fn) {
      ops.push(['handle', channel]);
      registered.set(channel, fn);
    },
  };
  const handlers = registerIpc(ipcMain, core);
  assert.equal(registered.size, CHANNELS.length);
  assert.equal(ops.length, CHANNELS.length * 2);
  let removeThrows = false;
  const ipcMain2 = {
    removeHandler(channel) {
      if (channel === 'config:get' && !removeThrows) {
        removeThrows = true;
        throw new Error('none');
      }
    },
    handle(channel, fn) {
      registered.set(`2:${channel}`, fn);
    },
  };
  assert.doesNotThrow(() => registerIpc(ipcMain2, core));
  for (const channel of CHANNELS) {
    assert.equal(ops[CHANNELS.indexOf(channel) * 2][0], 'remove');
    assert.equal(ops[CHANNELS.indexOf(channel) * 2][1], channel);
    assert.equal(ops[CHANNELS.indexOf(channel) * 2 + 1][0], 'handle');
    assert.equal(ops[CHANNELS.indexOf(channel) * 2 + 1][1], channel);
    const fn = registered.get(channel);
    const res = await fn({ sender: {} }, { id: 'T-1', stage: 'plan', key: 'K-1', path: 'p', text: 't', name: 'n', status: 's', runId: 'r', root: 'r', title: 't', transitionId: 1 });
    const direct = await handlers[channel]({ id: 'T-1', stage: 'plan', key: 'K-1', path: 'p', text: 't', name: 'n', status: 's', runId: 'r', root: 'r', title: 't', transitionId: 1 });
    assert.deepEqual(res, direct, `delegation for ${channel}`);
  }
});
