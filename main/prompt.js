'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { AppError } = require('./errors');
const { validateTicketId } = require('./scanner');
const { getStage, STAGE_IDS } = require('./status');

const MAX_PROMPT_BYTES = 2 * 1024 * 1024;

const ECONOMY_INPUTS = {
  plan: ['brief.md'],
  'plan-review': ['brief.md', 'plan.md'],
  code: ['brief.md', 'plan.md', 'plan-review.md'],
  'code-review': ['brief.md', 'plan.md', 'implementer-report.md', 'requests.http'],
  map: ['review-report.md'],
  final: ['brief.md', 'implementer-report.md', 'review-report.md', 'map-diff.md'],
};

const ECONOMY_DIGEST_FILES = {
  'code-review': ['plan-review.md'],
  final: ['plan.md', 'plan-review.md', 'requests.http', 'jira-log.md'],
};

const ECONOMY_LIMITS = {
  plan: 'план ≤ 80 строк',
  'plan-review': 'ревью ≤ 40 строк, только замечания и вердикт',
  code: 'отчёт ≤ 60 строк, без пересказа плана',
  'code-review': 'ревью ≤ 40 строк, только замечания и вердикт',
  map: 'map-diff ≤ 40 строк',
  final: 'финальное ревью ≤ 40 строк, только итог и вердикт',
};

const ECONOMY_RULES = 'Экономия токенов: не пересказывай входные файлы; читай только нужные фрагменты; пиши только требуемые разделы без вступлений и повторов; ревьюеры перечисляют только замечания и вердикт.';

const DIGEST_MAX_FILE_BYTES = 512 * 1024;
const DIGEST_MAX_LINES_PER_FILE = 12;
const DIGEST_MAX_LINE_CHARS = 160;
const DIGEST_MAX_CHARS = 6000;
const DIGEST_VERDICT_RE = /(ПЛАН ОК|ПЕРЕДЕЛАТЬ|ГОТОВО|НА ДОРАБОТКУ|МОЖНО В MR|НЕЛЬЗЯ В MR)/;
const DIGEST_KEYWORDS_RE = /(файл|измен|добав|удал|провер|тест|риск|шаг|требован)/i;

const PROMPT_DIR_NAMES = ['prompts', 'промты'];
const TEMPLATE_DIR_NAMES = ['templates'];

function isDirectory(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function detectDir(kind, searchDirs) {
  if (!Array.isArray(searchDirs)) return null;
  const names = kind === 'templates' ? TEMPLATE_DIR_NAMES : PROMPT_DIR_NAMES;
  const seen = new Set();
  for (const base of searchDirs) {
    if (typeof base !== 'string' || !base.trim()) continue;
    const resolvedBase = path.resolve(base);
    if (seen.has(resolvedBase)) continue;
    seen.add(resolvedBase);
    for (const name of names) {
      const candidate = path.join(resolvedBase, name);
      if (isDirectory(candidate)) return candidate;
    }
  }
  return null;
}

function listPromptFiles(dir) {
  if (typeof dir !== 'string' || !dir.trim() || !isDirectory(dir)) return [];
  const root = path.resolve(dir);
  const found = [];
  const walk = (current, relPrefix, depth) => {
    if (depth > 6) return;
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(path.join(current, entry.name), rel, depth + 1);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        found.push(rel);
      }
    }
  };
  walk(root, '', 0);
  found.sort((a, b) => a.localeCompare(b));
  return found;
}

function resolvePromptsDir({ promptsDir, searchDirs } = {}) {
  if (typeof promptsDir === 'string' && promptsDir.trim()) {
    return path.resolve(promptsDir.trim());
  }
  return detectDir('prompts', searchDirs);
}

function isPathInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function validateRelativePromptFile(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const raw = value.trim();
  if (raw.includes('\0') || raw.includes('\\')) return null;
  if (path.isAbsolute(raw) || /^[A-Za-z]:/.test(raw) || raw.startsWith('/') || raw.startsWith('~')) return null;
  const segments = raw.split('/');
  if (segments.some((seg) => seg === '..' || seg === '.' || seg === '')) return null;
  return raw;
}

function resolvePromptPath({ stage, promptsDir, promptFiles, searchDirs } = {}) {
  const stageObj = typeof stage === 'string' ? getStage(stage) : stage;
  if (!stageObj || !STAGE_IDS.includes(stageObj.id)) {
    throw new AppError('invalid_stage', 'Неизвестный этап.');
  }
  if (stageObj.manual) {
    throw new AppError('manual_stage', 'Этот этап выполняется вручную, промт не требуется.');
  }
  const role = stageObj.role;
  const dir = resolvePromptsDir({ promptsDir, searchDirs });
  if (!dir || !isDirectory(dir)) {
    const found = dir ? listPromptFiles(dir) : [];
    throw new AppError(
      'prompt_not_found',
      `Не найден промт роли «${role}» (${role}.md). Папка промтов: ${dir || 'не задана'}. Найдено промтов: ${found.length ? found.join(', ') : 'нет'}.`,
    );
  }
  const found = listPromptFiles(dir);

  const override = promptFiles && typeof promptFiles === 'object' ? promptFiles[stageObj.id] : null;
  if (override !== undefined && override !== null && override !== '') {
    const rel = validateRelativePromptFile(override);
    if (!rel) {
      throw new AppError(
        'prompt_not_found',
        `Недопустимый путь промта для этапа ${stageObj.id}. Папка промтов: ${dir}. Найдено промтов: ${found.length ? found.join(', ') : 'нет'}.`,
      );
    }
    const candidate = path.resolve(dir, rel);
    if (!isPathInside(dir, candidate)) {
      throw new AppError(
        'prompt_not_found',
        `Недопустимый путь промта для этапа ${stageObj.id}. Папка промтов: ${dir}. Найдено промтов: ${found.length ? found.join(', ') : 'нет'}.`,
      );
    }
    let ok = false;
    try {
      ok = fs.statSync(candidate).isFile();
    } catch {
      ok = false;
    }
    if (!ok) {
      throw new AppError(
        'prompt_not_found',
        `Не найден промт «${rel}» для этапа ${stageObj.id}. Папка промтов: ${dir}. Найдено промтов: ${found.length ? found.join(', ') : 'нет'}.`,
      );
    }
    return { promptPath: candidate, promptsDir: dir, role, relativePath: rel };
  }

  const fileName = `${role}.md`;
  const direct = path.join(dir, fileName);
  const candidates = [];
  if (fs.existsSync(direct)) {
    try {
      if (fs.statSync(direct).isFile()) candidates.push(direct);
    } catch {
      // ignore
    }
  }
  for (const rel of found) {
    if (path.posix.basename(rel) === fileName) {
      const abs = path.resolve(dir, rel);
      if (!candidates.includes(abs)) candidates.push(abs);
    }
  }
  if (!candidates.length) {
    throw new AppError(
      'prompt_not_found',
      `Не найден промт роли «${role}» (${fileName}). Папка промтов: ${dir}. Найдено промтов: ${found.length ? found.join(', ') : 'нет'}.`,
    );
  }
  return {
    promptPath: candidates[0],
    promptsDir: dir,
    role,
    relativePath: path.relative(dir, candidates[0]).split(path.sep).join('/'),
  };
}

function hashPrompt(text) {
  return crypto.createHash('sha1').update(String(text), 'utf8').digest('hex');
}

function tempPromptPath(ticketId, stageId, tmpDir) {
  const base = typeof tmpDir === 'string' && tmpDir.trim()
    ? path.resolve(tmpDir)
    : path.join(os.tmpdir(), 'sdlc-deck');
  fs.mkdirSync(base, { recursive: true });
  return { dir: base, file: path.join(base, `prompt-${ticketId}-${stageId}.md`) };
}

function readTaskFileHead(filePath) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  const truncated = stat.size > DIGEST_MAX_FILE_BYTES;
  let text;
  try {
    if (!truncated) {
      text = fs.readFileSync(filePath, 'utf8');
    } else {
      const fd = fs.openSync(filePath, 'r');
      try {
        const buf = Buffer.alloc(DIGEST_MAX_FILE_BYTES);
        const read = fs.readSync(fd, buf, 0, DIGEST_MAX_FILE_BYTES, 0);
        text = buf.slice(0, read).toString('utf8');
      } finally {
        fs.closeSync(fd);
      }
    }
  } catch {
    return null;
  }
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return { lines, truncated, size: stat.size };
}

function selectDigestLines(lines) {
  const picked = [];
  const seen = new Set();
  const push = (line) => {
    if (!line || seen.has(line)) return;
    seen.add(line);
    picked.push(line);
  };
  for (const line of lines) {
    if (/^#{1,6}\s/.test(line)) push(line);
    else if (/вердикт/i.test(line) || DIGEST_VERDICT_RE.test(line)) push(line);
    else if (/^([-*]|\d+[.)])\s+/.test(line)) push(line);
    else if (DIGEST_KEYWORDS_RE.test(line)) push(line);
  }
  if (!picked.length) {
    for (const line of lines.slice(0, 2)) push(line);
  }
  return picked.slice(0, DIGEST_MAX_LINES_PER_FILE).map((line) => (
    line.length > DIGEST_MAX_LINE_CHARS ? `${line.slice(0, DIGEST_MAX_LINE_CHARS - 1)}…` : line
  ));
}

function buildDigest({ ticketId, stage, root } = {}) {
  const stageId = typeof stage === 'string' ? stage : stage && stage.id;
  const files = stageId ? ECONOMY_DIGEST_FILES[stageId] : null;
  if (!Array.isArray(files) || !files.length) return '';
  const taskDir = path.join(path.resolve(root), 'task', ticketId);
  const blocks = [];
  let totalChars = 0;
  let cut = false;
  for (const file of files) {
    if (totalChars >= DIGEST_MAX_CHARS) {
      cut = true;
      break;
    }
    const abs = path.join(taskDir, file);
    if (!isPathInside(taskDir, abs)) continue;
    const data = readTaskFileHead(abs);
    if (!data) {
      const block = `### ${file} (нет файла)`;
      blocks.push(block);
      totalChars += block.length + 1;
      continue;
    }
    const kb = Math.max(1, Math.round(data.size / 1024));
    const header = `### ${file} (${data.lines.length}${data.truncated ? '+' : ''} строк, ${kb} КБ${data.truncated ? ', прочитано начало' : ''})`;
    const selected = selectDigestLines(data.lines);
    const blockLines = [header];
    for (const line of selected) {
      const item = `- ${line}`;
      if (totalChars + item.length + 1 > DIGEST_MAX_CHARS) {
        cut = true;
        break;
      }
      blockLines.push(item);
      totalChars += item.length + 1;
    }
    blocks.push(blockLines.join('\n'));
    totalChars += header.length + 1;
  }
  if (cut) blocks.push('... (выжимка обрезана)');
  return blocks.join('\n');
}

function buildPrompt({ ticketId, stage, root, promptsDir, promptFiles, searchDirs, tmpDir, economy } = {}) {
  validateTicketId(ticketId);
  const stageObj = typeof stage === 'string' ? getStage(stage) : stage;
  if (!stageObj || !STAGE_IDS.includes(stageObj.id)) {
    throw new AppError('invalid_stage', 'Неизвестный этап.');
  }
  if (stageObj.manual) {
    throw new AppError('manual_stage', 'Этот этап выполняется вручную, промт не требуется.');
  }
  if (typeof root !== 'string' || !root.trim()) {
    throw new AppError('root_not_allowed', 'Корень проекта не задан.');
  }
  const codeRoot = path.resolve(root);

  const resolved = resolvePromptPath({ stage: stageObj, promptsDir, promptFiles, searchDirs });
  let roleText;
  try {
    // Always read fresh from disk — no caching.
    roleText = fs.readFileSync(resolved.promptPath, 'utf8');
  } catch {
    const found = listPromptFiles(resolved.promptsDir);
    throw new AppError(
      'prompt_not_found',
      `Не удалось прочитать промт роли «${stageObj.role}». Папка промтов: ${resolved.promptsDir}. Найдено промтов: ${found.length ? found.join(', ') : 'нет'}.`,
    );
  }
  roleText = roleText.split('<TICKET>').join(ticketId);

  const lines = [
    `Папка задачи: task/${ticketId}/`,
    `Корень кода: ${codeRoot}`,
    'Обязательные файлы для чтения:',
  ];
  if (economy === true) {
    const inputs = ECONOMY_INPUTS[stageObj.id] || stageObj.inputs;
    for (const input of inputs) {
      lines.push(`- task/${ticketId}/${input}`);
    }
    const digest = buildDigest({ ticketId, stage: stageObj.id, root: codeRoot });
    const sections = [lines.join('\n')];
    if (digest) {
      sections.push(`Сжатая выжимка (полные файлы открывай только при необходимости):\n${digest}`);
    }
    const limit = ECONOMY_LIMITS[stageObj.id];
    sections.push(limit ? `${ECONOMY_RULES} Лимит вывода: ${limit}.` : ECONOMY_RULES);
    const promptText = `${sections.join('\n\n')}\n\n${roleText}`;
    if (Buffer.byteLength(promptText, 'utf8') > MAX_PROMPT_BYTES) {
      throw new AppError('prompt_too_large', 'Промт превышает допустимый размер 2 МБ.');
    }
    const tmp = tempPromptPath(ticketId, stageObj.id, tmpDir);
    fs.writeFileSync(tmp.file, promptText, 'utf8');
    return {
      promptText,
      promptPath: tmp.file,
      promptHash: hashPrompt(promptText),
      role: stageObj.role,
      stage: stageObj.id,
      ticket: ticketId,
      sourcePromptPath: resolved.promptPath,
    };
  }
  for (const input of stageObj.inputs) {
    lines.push(`- task/${ticketId}/${input}`);
  }
  const contextBlock = lines.join('\n');
  const promptText = `${contextBlock}\n\n${roleText}`;

  if (Buffer.byteLength(promptText, 'utf8') > MAX_PROMPT_BYTES) {
    throw new AppError('prompt_too_large', 'Промт превышает допустимый размер 2 МБ.');
  }

  const tmp = tempPromptPath(ticketId, stageObj.id, tmpDir);
  fs.writeFileSync(tmp.file, promptText, 'utf8');

  return {
    promptText,
    promptPath: tmp.file,
    promptHash: hashPrompt(promptText),
    role: stageObj.role,
    stage: stageObj.id,
    ticket: ticketId,
    sourcePromptPath: resolved.promptPath,
  };
}

function writePromptFile({ ticketId, stage, promptText, tmpDir } = {}) {
  validateTicketId(ticketId);
  const stageObj = typeof stage === 'string' ? getStage(stage) : stage;
  if (!stageObj || !STAGE_IDS.includes(stageObj.id)) {
    throw new AppError('invalid_stage', 'Неизвестный этап.');
  }
  if (stageObj.manual) {
    throw new AppError('manual_stage', 'Этот этап выполняется вручную, промт не требуется.');
  }
  if (typeof promptText !== 'string') {
    throw new AppError('invalid_prompt', 'Текст промта должен быть строкой.');
  }
  if (Buffer.byteLength(promptText, 'utf8') > MAX_PROMPT_BYTES) {
    throw new AppError('prompt_too_large', 'Промт превышает допустимый размер 2 МБ.');
  }
  const tmp = tempPromptPath(ticketId, stageObj.id, tmpDir);
  fs.writeFileSync(tmp.file, promptText, 'utf8');
  return {
    promptPath: tmp.file,
    promptHash: hashPrompt(promptText),
  };
}

module.exports = {
  MAX_PROMPT_BYTES,
  ECONOMY_INPUTS,
  ECONOMY_DIGEST_FILES,
  ECONOMY_LIMITS,
  buildDigest,
  detectDir,
  listPromptFiles,
  resolvePromptsDir,
  resolvePromptPath,
  hashPrompt,
  buildPrompt,
  writePromptFile,
  tempPromptPath,
};
