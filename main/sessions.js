'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function atomicWriteFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  fs.writeFileSync(tmp, data, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch {
    try {
      fs.unlinkSync(file);
    } catch {
      // ignore
    }
    fs.renameSync(tmp, file);
  }
}

function createSessionsStore(file) {
  let items = [];

  const readDisk = () => {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      return Array.isArray(parsed) ? parsed.filter((s) => s && typeof s === 'object') : [];
    } catch {
      return [];
    }
  };

  items = readDisk();

  const persist = () => {
    try {
      atomicWriteFile(file, `${JSON.stringify(items, null, 2)}\n`);
    } catch {
      // ignore disk errors to not break runs
    }
  };

  return {
    load() {
      items = readDisk();
      return items.slice();
    },
    list() {
      return items.slice();
    },
    save(next) {
      if (Array.isArray(next)) items = next.slice();
      persist();
      return items.slice();
    },
    add(session) {
      items.push(session);
      persist();
      return session;
    },
    update(sessionId, patch) {
      let updated = null;
      for (let i = items.length - 1; i >= 0; i--) {
        if (items[i].sessionId === sessionId) {
          items[i] = { ...items[i], ...patch };
          updated = items[i];
          break;
        }
      }
      if (updated) persist();
      return updated;
    },
    findLatest({ ticket, stage } = {}) {
      let latest = null;
      for (const item of items) {
        if (!item || item.ticket !== ticket || item.stage !== stage) continue;
        if (!latest) {
          latest = item;
          continue;
        }
        const a = String(item.createdAt || '');
        const b = String(latest.createdAt || '');
        if (a > b || (a === b)) latest = item;
      }
      return latest ? { ...latest } : null;
    },
    findLatestForTicket(ticket, { runner } = {}) {
      let latest = null;
      for (const item of items) {
        if (!item || item.ticket !== ticket) continue;
        if (runner && item.runner !== runner) continue;
        if (!latest) {
          latest = item;
          continue;
        }
        const a = String(item.createdAt || '');
        const b = String(latest.createdAt || '');
        if (a > b || (a === b)) latest = item;
      }
      return latest ? { ...latest } : null;
    },
  };
}

function generateSessionId(ticket, stage, now = Date.now, randomFn) {
  const time = typeof now === 'function' ? now() : (now === undefined ? Date.now() : now);
  let rand;
  if (typeof randomFn === 'function') {
    rand = randomFn();
  } else {
    rand = crypto.randomBytes(4).toString('hex');
  }
  if (typeof rand === 'number') rand = rand.toString(16);
  rand = String(rand);
  return `oc-${ticket}-${stage}-${time}-${rand}`;
}

module.exports = { createSessionsStore, generateSessionId, atomicWriteFile };
