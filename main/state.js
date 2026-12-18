'use strict';

const fs = require('fs');
const path = require('path');
const { atomicWriteFile } = require('./sessions');

function defaultState() {
  return {
    zedCalibration: {
      confirmed: false,
      lastResult: null,
      ts: null,
    },
  };
}

function sanitizeState(raw) {
  const base = defaultState();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  if (raw.zedCalibration && typeof raw.zedCalibration === 'object' && !Array.isArray(raw.zedCalibration)) {
    const zc = raw.zedCalibration;
    base.zedCalibration.confirmed = zc.confirmed === true;
    base.zedCalibration.lastResult = zc.lastResult && typeof zc.lastResult === 'object'
      ? JSON.parse(JSON.stringify(zc.lastResult))
      : null;
    base.zedCalibration.ts = typeof zc.ts === 'string' && zc.ts ? zc.ts : null;
  }
  return base;
}

function createStateStore(file) {
  let state = defaultState();

  const readDisk = () => {
    if (typeof file !== 'string' || !file) return defaultState();
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      return sanitizeState(parsed);
    } catch {
      return defaultState();
    }
  };

  state = readDisk();

  const persist = () => {
    if (typeof file !== 'string' || !file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      atomicWriteFile(file, `${JSON.stringify(state, null, 2)}\n`);
    } catch {
      // Disk errors must not break the app.
    }
  };

  return {
    get() {
      return JSON.parse(JSON.stringify(state));
    },
    save(patch) {
      if (patch && typeof patch === 'object') {
        state = sanitizeState(patch);
      }
      persist();
      return JSON.parse(JSON.stringify(state));
    },
    getZedCalibration() {
      return JSON.parse(JSON.stringify(state.zedCalibration));
    },
    setZedCalibration(patch) {
      if (patch && typeof patch === 'object') {
        state.zedCalibration = { ...state.zedCalibration, ...patch };
        if (patch.lastResult === null) state.zedCalibration.lastResult = null;
        if (patch.ts === undefined && patch.confirmed !== undefined && !patch.ts) {
          // keep existing ts unless explicitly set
        }
      }
      state = sanitizeState(state);
      persist();
      return JSON.parse(JSON.stringify(state.zedCalibration));
    },
    reload() {
      state = readDisk();
      return JSON.parse(JSON.stringify(state));
    },
  };
}

module.exports = { createStateStore, defaultState };
