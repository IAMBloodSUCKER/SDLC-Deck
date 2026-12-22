'use strict';

const fs = require('fs');
const path = require('path');
const { atomicWriteFile } = require('./sessions');
const { safeTaskDir } = require('./scanner');
const { parseVerdict, isPlaceholderArtifact } = require('./verdict');

const STATUS_LABELS = {
  done: 'готово',
  returned: 'на доработку',
  blocked: 'заблокирован',
  not_started: 'не начат',
  running: 'выполняется',
  ready: 'готов',
  failed: 'ошибка',
};

const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'TRACE', 'CONNECT'];

function substituteVars(value, vars) {
  return String(value).replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (match, name) => (
    Object.prototype.hasOwnProperty.call(vars, name) ? vars[name] : match
  ));
}

function hasUnresolvedPlaceholder(text) {
  if (typeof text !== 'string') return false;
  return /<[^>\n]+>/.test(text) || /\{\{[^}]*\}\}/.test(text) || /ЗАПОЛНИ/iu.test(text);
}

function collectVars(text) {
  const vars = {};
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  for (const line of lines) {
    const m = line.match(/^\s*@([\w.-]+)\s*=\s*(.*)$/);
    if (!m) continue;
    let value = m[2].trim();
    if (/^".*"$/.test(value) || /^'.*'$/.test(value)) value = value.slice(1, -1);
    vars[m[1]] = value;
  }
  return vars;
}

function parseHeaders(lines, vars) {
  const headers = [];
  let index = 0;
  for (; index < lines.length; index++) {
    const raw = lines[index];
    if (!raw.trim()) {
      index += 1;
      break;
    }
    if (/^\s*(#|\/\/)/.test(raw)) continue;
    const m = raw.match(/^\s*([!#$%&'*+\-.^_`|~0-9A-Za-z]+)\s*:\s*(.*)$/);
    if (!m) {
      // Not a header line: the body starts here.
      break;
    }
    const name = m[1];
    const value = substituteVars(m[2].trim(), vars);
    if (hasUnresolvedPlaceholder(value)) continue;
    headers.push({ name, value });
  }
  return { headers, index };
}

function formatBody(body) {
  const trimmed = String(body || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

function parseHttpRequests(text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const vars = collectVars(source);

  const blocks = [];
  let current = [];
  for (const line of source.split('\n')) {
    if (/^\s*###/.test(line)) {
      if (current.length) blocks.push(current);
      current = [];
      continue;
    }
    if (/^\s*@[\w.-]+\s*=/.test(line)) continue;
    current.push(line);
  }
  if (current.length) blocks.push(current);

  const result = [];
  const seen = new Set();

  for (const block of blocks) {
    let i = 0;
    while (i < block.length && (!block[i].trim() || /^\s*(#|\/\/)/.test(block[i]))) i++;
    if (i >= block.length) continue;

    const requestRe = new RegExp(`^\\s*(${HTTP_METHODS.join('|')})\\s+(\\S+)(?:\\s+HTTP\\/[\\d.]+)?\\s*$`, 'i');
    const m = block[i].match(requestRe);
    if (!m) continue;

    const method = m[1].toUpperCase();
    const url = substituteVars(m[2], vars).trim();
    if (!/^https?:\/\//i.test(url)) continue;
    if (hasUnresolvedPlaceholder(url)) continue;
    if (/\s/.test(url)) continue;

    const { headers, index } = parseHeaders(block.slice(i + 1), vars);
    const rawBody = substituteVars(block.slice((i + 1) + index).join('\n'), vars);
    if (/ЗАПОЛНИ/iu.test(rawBody)) continue;
    const body = formatBody(rawBody);

    const dedupeKey = [
      method,
      url,
      headers.map((h) => `${h.name}: ${h.value}`).join('\n'),
      body,
    ].join('\n--\n');
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    result.push({
      method,
      url,
      headers,
      body,
      raw: block.join('\n').trim(),
    });
  }

  return result;
}

function extractSection(text, headingRe) {
  if (typeof text !== 'string') return '';
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  let start = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(#{1,6})\s+(.*)$/);
    if (m && headingRe.test(m[2].trim())) {
      start = i + 1;
      level = m[1].length;
      break;
    }
  }
  if (start < 0) return '';
  const out = [];
  for (let i = start; i < lines.length; i++) {
    const m = lines[i].match(/^(#{1,6})\s+/);
    if (m && m[1].length <= level) break;
    out.push(lines[i]);
  }
  return out.join('\n').trim();
}

function cleanInline(value) {
  return String(value || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__/g, '')
    .replace(/`/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractBullets(section) {
  if (!section) return [];
  return section
    .split('\n')
    .map((line) => line.match(/^\s*[-*+]\s+(.*)$/))
    .filter(Boolean)
    .map((m) => cleanInline(m[1]))
    .filter((line) => line && !/ЗАПОЛНИ/iu.test(line) && !/<TICKET>/.test(line));
}

function extractChangedFiles(text) {
  const section = extractSection(text, /^измен[её]нные\s+файлы/iu);
  if (!section) return [];
  const files = [];
  for (const line of section.split('\n')) {
    const m = line.match(/^\s*[-*+]\s+(.*)$/);
    if (!m) continue;
    const item = m[1].trim();
    if (!item || /ЗАПОЛНИ/iu.test(item) || /<TICKET>/.test(item)) continue;
    const backtick = item.match(/`([^`]+)`/);
    let file = backtick ? backtick[1] : '';
    if (!file) {
      const token = item.split(/\s+/)[0];
      file = token;
    }
    file = file.replace(/^\.\//, '').replace(/^[("']+|[)"',]+$/g, '');
    if (!file || /[<>]/.test(file)) continue;
    if (!/[./\\]/.test(file) && !backtick) continue;
    files.push(file);
  }
  return uniqueStrings(files);
}

function uniqueStrings(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const value = String(item || '').trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

const FRONT_PATH_RE = /(^|\/)(front(?:end)?|client|web|ui|renderer|components?|pages?|screens?|views?|styles?|public|assets?)(\/|$)/i;
const FRONT_EXT_RE = /\.(jsx|tsx|vue|svelte|css|scss|less|html)$/i;
const BACK_PATH_RE = /(^|\/)(back(?:end)?|server|api|services?|controllers?|routes?|models?|repositor(?:y|ies)|db|database|migrations?|handlers?|middleware|main|core|lib)(\/|$)/i;
const BACK_EXT_RE = /\.(sql|java|kt|go|py|rb|php|cs)$/i;

function classifyFile(file) {
  const value = String(file || '');
  if (FRONT_PATH_RE.test(value) || FRONT_EXT_RE.test(value)) return 'front';
  if (BACK_PATH_RE.test(value) || BACK_EXT_RE.test(value)) return 'back';
  return 'neutral';
}

function formatFileList(files, limit = 8) {
  if (files.length <= limit) return files.join(', ');
  return `${files.slice(0, limit).join(', ')} и ещё ${files.length - limit}`;
}

function sanitizeComment(text) {
  let out = String(text || '');
  out = out.replace(/[\u2012\u2013\u2014\u2015\u2212]/g, '-');
  out = out.replace(/фронтенд/giu, 'фронт');
  out = out.replace(/бэкенд/giu, 'бэк');
  const W = '[\\p{L}\\p{N}_]';
  const word = (body) => new RegExp(`(?<!${W})${body}(?!${W})`, 'giu');
  const replacements = [
    [word('в\\s+рамках'), ''],
    [word('осуществлено'), 'сделано'],
    [word('осуществлять'), 'делать'],
    [word('осуществлял'), 'делал'],
    [word('осуществляет'), 'делает'],
    [word('данный'), 'этот'],
    [word('данная'), 'эта'],
    [word('данное'), 'это'],
    [word('данные'), 'эти'],
    [word('данного'), 'этого'],
    [word('данной'), 'этой'],
    [word('данных'), 'этих'],
    [word('данному'), 'этому'],
    [word('данным'), 'этим'],
    [word('реализовано'), 'сделано'],
    [word('реализовал'), 'сделал'],
    [word('реализовала'), 'сделала'],
    [word('реализован'), 'сделан'],
    [word('необходимо\\s+отметить'), ''],
    [word('стоит\\s+отметить'), ''],
    [word('таким\\s+образом'), ''],
  ];
  for (const [re, replacement] of replacements) {
    out = out.replace(re, (match) => {
      if (!replacement) return replacement;
      const first = match[0];
      if (first === first.toUpperCase() && first !== first.toLowerCase()) {
        return replacement[0].toUpperCase() + replacement.slice(1);
      }
      return replacement;
    });
  }
  out = out.replace(/[ \t]+/g, ' ');
  out = out.replace(/\s+([.,;:!?])/g, '$1');
  out = out.replace(/([.,;:!?])\s*\./g, '$1');
  out = out.replace(/\s*\n\s*/g, '\n');
  out = out.replace(/^[ \t]+|[ \t]+$/gm, '');
  return out.trim();
}

function buildAnalystComment({ ticket, implementerReport, changedFiles, requests, reviewReport, finalReview } = {}) {
  const id = typeof ticket === 'string' ? ticket : (ticket && ticket.id) || '';

  const files = uniqueStrings([
    ...(Array.isArray(changedFiles) ? changedFiles : []),
    ...extractChangedFiles(implementerReport),
  ]);

  const front = [];
  const back = [];
  const neutral = [];
  for (const file of files) {
    const kind = classifyFile(file);
    if (kind === 'front') front.push(file);
    else if (kind === 'back') back.push(file);
    else neutral.push(file);
  }

  const sentences = [];
  sentences.push(id ? `Я сделал задачу ${id}.` : 'Я сделал задачу.');

  const doneItems = extractBullets(extractSection(implementerReport, /^что\s+сделано/iu)).slice(0, 5);
  if (doneItems.length) {
    sentences.push(`Что сделал: ${doneItems.join('; ')}.`);
  }

  if (front.length) sentences.push(`Фронт: ${formatFileList(front)}.`);
  if (back.length) sentences.push(`Бэк: ${formatFileList(back)}.`);
  if (neutral.length) sentences.push(`Файлы: ${formatFileList(neutral)}.`);

  if (!doneItems.length && !files.length) {
    sentences.push('Правки небольшие, всё проверил.');
  }

  const codeVerdict = parseVerdict(reviewReport || '', 'code');
  if (codeVerdict === 'ГОТОВО') sentences.push('Код-ревью прошло.');
  const finalVerdict = parseVerdict(finalReview || '', 'final');
  if (finalVerdict === 'МОЖНО В MR') sentences.push('Финальное ревью прошло, можно в MR.');

  let reqList = requests;
  if (typeof reqList === 'string') reqList = parseHttpRequests(reqList);
  if (Array.isArray(reqList) && reqList.length) {
    const endpoints = uniqueStrings(reqList.map((r) => `${r.method} ${r.url}`)).slice(0, 10);
    if (endpoints.length) sentences.push(`Проверить можно так: ${endpoints.join('; ')}.`);
  }

  return sanitizeComment(sentences.join(' '));
}

function excerpt(text, { maxLines = 12, maxChars = 1500 } = {}) {
  if (typeof text !== 'string') return '';
  const clean = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
  if (!clean) return '';
  const lines = clean.split('\n');
  let out = lines.slice(0, maxLines).join('\n');
  let truncated = lines.length > maxLines;
  if (out.length > maxChars) {
    out = out.slice(0, maxChars).trimEnd();
    truncated = true;
  }
  if (truncated) out += '\n...';
  return out;
}

function renderReport({
  ticket,
  stages,
  artifactsTexts = {},
  requests,
  branch = '',
  date = '',
} = {}) {
  const id = typeof ticket === 'string' ? ticket : (ticket && ticket.id) || 'Без ID';
  const ticketObj = ticket && typeof ticket === 'object' ? ticket : {};
  const stageList = Array.isArray(stages)
    ? stages
    : (Array.isArray(ticketObj.stages) ? ticketObj.stages : []);
  const a = artifactsTexts || {};
  const pick = (...keys) => {
    for (const key of keys) {
      if (typeof a[key] === 'string') return a[key];
    }
    return '';
  };

  const texts = {
    brief: pick('brief'),
    plan: pick('plan'),
    planReview: pick('planReview', 'plan-review'),
    requests: pick('requests', 'requestsHttp', 'requests.http'),
    implementerReport: pick('implementerReport', 'implementer-report'),
    reviewReport: pick('reviewReport', 'review-report'),
    finalReview: pick('finalReview', 'final-review'),
    jiraLog: pick('jiraLog', 'jira-log'),
  };

  const lines = [];
  lines.push(`# Отчёт по задаче ${id}`);
  lines.push('');
  if (date) lines.push(`- Дата: ${date}`);
  lines.push(`- Ветка: ${branch || 'не указана'}`);
  const currentStage = ticketObj.currentStage || '';
  if (currentStage) lines.push(`- Текущий этап: ${currentStage}`);
  lines.push('');

  lines.push('## Этапы пайплайна');
  lines.push('');
  if (!stageList.length) {
    lines.push('Нет данных по этапам.');
  } else {
    lines.push('| Этап | Статус | Вердикт |');
    lines.push('| --- | --- | --- |');
    for (const s of stageList) {
      const title = s.title ? `${s.title} (${s.id})` : s.id;
      let status = STATUS_LABELS[s.status] || s.status || '-';
      if (Array.isArray(s.blockedBy) && s.blockedBy.length) {
        status += `: ${s.blockedBy.join(', ')}`;
      }
      const verdict = s.verdict ? String(s.verdict).replace(/\|/g, '\\|') : '-';
      lines.push(`| ${title} | ${status.replace(/\|/g, '\\|')} | ${verdict} |`);
    }
  }
  lines.push('');

  lines.push('## Что делалось на этапах');
  const sections = [
    ['Бриф', texts.brief, 12],
    ['План', texts.plan, 12],
    ['Ревью плана', texts.planReview, 15],
    ['Код: отчёт исполнителя', texts.implementerReport, 20],
    ['Код: запросы', texts.requests, 20],
    ['Ревью кода', texts.reviewReport, 15],
    ['Финальное ревью', texts.finalReview, 15],
    ['Jira', texts.jiraLog, 8],
  ];
  for (const [title, text, maxLines] of sections) {
    lines.push('');
    lines.push(`### ${title}`);
    lines.push('');
    if (!text || isPlaceholderArtifact(text)) {
      lines.push('Нет данных (файл не заполнен или отсутствует).');
      continue;
    }
    lines.push('````');
    lines.push(excerpt(text, { maxLines, maxChars: 1500 }));
    lines.push('````');
  }
  lines.push('');

  lines.push('## Запросы для ручной проверки');
  lines.push('');
  const reqList = Array.isArray(requests) ? requests : parseHttpRequests(texts.requests || '');
  if (!reqList.length) {
    lines.push('Проверочных запросов нет.');
  } else {
    reqList.forEach((r, index) => {
      if (index > 0) lines.push('');
      lines.push('````http');
      lines.push(`${r.method} ${r.url}`);
      for (const h of r.headers || []) lines.push(`${h.name}: ${h.value}`);
      if (r.body) {
        lines.push('');
        lines.push(r.body);
      }
      lines.push('````');
    });
  }
  lines.push('');

  const comment = buildAnalystComment({
    ticket: id,
    implementerReport: texts.implementerReport,
    changedFiles: extractChangedFiles(texts.implementerReport),
    requests: reqList,
    reviewReport: texts.reviewReport,
    finalReview: texts.finalReview,
  });

  lines.push('## Комментарий для аналитика');
  lines.push('');
  lines.push('```text');
  lines.push(comment);
  lines.push('```');
  lines.push('');

  return lines.join('\n');
}

function writeReport(root, id, content) {
  const dir = path.join(root, 'task', id);
  const file = path.join(dir, 'report.md');
  let existing = null;
  try {
    existing = fs.readFileSync(file, 'utf8');
  } catch {
    existing = null;
  }
  if (existing === content) return { written: false, path: file };
  atomicWriteFile(file, content);
  return { written: true, path: file };
}

function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderInline(text) {
  const src = String(text === null || text === undefined ? '' : text);
  const parts = src.split(/(`[^`]*`)/g);
  return parts.map((part) => {
    if (/^`[^`]*`$/.test(part)) {
      return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
    }
    return escapeHtml(part).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  }).join('');
}

function splitTableRow(line) {
  let trimmed = String(line).trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);
  const cells = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function isTableSeparator(line) {
  const trimmed = String(line).trim();
  if (!trimmed.startsWith('|')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function markdownToHtml(markdown) {
  const text = String(markdown === null || markdown === undefined ? '' : markdown)
    .replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const out = [];
  let i = 0;
  let paragraph = [];

  const flushParagraph = () => {
    if (!paragraph.length) return;
    out.push(`<p>${paragraph.map(renderInline).join('<br>')}</p>`);
    paragraph = [];
  };

  while (i < lines.length) {
    const line = lines[i];

    const fenceMatch = line.match(/^(`{3,})(.*)$/);
    if (fenceMatch) {
      flushParagraph();
      const fence = fenceMatch[1];
      const lang = fenceMatch[2].trim();
      const codeLines = [];
      i += 1;
      while (i < lines.length) {
        const closeMatch = lines[i].trim().match(/^(`{3,})$/);
        if (closeMatch && closeMatch[1].length >= fence.length) {
          i += 1;
          break;
        }
        codeLines.push(lines[i]);
        i += 1;
      }
      const langClass = /^[\w-]+$/.test(lang) ? ` class="language-${escapeHtml(lang)}"` : '';
      out.push(`<pre><code${langClass}>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    if (line.trim() === '') {
      flushParagraph();
      i += 1;
      continue;
    }

    const headingMatch = line.match(/^(#{1,6})\s+(.*)$/);
    if (headingMatch) {
      flushParagraph();
      const level = headingMatch[1].length;
      out.push(`<h${level}>${renderInline(headingMatch[2].trim())}</h${level}>`);
      i += 1;
      continue;
    }

    if (line.trim().startsWith('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      flushParagraph();
      const headerCells = splitTableRow(line);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        bodyRows.push(splitTableRow(lines[i]));
        i += 1;
      }
      let table = '<table><thead><tr>';
      table += headerCells.map((c) => `<th>${renderInline(c)}</th>`).join('');
      table += '</tr></thead><tbody>';
      for (const row of bodyRows) {
        table += '<tr>' + headerCells
          .map((_, idx) => `<td>${renderInline(row[idx] !== undefined ? row[idx] : '')}</td>`)
          .join('') + '</tr>';
      }
      table += '</tbody></table>';
      out.push(table);
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      flushParagraph();
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ''));
        i += 1;
      }
      out.push('<ul>' + items.map((item) => `<li>${renderInline(item)}</li>`).join('') + '</ul>');
      continue;
    }

    paragraph.push(line);
    i += 1;
  }

  flushParagraph();
  return out.join('\n');
}

const REPORT_CSS = `@page { size: A4; margin: 14mm; }
* { box-sizing: border-box; }
body { font-family: 'Segoe UI', Arial, sans-serif; font-size: 11pt; line-height: 1.45; color: #1b1f24; margin: 0; }
h1 { font-size: 18pt; margin: 0 0 12px; }
h2 { font-size: 14pt; margin: 18px 0 8px; border-bottom: 1px solid #d0d7de; padding-bottom: 4px; }
h3 { font-size: 12pt; margin: 14px 0 6px; }
p { margin: 6px 0; }
ul { margin: 6px 0; padding-left: 20px; }
code { font-family: Consolas, 'Courier New', monospace; font-size: 9.5pt; background: #f3f5f7; padding: 1px 4px; border-radius: 3px; }
pre { background: #f3f5f7; border: 1px solid #d0d7de; border-radius: 4px; padding: 8px 10px; margin: 6px 0; white-space: pre-wrap; word-break: break-word; page-break-inside: avoid; }
pre code { background: transparent; padding: 0; font-size: 9pt; }
table { border-collapse: collapse; width: 100%; margin: 8px 0; font-size: 10pt; }
th, td { border: 1px solid #b9c1c9; padding: 5px 8px; text-align: left; vertical-align: top; }
th { background: #eef1f4; }
tr { page-break-inside: avoid; }
`;

function renderReportHtml(params) {
  const p = params && typeof params === 'object' ? params : {};
  const markdown = renderReport(p);
  const id = typeof p.ticket === 'string' ? p.ticket : (p.ticket && p.ticket.id) || 'Без ID';
  const title = `Отчёт по задаче ${escapeHtml(id)}`;
  return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>
${REPORT_CSS}</style>
</head>
<body>
${markdownToHtml(markdown)}
</body>
</html>
`;
}

function writeReportPdf(root, id, buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const file = path.join(safeTaskDir(root, id), 'report.pdf');
  atomicWriteFile(file, buf);
  return { written: true, path: file };
}

module.exports = {
  parseHttpRequests,
  extractChangedFiles,
  buildAnalystComment,
  sanitizeComment,
  renderReport,
  writeReport,
  markdownToHtml,
  renderReportHtml,
  writeReportPdf,
  STATUS_LABELS,
};
