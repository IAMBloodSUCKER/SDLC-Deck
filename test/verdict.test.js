'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  VERDICTS,
  parseVerdict,
  isEmptyBrief,
  isPlaceholderArtifact,
  detectReturn,
  isPositive,
  isNegative,
} = require('../main/verdict');

test('VERDICTS pairs', () => {
  assert.deepEqual(VERDICTS.plan, ['ПЛАН ОК', 'ПЕРЕДЕЛАТЬ']);
  assert.deepEqual(VERDICTS.code, ['ГОТОВО', 'НА ДОРАБОТКУ']);
  assert.deepEqual(VERDICTS.final, ['МОЖНО В MR', 'НЕЛЬЗЯ В MR']);
});

test('parseVerdict: basic tokens and case/space insensitivity', () => {
  assert.equal(parseVerdict('Вердикт: ПЛАН ОК', 'plan'), 'ПЛАН ОК');
  assert.equal(parseVerdict('Итог: переделать', 'plan'), 'ПЕРЕДЕЛАТЬ');
  assert.equal(parseVerdict('план   ок', 'plan'), 'ПЛАН ОК');
  assert.equal(parseVerdict('ГОТОВО', 'code'), 'ГОТОВО');
  assert.equal(parseVerdict('на доработку', 'code'), 'НА ДОРАБОТКУ');
  assert.equal(parseVerdict('МОЖНО В MR', 'final'), 'МОЖНО В MR');
  assert.equal(parseVerdict('НЕЛЬЗЯ В MR', 'final'), 'НЕЛЬЗЯ В MR');
});

test('parseVerdict: null for invalid input', () => {
  assert.equal(parseVerdict(null, 'plan'), null);
  assert.equal(parseVerdict(undefined, 'plan'), null);
  assert.equal(parseVerdict('ПЛАН ОК', 'unknown'), null);
  assert.equal(parseVerdict('ПЛАН ОК', 'constructor'), null);
  assert.equal(parseVerdict('ничего нет', 'plan'), null);
});

test('parseVerdict: strips BOM and handles CRLF', () => {
  const text = '\uFEFFЗаголовок\r\nВердикт: ПЛАН ОК\r\n';
  assert.equal(parseVerdict(text, 'plan'), 'ПЛАН ОК');
});

test('parseVerdict: "вердикт" line has priority over earlier tokens', () => {
  const text = [
    'ГОТОВО — это слово встречается раньше',
    'Вердикт: НА ДОРАБОТКУ',
  ].join('\n');
  assert.equal(parseVerdict(text, 'code'), 'НА ДОРАБОТКУ');
});

test('parseVerdict: first "вердикт" line in document order wins', () => {
  const text = [
    'Вердикт: ПЕРЕДЕЛАТЬ',
    'Вердикт: ПЛАН ОК',
  ].join('\n');
  assert.equal(parseVerdict(text, 'plan'), 'ПЕРЕДЕЛАТЬ');
});

test('parseVerdict: fallback scans only first 40 lines', () => {
  const lines = new Array(45).fill('обычный текст');
  lines[41] = 'ПЛАН ОК';
  assert.equal(parseVerdict(lines.join('\n'), 'plan'), null);
  lines[10] = 'ПЛАН ОК';
  assert.equal(parseVerdict(lines.join('\n'), 'plan'), 'ПЛАН ОК');
});

test('parseVerdict: "вердикт" line has priority even after 40 lines', () => {
  const lines = new Array(45).fill('обычный текст');
  lines[41] = 'Вердикт: ПЛАН ОК';
  assert.equal(parseVerdict(lines.join('\n'), 'plan'), 'ПЛАН ОК');
});

test('parseVerdict: earliest token on a line wins, tie by order', () => {
  assert.equal(parseVerdict('ПЕРЕДЕЛАТЬ, а не ПЛАН ОК', 'plan'), 'ПЕРЕДЕЛАТЬ');
  assert.equal(parseVerdict('ПЛАН ОК, а не ПЕРЕДЕЛАТЬ', 'plan'), 'ПЛАН ОК');
});

test('parseVerdict: boundary requires non-letter/non-digit around token', () => {
  assert.equal(parseVerdict('НЕГОТОВО', 'code'), null);
  assert.equal(parseVerdict('XГОТОВОX', 'code'), null);
  assert.equal(parseVerdict('... ГОТОВО!', 'code'), 'ГОТОВО');
  assert.equal(parseVerdict('«ГОТОВО»', 'code'), 'ГОТОВО');
});

test('isEmptyBrief: short content is empty', () => {
  assert.equal(isEmptyBrief(''), true);
  assert.equal(isEmptyBrief('маленький'), true);
  assert.equal(isEmptyBrief(Buffer.from('short')), true);
  assert.equal(isEmptyBrief(null), true);
  assert.equal(isEmptyBrief(123), true);
});

test('isEmptyBrief: template placeholders mark empty', () => {
  const padding = 'а'.repeat(300);
  assert.equal(isEmptyBrief(`${padding} Пункт 1`), true);
  assert.equal(isEmptyBrief(`${padding} <ссылка>`), true);
  assert.equal(isEmptyBrief(`${padding} <TICKET>`), true);
  assert.equal(isEmptyBrief(Buffer.from(`${padding} <TICKET>`, 'utf8')), true);
});

test('isEmptyBrief: real filled brief is not empty', () => {
  const text = 'Это полноценный бриф задачи. '.repeat(20);
  assert.equal(Buffer.byteLength(text, 'utf8') >= 200, true);
  assert.equal(isEmptyBrief(text), false);
  assert.equal(isEmptyBrief(Buffer.from(text, 'utf8')), false);
});

test('isPlaceholderArtifact: empty, malformed and non-text input is placeholder', () => {
  assert.equal(isPlaceholderArtifact(''), true);
  assert.equal(isPlaceholderArtifact('   \n\t '), true);
  assert.equal(isPlaceholderArtifact('\uFEFF  '), true);
  assert.equal(isPlaceholderArtifact(null), true);
  assert.equal(isPlaceholderArtifact(undefined), true);
  assert.equal(isPlaceholderArtifact(123), true);
  assert.equal(isPlaceholderArtifact({}), true);
});

test('isPlaceholderArtifact: templates with fill markers are placeholder', () => {
  assert.equal(isPlaceholderArtifact('# План\n\n<!-- ЗАПОЛНИ: опиши шаги -->'), true);
  assert.equal(isPlaceholderArtifact('# План задачи <TICKET>'), true);
  assert.equal(isPlaceholderArtifact(Buffer.from('ЗАПОЛНИ', 'utf8')), true);
  assert.equal(isPlaceholderArtifact(Buffer.from('', 'utf8')), true);
  assert.equal(isPlaceholderArtifact('\uFEFF# План\nЗАПОЛНИ'), true);
  assert.equal(isPlaceholderArtifact('\uFEFF# План <TICKET>'), true);
});

test('isPlaceholderArtifact: filled text without markers is not placeholder', () => {
  assert.equal(isPlaceholderArtifact('# План'), false);
  assert.equal(isPlaceholderArtifact('короткий текст'), false);
  assert.equal(isPlaceholderArtifact(Buffer.from('# План\n\n1. Шаг', 'utf8')), false);
  assert.equal(isPlaceholderArtifact('\uFEFF# План\n1. Шаг'), false);
});

test('detectReturn and verdict classification', () => {
  assert.equal(detectReturn('ПЕРЕДЕЛАТЬ'), 'plan');
  assert.equal(detectReturn('НА ДОРАБОТКУ'), 'code');
  assert.equal(detectReturn('НЕЛЬЗЯ В MR'), 'code');
  assert.equal(detectReturn('ГОТОВО'), 'final');
  assert.equal(detectReturn('МОЖНО В MR'), 'mr');
  assert.equal(detectReturn('что-то'), null);
  assert.equal(isPositive('ПЛАН ОК'), true);
  assert.equal(isPositive('ГОТОВО'), true);
  assert.equal(isPositive('МОЖНО В MR'), true);
  assert.equal(isPositive('ПЕРЕДЕЛАТЬ'), false);
  assert.equal(isNegative('ПЕРЕДЕЛАТЬ'), true);
  assert.equal(isNegative('НА ДОРАБОТКУ'), true);
  assert.equal(isNegative('НЕЛЬЗЯ В MR'), true);
  assert.equal(isNegative('ГОТОВО'), false);
});
