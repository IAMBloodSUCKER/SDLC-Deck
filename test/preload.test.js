'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { CHANNELS } = require('../main/ipc');

const PRELOAD_SRC = fs.readFileSync(path.join(__dirname, '..', 'main', 'preload.js'), 'utf8');

function loadPreload() {
  const invoked = [];
  const onCalls = [];
  const removed = [];
  const exposed = [];
  const required = [];
  const electron = {
    contextBridge: {
      exposeInMainWorld(name, value) {
        exposed.push({ name, value });
      },
    },
    ipcRenderer: {
      invoke(...args) {
        const normalized = args.map((a) => (a && typeof a === 'object' ? JSON.parse(JSON.stringify(a)) : a));
        invoked.push(normalized);
        return Promise.resolve({ ok: true, args: normalized.slice(1) });
      },
      on(event, listener) {
        onCalls.push({ event, listener });
      },
      removeListener(event, listener) {
        removed.push({ event, listener });
      },
    },
  };
  const sandbox = {
    require(id) {
      required.push(id);
      if (id === 'electron') return electron;
      throw new Error(`Unexpected require: ${id}`);
    },
    module: { exports: {} },
    exports: {},
  };
  vm.runInNewContext(PRELOAD_SRC, sandbox, { filename: 'preload.js' });
  return { invoked, onCalls, removed, exposed, required };
}

test('preload exposes api and only requires electron', () => {
  const { exposed, required } = loadPreload();
  assert.deepEqual(required, ['electron']);
  assert.equal(exposed.length, 1);
  assert.equal(exposed[0].name, 'api');
  const api = exposed[0].value;
  assert.deepEqual(Object.keys(api).sort(), [
    'agentsCheck', 'agentsStatus', 'appPaths', 'artifactRead', 'artifactSave', 'clipboardWrite',
    'configGet', 'configSet', 'gitBranch', 'history', 'jiraComment', 'jiraIssue', 'jiraIssues',
    'jiraStatus', 'jiraTransition', 'jiraTransitions', 'onEvent', 'openFolder', 'openInZed',
    'openReport', 'override', 'pathsCheck', 'promptBuild', 'runStart', 'runStop', 'runsActive',
    'runsGet', 'selectDirectory', 'selectFiles', 'templateImport', 'templateRead',
    'templateReveal', 'ticketsCreate', 'ticketsDelete', 'ticketsGet', 'ticketsList',
    'zedConfirmCalibration', 'zedGetCalibration', 'zedTestDelivery',
  ].sort());
});

test('preload maps every api method to a distinct channel covering CHANNELS', async () => {
  const { exposed, invoked } = loadPreload();
  const api = exposed[0].value;
  const cases = [
    ['configGet', [], 'config:get', []],
    ['configSet', [{ a: 1 }], 'config:set', [{ config: { a: 1 } }]],
    ['agentsStatus', [], 'agents:status', []],
    ['agentsCheck', [], 'agents:check', []],
    ['ticketsList', [], 'tickets:list', [{}]],
    ['ticketsList', [{ root: 'r' }], 'tickets:list', [{ root: 'r' }]],
    ['ticketsCreate', [], 'tickets:create', [{}]],
    ['ticketsCreate', [{ id: 'T-1' }], 'tickets:create', [{ id: 'T-1' }]],
    ['ticketsGet', ['T-1'], 'tickets:get', [{ id: 'T-1' }]],
    ['promptBuild', [{ id: 'T-1', stage: 'plan' }], 'prompt:build', [{ id: 'T-1', stage: 'plan' }]],
    ['runStart', [{ id: 'T-1' }], 'run:start', [{ id: 'T-1' }]],
    ['runStop', ['r-1'], 'run:stop', [{ runId: 'r-1' }]],
    ['runStop', [{ runId: 'r-2' }], 'run:stop', [{ runId: 'r-2' }]],
    ['runsGet', ['r-1'], 'runs:get', [{ runId: 'r-1' }]],
    ['runsGet', [{ runId: 'r-2' }], 'runs:get', [{ runId: 'r-2' }]],
    ['runsActive', [], 'runs:active', []],
    ['artifactRead', ['T-1', 'brief.md'], 'tickets:artifact', [{ id: 'T-1', name: 'brief.md' }]],
    ['artifactSave', ['T-1', 'brief.md', 'text'], 'tickets:saveArtifact', [{ id: 'T-1', name: 'brief.md', content: 'text' }]],
    ['ticketsDelete', ['T-1'], 'tickets:delete', [{ id: 'T-1' }]],
    ['history', ['T-1'], 'tickets:history', [{ id: 'T-1' }]],
    ['override', [{ id: 'T-1' }], 'tickets:override', [{ id: 'T-1' }]],
    ['appPaths', [], 'app:paths', []],
    ['openFolder', ['prompts'], 'app:openPath', [{ kind: 'prompts' }]],
    ['openFolder', ['templates'], 'app:openPath', [{ kind: 'templates' }]],
    ['openReport', ['T-1'], 'app:openPath', [{ kind: 'report', id: 'T-1' }]],
    ['clipboardWrite', ['abc'], 'clipboard:write', [{ text: 'abc' }]],
    ['selectDirectory', [], 'dialog:selectDirectory', [{}]],
    ['selectDirectory', [{ title: 'x' }], 'dialog:selectDirectory', [{ title: 'x' }]],
    ['pathsCheck', [{ path: 'C:/x' }], 'paths:check', [{ path: 'C:/x' }]],
    ['openInZed', [{ id: 'T-1' }], 'tickets:openInZed', [{ id: 'T-1' }]],
    ['zedTestDelivery', [], 'zed:testDelivery', []],
    ['zedConfirmCalibration', [true], 'zed:confirmCalibration', [true]],
    ['zedConfirmCalibration', [{ confirmed: false }], 'zed:confirmCalibration', [{ confirmed: false }]],
    ['zedGetCalibration', [], 'zed:getCalibration', []],
    ['jiraStatus', [], 'jira:status', []],
    ['jiraIssues', [], 'jira:issues', []],
    ['jiraIssue', ['T-1'], 'jira:issue', [{ key: 'T-1' }]],
    ['jiraTransitions', ['T-1'], 'jira:transitions', [{ key: 'T-1' }]],
    ['jiraTransition', [{ key: 'T-1', transitionId: 11 }], 'jira:transition', [{ key: 'T-1', transitionId: 11 }]],
    ['jiraComment', [{ key: 'T-1', text: 'hi' }], 'jira:comment', [{ key: 'T-1', text: 'hi' }]],
    ['gitBranch', [], 'git:branch', [{}]],
    ['gitBranch', ['C:/p'], 'git:branch', [{ root: 'C:/p' }]],
    ['gitBranch', [{ root: 'C:/p' }], 'git:branch', [{ root: 'C:/p' }]],
    ['templateRead', [], 'templates:read', [{}]],
    ['templateRead', ['x.md'], 'templates:read', [{ name: 'x.md' }]],
    ['templateReveal', [], 'templates:reveal', [{}]],
    ['templateReveal', ['x.md'], 'templates:reveal', [{ name: 'x.md' }]],
    ['templateImport', ['C:/a.md'], 'templates:import', [{ sourcePath: 'C:/a.md' }]],
    ['selectFiles', [], 'dialog:selectFiles', [{}]],
    ['selectFiles', [{ title: 'Pick' }], 'dialog:selectFiles', [{ title: 'Pick' }]],
  ];
  const seen = new Set();
  for (const [method, args, channel, expectedArgs] of cases) {
    const before = invoked.length;
    const result = await api[method](...args);
    assert.equal(invoked.length, before + 1, `${method} should invoke once`);
    const call = invoked[invoked.length - 1];
    assert.equal(call[0], channel, `${method} channel`);
    assert.deepEqual(call.slice(1), expectedArgs, `${method} args`);
    assert.deepEqual(result, { ok: true, args: call.slice(1) });
    seen.add(channel);
  }
  assert.deepEqual([...seen].sort(), [...CHANNELS].sort());
});

test('preload zero-argument channels invoke without extra args', () => {
  const { exposed, invoked } = loadPreload();
  const api = exposed[0].value;
  api.configGet();
  api.appPaths();
  api.runsActive();
  assert.deepEqual(invoked.map((c) => c.length), [1, 1, 1]);
});

test('preload onEvent registers, forwards, swallows and unregisters', () => {
  const { exposed, onCalls, removed } = loadPreload();
  const api = exposed[0].value;
  const noop = api.onEvent('not a function');
  assert.equal(typeof noop, 'function');
  assert.equal(onCalls.length, 0);
  noop();

  const received = [];
  const off = api.onEvent((payload) => received.push(payload));
  assert.equal(onCalls.length, 1);
  assert.equal(onCalls[0].event, 'events');
  const listener = onCalls[0].listener;
  listener({}, { type: 'x', value: 1 });
  assert.deepEqual(received, [{ type: 'x', value: 1 }]);

  const throwing = api.onEvent(() => { throw new Error('boom'); });
  assert.equal(onCalls.length, 2);
  assert.doesNotThrow(() => onCalls[1].listener({}, { type: 'y' }));

  off();
  assert.equal(removed.length, 1);
  assert.equal(removed[0].event, 'events');
  assert.equal(removed[0].listener, listener);
  throwing();
  assert.equal(removed.length, 2);
});
