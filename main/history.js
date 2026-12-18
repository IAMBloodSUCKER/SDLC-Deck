'use strict';

const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');

function appendEvent(eventsFile, event) {
  const ev = { ...(event || {}) };
  if (!ev.ts) ev.ts = new Date().toISOString();
  fs.mkdirSync(path.dirname(eventsFile), { recursive: true });
  fs.appendFileSync(eventsFile, `${JSON.stringify(ev)}\n`, 'utf8');
  return ev;
}

function readEvents(eventsFile, options = {}) {
  const filterTicket = options && options.ticket;
  let raw;
  try {
    raw = fs.readFileSync(eventsFile, 'utf8');
  } catch {
    return [];
  }
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    if (filterTicket && parsed.ticket !== filterTicket) continue;
    const tsMs = typeof parsed.ts === 'string' && !Number.isNaN(Date.parse(parsed.ts))
      ? Date.parse(parsed.ts)
      : (typeof parsed.tsMs === 'number' ? parsed.tsMs : 0);
    out.push({ ...parsed, tsMs });
  }
  return out;
}

function getOverrides(eventsFile) {
  const map = {};
  for (const ev of readEvents(eventsFile)) {
    if (ev.type !== 'override') continue;
    if (typeof ev.ticket !== 'string' || typeof ev.stage !== 'string') continue;
    if (!map[ev.ticket]) map[ev.ticket] = {};
    map[ev.ticket][ev.stage] = ev;
  }
  return map;
}

function parseGitLine(line) {
  const i1 = line.indexOf('|');
  if (i1 < 0) return null;
  const i2 = line.indexOf('|', i1 + 1);
  if (i2 < 0) return null;
  const i3 = line.indexOf('|', i2 + 1);
  if (i3 < 0) return null;
  const hash = line.slice(0, i1);
  const date = line.slice(i1 + 1, i2);
  const author = line.slice(i2 + 1, i3);
  const subject = line.slice(i3 + 1);
  const tsMs = Number.isNaN(Date.parse(date)) ? 0 : Date.parse(date);
  return { hash, date, author, subject, tsMs };
}

function readGitLog({ root, ticket, spawn = childProcess.spawn, timeoutMs = 5000 } = {}) {
  return new Promise((resolve) => {
    if (typeof root !== 'string' || !root.trim() || typeof ticket !== 'string' || !ticket.trim()) {
      resolve([]);
      return;
    }
    let settled = false;
    let child = null;
    let timer = null;
    const done = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(value);
    };
    const spawnFn = typeof spawn === 'function' ? spawn : childProcess.spawn;
    try {
      child = spawnFn(
        'git',
        ['-C', path.resolve(root), '--no-pager', 'log', '--date=iso', '--pretty=format:%h|%ad|%an|%s', '--', `task/${ticket}`],
        { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
      );
    } catch {
      resolve([]);
      return;
    }
    if (!child || typeof child.on !== 'function') {
      resolve([]);
      return;
    }
    let stdout = '';
    if (child.stdout && typeof child.stdout.on === 'function') {
      child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    }
    if (child.stderr && typeof child.stderr.on === 'function') {
      // Drain stderr to avoid blocking.
      child.stderr.on('data', () => {});
    }
    if (child.stdin && typeof child.stdin.end === 'function') {
      try { child.stdin.end(); } catch { /* ignore */ }
    }
    child.on('error', () => done([]));
    child.on('close', (code) => {
      if (code !== 0) {
        done([]);
        return;
      }
      const items = [];
      for (const rawLine of stdout.split(/\r?\n/)) {
        const line = rawLine.trimEnd();
        if (!line) continue;
        const parsed = parseGitLine(line);
        if (parsed) items.push(parsed);
      }
      done(items);
    });
    timer = setTimeout(() => {
      try {
        if (child && typeof child.kill === 'function') child.kill();
      } catch {
        // ignore
      }
      done([]);
    }, typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : 5000);
    if (timer && typeof timer.unref === 'function') timer.unref();
  });
}

async function getHistory({ eventsFile, root, ticket, spawn, timeoutMs } = {}) {
  const events = readEvents(eventsFile, { ticket }).map((ev) => ({ kind: 'event', ...ev }));
  let gitItems = [];
  if (root) {
    const log = await readGitLog({ root, ticket, spawn, timeoutMs });
    gitItems = log.map((g) => ({
      kind: 'git',
      type: 'git',
      hash: g.hash,
      date: g.date,
      author: g.author,
      subject: g.subject,
      ts: g.date,
      tsMs: g.tsMs,
    }));
  }
  const merged = [...events, ...gitItems];
  merged.sort((a, b) => (a.tsMs || 0) - (b.tsMs || 0));
  return merged;
}

module.exports = {
  appendEvent,
  readEvents,
  getOverrides,
  parseGitLine,
  readGitLog,
  getHistory,
};
