'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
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
} = require('../main/report');

test('STATUS_LABELS exposes Russian labels for report statuses', () => {
  assert.equal(STATUS_LABELS.done, 'готово');
  assert.equal(STATUS_LABELS.returned, 'на доработку');
  assert.equal(STATUS_LABELS.failed, 'ошибка');
});

test('parseHttpRequests parses blocks, substitutes vars and pretty-prints JSON', () => {
  const src = [
    '@base = https://api.example.com',
    '@token = abc',
    '',
    '### get items',
    'GET {{base}}/items',
    'Authorization: Bearer {{token}}',
    '',
    '### create item',
    'POST {{base}}/items HTTP/1.1',
    'Content-Type: application/json',
    '',
    '{"name":"x","n":1}',
  ].join('\n');
  const reqs = parseHttpRequests(src);
  assert.equal(reqs.length, 2);
  assert.equal(reqs[0].method, 'GET');
  assert.equal(reqs[0].url, 'https://api.example.com/items');
  assert.deepEqual(reqs[0].headers, [{ name: 'Authorization', value: 'Bearer abc' }]);
  assert.equal(reqs[0].body, '');
  assert.equal(reqs[1].method, 'POST');
  assert.equal(reqs[1].url, 'https://api.example.com/items');
  assert.equal(reqs[1].headers[0].name, 'Content-Type');
  assert.equal(reqs[1].body, '{\n  "name": "x",\n  "n": 1\n}');
});

test('parseHttpRequests skips non-http, unresolved placeholders, fill markers and duplicates', () => {
  const src = [
    '### no host',
    'GET /relative/path',
    '',
    '### angle placeholder',
    'GET https://api.example.com/items/<id>',
    '',
    '### brace placeholder',
    'GET https://api.example.com/items/{{id}}',
    '',
    '### fill marker',
    'POST https://api.example.com/items',
    '',
    '{"name":"ЗАПОЛНИ"}',
    '',
    '### first',
    'GET https://api.example.com/same',
    'X-Bad: <placeholder>',
    'X-Ok: yes',
    '',
    '### second',
    'GET https://api.example.com/same',
    'X-Ok: yes',
  ].join('\n');
  const reqs = parseHttpRequests(src);
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].url, 'https://api.example.com/same');
  assert.deepEqual(reqs[0].headers, [{ name: 'X-Ok', value: 'yes' }]);
});

test('parseHttpRequests handles empty and non-string input', () => {
  assert.deepEqual(parseHttpRequests(''), []);
  assert.deepEqual(parseHttpRequests(null), []);
  assert.deepEqual(parseHttpRequests(42), []);
});

test('extractChangedFiles reads backticked and plain file bullets', () => {
  const text = [
    '## Что сделано',
    '- поправил кнопку',
    '',
    '## Изменённые файлы',
    '- `renderer/app.js` — обработчик',
    '- `server/api.js` описание',
    '- ЗАПОЛНИ',
    '- <TICKET>',
    '- renderer/app.js',
  ].join('\n');
  assert.deepEqual(extractChangedFiles(text), ['renderer/app.js', 'server/api.js']);
  assert.deepEqual(extractChangedFiles(''), []);
  assert.deepEqual(extractChangedFiles(null), []);
});

test('sanitizeComment removes dashes, AI phrases and replaces terminology', () => {
  const out = sanitizeComment(
    'Фронтенд и бэкенд — реализовано в рамках задачи. Данный файл, данные поля. Необходимо отметить, таким образом всё готово.'
  );
  assert.ok(!out.includes('—'));
  assert.ok(!out.includes('–'));
  assert.ok(out.includes('фронт'));
  assert.ok(out.includes('бэк'));
  assert.ok(!/фронтенд|бэкенд/i.test(out));
  assert.ok(!/реализовано|данный|данные/i.test(out));
  assert.ok(!/необходимо отметить|таким образом/i.test(out));
  assert.ok(out.includes('Этот файл'));
});

test('buildAnalystComment writes first-person comment with front/back split and endpoints', () => {
  const implementerReport = [
    '## Что сделано',
    '- Добавил кнопку запуска',
    '- Поправил роут',
    '',
    '## Изменённые файлы',
    '- `renderer/app.js` — кнопка',
    '- `main/api.js` — роут',
  ].join('\n');
  const requests = parseHttpRequests('POST https://api.example.com/run\n\n{"id":1}');
  const comment = buildAnalystComment({
    ticket: 'T-1',
    implementerReport,
    requests,
    reviewReport: 'Вердикт: ГОТОВО',
    finalReview: 'Вердикт: МОЖНО В MR',
  });
  assert.ok(comment.startsWith('Я сделал задачу T-1.'));
  assert.ok(comment.includes('Фронт: renderer/app.js.'));
  assert.ok(comment.includes('Бэк: main/api.js.'));
  assert.ok(comment.includes('POST https://api.example.com/run'));
  assert.ok(comment.includes('Код-ревью прошло.'));
  assert.ok(comment.includes('Финальное ревью прошло, можно в MR.'));
  assert.ok(!/[—–]/.test(comment));
});

test('buildAnalystComment handles empty input without throwing', () => {
  const comment = buildAnalystComment();
  assert.equal(typeof comment, 'string');
  assert.ok(comment.startsWith('Я сделал задачу.'));
});

test('renderReport includes stages table, artifact excerpts, requests and comment', () => {
  const content = renderReport({
    ticket: {
      id: 'T-7',
      currentStage: 'code',
      stages: [
        { id: 'brief', title: 'Бриф', status: 'done' },
        { id: 'plan', title: 'План', status: 'returned', verdict: 'ПЕРЕДЕЛАТЬ' },
        { id: 'code', title: 'Код', status: 'blocked', blockedBy: ['plan-review'] },
      ],
    },
    artifactsTexts: {
      brief: 'Описание задачи для брифа',
      plan: 'План работ по задаче',
      implementerReport: '## Что сделано\n- сделал запрос\n\n## Изменённые файлы\n- `renderer/app.js`\n- `main/api.js`',
      requests: '@base = https://api.example.com\n\nPOST {{base}}/run\nContent-Type: application/json\n\n{"id":1}',
    },
    branch: 'feature/T-7',
    date: '2026-01-02',
  });
  assert.ok(content.includes('# Отчёт по задаче T-7'));
  assert.ok(content.includes('- Ветка: feature/T-7'));
  assert.ok(content.includes('- Дата: 2026-01-02'));
  assert.ok(content.includes('- Текущий этап: code'));
  assert.ok(content.includes('| Этап | Статус | Вердикт |'));
  assert.ok(content.includes('| План (plan) | на доработку | ПЕРЕДЕЛАТЬ |'));
  assert.ok(content.includes('| Код (code) | заблокирован: plan-review | - |'));
  assert.ok(content.includes('### Бриф'));
  assert.ok(content.includes('Описание задачи для брифа'));
  assert.ok(content.includes('### Код: отчёт исполнителя'));
  assert.ok(content.includes('## Запросы для ручной проверки'));
  assert.ok(content.includes('POST https://api.example.com/run'));
  assert.ok(content.includes('Content-Type: application/json'));
  assert.ok(content.includes('"id": 1'));
  assert.ok(content.includes('## Комментарий для аналитика'));
  assert.ok(content.includes('Я сделал задачу T-7.'));
  assert.ok(!content.split('## Комментарий для аналитика')[1].includes('—'));
});

test('renderReport reports missing data and empty stages', () => {
  const content = renderReport({ ticket: 'T-8', stages: [] });
  assert.ok(content.includes('# Отчёт по задаче T-8'));
  assert.ok(content.includes('Нет данных по этапам.'));
  assert.ok(content.includes('Проверочных запросов нет.'));
  assert.ok(content.includes('Нет данных (файл не заполнен или отсутствует).'));
});

test('writeReport writes task/<id>/report.md and skips identical content', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sdlc-report-'));
  try {
    const content = '# Отчёт\n';
    const first = writeReport(root, 'T-9', content);
    assert.equal(first.written, true);
    assert.equal(first.path, path.join(root, 'task', 'T-9', 'report.md'));
    assert.equal(fs.readFileSync(first.path, 'utf8'), content);

    const second = writeReport(root, 'T-9', content);
    assert.equal(second.written, false);

    const third = writeReport(root, 'T-9', '# Отчёт 2\n');
    assert.equal(third.written, true);
    assert.equal(fs.readFileSync(third.path, 'utf8'), '# Отчёт 2\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('markdownToHtml renders headings, lists, tables, fenced code and inline formatting', () => {
  const src = [
    '# Заголовок',
    '## Подзаголовок',
    '',
    '- первый',
    '- второй',
    '',
    '| Этап | Статус |',
    '| --- | :---: |',
    '| A \\| B | готово |',
    '',
    '````js',
    '<script>alert(1)</script>',
    '````',
    '',
    'Текст с `code` и **bold**.',
  ].join('\n');
  const html = markdownToHtml(src);
  assert.ok(html.includes('<h1>Заголовок</h1>'));
  assert.ok(html.includes('<h2>Подзаголовок</h2>'));
  assert.ok(html.includes('<ul>'));
  assert.ok(html.includes('<li>первый</li>'));
  assert.ok(html.includes('<li>второй</li>'));
  assert.ok(html.includes('<table>'));
  assert.ok(html.includes('<th>Этап</th>'));
  assert.ok(html.includes('A | B'));
  assert.ok(html.includes('class="language-js"'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('<code>code</code>'));
  assert.ok(html.includes('<strong>bold</strong>'));
});

test('renderReportHtml builds standalone HTML report with escaped data', () => {
  const html = renderReportHtml({
    ticket: 'T-7',
    stages: [
      { id: 'brief', title: 'Бриф <b>', status: 'done' },
      { id: 'code', title: 'Код', status: 'returned', verdict: 'X<Y' },
    ],
    artifactsTexts: { brief: 'Текст <тег> & ' },
    branch: 'main',
    date: '2026-01-01',
  });
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(html.includes('Отчёт по задаче T-7'));
  assert.ok(html.includes('<table>'));
  assert.ok(html.includes('&lt;b&gt;'));
  assert.ok(html.includes('X&lt;Y'));
  assert.ok(html.includes('Текст &lt;тег&gt; &amp;'));
});

test('writeReportPdf writes task/<id>/report.pdf and rewrites content', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sdlc-report-'));
  try {
    const buf = Buffer.from('%PDF-1.4\n%test\n');
    const first = writeReportPdf(root, 'T-1', buf);
    assert.equal(first.written, true);
    assert.equal(first.path, path.join(root, 'task', 'T-1', 'report.pdf'));
    assert.deepEqual(fs.readFileSync(first.path), buf);

    const second = writeReportPdf(root, 'T-1', buf);
    assert.equal(second.written, true);
    assert.equal(second.path, first.path);

    const third = writeReportPdf(root, 'T-1', Buffer.from('%PDF-1.4\n%v2\n'));
    assert.equal(third.written, true);
    assert.deepEqual(fs.readFileSync(third.path), Buffer.from('%PDF-1.4\n%v2\n'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
