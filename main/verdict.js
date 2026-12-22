'use strict';

const VERDICTS = {
  plan: ['ПЛАН ОК', 'ПЕРЕДЕЛАТЬ'],
  code: ['ГОТОВО', 'НА ДОРАБОТКУ'],
  final: ['МОЖНО В MR', 'НЕЛЬЗЯ В MR'],
};

const POSITIVE = new Set(['ПЛАН ОК', 'ГОТОВО', 'МОЖНО В MR']);
const NEGATIVE = new Set(['ПЕРЕДЕЛАТЬ', 'НА ДОРАБОТКУ', 'НЕЛЬЗЯ В MR']);

const RETURN_TARGET = {
  'ПЕРЕДЕЛАТЬ': 'plan',
  'НА ДОРАБОТКУ': 'code',
  'НЕЛЬЗЯ В MR': 'code',
  'ГОТОВО': 'final',
  'МОЖНО В MR': 'mr',
};

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const REGEX_CACHE = new Map();
function tokenRegex(token) {
  let re = REGEX_CACHE.get(token);
  if (!re) {
    const words = token.trim().split(/\s+/).map(escapeRegExp).join('\\s+');
    re = new RegExp(`(^|[^\\p{L}\\p{N}])(${words})(?=$|[^\\p{L}\\p{N}])`, 'iu');
    REGEX_CACHE.set(token, re);
  }
  re.lastIndex = 0;
  return re;
}

function findBestInLine(line, allowed) {
  let best = null;
  for (let order = 0; order < allowed.length; order++) {
    const token = allowed[order];
    const re = tokenRegex(token);
    const match = re.exec(line);
    if (!match) continue;
    const pos = match.index + (match[1] ? match[1].length : 0);
    if (!best || pos < best.pos || (pos === best.pos && order < best.order)) {
      best = { token, pos, order };
    }
  }
  return best ? best.token : null;
}

function parseVerdict(text, kind) {
  const allowed = VERDICTS[kind];
  if (typeof text !== 'string' || !Array.isArray(allowed)) return null;
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);

  // 1. Lines mentioning "вердикт" have priority, in document order.
  for (const line of lines) {
    if (/вердикт/iu.test(line)) {
      const token = findBestInLine(line, allowed);
      if (token) return token;
    }
  }

  // 2. Fallback: first 40 lines, any allowed token.
  const limit = Math.min(lines.length, 40);
  for (let i = 0; i < limit; i++) {
    const token = findBestInLine(lines[i], allowed);
    if (token) return token;
  }
  return null;
}

function isEmptyBrief(input) {
  let text;
  if (Buffer.isBuffer(input)) {
    if (input.length < 200) return true;
    text = input.toString('utf8');
  } else {
    text = typeof input === 'string' ? input : '';
    if (Buffer.byteLength(text, 'utf8') < 200) return true;
  }
  if (text.includes('Пункт 1')) return true;
  if (text.includes('<ссылка')) return true;
  if (text.includes('<TICKET>')) return true;
  return false;
}

function isPlaceholderArtifact(input) {
  let text;
  if (Buffer.isBuffer(input)) {
    text = input.toString('utf8');
  } else if (typeof input === 'string') {
    text = input;
  } else {
    return true;
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (!text.trim()) return true;
  if (text.includes('ЗАПОЛНИ')) return true;
  if (text.includes('<TICKET>')) return true;
  return false;
}

function detectReturn(verdict) {
  return RETURN_TARGET[verdict] || null;
}

function isPositive(verdict) {
  return POSITIVE.has(verdict);
}

function isNegative(verdict) {
  return NEGATIVE.has(verdict);
}

module.exports = {
  VERDICTS,
  POSITIVE,
  NEGATIVE,
  RETURN_TARGET,
  parseVerdict,
  isEmptyBrief,
  isPlaceholderArtifact,
  detectReturn,
  isPositive,
  isNegative,
};
