'use strict';

const MAX_COMMENT_BYTES = 2 * 1024 * 1024;
const ISSUE_KEY_RE = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;
const REQUEST_TIMEOUT_MS = 15000;

class JiraError extends Error {
  constructor(code, message, extra = {}) {
    super(message || 'Jira недоступна: ошибка');
    this.name = 'JiraError';
    this.code = typeof code === 'string' && code ? code : 'jira_unavailable';
    if (extra && typeof extra === 'object' && extra.status !== undefined) {
      this.status = extra.status;
    }
  }
}

function validateIssueKey(key) {
  const trimmed = typeof key === 'string' ? key.trim() : '';
  if (!ISSUE_KEY_RE.test(trimmed)) {
    throw new JiraError(
      'invalid_jira_key',
      'Jira недоступна: некорректный ключ задачи. Ожидается формат PROJECT-123.',
    );
  }
  return trimmed;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function createJiraClient({ config, env, fetch: fetchOption } = {}) {
  // Config whitelist: only non-secret Jira settings are kept here.
  // Credentials stay in environment variables and are read per request.
  const source = isPlainObject(config) && isPlainObject(config.jira) ? config.jira : (isPlainObject(config) ? config : {});
  const statusMap = {};
  if (isPlainObject(source.statusMap)) {
    for (const [key, value] of Object.entries(source.statusMap)) {
      if (typeof key === 'string' && typeof value === 'string' && value.trim()) {
        statusMap[key] = value.trim();
      }
    }
  }
  const jiraCfg = {
    enabled: source.enabled === true,
    boardId: typeof source.boardId === 'string' ? source.boardId.trim() : '',
    projectKey: typeof source.projectKey === 'string' ? source.projectKey.trim() : '',
    autoTransition: source.autoTransition === true,
    statusMap,
  };

  const envRef = env && typeof env === 'object' ? env : null;

  function readEnv(name) {
    const sourceEnv = envRef || process.env || {};
    const value = sourceEnv ? sourceEnv[name] : '';
    return typeof value === 'string' ? value.trim() : '';
  }

  function missingCreds() {
    const missing = [];
    if (!readEnv('JIRA_BASE_URL')) missing.push('JIRA_BASE_URL');
    if (!readEnv('JIRA_EMAIL')) missing.push('JIRA_EMAIL');
    if (!readEnv('JIRA_API_TOKEN')) missing.push('JIRA_API_TOKEN');
    return missing;
  }

  function parseBaseUrl() {
    const raw = readEnv('JIRA_BASE_URL');
    if (!raw) return null;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      if (!parsed.hostname) return null;
      return raw.replace(/\/+$/, '');
    } catch {
      return null;
    }
  }

  function precheck() {
    if (!jiraCfg.enabled) {
      throw new JiraError('jira_disabled', 'Jira выключена в настройках.');
    }
    const missing = missingCreds();
    if (missing.length) {
      throw new JiraError('jira_not_configured', `Jira недоступна: не заданы ${missing.join(', ')}.`);
    }
    if (!parseBaseUrl()) {
      throw new JiraError('jira_invalid_url', 'Jira недоступна: некорректный адрес Jira (JIRA_BASE_URL).');
    }
  }

  function status() {
    if (!jiraCfg.enabled) {
      return {
        enabled: false,
        available: false,
        configured: false,
        message: 'Jira выключена в настройках.',
      };
    }
    const missing = missingCreds();
    if (missing.length) {
      return {
        enabled: true,
        available: false,
        configured: false,
        message: `Jira недоступна: не заданы ${missing.join(', ')}.`,
      };
    }
    if (!parseBaseUrl()) {
      return {
        enabled: true,
        available: false,
        configured: false,
        message: 'Jira недоступна: некорректный адрес Jira (JIRA_BASE_URL).',
      };
    }
    return {
      enabled: true,
      available: true,
      configured: true,
      message: 'Jira настроена',
    };
  }

  async function request(method, apiPath, { body } = {}) {
    precheck();
    const baseUrl = parseBaseUrl();
    const email = readEnv('JIRA_EMAIL');
    const token = readEnv('JIRA_API_TOKEN');
    const fetchFn = typeof fetchOption === 'function' ? fetchOption : globalThis.fetch;
    if (typeof fetchFn !== 'function') {
      throw new JiraError('jira_unavailable', 'Jira недоступна: HTTP-клиент недоступен.');
    }

    const headers = {
      Authorization: `Basic ${Buffer.from(`${email}:${token}`, 'utf8').toString('base64')}`,
      Accept: 'application/json',
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const controller = new AbortController();
    const timer = setTimeout(() => {
      try {
        controller.abort();
      } catch {
        // ignore abort failures
      }
    }, REQUEST_TIMEOUT_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();

    try {
      let res;
      try {
        res = await fetchFn(`${baseUrl}${apiPath}`, {
          method,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: controller.signal,
        });
      } catch (err) {
        if (err && (err.name === 'AbortError' || err.code === 'ABORT_ERR')) {
          throw new JiraError('jira_timeout', 'Jira недоступна: превышено время ожидания ответа.');
        }
        throw new JiraError('jira_unavailable', 'Jira недоступна: ошибка сети.');
      }

      const httpStatus = res && typeof res.status === 'number' ? res.status : 0;
      const ok = res && typeof res.ok === 'boolean'
        ? res.ok
        : httpStatus >= 200 && httpStatus < 300;

      let text = '';
      try {
        if (res && typeof res.text === 'function') {
          const raw = await res.text();
          text = typeof raw === 'string' ? raw : '';
        } else if (res && typeof res.json === 'function') {
          const parsed = await res.json();
          text = parsed === undefined || parsed === null ? '' : JSON.stringify(parsed);
        }
      } catch {
        text = '';
      }

      if (!ok) {
        throw new JiraError('jira_unavailable', `Jira недоступна: HTTP ${httpStatus}`, { status: httpStatus });
      }
      if (!text || !text.trim()) return null;
      try {
        return JSON.parse(text);
      } catch {
        throw new JiraError('jira_unavailable', 'Jira недоступна: некорректный ответ сервера.', {
          status: httpStatus || undefined,
        });
      }
    } finally {
      clearTimeout(timer);
    }
  }

  function resolveBoardId() {
    const fromEnv = readEnv('JIRA_BOARD_ID');
    if (fromEnv) return fromEnv;
    if (jiraCfg.boardId) return jiraCfg.boardId;
    return '';
  }

  async function getBoardIssues() {
    precheck();
    const boardId = resolveBoardId();
    if (!boardId) {
      throw new JiraError(
        'jira_board_not_configured',
        'Jira недоступна: не задан идентификатор доски (JIRA_BOARD_ID или boardId в настройках).',
      );
    }
    return request('GET', `/rest/agile/1.0/board/${encodeURIComponent(boardId)}/issue`);
  }

  async function getIssue(key) {
    precheck();
    const issueKey = validateIssueKey(key);
    return request('GET', `/rest/api/3/issue/${encodeURIComponent(issueKey)}`);
  }

  async function getTransitions(key) {
    precheck();
    const issueKey = validateIssueKey(key);
    return request('GET', `/rest/api/3/issue/${encodeURIComponent(issueKey)}/transitions`);
  }

  async function transitionIssue({ key, transitionId } = {}) {
    precheck();
    const issueKey = validateIssueKey(key);
    const idText = typeof transitionId === 'number' && Number.isFinite(transitionId)
      ? String(transitionId)
      : (typeof transitionId === 'string' ? transitionId.trim() : '');
    if (!idText) {
      throw new JiraError('invalid_jira_transition', 'Jira недоступна: не указан идентификатор перехода.');
    }
    return request('POST', `/rest/api/3/issue/${encodeURIComponent(issueKey)}/transitions`, {
      body: { transition: { id: idText } },
    });
  }

  async function addComment({ key, text } = {}) {
    precheck();
    const issueKey = validateIssueKey(key);
    if (typeof text !== 'string' || !text.trim()) {
      throw new JiraError('invalid_jira_comment', 'Jira недоступна: текст комментария должен быть непустой строкой.');
    }
    if (Buffer.byteLength(text, 'utf8') > MAX_COMMENT_BYTES) {
      throw new JiraError('comment_too_large', 'Jira недоступна: комментарий превышает допустимый размер 2 МБ.');
    }
    return request('POST', `/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment`, {
      body: { body: text },
    });
  }

  function findTransitionForStage(stage, transitions) {
    if (typeof stage !== 'string' || !stage.trim()) return null;
    const wanted = jiraCfg.statusMap[stage];
    if (typeof wanted !== 'string' || !wanted.trim()) return null;
    const needle = wanted.trim().toLowerCase();
    let list = [];
    if (Array.isArray(transitions)) {
      list = transitions;
    } else if (isPlainObject(transitions) && Array.isArray(transitions.transitions)) {
      list = transitions.transitions;
    }
    for (const transition of list) {
      if (!isPlainObject(transition)) continue;
      const idText = transition.id !== undefined && transition.id !== null
        ? String(transition.id).trim().toLowerCase()
        : '';
      if (idText && idText === needle) return transition;
      if (typeof transition.name === 'string' && transition.name.trim().toLowerCase() === needle) {
        return transition;
      }
      if (isPlainObject(transition.to) && typeof transition.to.name === 'string'
        && transition.to.name.trim().toLowerCase() === needle) {
        return transition;
      }
    }
    return null;
  }

  return {
    status,
    getBoardIssues,
    getIssue,
    getTransitions,
    transitionIssue,
    addComment,
    findTransitionForStage,
  };
}

module.exports = { JiraError, createJiraClient, validateIssueKey };
