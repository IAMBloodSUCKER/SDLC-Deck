'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function runIdArg(value) {
  return typeof value === 'string' ? { runId: value } : value;
}

const api = {
  configGet: () => ipcRenderer.invoke('config:get'),
  configSet: (config) => ipcRenderer.invoke('config:set', { config }),
  agentsStatus: () => ipcRenderer.invoke('agents:status'),
  agentsCheck: () => ipcRenderer.invoke('agents:check'),
  ticketsList: (args) => ipcRenderer.invoke('tickets:list', args || {}),
  ticketsCreate: (args) => ipcRenderer.invoke('tickets:create', args || {}),
  ticketsGet: (id) => ipcRenderer.invoke('tickets:get', { id }),
  promptBuild: (args) => ipcRenderer.invoke('prompt:build', args),
  runStart: (args) => ipcRenderer.invoke('run:start', args),
  runStop: (runIdOrObj) => ipcRenderer.invoke('run:stop', runIdArg(runIdOrObj)),
  runsGet: (runIdOrObj) => ipcRenderer.invoke('runs:get', runIdArg(runIdOrObj)),
  runsActive: () => ipcRenderer.invoke('runs:active'),
  artifactRead: (id, name) => ipcRenderer.invoke('tickets:artifact', { id, name }),
  artifactSave: (id, name, content) => ipcRenderer.invoke('tickets:saveArtifact', { id, name, content }),
  ticketsDelete: (id) => ipcRenderer.invoke('tickets:delete', { id }),
  history: (id) => ipcRenderer.invoke('tickets:history', { id }),
  override: (args) => ipcRenderer.invoke('tickets:override', args),
  appPaths: () => ipcRenderer.invoke('app:paths'),
  openFolder: (kind) => ipcRenderer.invoke('app:openPath', { kind }),
  openReport: (id) => ipcRenderer.invoke('app:openPath', { kind: 'report', id }),
  clipboardWrite: (text) => ipcRenderer.invoke('clipboard:write', { text }),
  selectDirectory: (args) => ipcRenderer.invoke('dialog:selectDirectory', args || {}),
  selectFiles: (args) => ipcRenderer.invoke('dialog:selectFiles', args || {}),
  gitBranch: (args) => ipcRenderer.invoke('git:branch', typeof args === 'string' ? { root: args } : (args || {})),
  templateRead: (name) => ipcRenderer.invoke('templates:read', typeof name === 'string' && name ? { name } : {}),
  templateReveal: (name) => ipcRenderer.invoke('templates:reveal', typeof name === 'string' && name ? { name } : {}),
  templateImport: (sourcePath) => ipcRenderer.invoke('templates:import', { sourcePath }),
  pathsCheck: (args) => ipcRenderer.invoke('paths:check', args),
  openInZed: (args) => ipcRenderer.invoke('tickets:openInZed', args),
  zedTestDelivery: () => ipcRenderer.invoke('zed:testDelivery'),
  zedConfirmCalibration: (value) => ipcRenderer.invoke('zed:confirmCalibration', value),
  zedGetCalibration: () => ipcRenderer.invoke('zed:getCalibration'),
  jiraStatus: () => ipcRenderer.invoke('jira:status'),
  jiraIssues: () => ipcRenderer.invoke('jira:issues'),
  jiraIssue: (key) => ipcRenderer.invoke('jira:issue', { key }),
  jiraTransitions: (key) => ipcRenderer.invoke('jira:transitions', { key }),
  jiraTransition: (args) => ipcRenderer.invoke('jira:transition', args),
  jiraComment: (args) => ipcRenderer.invoke('jira:comment', args),
  onEvent: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => {
      try {
        callback(payload);
      } catch {
        // Renderer listener errors are ignored.
      }
    };
    ipcRenderer.on('events', listener);
    return () => {
      ipcRenderer.removeListener('events', listener);
    };
  },
};

contextBridge.exposeInMainWorld('api', api);
