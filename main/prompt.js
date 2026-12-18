'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { AppError } = require('./errors');
const { validateTicketId } = require('./scanner');
const { getStage, STAGE_IDS } = require('./status');

const MAX_PROMPT_BYTES = 2 * 1024 * 1024;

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

function buildPrompt({ ticketId, stage, root, promptsDir, promptFiles, searchDirs, tmpDir } = {}) {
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
  detectDir,
  listPromptFiles,
  resolvePromptsDir,
  resolvePromptPath,
  hashPrompt,
  buildPrompt,
  writePromptFile,
  tempPromptPath,
};
