'use strict';

const fs = require('fs');
const path = require('path');
const { AppError } = require('./errors');
const { parseVerdict, isEmptyBrief } = require('./verdict');
const { computeStages } = require('./status');

const TICKET_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

const ARTIFACT_WHITELIST = [
  'brief.md',
  'plan.md',
  'plan-review.md',
  'implementer-report.md',
  'review-report.md',
  'map-diff.md',
  'requests.http',
  'jira-log.md',
  'final-review.md',
];

const ARTIFACT_KEYS = {
  'brief.md': 'brief',
  'plan.md': 'plan',
  'plan-review.md': 'planReview',
  'implementer-report.md': 'implementerReport',
  'review-report.md': 'reviewReport',
  'map-diff.md': 'mapDiff',
  'requests.http': 'requests',
  'jira-log.md': 'jiraLog',
  'final-review.md': 'finalReview',
};

const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024;

function validateTicketId(id) {
  if (typeof id !== 'string') {
    throw new AppError('invalid_ticket', 'Некорректный идентификатор задачи.');
  }
  if (!id || id.length > 64) {
    throw new AppError('invalid_ticket', 'Некорректный идентификатор задачи.');
  }
  if (id.includes('\0') || id.includes('/') || id.includes('\\') || id.includes('..')) {
    throw new AppError('invalid_ticket', 'Некорректный идентификатор задачи.');
  }
  if (!TICKET_RE.test(id)) {
    throw new AppError('invalid_ticket', 'Некорректный идентификатор задачи.');
  }
  return id;
}

function validateArtifactName(name) {
  if (typeof name !== 'string' || !name) {
    throw new AppError('invalid_artifact', 'Недопустимое имя артефакта.');
  }
  if (name.includes('\0') || name.includes('..') || name.includes('/') || name.includes('\\')
    || name.startsWith('~') || path.isAbsolute(name)
    || /%2e|%2f|%5c/i.test(name)) {
    throw new AppError('invalid_artifact', 'Недопустимое имя артефакта.');
  }
  if (!ARTIFACT_WHITELIST.includes(name)) {
    throw new AppError('invalid_artifact', 'Недопустимое имя артефакта.');
  }
  return name;
}

function safeTaskDir(root, id) {
  validateTicketId(id);
  if (typeof root !== 'string' || !root.trim()) {
    throw new AppError('root_not_allowed', 'Корень проекта не задан.');
  }
  return path.join(path.resolve(root), 'task', id);
}

function safeArtifactPath(root, id, name) {
  validateArtifactName(name);
  const taskDir = safeTaskDir(root, id);
  const full = path.join(taskDir, name);
  const rel = path.relative(taskDir, full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new AppError('invalid_artifact', 'Недопустимое имя артефакта.');
  }
  return full;
}

function statFileSafe(filePath) {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return null;
    return st;
  } catch {
    return null;
  }
}

function readArtifact(root, id, name, options = {}) {
  const maxBytes = typeof options.maxBytes === 'number' && options.maxBytes > 0
    ? options.maxBytes
    : MAX_ARTIFACT_BYTES;
  const filePath = safeArtifactPath(root, id, name);
  const st = statFileSafe(filePath);
  if (!st) {
    throw new AppError('artifact_not_found', `Артефакт ${name} не найден.`);
  }
  if (st.size > maxBytes) {
    throw new AppError('artifact_too_large', `Артефакт ${name} слишком большой (${st.size} байт).`);
  }
  let content;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch {
    throw new AppError('artifact_not_found', `Артефакт ${name} не найден.`);
  }
  return {
    id,
    name,
    content,
    size: Buffer.byteLength(content, 'utf8'),
    mtime: st.mtime.toISOString(),
  };
}

function artifactPathFor(root, id, name) {
  return safeArtifactPath(root, id, name);
}

function buildTicket(root, id, options = {}) {
  validateTicketId(id);
  const resolvedRoot = path.resolve(root);
  const taskDir = path.join(resolvedRoot, 'task', id);
  let exists = false;
  try {
    exists = fs.statSync(taskDir).isDirectory();
  } catch {
    exists = false;
  }

  const activeStage = options && typeof options.activeStage === 'string' ? options.activeStage : null;

  const info = {};
  let maxMtimeMs = null;
  let maxMtimeIso = null;

  for (const name of ARTIFACT_WHITELIST) {
    const filePath = path.join(taskDir, name);
    const st = exists ? statFileSafe(filePath) : null;
    if (st) {
      const mtime = st.mtime.toISOString();
      info[name] = {
        present: true,
        mtime,
        size: st.size,
        path: filePath,
      };
      if (maxMtimeMs === null || st.mtimeMs > maxMtimeMs) {
        maxMtimeMs = st.mtimeMs;
        maxMtimeIso = mtime;
      }
    } else {
      info[name] = { present: false };
    }
  }

  const readText = (name) => {
    if (!info[name].present) return '';
    try {
      return fs.readFileSync(info[name].path, 'utf8');
    } catch {
      return '';
    }
  };

  const briefText = readText('brief.md');
  const briefFilled = info['brief.md'].present ? !isEmptyBrief(briefText) : false;
  let briefFirstLine = '';
  if (info['brief.md'].present) {
    const line = briefText.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) || '';
    briefFirstLine = line.slice(0, 200);
  }

  const planText = readText('plan.md');
  const planReviewText = readText('plan-review.md');
  const implementerText = readText('implementer-report.md');
  const reviewText = readText('review-report.md');
  const mapDiffText = readText('map-diff.md');
  const finalReviewText = readText('final-review.md');

  const planVerdict = info['plan-review.md'].present ? parseVerdict(planReviewText, 'plan') : null;
  const codeVerdict = info['review-report.md'].present ? parseVerdict(reviewText, 'code') : null;
  let finalVerdict = null;
  if (info['final-review.md'].present) {
    finalVerdict = parseVerdict(finalReviewText, 'final');
  } else if (info['review-report.md'].present) {
    finalVerdict = parseVerdict(reviewText, 'final');
  }

  // Prevent unused variable lint noise; these texts are read for potential future use.
  void planText;
  void implementerText;
  void mapDiffText;

  const artifacts = {
    brief: info['brief.md'].present
      ? { present: true, mtime: info['brief.md'].mtime, size: info['brief.md'].size, filled: briefFilled }
      : { present: false, filled: false },
    plan: info['plan.md'].present
      ? { present: true, mtime: info['plan.md'].mtime, size: info['plan.md'].size }
      : { present: false },
    planReview: info['plan-review.md'].present
      ? { present: true, mtime: info['plan-review.md'].mtime, size: info['plan-review.md'].size, verdict: planVerdict }
      : { present: false, verdict: null },
    requests: info['requests.http'].present
      ? { present: true, mtime: info['requests.http'].mtime, size: info['requests.http'].size }
      : { present: false },
    implementerReport: info['implementer-report.md'].present
      ? { present: true, mtime: info['implementer-report.md'].mtime, size: info['implementer-report.md'].size }
      : { present: false },
    reviewReport: info['review-report.md'].present
      ? { present: true, mtime: info['review-report.md'].mtime, size: info['review-report.md'].size, verdict: codeVerdict }
      : { present: false, verdict: null },
    mapDiff: info['map-diff.md'].present
      ? { present: true, mtime: info['map-diff.md'].mtime, size: info['map-diff.md'].size }
      : { present: false },
    jiraLog: info['jira-log.md'].present
      ? { present: true, mtime: info['jira-log.md'].mtime, size: info['jira-log.md'].size }
      : { present: false },
    finalReview: info['final-review.md'].present
      ? { present: true, mtime: info['final-review.md'].mtime, size: info['final-review.md'].size }
      : { present: false },
  };

  const computed = computeStages({
    briefFilled,
    briefPresent: info['brief.md'].present,
    planPresent: info['plan.md'].present,
    planReviewPresent: info['plan-review.md'].present,
    planVerdict,
    requestsPresent: info['requests.http'].present,
    implementerReportPresent: info['implementer-report.md'].present,
    reviewReportPresent: info['review-report.md'].present,
    codeVerdict,
    mapDiffPresent: info['map-diff.md'].present,
    finalReviewPresent: info['final-review.md'].present,
    finalVerdict,
    activeStage,
  });

  return {
    id,
    root: resolvedRoot,
    taskDir,
    exists,
    artifacts,
    stages: computed.stages,
    currentStage: computed.currentStage,
    briefFirstLine,
    lastModified: maxMtimeIso,
  };
}

function listTickets(root, options = {}) {
  if (typeof root !== 'string' || !root.trim()) return [];
  const resolvedRoot = path.resolve(root);
  const taskRoot = path.join(resolvedRoot, 'task');
  let entries;
  try {
    entries = fs.readdirSync(taskRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const activeStageOpt = options && options.activeStage;
  const activeFor = (id) => {
    if (typeof activeStageOpt === 'function') return activeStageOpt(id);
    return typeof activeStageOpt === 'string' ? activeStageOpt : null;
  };
  const ids = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const id = entry.name;
    try {
      validateTicketId(id);
    } catch {
      continue;
    }
    ids.push(id);
  }
  ids.sort((a, b) => a.localeCompare(b));
  const tickets = [];
  for (const id of ids) {
    try {
      tickets.push(buildTicket(resolvedRoot, id, { activeStage: activeFor(id) }));
    } catch {
      // Skip unreadable tickets.
    }
  }
  return tickets;
}

function findTicketRoot(roots, id) {
  validateTicketId(id);
  if (!Array.isArray(roots)) return null;
  for (const root of roots) {
    if (typeof root !== 'string' || !root.trim()) continue;
    const resolvedRoot = path.resolve(root);
    const taskDir = path.join(resolvedRoot, 'task', id);
    try {
      if (fs.statSync(taskDir).isDirectory()) return resolvedRoot;
    } catch {
      // continue
    }
  }
  return null;
}

function getTemplatesInfo(templatesDir) {
  if (typeof templatesDir !== 'string' || !templatesDir.trim()) {
    return { dir: null, exists: false, templates: [] };
  }
  const dir = path.resolve(templatesDir);
  let exists = false;
  try {
    exists = fs.statSync(dir).isDirectory();
  } catch {
    exists = false;
  }
  if (!exists) return { dir, exists: false, templates: [] };
  let templates = [];
  try {
    templates = fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.md'))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    templates = [];
  }
  return { dir, exists: true, templates };
}

module.exports = {
  TICKET_RE,
  ARTIFACT_WHITELIST,
  ARTIFACT_KEYS,
  MAX_ARTIFACT_BYTES,
  validateTicketId,
  validateArtifactName,
  safeTaskDir,
  safeArtifactPath,
  artifactPathFor,
  readArtifact,
  buildTicket,
  listTickets,
  findTicketRoot,
  getTemplatesInfo,
};
