'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const {
  MAX_PROMPT_BYTES,
  detectDir,
  listPromptFiles,
  resolvePromptsDir,
  resolvePromptPath,
  hashPrompt,
  buildPrompt,
  buildDigest,
  writePromptFile,
  tempPromptPath,
} = require('../main/prompt');

function mkTmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sdlc-deck-test-'));
}

function setup() {
  const dir = mkTmp();
  const promptsDir = path.join(dir, 'prompts');
  const root = path.join(dir, 'project');
  const tmpDir = path.join(dir, 'tmp');
  fs.mkdirSync(promptsDir, { recursive: true });
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(promptsDir, 'implementer.md'), 'Роль: <TICKET> и снова <TICKET>.', 'utf8');
  fs.writeFileSync(path.join(promptsDir, 'plan-reviewer.md'), 'Ревью плана для <TICKET>.', 'utf8');
  return { dir, promptsDir, root, tmpDir };
}

test('detectDir finds prompts/промты/templates in order', () => {
  const dir = mkTmp();
  try {
    assert.equal(detectDir('prompts', [dir]), null);
    fs.mkdirSync(path.join(dir, 'промты'));
    assert.equal(detectDir('prompts', [dir]), path.join(dir, 'промты'));
    fs.mkdirSync(path.join(dir, 'prompts'));
    assert.equal(detectDir('prompts', [dir]), path.join(dir, 'prompts'));
    fs.mkdirSync(path.join(dir, 'templates'));
    assert.equal(detectDir('templates', [dir]), path.join(dir, 'templates'));
    assert.equal(detectDir('prompts', null), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('listPromptFiles recursive, sorted, .md only', () => {
  const dir = mkTmp();
  try {
    fs.mkdirSync(path.join(dir, 'sub', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'b.md'), 'b');
    fs.writeFileSync(path.join(dir, 'a.MD'), 'a');
    fs.writeFileSync(path.join(dir, 'ignore.txt'), 'x');
    fs.writeFileSync(path.join(dir, 'sub', 'c.md'), 'c');
    fs.writeFileSync(path.join(dir, 'sub', 'deep', 'd.md'), 'd');
    const list = listPromptFiles(dir);
    assert.deepEqual(list, ['a.MD', 'b.md', 'sub/c.md', 'sub/deep/d.md']);
    assert.deepEqual(listPromptFiles(path.join(dir, 'missing')), []);
    assert.deepEqual(listPromptFiles(null), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('resolvePromptsDir prefers explicit dir', () => {
  const { dir, promptsDir } = setup();
  try {
    assert.equal(resolvePromptsDir({ promptsDir: ` ${promptsDir} ` }), promptsDir);
    assert.equal(resolvePromptsDir({ promptsDir: '', searchDirs: [dir] }), promptsDir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildPrompt replaces all <TICKET>, builds context and temp file', () => {
  const { dir, promptsDir, root, tmpDir } = setup();
  try {
    const built = buildPrompt({
      ticketId: 'TICKET-1',
      stage: 'plan',
      root,
      promptsDir,
      tmpDir,
    });
    const context = [
      'Папка задачи: task/TICKET-1/',
      `Корень кода: ${path.resolve(root)}`,
      'Обязательные файлы для чтения:',
      '- task/TICKET-1/brief.md',
    ].join('\n');
    assert.equal(built.promptText, `${context}\n\nРоль: TICKET-1 и снова TICKET-1.`);
    assert.equal(built.promptPath, path.join(path.resolve(tmpDir), 'prompt-TICKET-1-plan.md'));
    assert.equal(built.promptHash, crypto.createHash('sha1').update(built.promptText, 'utf8').digest('hex'));
    assert.equal(built.role, 'implementer');
    assert.equal(built.stage, 'plan');
    assert.equal(built.ticket, 'TICKET-1');
    assert.equal(built.sourcePromptPath, path.join(promptsDir, 'implementer.md'));
    assert.equal(fs.readFileSync(built.promptPath, 'utf8'), built.promptText);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildPrompt reads role file fresh on every call', () => {
  const { dir, promptsDir, root, tmpDir } = setup();
  try {
    const first = buildPrompt({ ticketId: 'T-1', stage: 'plan', root, promptsDir, tmpDir });
    fs.writeFileSync(path.join(promptsDir, 'implementer.md'), 'Обновлённая роль <TICKET>', 'utf8');
    const second = buildPrompt({ ticketId: 'T-1', stage: 'plan', root, promptsDir, tmpDir });
    assert.notEqual(first.promptHash, second.promptHash);
    assert.equal(second.promptText.endsWith('Обновлённая роль T-1'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildPrompt supports promptFiles overrides and rejects traversal', () => {
  const { dir, promptsDir, root, tmpDir } = setup();
  try {
    fs.mkdirSync(path.join(promptsDir, 'custom'));
    fs.writeFileSync(path.join(promptsDir, 'custom', 'plan.md'), 'Кастомный <TICKET>', 'utf8');
    const ok = buildPrompt({
      ticketId: 'ABC-9',
      stage: 'plan',
      root,
      promptsDir,
      promptFiles: { plan: 'custom/plan.md' },
      tmpDir,
    });
    assert.equal(ok.promptText.endsWith('Кастомный ABC-9'), true);
    assert.equal(ok.sourcePromptPath, path.join(promptsDir, 'custom', 'plan.md'));

    for (const bad of ['../escape.md', '/etc/passwd', '..\\x.md', 'a/../b.md', '~/x.md', 'C:\\x.md']) {
      assert.throws(
        () => buildPrompt({ ticketId: 'ABC-9', stage: 'plan', root, promptsDir, promptFiles: { plan: bad }, tmpDir }),
        (err) => err.code === 'prompt_not_found' && /Недопустимый путь промта/.test(err.message),
        `expected rejection for ${bad}`,
      );
    }
    assert.throws(
      () => buildPrompt({ ticketId: 'ABC-9', stage: 'plan', root, promptsDir, promptFiles: { plan: 'missing.md' }, tmpDir }),
      (err) => err.code === 'prompt_not_found' && /Не найден промт «missing.md»/.test(err.message),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildPrompt errors: missing file, manual stage, unknown stage, root, too large', () => {
  const { dir, promptsDir, root, tmpDir } = setup();
  try {
    assert.throws(
      () => buildPrompt({ ticketId: 'T-1', stage: 'code-review', root, promptsDir, tmpDir }),
      (err) => err.code === 'prompt_not_found'
        && err.message.includes('sdd-reviewer.md')
        && err.message.includes('implementer.md')
        && err.message.includes(promptsDir),
    );
    assert.throws(
      () => buildPrompt({ ticketId: 'T-1', stage: 'brief', root, promptsDir, tmpDir }),
      (err) => err.code === 'manual_stage',
    );
    assert.throws(
      () => buildPrompt({ ticketId: 'T-1', stage: 'nope', root, promptsDir, tmpDir }),
      (err) => err.code === 'invalid_stage',
    );
    assert.throws(
      () => buildPrompt({ ticketId: 'T-1', stage: 'plan', root: '', promptsDir, tmpDir }),
      (err) => err.code === 'root_not_allowed',
    );
    assert.throws(
      () => buildPrompt({ ticketId: '../x', stage: 'plan', root, promptsDir, tmpDir }),
      (err) => err.code === 'invalid_ticket',
    );

    fs.writeFileSync(path.join(promptsDir, 'implementer.md'), 'x'.repeat(MAX_PROMPT_BYTES + 10), 'utf8');
    assert.throws(
      () => buildPrompt({ ticketId: 'T-1', stage: 'plan', root, promptsDir, tmpDir }),
      (err) => err.code === 'prompt_too_large',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('resolvePromptPath direct and nested role file', () => {
  const { dir, promptsDir } = setup();
  try {
    fs.rmSync(path.join(promptsDir, 'plan-reviewer.md'));
    fs.mkdirSync(path.join(promptsDir, 'roles'));
    fs.writeFileSync(path.join(promptsDir, 'roles', 'plan-reviewer.md'), 'x');
    const resolved = resolvePromptPath({ stage: 'plan-review', promptsDir });
    assert.equal(resolved.role, 'plan-reviewer');
    assert.equal(resolved.relativePath, 'roles/plan-reviewer.md');
    assert.equal(resolved.promptPath, path.join(promptsDir, 'roles', 'plan-reviewer.md'));
    assert.equal(path.isAbsolute(resolved.promptPath), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildPrompt economy: shorter inputs, digest and output limits', () => {
  const { dir, promptsDir, root, tmpDir } = setup();
  try {
    const taskDir = path.join(root, 'task', 'T-1');
    fs.mkdirSync(taskDir, { recursive: true });
    fs.writeFileSync(path.join(promptsDir, 'final-reviewer.md'), 'Финал для <TICKET>.', 'utf8');
    fs.writeFileSync(path.join(taskDir, 'plan.md'), '# План\n\n- Шаг 1: добавить файл A\n\nЛишний текст без дела.\n', 'utf8');
    fs.writeFileSync(path.join(taskDir, 'plan-review.md'), '# Ревью\n\nВердикт: ПЛАН ОК\n', 'utf8');
    fs.writeFileSync(path.join(taskDir, 'requests.http'), 'GET /health\n', 'utf8');

    const built = buildPrompt({ ticketId: 'T-1', stage: 'final', root, promptsDir, tmpDir, economy: true });
    assert.equal(built.promptText.includes('Экономия токенов:'), true);
    assert.equal(built.promptText.includes('Лимит вывода: финальное ревью ≤ 40 строк'), true);
    assert.equal(built.promptText.includes('- task/T-1/brief.md'), true);
    assert.equal(built.promptText.includes('- task/T-1/review-report.md'), true);
    assert.equal(built.promptText.includes('- task/T-1/map-diff.md'), false);
    assert.equal(built.promptText.includes('- task/T-1/plan.md'), false);
    assert.equal(built.promptText.includes('- task/T-1/plan-review.md'), false);
    assert.equal(built.promptText.includes('Сжатая выжимка'), true);
    assert.equal(built.promptText.includes('### plan.md'), true);
    assert.equal(built.promptText.includes('- # План'), true);
    assert.equal(built.promptText.includes('- Шаг 1: добавить файл A'), true);
    assert.equal(built.promptText.includes('- Вердикт: ПЛАН ОК'), true);
    assert.equal(built.promptText.includes('Лишний текст без дела'), false);
    assert.equal(built.promptText.endsWith('Финал для T-1.'), true);
    assert.equal(built.promptText.includes('### jira-log.md (нет файла)'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildPrompt economy: missing task files do not break prompt', () => {
  const { dir, promptsDir, root, tmpDir } = setup();
  try {
    fs.writeFileSync(path.join(promptsDir, 'sdd-reviewer.md'), 'Ревью кода <TICKET>.', 'utf8');
    const built = buildPrompt({ ticketId: 'T-2', stage: 'code-review', root, promptsDir, tmpDir, economy: true });
    assert.equal(built.promptText.includes('### plan-review.md (нет файла)'), true);
    assert.equal(built.promptText.includes('- task/T-2/brief.md'), true);
    assert.equal(built.promptText.endsWith('Ревью кода T-2.'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildDigest returns empty for stages without digest files', () => {
  const { root } = setup();
  assert.equal(buildDigest({ ticketId: 'T-1', stage: 'plan', root }), '');
  assert.equal(buildDigest({ ticketId: 'T-1', stage: 'code', root }), '');
  assert.equal(buildDigest({ ticketId: 'T-1', stage: 'nope', root }), '');
});

test('hashPrompt, tempPromptPath, writePromptFile', () => {
  const dir = mkTmp();
  try {
    assert.equal(hashPrompt('abc'), crypto.createHash('sha1').update('abc', 'utf8').digest('hex'));
    const tmp = tempPromptPath('T-2', 'code', dir);
    assert.equal(tmp.file, path.join(path.resolve(dir), 'prompt-T-2-code.md'));
    const w = writePromptFile({ ticketId: 'T-2', stage: 'code', promptText: 'Текст <TICKET>', tmpDir: dir });
    assert.equal(w.promptHash, hashPrompt('Текст <TICKET>'));
    assert.equal(fs.readFileSync(w.promptPath, 'utf8'), 'Текст <TICKET>');
    assert.throws(
      () => writePromptFile({ ticketId: 'T-2', stage: 'code', promptText: 5, tmpDir: dir }),
      (err) => err.code === 'invalid_prompt',
    );
    assert.throws(
      () => writePromptFile({ ticketId: 'T-2', stage: 'mr', promptText: 'x', tmpDir: dir }),
      (err) => err.code === 'manual_stage',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
