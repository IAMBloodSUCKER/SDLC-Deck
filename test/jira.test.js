'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { JiraError, createJiraClient, validateIssueKey } = require('../main/jira');

const BASE_ENV = {
  JIRA_BASE_URL: 'https://jira.example.com/',
  JIRA_EMAIL: 'user@example.com',
  JIRA_API_TOKEN: 'secret-token',
};

function enabledConfig(overrides = {}) {
  return {
    jira: {
      enabled: true,
      boardId: '42',
      projectKey: 'PROJ',
      autoTransition: false,
      statusMap: { plan: 'In Progress' },
      ...overrides,
    },
  };
}

function makeResponse({ status = 200, ok, text = '' } = {}) {
  const res = { status, text: async () => text };
  if (ok !== undefined) res.ok = ok;
  return res;
}

function makeFetch(handler) {
  const calls = [];
  const fn = async (url, options) => {
    calls.push({ url, options });
    if (typeof handler === 'function') return handler(url, options);
    return handler;
  };
  return { fn, calls };
}

function expectJiraError(promiseOrFn, code, messagePart) {
  const promise = typeof promiseOrFn === 'function' ? Promise.resolve().then(promiseOrFn) : promiseOrFn;
  return assert.rejects(promise, (err) => {
    assert.ok(err instanceof JiraError, 'expected JiraError');
    assert.equal(err.name, 'JiraError');
    assert.equal(err.code, code);
    if (messagePart !== undefined) {
      if (messagePart instanceof RegExp) assert.match(err.message, messagePart);
      else assert.equal(err.message, messagePart);
    }
    assert.ok(!err.message.includes('secret-token'), 'token must not leak into error message');
    assert.ok(!err.message.includes('user@example.com'), 'email must not leak into error message');
    return true;
  });
}

test('JiraError: defaults and extra fields', () => {
  const err = new JiraError(undefined, '');
  assert.equal(err.name, 'JiraError');
  assert.equal(err.code, 'jira_unavailable');
  assert.equal(err.message, 'Jira недоступна: ошибка');

  const withStatus = new JiraError('boom', 'bad', { status: 503, other: 'ignored' });
  assert.equal(withStatus.code, 'boom');
  assert.equal(withStatus.status, 503);
  assert.equal(withStatus.other, undefined);
});

test('validateIssueKey: accepts valid keys and trims', () => {
  assert.equal(validateIssueKey('PROJ-123'), 'PROJ-123');
  assert.equal(validateIssueKey('  A_1-9  '), 'A_1-9');
});

test('validateIssueKey: rejects invalid keys', () => {
  for (const bad of ['', 'PROJ', 'PROJ-', '1PROJ-2', 'PROJ-2x', '-1', 'PROJ 1', 'PROJ-1/a', null, 123]) {
    assert.throws(
      () => validateIssueKey(bad),
      (err) => err instanceof JiraError && err.code === 'invalid_jira_key'
        && err.message === 'Jira недоступна: некорректный ключ задачи. Ожидается формат PROJECT-123.',
    );
  }
});

test('status: disabled when config disabled or missing', () => {
  for (const config of [{ jira: { enabled: false } }, {}, undefined]) {
    const client = createJiraClient({ config, env: BASE_ENV });
    assert.deepEqual(client.status(), {
      enabled: false,
      available: false,
      configured: false,
      message: 'Jira выключена в настройках.',
    });
  }
});

test('status: enabled with missing credentials lists variable names', () => {
  const client = createJiraClient({ config: enabledConfig(), env: { JIRA_BASE_URL: 'https://jira.example.com' } });
  assert.deepEqual(client.status(), {
    enabled: true,
    available: false,
    configured: false,
    message: 'Jira недоступна: не заданы JIRA_EMAIL, JIRA_API_TOKEN.',
  });

  const none = createJiraClient({ config: enabledConfig(), env: {} });
  assert.equal(none.status().message, 'Jira недоступна: не заданы JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN.');

  const blank = createJiraClient({
    config: enabledConfig(),
    env: { JIRA_BASE_URL: '   ', JIRA_EMAIL: ' ', JIRA_API_TOKEN: '' },
  });
  assert.equal(blank.status().configured, false);
});

test('status: invalid base URL is reported as not configured', () => {
  for (const badUrl of ['not a url', 'ftp://jira.example.com', 'file:///tmp/x']) {
    const client = createJiraClient({
      config: enabledConfig(),
      env: { ...BASE_ENV, JIRA_BASE_URL: badUrl },
    });
    assert.deepEqual(client.status(), {
      enabled: true,
      available: false,
      configured: false,
      message: 'Jira недоступна: некорректный адрес Jira (JIRA_BASE_URL).',
    });
  }
});

test('status: available when enabled and fully configured', () => {
  const client = createJiraClient({ config: enabledConfig(), env: BASE_ENV });
  assert.deepEqual(client.status(), {
    enabled: true,
    available: true,
    configured: true,
    message: 'Jira настроена',
  });
});

test('createJiraClient: accepts flat config object too', () => {
  const client = createJiraClient({ config: { enabled: true, boardId: '7' }, env: BASE_ENV });
  assert.equal(client.status().available, true);
});

test('request precheck failures: disabled, missing creds, invalid URL', async () => {
  const fetchMock = makeFetch(makeResponse({ text: '{}' }));

  const disabled = createJiraClient({ config: { jira: { enabled: false } }, env: BASE_ENV, fetch: fetchMock.fn });
  await expectJiraError(() => disabled.getIssue('PROJ-1'), 'jira_disabled', 'Jira выключена в настройках.');

  const missing = createJiraClient({ config: enabledConfig(), env: { JIRA_BASE_URL: BASE_ENV.JIRA_BASE_URL }, fetch: fetchMock.fn });
  await expectJiraError(
    () => missing.getIssue('PROJ-1'),
    'jira_not_configured',
    'Jira недоступна: не заданы JIRA_EMAIL, JIRA_API_TOKEN.',
  );

  const badUrl = createJiraClient({
    config: enabledConfig(),
    env: { ...BASE_ENV, JIRA_BASE_URL: 'nope' },
    fetch: fetchMock.fn,
  });
  await expectJiraError(
    () => badUrl.getIssue('PROJ-1'),
    'jira_invalid_url',
    'Jira недоступна: некорректный адрес Jira (JIRA_BASE_URL).',
  );

  assert.equal(fetchMock.calls.length, 0);
});

test('getIssue: sends GET with Basic auth, Accept header and no body', async () => {
  const fetchMock = makeFetch(makeResponse({ text: JSON.stringify({ key: 'PROJ-123' }) }));
  const client = createJiraClient({ config: enabledConfig(), env: BASE_ENV, fetch: fetchMock.fn });

  const result = await client.getIssue('  PROJ-123 ');
  assert.deepEqual(result, { key: 'PROJ-123' });
  assert.equal(fetchMock.calls.length, 1);
  const { url, options } = fetchMock.calls[0];
  assert.equal(url, 'https://jira.example.com/rest/api/3/issue/PROJ-123');
  assert.equal(options.method, 'GET');
  assert.equal(options.body, undefined);
  assert.equal(options.headers.Authorization, `Basic ${Buffer.from('user@example.com:secret-token').toString('base64')}`);
  assert.equal(options.headers.Accept, 'application/json');
  assert.equal(options.headers['Content-Type'], undefined);
  assert.ok(options.signal);
});

test('getIssue: invalid key rejects before network', async () => {
  const fetchMock = makeFetch(makeResponse({ text: '{}' }));
  const client = createJiraClient({ config: enabledConfig(), env: BASE_ENV, fetch: fetchMock.fn });
  await expectJiraError(() => client.getIssue('bad key'), 'invalid_jira_key');
  assert.equal(fetchMock.calls.length, 0);
});

test('getTransitions: requests transitions endpoint', async () => {
  const fetchMock = makeFetch(makeResponse({ text: JSON.stringify({ transitions: [] }) }));
  const client = createJiraClient({ config: enabledConfig(), env: BASE_ENV, fetch: fetchMock.fn });
  const result = await client.getTransitions('PROJ-9');
  assert.deepEqual(result, { transitions: [] });
  assert.equal(fetchMock.calls[0].url, 'https://jira.example.com/rest/api/3/issue/PROJ-9/transitions');
  assert.equal(fetchMock.calls[0].options.method, 'GET');
});

test('getBoardIssues: board id from env overrides config and is URL-encoded', async () => {
  const fetchMock = makeFetch(makeResponse({ text: '{"issues":[]}' }));
  const client = createJiraClient({
    config: enabledConfig({ boardId: 'my board' }),
    env: { ...BASE_ENV, JIRA_BOARD_ID: ' 77 ' },
    fetch: fetchMock.fn,
  });
  assert.deepEqual(await client.getBoardIssues(), { issues: [] });
  assert.equal(fetchMock.calls[0].url, 'https://jira.example.com/rest/agile/1.0/board/77/issue');

  const fromConfigMock = makeFetch(makeResponse({ text: '{}' }));
  const fromConfig = createJiraClient({
    config: enabledConfig({ boardId: 'my board' }),
    env: BASE_ENV,
    fetch: fromConfigMock.fn,
  });
  await fromConfig.getBoardIssues();
  assert.equal(fromConfigMock.calls[0].url, 'https://jira.example.com/rest/agile/1.0/board/my%20board/issue');
});

test('getBoardIssues: missing board id gives jira_board_not_configured', async () => {
  const fetchMock = makeFetch(makeResponse({ text: '{}' }));
  const client = createJiraClient({
    config: enabledConfig({ boardId: '' }),
    env: BASE_ENV,
    fetch: fetchMock.fn,
  });
  await expectJiraError(
    () => client.getBoardIssues(),
    'jira_board_not_configured',
    'Jira недоступна: не задан идентификатор доски (JIRA_BOARD_ID или boardId в настройках).',
  );
  assert.equal(fetchMock.calls.length, 0);
});

test('transitionIssue: accepts number or string id and POSTs transition body', async () => {
  const fetchMock = makeFetch(makeResponse({ status: 204, text: '' }));
  const client = createJiraClient({ config: enabledConfig(), env: BASE_ENV, fetch: fetchMock.fn });

  assert.equal(await client.transitionIssue({ key: 'PROJ-1', transitionId: 31 }), null);
  assert.equal(fetchMock.calls[0].url, 'https://jira.example.com/rest/api/3/issue/PROJ-1/transitions');
  assert.equal(fetchMock.calls[0].options.method, 'POST');
  assert.equal(fetchMock.calls[0].options.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(fetchMock.calls[0].options.body), { transition: { id: '31' } });

  await client.transitionIssue({ key: 'PROJ-1', transitionId: ' 41 ' });
  assert.deepEqual(JSON.parse(fetchMock.calls[1].options.body), { transition: { id: '41' } });
});

test('transitionIssue: rejects empty or invalid transition id', async () => {
  const fetchMock = makeFetch(makeResponse({ text: '' }));
  const client = createJiraClient({ config: enabledConfig(), env: BASE_ENV, fetch: fetchMock.fn });
  for (const transitionId of [undefined, '', '   ', NaN, Infinity, null, {}]) {
    await expectJiraError(
      () => client.transitionIssue({ key: 'PROJ-1', transitionId }),
      'invalid_jira_transition',
      'Jira недоступна: не указан идентификатор перехода.',
    );
  }
  assert.equal(fetchMock.calls.length, 0);
});

test('addComment: POSTs comment body and returns parsed or null on empty response', async () => {
  const fetchMock = makeFetch(makeResponse({ status: 201, text: JSON.stringify({ id: 'c1' }) }));
  const client = createJiraClient({ config: enabledConfig(), env: BASE_ENV, fetch: fetchMock.fn });

  assert.deepEqual(await client.addComment({ key: 'PROJ-2', text: 'Привет' }), { id: 'c1' });
  assert.equal(fetchMock.calls[0].url, 'https://jira.example.com/rest/api/3/issue/PROJ-2/comment');
  assert.equal(fetchMock.calls[0].options.method, 'POST');
  assert.deepEqual(JSON.parse(fetchMock.calls[0].options.body), { body: 'Привет' });

  const emptyMock = makeFetch(makeResponse({ status: 204, text: '   ' }));
  const emptyClient = createJiraClient({ config: enabledConfig(), env: BASE_ENV, fetch: emptyMock.fn });
  assert.equal(await emptyClient.addComment({ key: 'PROJ-2', text: 'ok' }), null);
});

test('addComment: rejects blank text and oversized comments', async () => {
  const fetchMock = makeFetch(makeResponse({ text: '' }));
  const client = createJiraClient({ config: enabledConfig(), env: BASE_ENV, fetch: fetchMock.fn });

  for (const text of ['', '   ', null, 42, undefined]) {
    await expectJiraError(
      () => client.addComment({ key: 'PROJ-2', text }),
      'invalid_jira_comment',
      'Jira недоступна: текст комментария должен быть непустой строкой.',
    );
  }

  const huge = 'x'.repeat(2 * 1024 * 1024 + 1);
  await expectJiraError(
    () => client.addComment({ key: 'PROJ-2', text: huge }),
    'comment_too_large',
    'Jira недоступна: комментарий превышает допустимый размер 2 МБ.',
  );
  assert.equal(fetchMock.calls.length, 0);
});

test('request: HTTP error status throws jira_unavailable with status', async () => {
  const fetchMock = makeFetch(makeResponse({ status: 500, ok: false, text: 'server error' }));
  const client = createJiraClient({ config: enabledConfig(), env: BASE_ENV, fetch: fetchMock.fn });

  await assert.rejects(client.getIssue('PROJ-1'), (err) => {
    assert.ok(err instanceof JiraError);
    assert.equal(err.code, 'jira_unavailable');
    assert.equal(err.message, 'Jira недоступна: HTTP 500');
    assert.equal(err.status, 500);
    return true;
  });
});

test('request: infers ok from 2xx status when res.ok is absent', async () => {
  const fetchMock = makeFetch({ status: 200, text: async () => '{"ok":true}' });
  const client = createJiraClient({ config: enabledConfig(), env: BASE_ENV, fetch: fetchMock.fn });
  assert.deepEqual(await client.getIssue('PROJ-1'), { ok: true });
});

test('request: uses res.json() when res.text is unavailable', async () => {
  const fetchMock = makeFetch({ status: 200, ok: true, json: async () => ({ hello: 'world' }) });
  const client = createJiraClient({ config: enabledConfig(), env: BASE_ENV, fetch: fetchMock.fn });
  assert.deepEqual(await client.getIssue('PROJ-1'), { hello: 'world' });
});

test('request: network errors, timeouts and invalid JSON map to JiraError codes', async () => {
  const network = makeFetch(() => { throw new TypeError('fetch failed'); });
  const networkClient = createJiraClient({ config: enabledConfig(), env: BASE_ENV, fetch: network.fn });
  await expectJiraError(
    () => networkClient.getIssue('PROJ-1'),
    'jira_unavailable',
    'Jira недоступна: ошибка сети.',
  );

  const abort = makeFetch(() => {
    const err = new Error('The operation was aborted');
    err.name = 'AbortError';
    throw err;
  });
  const abortClient = createJiraClient({ config: enabledConfig(), env: BASE_ENV, fetch: abort.fn });
  await expectJiraError(
    () => abortClient.getIssue('PROJ-1'),
    'jira_timeout',
    'Jira недоступна: превышено время ожидания ответа.',
  );

  const badJsonMock = makeFetch(makeResponse({ status: 200, ok: true, text: 'not json' }));
  const badJsonClient = createJiraClient({ config: enabledConfig(), env: BASE_ENV, fetch: badJsonMock.fn });
  await assert.rejects(badJsonClient.getIssue('PROJ-1'), (err) => {
    assert.equal(err.code, 'jira_unavailable');
    assert.equal(err.message, 'Jira недоступна: некорректный ответ сервера.');
    assert.equal(err.status, 200);
    return true;
  });
});

test('request: unreadable response body yields null on success', async () => {
  const fetchMock = makeFetch({
    status: 200,
    ok: true,
    text: async () => { throw new Error('body failed'); },
  });
  const client = createJiraClient({ config: enabledConfig(), env: BASE_ENV, fetch: fetchMock.fn });
  assert.equal(await client.getIssue('PROJ-1'), null);
});

test('request: missing HTTP client gives jira_unavailable', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = undefined;
    const client = createJiraClient({ config: enabledConfig(), env: BASE_ENV, fetch: null });
    await expectJiraError(
      () => client.getIssue('PROJ-1'),
      'jira_unavailable',
      'Jira недоступна: HTTP-клиент недоступен.',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('findTransitionForStage: matches by id, name and target status case-insensitively', async () => {
  const client = createJiraClient({
    config: enabledConfig({
      statusMap: { plan: 'In Progress', code: '31', map: 'Карта готова' },
    }),
    env: BASE_ENV,
  });

  const transitions = {
    transitions: [
      { id: '11', name: 'To Do', to: { name: 'To Do' } },
      { id: '21', name: 'in progress', to: { name: 'Doing' } },
      { id: '31', name: 'Ready', to: { name: 'Done' } },
      { id: '41', name: 'Finish', to: { name: 'карта готова' } },
      null,
    ],
  };

  assert.equal(client.findTransitionForStage('plan', transitions).id, '21');
  assert.equal(client.findTransitionForStage('code', transitions).id, '31');
  assert.equal(client.findTransitionForStage('map', transitions).id, '41');
  assert.equal(client.findTransitionForStage('plan', transitions.transitions).id, '21');
  assert.equal(client.findTransitionForStage('unknown', transitions), null);
  assert.equal(client.findTransitionForStage('', transitions), null);
  assert.equal(client.findTransitionForStage('plan', null), null);
  assert.equal(client.findTransitionForStage('plan', [{ id: '99' }]), null);
});
