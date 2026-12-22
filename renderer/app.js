(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // Constants
  // ---------------------------------------------------------------------------

  const STAGE_ORDER = ['brief', 'plan', 'plan-review', 'code', 'code-review', 'final', 'mr'];

  const STAGE_TITLES = {
    brief: 'Бриф',
    plan: 'План',
    'plan-review': 'Ревью плана',
    code: 'Код',
    'code-review': 'Ревью кода',
    final: 'Финал',
    mr: 'MR',
  };

  const STAGE_ROLES = {
    brief: 'human',
    plan: 'implementer',
    'plan-review': 'plan-reviewer',
    code: 'implementer',
    'code-review': 'sdd-reviewer',
    final: 'final-reviewer',
    mr: 'human',
  };

  const MANUAL_STAGES = new Set(['brief', 'mr']);
  const RUNNER_STAGES = ['plan', 'plan-review', 'code', 'code-review', 'final'];

  const RUNNER_LABELS = { zed: 'Zed', opencode: 'OpenCode', none: 'Не выбран', pipeline: 'Автопайплайн' };

  const STATUS_LABELS = {
    not_started: 'Не начат',
    ready: 'Готов',
    running: 'Выполняется',
    done: 'Готово',
    returned: 'Возврат',
    blocked: 'Заблокирован',
  };

  const STATUS_ICONS = {
    done: '✓',
    ready: '○',
    running: '◐',
    returned: '✕',
    blocked: '🔒',
    not_started: '○',
  };

  const ARTIFACTS = [
    { name: 'brief.md', label: 'Бриф' },
    { name: 'plan.md', label: 'План' },
    { name: 'plan-review.md', label: 'Ревью плана' },
    { name: 'implementer-report.md', label: 'Отчёт исполнителя' },
    { name: 'review-report.md', label: 'Ревью кода' },
    { name: 'requests.http', label: 'requests.http' },
    { name: 'jira-log.md', label: 'Jira-лог' },
    { name: 'final-review.md', label: 'Финал' },
  ];

  const ARTIFACT_KEY_BY_NAME = {
    'brief.md': 'brief',
    'plan.md': 'plan',
    'plan-review.md': 'planReview',
    'implementer-report.md': 'implementerReport',
    'review-report.md': 'reviewReport',
    'requests.http': 'requests',
    'jira-log.md': 'jiraLog',
    'final-review.md': 'finalReview',
  };

  const DELIVERY_LABELS = {
    'gui-auto': 'GUI-автоматизация',
    clipboard: 'Буфер обмена',
    cli: 'CLI',
    server: 'Server',
  };

  const ZED_REASON_LABELS = {
    zed_timeout: 'Zed не ответил за отведённое время — увеличьте таймаут или задержку фокуса',
    zed_exit_code: 'Zed завершился с ненулевым кодом',
    spawn_error: 'Не удалось запустить Zed — проверьте команду запуска (укажите путь к Zed.exe)',
    clipboard_error: 'Не удалось скопировать текст в буфер обмена',
    not_calibrated: 'Доставка не откалибрована',
    auto_submit_disabled: 'Автоматическая отправка отключена — промт остался в буфере обмена',
    invalid_key_sequence: 'Некорректная последовательность действий',
    unsupported_platform: 'GUI-автоматизация не поддерживается на этой платформе — промт в буфере',
    driver_timeout: 'Ошибка драйвера клавиш: превышено время ожидания',
    driver_failed: 'Ошибка драйвера клавиш',
    driver_error: 'Ошибка драйвера клавиш',
  };

  const POSITIVE_VERDICTS = new Set(['ПЛАН ОК', 'ГОТОВО', 'МОЖНО В MR']);
  const NEGATIVE_VERDICTS = new Set(['ПЕРЕДЕЛАТЬ', 'НА ДОРАБОТКУ', 'НЕЛЬЗЯ В MR']);
  const OVERRIDE_STATUSES = ['not_started', 'ready', 'done', 'returned', 'blocked'];

  const CLIPBOARD_BANNER = 'Промт в буфере. Вставь его в чат агента Zed';

  const ROOT_ACTION_ADD = '__sdlc_add_project__';
  const ROOT_ACTION_MANAGE = '__sdlc_manage_projects__';
  const ACTIVE_ROOT_KEY = 'sdlc-deck.activeRoot';

  const ROLE_DEFAULT_FILES = {
    plan: 'implementer.md',
    'plan-review': 'plan-reviewer.md',
    code: 'implementer.md',
    'code-review': 'sdd-reviewer.md',
    final: 'final-reviewer.md',
  };

  const DEFAULT_STAGE_RUNNER = {
    brief: 'none',
    plan: 'zed',
    'plan-review': 'opencode',
    code: 'zed',
    'code-review': 'opencode',
    final: 'opencode',
    mr: 'none',
  };

  const DEFAULT_ZED = {
    command: 'zed',
    openArgs: ['-n', '{codeRoot}'],
    autoSubmit: true,
    newWindow: true,
    focusWindow: true,
    stepDelayMs: 150,
    focusDelayMs: 600,
    timeoutSec: 30,
    keySequence: [
      { action: 'keys', keys: ['ctrl+shift+i'] },
      { action: 'newThread', keys: ['ctrl+n'] },
      { action: 'pasteClipboard' },
      { action: 'keys', keys: ['enter'] },
    ],
    platformDrivers: { win32: 'powershell', darwin: 'osascript', linux: 'xdotool' },
  };

  const DEFAULT_OPENCODE = {
    mode: 'cli',
    command: 'opencode',
    argsTemplate: ['run', '--file', '{promptPath}'],
    cwd: '{codeRoot}',
    newSessionArgs: [],
    timeoutSec: 1800,
    env: {},
    server: { host: '127.0.0.1', port: 4096, startArgs: [], sessionCreate: {}, sessionSend: {} },
  };

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------

  const state = {
    config: normalizeConfig({}),
    paths: null,
    tickets: [],
    selectedTicketId: null,
    selectedTicket: null,
    selectedStage: null,
    activeRuns: [],
    filters: { search: '', root: '' },
    jiraStatus: { enabled: false, available: false, configured: false, message: '' },
    jiraIssues: [],
    calibration: { confirmed: false, lastResult: null, ts: null },
    wizardShown: false,
    runsByRun: {},
    pipelines: {},
    logsByRun: {},
    detailEntry: null,
    detailId: null,
    detailRefresh: null,
    detailRerender: null,
    detailReloadArtifact: null,
    settingsEntry: null,
    onAgentStatus: null,
    timers: {},
  };

  // ---------------------------------------------------------------------------
  // Small utilities
  // ---------------------------------------------------------------------------

  function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  }

  function isFiniteNum(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  function cloneJson(value) {
    try {
      return JSON.parse(JSON.stringify(value));
    } catch (err) {
      return value;
    }
  }

  function errorMessage(error) {
    if (!error) return 'Неизвестная ошибка.';
    if (typeof error === 'string') return error;
    if (typeof error.message === 'string' && error.message) return error.message;
    return 'Неизвестная ошибка.';
  }

  function clear(node) {
    if (!node) return;
    if (typeof node.replaceChildren === 'function') {
      node.replaceChildren();
    } else {
      while (node.firstChild) node.removeChild(node.firstChild);
    }
  }

  function byId(id) {
    return document.getElementById(id);
  }

  function appendChildren(parent, child) {
    if (child === null || child === undefined || child === false || child === true) return;
    if (Array.isArray(child)) {
      for (const item of child) appendChildren(parent, item);
      return;
    }
    if (typeof child === 'string' || typeof child === 'number') {
      parent.appendChild(document.createTextNode(String(child)));
      return;
    }
    if (child && typeof child.nodeType === 'number') {
      parent.appendChild(child);
    }
  }

  function make(tag, options) {
    const opts = options || {};
    const el = document.createElement(tag);
    if (opts.className) el.className = opts.className;
    if (opts.text !== undefined && opts.text !== null) el.textContent = String(opts.text);
    if (opts.attrs) {
      for (const [name, value] of Object.entries(opts.attrs)) {
        if (value === null || value === undefined || value === false) continue;
        if (value === true) el.setAttribute(name, '');
        else el.setAttribute(name, String(value));
      }
    }
    if (opts.props) {
      for (const [name, value] of Object.entries(opts.props)) {
        if (value !== undefined) el[name] = value;
      }
    }
    if (opts.dataset) {
      for (const [name, value] of Object.entries(opts.dataset)) {
        if (value === null || value === undefined) continue;
        el.setAttribute('data-' + name, String(value));
      }
    }
    if (opts.style) {
      for (const [name, value] of Object.entries(opts.style)) {
        if (value !== undefined && value !== null) el.style[name] = value;
      }
    }
    if (opts.on) {
      for (const [name, handler] of Object.entries(opts.on)) {
        if (typeof handler === 'function') el.addEventListener(name, handler);
      }
    }
    if (opts.children !== undefined) appendChildren(el, opts.children);
    return el;
  }

  function formatDate(ts) {
    if (ts === null || ts === undefined || ts === '') return '—';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return String(ts);
    try {
      return d.toLocaleString('ru-RU');
    } catch (err) {
      return String(ts);
    }
  }

  function schedule(name, fn, ms) {
    cancelSchedule(name);
    state.timers[name] = setTimeout(() => {
      delete state.timers[name];
      try {
        fn();
      } catch (err) {
        console.error(err);
      }
    }, ms);
  }

  function cancelSchedule(name) {
    if (state.timers[name]) {
      clearTimeout(state.timers[name]);
      delete state.timers[name];
    }
  }

  async function callApi(name, ...args) {
    const api = window.api;
    if (!api || typeof api[name] !== 'function') {
      return { ok: false, error: { code: 'api_unavailable', message: 'API приложения недоступен.' } };
    }
    let res;
    try {
      res = await api[name](...args);
    } catch (err) {
      return {
        ok: false,
        error: {
          code: (err && err.code) || 'ipc_error',
          message: (err && err.message) || 'Ошибка связи с приложением.',
        },
      };
    }
    if (
      res
      && typeof res === 'object'
      && !Array.isArray(res)
      && res.error
      && typeof res.error === 'object'
      && typeof res.error.code === 'string'
    ) {
      return { ok: false, error: res.error };
    }
    return { ok: true, data: res };
  }

  // ---------------------------------------------------------------------------
  // Config normalization
  // ---------------------------------------------------------------------------

  function normalizeKeySequenceDefault() {
    return DEFAULT_ZED.keySequence.map((item) => cloneJson(item));
  }

  function normalizeKeySequence(raw) {
    if (!Array.isArray(raw)) return normalizeKeySequenceDefault();
    const out = [];
    for (const item of raw) {
      if (!isPlainObject(item)) continue;
      if (item.action === 'keys' || item.action === 'newThread') {
        const keys = Array.isArray(item.keys)
          ? item.keys.filter((k) => typeof k === 'string' && k.trim()).map((k) => k.trim())
          : [];
        if (keys.length) out.push({ action: item.action, keys });
      } else if (item.action === 'pasteClipboard') {
        out.push({ action: 'pasteClipboard' });
      } else if (item.action === 'sleep') {
        if (isFiniteNum(item.ms) && item.ms >= 0) out.push({ action: 'sleep', ms: item.ms });
      }
    }
    return out.length ? out : normalizeKeySequenceDefault();
  }

  function normalizeStringMap(raw, fallback) {
    const out = {};
    if (isPlainObject(raw)) {
      for (const [key, value] of Object.entries(raw)) {
        if (typeof value === 'string') out[key] = value;
      }
    }
    if (Object.keys(out).length) return out;
    return cloneJson(isPlainObject(fallback) ? fallback : {});
  }

  function stringArrayOr(raw, fallback) {
    if (Array.isArray(raw)) return raw.filter((item) => typeof item === 'string');
    return Array.isArray(fallback) ? fallback.slice() : [];
  }

  function plainObjectOrEmpty(raw, fallback) {
    if (isPlainObject(raw)) return cloneJson(raw);
    return cloneJson(isPlainObject(fallback) ? fallback : {});
  }

  function normalizeConfig(raw) {
    const c = isPlainObject(raw) ? raw : {};

    const roots = Array.isArray(c.roots)
      ? c.roots.filter((r) => typeof r === 'string' && r.trim()).map((r) => r.trim())
      : [];

    const stageRunner = {};
    const sr = isPlainObject(c.stageRunner) ? c.stageRunner : {};
    for (const stage of STAGE_ORDER) {
      if (MANUAL_STAGES.has(stage)) stageRunner[stage] = 'none';
      else if (['none', 'zed', 'opencode'].includes(sr[stage])) stageRunner[stage] = sr[stage];
      else stageRunner[stage] = DEFAULT_STAGE_RUNNER[stage];
    }

    const promptFiles = {};
    if (isPlainObject(c.promptFiles)) {
      for (const stage of STAGE_ORDER) {
        const val = c.promptFiles[stage];
        if (typeof val === 'string' && val.trim() && !val.includes('\0')) promptFiles[stage] = val.trim();
      }
    }

    const confirmRun = typeof c.confirmRun === 'boolean' ? c.confirmRun : true;
    const tokenEconomy = typeof c.tokenEconomy === 'boolean' ? c.tokenEconomy : true;

    const z = isPlainObject(c.zed) ? c.zed : {};
    const zed = {
      command: typeof z.command === 'string' && z.command.trim() ? z.command.trim() : DEFAULT_ZED.command,
      openArgs: Array.isArray(z.openArgs)
        ? z.openArgs.filter((a) => typeof a === 'string')
        : DEFAULT_ZED.openArgs.slice(),
      autoSubmit: typeof z.autoSubmit === 'boolean' ? z.autoSubmit : DEFAULT_ZED.autoSubmit,
      newWindow: typeof z.newWindow === 'boolean' ? z.newWindow : DEFAULT_ZED.newWindow,
      focusWindow: typeof z.focusWindow === 'boolean' ? z.focusWindow : DEFAULT_ZED.focusWindow,
      stepDelayMs: isFiniteNum(z.stepDelayMs) && z.stepDelayMs >= 0 ? z.stepDelayMs : DEFAULT_ZED.stepDelayMs,
      focusDelayMs: isFiniteNum(z.focusDelayMs) && z.focusDelayMs >= 0 ? z.focusDelayMs : DEFAULT_ZED.focusDelayMs,
      timeoutSec: isFiniteNum(z.timeoutSec) && z.timeoutSec > 0 ? z.timeoutSec : DEFAULT_ZED.timeoutSec,
      keySequence: normalizeKeySequence(z.keySequence),
      platformDrivers: normalizeStringMap(z.platformDrivers, DEFAULT_ZED.platformDrivers),
    };

    const oc = isPlainObject(c.opencode) ? c.opencode : {};
    const serverRaw = isPlainObject(oc.server) ? oc.server : {};
    const hostRaw = typeof serverRaw.host === 'string' ? serverRaw.host.trim().toLowerCase() : '';
    const host = ['127.0.0.1', 'localhost', '::1'].includes(hostRaw)
      ? hostRaw
      : DEFAULT_OPENCODE.server.host;
    const portNum = Number(serverRaw.port);
    const port = Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535
      ? portNum
      : DEFAULT_OPENCODE.server.port;
    const opencode = {
      mode: oc.mode === 'cli' || oc.mode === 'server' ? oc.mode : DEFAULT_OPENCODE.mode,
      command: typeof oc.command === 'string' && oc.command.trim() ? oc.command.trim() : DEFAULT_OPENCODE.command,
      argsTemplate: stringArrayOr(oc.argsTemplate, DEFAULT_OPENCODE.argsTemplate),
      cwd: typeof oc.cwd === 'string' && oc.cwd.trim() ? oc.cwd.trim() : DEFAULT_OPENCODE.cwd,
      newSessionArgs: stringArrayOr(oc.newSessionArgs, DEFAULT_OPENCODE.newSessionArgs),
      timeoutSec: isFiniteNum(oc.timeoutSec) && oc.timeoutSec > 0 ? oc.timeoutSec : DEFAULT_OPENCODE.timeoutSec,
      env: normalizeStringMap(oc.env, DEFAULT_OPENCODE.env),
      server: {
        host,
        port,
        startArgs: stringArrayOr(serverRaw.startArgs, DEFAULT_OPENCODE.server.startArgs),
        sessionCreate: plainObjectOrEmpty(serverRaw.sessionCreate, DEFAULT_OPENCODE.server.sessionCreate),
        sessionSend: plainObjectOrEmpty(serverRaw.sessionSend, DEFAULT_OPENCODE.server.sessionSend),
      },
    };

    const j = isPlainObject(c.jira) ? c.jira : {};
    const statusMap = {};
    if (isPlainObject(j.statusMap)) {
      for (const [key, value] of Object.entries(j.statusMap)) {
        if (typeof value === 'string' && value.trim()) statusMap[key] = value.trim();
      }
    }
    const jira = {
      enabled: j.enabled === true,
      boardId: typeof j.boardId === 'string' ? j.boardId.trim() : '',
      projectKey: typeof j.projectKey === 'string' ? j.projectKey.trim() : '',
      autoTransition: j.autoTransition === true,
      statusMap,
    };

    const u = isPlainObject(c.ui) ? c.ui : {};
    const ui = { theme: ['auto', 'light', 'dark'].includes(u.theme) ? u.theme : 'auto' };

    return {
      roots,
      promptsDir: typeof c.promptsDir === 'string' ? c.promptsDir.trim() : '',
      templatesDir: typeof c.templatesDir === 'string' ? c.templatesDir.trim() : '',
      stageRunner,
      promptFiles,
      confirmRun,
      tokenEconomy,
      zed,
      opencode,
      jira,
      ui,
    };
  }

  function normalizeCalibration(raw) {
    const c = isPlainObject(raw) ? raw : {};
    return {
      confirmed: c.confirmed === true,
      lastResult: isPlainObject(c.lastResult) ? c.lastResult : null,
      ts: typeof c.ts === 'string' ? c.ts : null,
    };
  }

  function normalizeJiraStatus(raw) {
    const s = isPlainObject(raw) ? raw : {};
    return {
      enabled: s.enabled === true,
      available: s.available === true,
      configured: s.configured === true,
      message: typeof s.message === 'string' ? s.message : '',
    };
  }

  // ---------------------------------------------------------------------------
  // Theme, toast, live indicator
  // ---------------------------------------------------------------------------

  function applyTheme() {
    const theme = state.config && state.config.ui && ['auto', 'light', 'dark'].includes(state.config.ui.theme)
      ? state.config.ui.theme
      : 'auto';
    const root = document.documentElement;
    if (!root || !root.dataset) return;
    root.dataset.theme = theme;
    let resolved = theme;
    if (theme === 'auto') {
      const mq = typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;
      resolved = mq && mq.matches ? 'dark' : 'light';
    }
    root.dataset.resolvedTheme = resolved;
  }

  function showToast(message, kind) {
    if (message === null || message === undefined || message === '') return;
    const el = byId('toast');
    if (!el) return;
    if (state.timers.toast) clearTimeout(state.timers.toast);
    el.textContent = String(message);
    el.classList.remove('hidden', 'toast-error', 'toast-ok');
    el.classList.add(kind === 'error' ? 'toast-error' : 'toast-ok');
    state.timers.toast = setTimeout(() => {
      delete state.timers.toast;
      el.classList.add('hidden');
    }, kind === 'error' ? 6000 : 4000);
  }

  function livePulse() {
    const el = byId('live-indicator');
    if (!el) return;
    el.classList.add('pulse');
    if (state.timers.livePulse) clearTimeout(state.timers.livePulse);
    state.timers.livePulse = setTimeout(() => {
      delete state.timers.livePulse;
      el.classList.remove('pulse');
    }, 700);
  }

  // ---------------------------------------------------------------------------
  // Modal system
  // ---------------------------------------------------------------------------

  const modalStack = [];

  function onGlobalKeydown(evt) {
    if (!modalStack.length) return;
    const top = modalStack[modalStack.length - 1];
    if (!top) return;
    if (evt.key === 'Escape') {
      evt.preventDefault();
      try {
        top.close('escape');
      } catch (err) {
        console.error(err);
      }
      return;
    }
    if (typeof top.onKey === 'function') {
      let handled = false;
      try {
        handled = top.onKey(evt) === true;
      } catch (err) {
        console.error(err);
      }
      if (handled) {
        evt.preventDefault();
        evt.stopPropagation();
      }
    }
  }

  function openModal(options) {
    const opts = options || {};
    const previousFocus = document.activeElement;
    const overlay = make('div', { className: 'modal-overlay' });
    const sizeClass = 'modal-' + (opts.size || 'md');
    const modal = make('div', {
      className: 'modal ' + sizeClass,
      attrs: { role: 'dialog', 'aria-modal': 'true' },
    });
    const titleEl = make('h2', { className: 'modal-title', text: opts.title || '' });
    const closeBtn = make('button', {
      className: 'modal-close',
      attrs: { type: 'button', 'aria-label': 'Закрыть' },
      text: '×',
    });
    const header = make('div', { className: 'modal-header', children: [titleEl, closeBtn] });
    const body = make('div', { className: 'modal-body' });
    const footer = make('div', { className: 'modal-footer' });
    modal.appendChild(header);
    modal.appendChild(body);
    modal.appendChild(footer);
    overlay.appendChild(modal);

    const entry = {
      overlay,
      modal,
      body,
      footer,
      header,
      titleEl,
      onKey: typeof opts.onKey === 'function' ? opts.onKey : null,
      closed: false,
      close: null,
    };

    function close(reason) {
      if (entry.closed) return;
      entry.closed = true;
      const idx = modalStack.indexOf(entry);
      if (idx !== -1) modalStack.splice(idx, 1);
      try {
        overlay.remove();
      } catch (err) {
        console.error(err);
      }
      if (typeof opts.onClose === 'function') {
        try {
          opts.onClose(reason || 'close');
        } catch (err) {
          console.error(err);
        }
      }
      if (
        previousFocus
        && typeof previousFocus.focus === 'function'
        && typeof document.contains === 'function'
        && document.contains(previousFocus)
      ) {
        try {
          previousFocus.focus();
        } catch (err) {
          console.error(err);
        }
      }
    }
    entry.close = close;

    closeBtn.addEventListener('click', () => close('button'));
    overlay.addEventListener('mousedown', (evt) => {
      if (opts.closeOnBackdrop === false) return;
      if (evt.target === overlay) close('backdrop');
    });

    modalStack.push(entry);
    try {
      overlay.style.zIndex = String(100 + (modalStack.length - 1) * 10);
    } catch (err) {
      console.error(err);
    }
    const root = byId('modal-root') || document.body;
    if (root) root.appendChild(overlay);

    try {
      if (typeof opts.build === 'function') {
        opts.build({ body, footer, entry, close, modal, header, titleEl });
      }
    } catch (err) {
      console.error(err);
      clear(body);
      body.appendChild(make('div', {
        className: 'error-text',
        text: 'Ошибка построения окна: ' + errorMessage(err),
      }));
    }

    setTimeout(() => {
      if (entry.closed) return;
      try {
        let target = null;
        if (typeof opts.focusSelector === 'string') {
          target = modal.querySelector(opts.focusSelector);
        }
        if (!target) {
          target = modal.querySelector('input:not([disabled]), textarea:not([disabled]), select:not([disabled])');
        }
        if (!target) target = modal.querySelector('.btn-primary:not([disabled])');
        if (target && typeof target.focus === 'function') target.focus();
      } catch (err) {
        console.error(err);
      }
    }, 0);

    return entry;
  }

  // ---------------------------------------------------------------------------
  // Form helpers
  // ---------------------------------------------------------------------------

  function field(labelText, control) {
    const wrap = make('div', { className: 'field' });
    if (labelText) wrap.appendChild(make('span', { className: 'field-label', text: labelText }));
    if (control) wrap.appendChild(control);
    return wrap;
  }

  function textInput(value, attrs) {
    const input = make('input', { className: 'input', attrs: attrs || {} });
    input.value = value === undefined || value === null ? '' : String(value);
    return input;
  }

  function textareaInput(value, rows) {
    const area = make('textarea', {
      className: 'textarea',
      attrs: { rows: String(rows || 3), spellcheck: 'false' },
    });
    area.value = value === undefined || value === null ? '' : String(value);
    return area;
  }

  function checkboxField(labelText, checked, onChange) {
    const input = make('input', { attrs: { type: 'checkbox' } });
    input.checked = checked === true;
    if (typeof onChange === 'function') {
      input.addEventListener('change', () => onChange(input.checked === true));
    }
    return make('label', {
      className: 'checkbox-label',
      children: [input, make('span', { text: labelText })],
    });
  }

  function numberField(labelText, value, attrs, onChange) {
    const input = make('input', {
      className: 'input',
      attrs: Object.assign({ type: 'number' }, attrs || {}),
    });
    input.value = value === undefined || value === null ? '' : String(value);
    input.addEventListener('input', () => {
      const raw = input.value.trim();
      if (raw === '') return;
      const num = Number(raw);
      if (!Number.isFinite(num)) return;
      onChange(num);
    });
    return field(labelText, input);
  }

  function footerActions(children) {
    return make('div', { className: 'modal-footer-actions', children });
  }

  function setCheckResult(el, result) {
    if (!el) return;
    el.className = 'check-result ' + (result && result.ok ? 'check-ok' : 'check-fail');
    el.textContent = result && result.text ? result.text : '';
    el.classList.remove('hidden');
  }

  async function checkPath(pathValue, kind) {
    const args = { path: pathValue };
    if (kind) args.kind = kind;
    const res = await callApi('pathsCheck', args);
    if (!res.ok) {
      return { ok: false, text: 'Ошибка проверки: ' + errorMessage(res.error) };
    }
    const data = isPlainObject(res.data) ? res.data : {};
    let ok = data.exists === true && data.isDirectory === true;
    let text = '';
    if (!data.exists) text = 'Не существует';
    else if (!data.isDirectory) text = 'Существует, но это не папка';
    else text = 'Существует, это папка';
    if (kind === 'prompts') {
      const list = Array.isArray(data.prompts) ? data.prompts : [];
      if (list.length) text += ' · промты: ' + list.slice(0, 20).join(', ') + (list.length > 20 ? ' …' : '');
      else {
        text += ' · файлы промтов не найдены';
        ok = false;
      }
    } else if (kind === 'templates') {
      const list = Array.isArray(data.templates) ? data.templates : [];
      if (list.length) text += ' · шаблоны: ' + list.slice(0, 20).join(', ') + (list.length > 20 ? ' …' : '');
      else {
        text += ' · шаблоны .md не найдены';
        ok = false;
      }
    } else {
      text += data.taskDirExists ? ' · папка task есть' : ' · папки task нет';
    }
    return { ok, text };
  }

  function triggerDetailRefresh(shouldReloadArtifact) {
    if (typeof state.detailRefresh === 'function') {
      try {
        state.detailRefresh(shouldReloadArtifact === true);
      } catch (err) {
        console.error(err);
      }
    }
  }

  function scheduleDetailRefresh(delay) {
    if (typeof state.detailRefresh !== 'function') return;
    schedule('detailRefresh', () => {
      if (typeof state.detailRefresh === 'function') {
        try {
          state.detailRefresh(false);
        } catch (err) {
          console.error(err);
        }
      }
    }, delay || 150);
  }

  // ---------------------------------------------------------------------------
  // Runs tracking and board
  // ---------------------------------------------------------------------------

  function allRunningRuns() {
    const map = new Map();
    if (Array.isArray(state.activeRuns)) {
      for (const run of state.activeRuns) {
        if (isPlainObject(run) && typeof run.runId === 'string' && run.runId) {
          map.set(run.runId, Object.assign({}, run, { status: 'running' }));
        }
      }
    }
    if (isPlainObject(state.runsByRun)) {
      for (const [runId, rec] of Object.entries(state.runsByRun)) {
        if (!map.has(runId) && isPlainObject(rec) && rec.status === 'running') {
          map.set(runId, Object.assign({ runId }, rec));
        }
      }
    }
    return Array.from(map.values());
  }

  function activeRunsForTicket(ticketId) {
    return allRunningRuns().filter((run) => run.ticket === ticketId);
  }

  function activeRunForTicket(ticketId) {
    const list = activeRunsForTicket(ticketId);
    return list.length ? list[0] : null;
  }

  function activeRunForTicketStage(ticketId, stageId) {
    const list = activeRunsForTicket(ticketId);
    for (const run of list) {
      if (run.stage === stageId) return run;
    }
    return null;
  }

  function applyActiveRuns(list) {
    const src = Array.isArray(list)
      ? list.filter((run) => isPlainObject(run) && typeof run.runId === 'string' && run.runId)
      : [];
    state.activeRuns = src;
    for (const run of src) {
      const existing = isPlainObject(state.runsByRun[run.runId]) ? state.runsByRun[run.runId] : {};
      const merged = Object.assign({}, existing, {
        runId: run.runId,
        ticket: run.ticket !== undefined ? run.ticket : existing.ticket,
        stage: run.stage !== undefined ? run.stage : existing.stage,
        runner: run.runner !== undefined ? run.runner : existing.runner,
        status: 'running',
        startedAt: run.startedAt || existing.startedAt || new Date().toISOString(),
      });
      if (run.delivery !== undefined) merged.delivery = run.delivery;
      if (run.promptHash !== undefined) merged.promptHash = run.promptHash;
      if (run.sessionId !== undefined) merged.sessionId = run.sessionId;
      if (run.logPath !== undefined) merged.logPath = run.logPath;
      if (run.promptPath !== undefined) merged.promptPath = run.promptPath;
      state.runsByRun[run.runId] = merged;
    }
  }

  async function refreshActiveRuns() {
    const res = await callApi('runsActive');
    if (res.ok && Array.isArray(res.data)) {
      applyActiveRuns(res.data);
    }
    try {
      renderBoard();
    } catch (err) {
      console.error(err);
    }
    if (typeof state.detailRerender === 'function') {
      try {
        state.detailRerender();
      } catch (err) {
        console.error(err);
      }
    }
  }

  async function refreshTickets() {
    const args = state.filters.root ? { root: state.filters.root } : {};
    const res = await callApi('ticketsList', args);
    if (!res.ok) {
      const code = res.error && res.error.code;
      if (code === 'root_not_allowed') {
        state.tickets = [];
        renderBoard();
        updateBanner();
        return;
      }
      showToast('Не удалось загрузить задачи: ' + errorMessage(res.error), 'error');
      return;
    }
    state.tickets = Array.isArray(res.data) ? res.data.filter(isPlainObject) : [];
    renderBoard();
    updateBanner();
  }

  function configuredRootsList() {
    return Array.isArray(state.config.roots)
      ? state.config.roots.filter((r) => typeof r === 'string' && r.trim()).map((r) => r.trim())
      : [];
  }

  function normalizeRootForCompare(value) {
    const raw = typeof value === 'string' ? value.trim() : '';
    if (!raw) return '';
    const stripped = raw.replace(/[\\/]+$/, '');
    const normalized = stripped || raw.charAt(0);
    return /win/i.test(navigator.platform || '') ? normalized.toLowerCase() : normalized;
  }

  function sameRootPath(a, b) {
    const left = normalizeRootForCompare(a);
    const right = normalizeRootForCompare(b);
    return Boolean(left) && left === right;
  }

  function readSavedActiveRoot() {
    try {
      const value = window.localStorage.getItem(ACTIVE_ROOT_KEY);
      return typeof value === 'string' ? value.trim() : '';
    } catch (err) {
      return '';
    }
  }

  function saveActiveRoot(value) {
    try {
      if (typeof value === 'string' && value.trim()) {
        window.localStorage.setItem(ACTIVE_ROOT_KEY, value.trim());
      } else {
        window.localStorage.removeItem(ACTIVE_ROOT_KEY);
      }
    } catch (err) {
      // Selection persistence is best-effort.
    }
  }

  function setBranchIndicator(text, title) {
    const el = byId('branch-indicator');
    if (!el) return;
    el.textContent = text || '';
    el.setAttribute('title', title || 'Текущая ветка проекта');
  }

  let branchRequestSeq = 0;

  async function refreshBranch() {
    const root = state.filters.root;
    const seq = ++branchRequestSeq;
    if (!root) {
      setBranchIndicator('', 'Текущая ветка проекта');
      return;
    }
    setBranchIndicator('Ветка: …', 'Определяем ветку проекта…');
    const res = await callApi('gitBranch', { root });
    if (seq !== branchRequestSeq) return;
    if (!res.ok || !isPlainObject(res.data)) {
      setBranchIndicator('', 'Не удалось определить ветку проекта');
      return;
    }
    if (res.data.detached === true) {
      setBranchIndicator('Ветка: HEAD (detached)', 'Обнаружен detached HEAD: ' + root);
      return;
    }
    const branch = typeof res.data.branch === 'string' ? res.data.branch : '';
    if (!branch) {
      setBranchIndicator('Ветка: —', 'Ветка не определена (возможно, это не git-репозиторий): ' + root);
      return;
    }
    setBranchIndicator('Ветка: ' + branch, 'Текущая ветка проекта: ' + root);
  }

  function renderRootSelect() {
    const select = byId('root-select');
    if (!select) return;
    const roots = configuredRootsList();
    clear(select);
    if (!roots.length) {
      select.appendChild(make('option', {
        text: '— нет проектов —',
        attrs: { value: '', disabled: true, selected: true },
      }));
    } else {
      for (const root of roots) {
        select.appendChild(make('option', { text: root, attrs: { value: root } }));
      }
    }
    select.appendChild(make('option', {
      text: '＋ Добавить проект…',
      attrs: { value: ROOT_ACTION_ADD },
    }));
    select.appendChild(make('option', {
      text: 'Настроить проекты…',
      attrs: { value: ROOT_ACTION_MANAGE },
    }));
    select.disabled = false;
    if (!roots.length) {
      state.filters.root = '';
      select.value = '';
      refreshBranch().catch((err) => console.error(err));
      return;
    }
    let current = roots.find((root) => sameRootPath(root, state.filters.root));
    if (!current) {
      const saved = readSavedActiveRoot();
      current = (saved && roots.find((root) => sameRootPath(root, saved))) || roots[0];
    }
    state.filters.root = current;
    select.value = current;
    saveActiveRoot(current);
    refreshBranch().catch((err) => console.error(err));
  }

  async function switchActiveRoot(rootValue) {
    const roots = configuredRootsList();
    const matched = roots.find((root) => sameRootPath(root, rootValue));
    if (!matched) {
      renderRootSelect();
      return;
    }
    state.filters.root = matched;
    saveActiveRoot(matched);
    if (state.detailEntry && !state.detailEntry.closed) {
      try {
        state.detailEntry.close('root-switch');
      } catch (err) {
        console.error(err);
      }
    }
    renderRootSelect();
    await refreshTickets();
    await refreshActiveRuns();
  }

  async function addProjectFromPicker() {
    const select = byId('root-select');
    renderRootSelect();
    if (select) select.disabled = true;
    try {
      const picked = await pickDirectory('Выберите папку проекта');
      if (!picked) return;
      const roots = configuredRootsList();
      const existing = roots.find((root) => sameRootPath(root, picked));
      if (existing) {
        await switchActiveRoot(existing);
        return;
      }
      const check = await checkPath(picked, '');
      if (!check.ok) {
        showToast('Не удалось добавить проект: папка недоступна.', 'error');
        return;
      }
      const payload = normalizeConfig(cloneJson(state.config));
      payload.roots = roots.concat([picked]);
      const res = await callApi('configSet', payload);
      if (!res.ok) {
        showToast('Не удалось добавить проект: ' + errorMessage(res.error), 'error');
        return;
      }
      state.config = normalizeConfig(res.data);
      const added = configuredRootsList().find((root) => sameRootPath(root, picked)) || picked;
      updateBanner();
      await switchActiveRoot(added);
      showToast('Проект добавлен: ' + added, 'ok');
    } finally {
      renderRootSelect();
    }
  }

  function updateBanner() {
    const banner = byId('banner');
    const text = byId('banner-text');
    if (!banner || !text) return;
    const roots = Array.isArray(state.config.roots)
      ? state.config.roots.filter((r) => typeof r === 'string' && r.trim())
      : [];
    const needs = Boolean(state.paths && state.paths.needsSetup) || roots.length === 0;
    if (!needs) {
      banner.classList.add('hidden');
      text.textContent = '';
      return;
    }
    banner.classList.remove('hidden');
    text.textContent = 'Приложение ещё не настроено. Укажите папку проекта (внутри неё должна быть папка task/), папку промтов и папку шаблонов — без этого задачи и агенты работать не будут.';
  }

  function renderBoard() {
    const search = typeof state.filters.search === 'string' ? state.filters.search.trim().toLowerCase() : '';
    const groups = {};
    for (const stage of STAGE_ORDER) groups[stage] = [];
    for (const ticket of Array.isArray(state.tickets) ? state.tickets : []) {
      if (!isPlainObject(ticket) || typeof ticket.id !== 'string' || !ticket.id) continue;
      const hay = (ticket.id + ' ' + (typeof ticket.briefFirstLine === 'string' ? ticket.briefFirstLine : '')).toLowerCase();
      if (search && !hay.includes(search)) continue;
      const stage = STAGE_ORDER.includes(ticket.currentStage) ? ticket.currentStage : 'brief';
      groups[stage].push(ticket);
    }
    for (const stage of STAGE_ORDER) {
      const countEl = document.querySelector('[data-count="' + stage + '"]');
      if (countEl) countEl.textContent = String(groups[stage].length);
      const cardsEl = document.querySelector('[data-cards="' + stage + '"]');
      if (!cardsEl) continue;
      clear(cardsEl);
      if (!groups[stage].length) {
        cardsEl.appendChild(make('div', { className: 'empty', text: 'Нет задач' }));
        continue;
      }
      for (const ticket of groups[stage]) {
        cardsEl.appendChild(buildCard(ticket, stage));
      }
    }
  }

  let cardContextMenu = null;

  function closeCardContextMenu() {
    if (!cardContextMenu) return;
    const menu = cardContextMenu.el;
    for (const off of cardContextMenu.cleanup) {
      try {
        off();
      } catch (err) {
        console.error(err);
      }
    }
    cardContextMenu = null;
    try {
      menu.remove();
    } catch (err) {
      console.error(err);
    }
  }

  function openCardContextMenu(x, y, ticket) {
    closeCardContextMenu();
    if (!ticket || typeof ticket.id !== 'string' || !ticket.id) return;
    const menu = make('div', {
      className: 'context-menu',
      attrs: { role: 'menu' },
      on: {
        contextmenu: (evt) => {
          evt.preventDefault();
          evt.stopPropagation();
        },
      },
    });
    const item = (label, className, handler) => make('button', {
      className: 'context-menu-item' + (className ? ' ' + className : ''),
      attrs: { type: 'button', role: 'menuitem' },
      text: label,
      on: {
        click: (evt) => {
          evt.preventDefault();
          evt.stopPropagation();
          closeCardContextMenu();
          handler();
        },
      },
    });
    menu.appendChild(item('Открыть', '', () => {
      openTicketDetail(ticket.id).catch((err) => console.error(err));
    }));
    menu.appendChild(item('Редактировать бриф', '', () => {
      openTicketDetail(ticket.id, { initialArtifact: 'brief.md', edit: true }).catch((err) => console.error(err));
    }));
    menu.appendChild(make('div', { className: 'context-menu-sep', attrs: { role: 'separator' } }));
    menu.appendChild(item('Удалить задачу', 'context-menu-item-danger', () => {
      deleteTicket(ticket.id).catch((err) => console.error(err));
    }));
    menu.style.left = '0px';
    menu.style.top = '0px';
    document.body.appendChild(menu);
    const width = menu.offsetWidth || 0;
    const height = menu.offsetHeight || 0;
    const maxX = Math.max(0, window.innerWidth - width - 8);
    const maxY = Math.max(0, window.innerHeight - height - 8);
    const left = Math.min(Math.max(0, x), maxX);
    const top = Math.min(Math.max(0, y), maxY);
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
    const onMouseDown = (evt) => {
      if (menu.contains(evt.target)) return;
      closeCardContextMenu();
    };
    const onKeyDown = (evt) => {
      if (evt.key === 'Escape') {
        evt.preventDefault();
        evt.stopPropagation();
        closeCardContextMenu();
      }
    };
    const onDismiss = () => closeCardContextMenu();
    document.addEventListener('mousedown', onMouseDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onDismiss);
    window.addEventListener('scroll', onDismiss, true);
    cardContextMenu = {
      el: menu,
      cleanup: [
        () => document.removeEventListener('mousedown', onMouseDown, true),
        () => document.removeEventListener('keydown', onKeyDown, true),
        () => window.removeEventListener('resize', onDismiss),
        () => window.removeEventListener('scroll', onDismiss, true),
      ],
    };
  }

  async function deleteTicket(ticketId) {
    const id = typeof ticketId === 'string' ? ticketId.trim() : '';
    if (!id) return;
    closeCardContextMenu();
    const confirmed = await new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      openModal({
        title: 'Удаление задачи',
        size: 'sm',
        closeOnBackdrop: false,
        onClose(reason) {
          finish(reason === 'confirm');
        },
        build(ctx) {
          ctx.body.appendChild(make('p', {
            text: 'Удалить задачу ' + id + '? Папка задачи и все её артефакты будут удалены без возможности восстановления.',
          }));
          ctx.footer.appendChild(footerActions([
            make('button', {
              className: 'btn',
              attrs: { type: 'button' },
              text: 'Отмена',
              on: { click: () => ctx.close('cancel') },
            }),
            make('button', {
              className: 'btn btn-danger',
              attrs: { type: 'button' },
              text: 'Удалить',
              on: { click: () => ctx.close('confirm') },
            }),
          ]));
        },
      });
    });
    if (!confirmed) return;
    const res = await callApi('ticketsDelete', id);
    if (!res.ok) {
      showToast('Не удалось удалить задачу: ' + errorMessage(res.error), 'error');
      return;
    }
    showToast('Задача ' + id + ' удалена.', 'ok');
    const removedRuns = [];
    for (const [runId, rec] of Object.entries(state.runsByRun || {})) {
      if (isPlainObject(rec) && rec.ticket === id) removedRuns.push(runId);
    }
    for (const runId of removedRuns) {
      delete state.runsByRun[runId];
      delete state.logsByRun[runId];
    }
    if (Array.isArray(state.activeRuns)) {
      state.activeRuns = state.activeRuns.filter((r) => !(isPlainObject(r) && r.ticket === id));
    }
    if (isPlainObject(state.pipelines)) delete state.pipelines[id];
    if (state.detailId === id && state.detailEntry) {
      try {
        state.detailEntry.close('deleted');
      } catch (err) {
        console.error(err);
      }
    }
    if (state.selectedTicketId === id) {
      state.selectedTicketId = null;
      state.selectedTicket = null;
    }
    refreshTickets()
      .then(() => refreshActiveRuns())
      .catch((err) => console.error(err));
    renderBoard();
  }

  function buildCard(ticket, stage) {
    void stage;
    const badges = [];
    const runs = activeRunsForTicket(ticket.id);
    for (const run of runs) {
      const stageTitle = STAGE_TITLES[run.stage] || run.stage || '';
      const runnerLabel = RUNNER_LABELS[run.runner] || run.runner || '';
      badges.push(make('span', {
        className: 'badge badge-running',
        text: '▶ ' + stageTitle + ' · ' + runnerLabel,
      }));
    }
    if (state.config && state.config.jira && state.config.jira.enabled) {
      badges.push(make('span', { className: 'badge badge-jira', text: 'Jira' }));
    }
    const open = () => {
      openTicketDetail(ticket.id).catch((err) => console.error(err));
    };
    return make('article', {
      className: 'card',
      attrs: {
        tabindex: '0',
        role: 'button',
        'aria-label': 'Открыть задачу ' + ticket.id,
      },
      on: {
        click: open,
        contextmenu: (evt) => {
          evt.preventDefault();
          evt.stopPropagation();
          openCardContextMenu(evt.clientX, evt.clientY, ticket);
        },
        keydown: (evt) => {
          if (evt.key === 'Enter' || evt.key === ' ' || evt.key === 'Spacebar') {
            evt.preventDefault();
            open();
          }
        },
      },
      children: [
        make('div', {
          className: 'card-head',
          children: [make('h3', { className: 'card-title', text: ticket.id })],
        }),
        badges.length ? make('div', { className: 'card-badges', children: badges }) : null,
        make('p', {
          className: 'card-desc',
          text: (typeof ticket.briefFirstLine === 'string' && ticket.briefFirstLine.trim())
            ? ticket.briefFirstLine
            : 'Бриф не заполнен',
        }),
        make('div', {
          className: 'card-meta',
          text: 'Обновлено: ' + formatDate(ticket.lastModified),
        }),
      ],
    });
  }

  function mergeRunResponse(data, ticketId) {
    if (!isPlainObject(data) || typeof data.runId !== 'string' || !data.runId) return null;
    const runId = data.runId;
    const existing = isPlainObject(state.runsByRun[runId]) ? state.runsByRun[runId] : {};
    const terminal = existing.status === 'completed' || existing.status === 'failed' || existing.status === 'stopped';
    const merged = Object.assign({}, existing, {
      runId,
      ticket: data.ticket !== undefined ? data.ticket : (existing.ticket !== undefined ? existing.ticket : ticketId),
      stage: data.stage !== undefined ? data.stage : existing.stage,
      runner: data.runner !== undefined ? data.runner : existing.runner,
      delivery: data.delivery !== undefined ? data.delivery : existing.delivery,
      sessionId: data.sessionId !== undefined ? data.sessionId : existing.sessionId,
      promptPath: data.promptPath !== undefined ? data.promptPath : existing.promptPath,
      promptHash: data.promptHash !== undefined ? data.promptHash : existing.promptHash,
      startedAt: existing.startedAt || new Date().toISOString(),
      status: terminal ? existing.status : 'running',
    });
    if (data.message !== undefined) merged.message = data.message;
    else if (merged.delivery === 'clipboard') merged.message = CLIPBOARD_BANNER;
    state.runsByRun[runId] = merged;
    return merged;
  }

  async function startRunForTicket(ticketId, stage, runner, extra) {
    const args = { id: ticketId, stage };
    if (runner) args.runner = runner;
    if (extra && extra.promptText !== undefined) args.promptText = extra.promptText;
    if (extra && extra.newSession !== undefined) args.newSession = extra.newSession;
    if (extra && extra.auto === true) args.auto = true;
    if (extra && extra.sessionScope !== undefined) args.sessionScope = extra.sessionScope;
    const res = await callApi('runStart', args);
    if (!res.ok) return { ok: false, error: res.error };
    const data = isPlainObject(res.data) ? res.data : {};
    if (data.runner === 'pipeline') {
      if (data.status === 'failed') {
        const errObj = {
          message: data.message || 'Не удалось запустить автопайплайн.',
          code: data.code || 'pipeline_failed',
        };
        state.pipelines[ticketId] = {
          id: ticketId,
          running: false,
          status: 'failed',
          stage: data.stage || stage || null,
          message: errObj.message,
          code: errObj.code,
          runId: null,
          finishedAt: new Date().toISOString(),
        };
        return { ok: false, error: errObj, data };
      }
      if (data.status === 'started') {
        state.pipelines[ticketId] = {
          id: ticketId,
          running: true,
          status: 'running',
          stage: data.stage || stage || null,
          message: data.message || 'Автопайплайн запущен',
          runId: null,
          startedAt: new Date().toISOString(),
        };
      } else {
        state.pipelines[ticketId] = {
          id: ticketId,
          running: false,
          status: data.status || 'done',
          stage: data.stage || stage || null,
          message: data.message || '',
          code: data.code || null,
          runId: null,
          finishedAt: new Date().toISOString(),
        };
      }
      await refreshActiveRuns();
      await refreshTickets();
      scheduleDetailRefresh(120);
      return { ok: true, data };
    }
    mergeRunResponse(data, ticketId);
    await refreshActiveRuns();
    await refreshTickets();
    scheduleDetailRefresh(120);
    return { ok: true, data };
  }

  async function stopRunById(runId) {
    const res = await callApi('runStop', runId);
    if (!res.ok) {
      showToast('Не удалось остановить запуск: ' + errorMessage(res.error), 'error');
      return;
    }
    const existing = isPlainObject(state.runsByRun[runId]) ? state.runsByRun[runId] : null;
    if (existing && existing.status === 'running') {
      state.runsByRun[runId] = Object.assign({}, existing, {
        status: 'stopped',
        ok: false,
        finishedAt: new Date().toISOString(),
        error: 'Остановлено пользователем',
      });
    }
    const pipeline = isPlainObject(state.pipelines[runId]) ? state.pipelines[runId] : null;
    if (pipeline) {
      state.pipelines[runId] = Object.assign({}, pipeline, {
        running: false,
        status: 'stopped',
        message: 'Остановлено пользователем.',
        finishedAt: new Date().toISOString(),
      });
    }
    showToast('Запуск остановлен.', 'ok');
    await refreshActiveRuns();
    await refreshTickets();
    scheduleDetailRefresh();
  }

  // ---------------------------------------------------------------------------
  // New task modal
  // ---------------------------------------------------------------------------

  function openNewTask() {
    let busy = false;
    let modalClosed = false;
    let previewOpen = false;
    let previewRequestSeq = 0;
    let editorRequestSeq = 0;
    openModal({
      title: 'Новая задача',
      size: 'lg',
      onClose: () => {
        modalClosed = true;
        previewRequestSeq += 1;
        editorRequestSeq += 1;
      },
      build({ body, footer, close }) {
        const idInput = make('input', {
          className: 'input',
          attrs: { type: 'text', maxlength: '64', placeholder: 'TICKET-1', autocomplete: 'off' },
        });
        const roots = Array.isArray(state.config.roots)
          ? state.config.roots.filter((r) => typeof r === 'string' && r.trim()).map((r) => r.trim())
          : [];
        const rootSelect = make('select', { className: 'select' });
        if (!roots.length) {
          rootSelect.appendChild(make('option', { text: '— нет проектов —', attrs: { value: '' } }));
          rootSelect.disabled = true;
        } else {
          for (const root of roots) {
            rootSelect.appendChild(make('option', { text: root, attrs: { value: root } }));
          }
        }
        const rootHint = make('div', { className: 'hint' });
        const bottomHint = make('div', { className: 'hint' });
        const briefArea = textareaInput('', 14);
        const briefHint = make('div', { className: 'hint' });
        function briefPathFor() {
          const root = roots.length ? rootSelect.value : '';
          if (!root) return '';
          const id = idInput.value.trim() || '<ID>';
          const sep = root.includes('\\') ? '\\' : '/';
          return root.replace(/[\\/]+$/, '') + sep + 'task' + sep + id + sep + 'brief.md';
        }
        function updateBriefHint() {
          const briefPath = briefPathFor();
          briefHint.textContent = briefPath
            ? 'Правки брифа сохранятся в ' + briefPath + ' при создании задачи. Маркер <TICKET> заменится на ID.'
            : 'Бриф можно отредактировать прямо здесь — правки сохранятся в brief.md при создании задачи.';
        }
        function updateRootHint() {
          if (!roots.length) {
            rootHint.textContent = 'Нет настроенных проектов — добавьте папку в настройках.';
            bottomHint.textContent = 'Все артефакты задачи будут заранее созданы из шаблонов (brief.md и папка artifacts).';
            updateBriefHint();
            return;
          }
          const briefPath = briefPathFor();
          rootHint.textContent = 'Бриф задачи будет создан по пути: ' + briefPath;
          bottomHint.textContent = 'Бриф предзаполнен и его можно отредактировать прямо здесь — он сохранится в ' + briefPath + '. '
            + '«Создать и открыть бриф» создаёт задачу и открывает brief.md; «Создать» только создаёт файлы. '
            + 'Маркеры ЗАПОЛНИ остаются в остальных артефактах.';
          updateBriefHint();
        }
        rootSelect.addEventListener('change', updateRootHint);
        idInput.addEventListener('input', updateRootHint);
        updateRootHint();

        const errorEl = make('div', { className: 'inline-error hidden' });
        function setError(msg) {
          if (!msg) {
            errorEl.textContent = '';
            errorEl.classList.add('hidden');
          } else {
            errorEl.textContent = msg;
            errorEl.classList.remove('hidden');
          }
        }

        function currentTemplates() {
          const templates = state.paths && state.paths.templates && Array.isArray(state.paths.templates.templates)
            ? state.paths.templates.templates
            : [];
          const seen = new Set();
          const out = [];
          for (const tpl of templates) {
            if (typeof tpl !== 'string') continue;
            const name = tpl.trim();
            if (!name || name === 'brief.md' || seen.has(name)) continue;
            seen.add(name);
            out.push(name);
          }
          return out;
        }

        const templateSelect = make('select', { className: 'select' });
        function renderTemplateOptions(selected) {
          clear(templateSelect);
          templateSelect.appendChild(make('option', { text: 'brief.md (по умолчанию)', attrs: { value: '' } }));
          const list = currentTemplates();
          for (const tpl of list) {
            templateSelect.appendChild(make('option', { text: tpl, attrs: { value: tpl } }));
          }
          const wanted = typeof selected === 'string' ? selected : '';
          templateSelect.value = wanted && list.includes(wanted) ? wanted : '';
        }
        function selectedTemplateName() {
          return templateSelect.value || 'brief.md';
        }
        renderTemplateOptions('');

        const templatesDirEl = make('div', { className: 'hint template-path' });
        function updateTemplatesDirHint() {
          const dir = state.paths && typeof state.paths.templatesDir === 'string'
            ? state.paths.templatesDir
            : '';
          if (!dir) {
            templatesDirEl.textContent = 'Папка шаблонов не настроена.';
            return;
          }
          const name = selectedTemplateName();
          const sep = dir.includes('\\') ? '\\' : '/';
          const fullPath = dir.replace(/[\\/]+$/, '') + sep + name;
          templatesDirEl.textContent = (name === 'brief.md'
            ? 'Встроенный шаблон (копируется в папку шаблонов): '
            : 'Файл шаблона: ') + fullPath;
        }
        updateTemplatesDirHint();

        const previewToggleBtn = make('button', {
          className: 'btn btn-sm',
          attrs: { type: 'button' },
          text: 'Посмотреть шаблон',
        });
        const revealBtn = make('button', {
          className: 'btn btn-sm',
          attrs: { type: 'button' },
          text: 'Перейти к расположению',
        });
        const importBtn = make('button', {
          className: 'btn btn-sm',
          attrs: { type: 'button' },
          text: '＋ Добавить свой шаблон…',
        });
        const templateActions = make('div', {
          className: 'template-actions',
          children: [previewToggleBtn, revealBtn, importBtn],
        });
        const templateControl = make('div', {
          className: 'template-control',
          children: [templateSelect, templateActions],
        });

        const previewMeta = make('div', { className: 'artifact-meta' });
        const previewEl = make('pre', { className: 'artifact-view template-preview' });
        const previewWrap = make('div', {
          className: 'template-preview-wrap hidden',
          children: [previewMeta, previewEl],
        });

        async function loadPreview() {
          const seq = ++previewRequestSeq;
          const name = selectedTemplateName();
          previewMeta.textContent = name + ' — загрузка…';
          previewEl.textContent = '';
          const res = await callApi('templateRead', name);
          if (seq !== previewRequestSeq || modalClosed) return;
          if (!res.ok) {
            previewMeta.textContent = name;
            previewEl.textContent = 'Не удалось загрузить шаблон: ' + errorMessage(res.error);
            return;
          }
          const data = isPlainObject(res.data) ? res.data : {};
          const pathText = typeof data.path === 'string' && data.path ? data.path : '';
          previewMeta.textContent = pathText ? name + ' — ' + pathText : name;
          previewEl.textContent = typeof data.content === 'string' ? data.content : '';
        }

        async function loadTemplateIntoEditor() {
          const seq = ++editorRequestSeq;
          const name = selectedTemplateName();
          const res = await callApi('templateRead', name);
          if (seq !== editorRequestSeq || modalClosed) return;
          if (!res.ok) {
            briefArea.value = '';
            briefHint.textContent = 'Не удалось загрузить шаблон: ' + errorMessage(res.error) + '. Будет использован шаблон по умолчанию.';
            return;
          }
          const data = isPlainObject(res.data) ? res.data : {};
          briefArea.value = typeof data.content === 'string' ? data.content : '';
          updateBriefHint();
        }

        function setPreviewOpen(open) {
          previewOpen = open === true;
          if (previewOpen) {
            previewWrap.classList.remove('hidden');
            previewToggleBtn.textContent = 'Скрыть шаблон';
            loadPreview().catch((err) => console.error(err));
          } else {
            previewWrap.classList.add('hidden');
            previewToggleBtn.textContent = 'Посмотреть шаблон';
            previewRequestSeq += 1;
          }
        }

        async function importTemplates() {
          if (busy) return;
          importBtn.disabled = true;
          setError('');
          try {
            const pickedRes = await callApi('selectFiles', { title: 'Выберите markdown-файлы шаблонов' });
            if (!pickedRes.ok) {
              const msg = 'Не удалось выбрать файлы: ' + errorMessage(pickedRes.error);
              setError(msg);
              showToast(msg, 'error');
              return;
            }
            const files = Array.isArray(pickedRes.data)
              ? pickedRes.data.filter((p) => typeof p === 'string' && p)
              : [];
            if (!files.length) return;
            const imported = [];
            const errors = [];
            for (const file of files) {
              const res = await callApi('templateImport', file);
              if (res.ok && isPlainObject(res.data) && typeof res.data.name === 'string') {
                imported.push(res.data.name);
              } else {
                errors.push(errorMessage(res.error));
              }
            }
            if (imported.length) {
              const pathsRes = await callApi('appPaths');
              if (pathsRes.ok && isPlainObject(pathsRes.data)) state.paths = pathsRes.data;
              renderTemplateOptions(imported[imported.length - 1]);
              updateTemplatesDirHint();
              if (previewOpen) loadPreview().catch((err) => console.error(err));
              loadTemplateIntoEditor().catch((err) => console.error(err));
              showToast('Шаблон добавлен: ' + imported.join(', '), 'ok');
            }
            if (errors.length) {
              const msg = 'Не удалось добавить шаблон: ' + errors.join('; ');
              setError(msg);
              showToast(msg, 'error');
            }
          } finally {
            importBtn.disabled = false;
          }
        }

        previewToggleBtn.addEventListener('click', () => {
          setPreviewOpen(!previewOpen);
        });
        templateSelect.addEventListener('change', () => {
          updateTemplatesDirHint();
          if (previewOpen) loadPreview().catch((err) => console.error(err));
          loadTemplateIntoEditor().catch((err) => console.error(err));
        });
        revealBtn.addEventListener('click', () => {
          const name = selectedTemplateName();
          callApi('templateReveal', name).then((res) => {
            if (!res.ok) {
              showToast('Не удалось показать расположение: ' + errorMessage(res.error), 'error');
            }
          }).catch((err) => console.error(err));
        });
        importBtn.addEventListener('click', () => {
          importTemplates().catch((err) => console.error(err));
        });

        const submitBtn = make('button', {
          className: 'btn',
          attrs: { type: 'button' },
          text: 'Создать',
        });
        const createOpenBtn = make('button', {
          className: 'btn btn-primary',
          attrs: { type: 'button' },
          text: 'Создать и открыть бриф',
        });

        function setSubmitting(value) {
          busy = value;
          submitBtn.disabled = value;
          createOpenBtn.disabled = value;
        }

        async function submit(openBrief) {
          if (busy) return;
          const id = idInput.value.trim();
          if (!id) {
            setError('Введите идентификатор задачи.');
            return;
          }
          const root = rootSelect.disabled ? '' : rootSelect.value;
          if (!root) {
            setError('Сначала настройте папку проекта в настройках.');
            return;
          }
          const template = templateSelect.value;
          setSubmitting(true);
          setError('');
          try {
            const args = { id };
            if (root) args.root = root;
            if (template) args.template = template;
            const briefText = briefArea.value;
            if (briefText.trim()) args.briefContent = briefText;
            const res = await callApi('ticketsCreate', args);
            if (!res.ok) {
              const msg = 'Не удалось создать задачу: ' + errorMessage(res.error);
              setError(msg);
              showToast(msg, 'error');
              return;
            }
            close('created');
            showToast('Задача ' + id + ' создана.', 'ok');
            await refreshTickets();
            await refreshActiveRuns();
            if (openBrief === true) {
              await openTicketDetail(id);
            }
          } finally {
            setSubmitting(false);
          }
        }

        idInput.addEventListener('keydown', (evt) => {
          if (evt.key === 'Enter') {
            evt.preventDefault();
            submit(false).catch((err) => console.error(err));
          }
        });
        submitBtn.addEventListener('click', () => {
          submit(false).catch((err) => console.error(err));
        });
        createOpenBtn.addEventListener('click', () => {
          submit(true).catch((err) => console.error(err));
        });

        body.appendChild(field('Идентификатор задачи', idInput));
        body.appendChild(field('Папка проекта', rootSelect));
        body.appendChild(rootHint);
        body.appendChild(field('Шаблон брифа', templateControl));
        body.appendChild(templatesDirEl);
        body.appendChild(previewWrap);
        body.appendChild(field('Бриф задачи (можно отредактировать)', briefArea));
        body.appendChild(briefHint);
        body.appendChild(bottomHint);
        body.appendChild(errorEl);

        footer.appendChild(make('div', { className: 'spacer' }));
        footer.appendChild(footerActions([
          make('button', {
            className: 'btn',
            attrs: { type: 'button' },
            text: 'Отмена',
            on: { click: () => close('cancel') },
          }),
          submitBtn,
          createOpenBtn,
        ]));

        loadTemplateIntoEditor().catch((err) => console.error(err));
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Prompt modal
  // ---------------------------------------------------------------------------

  async function openPromptModal(opts) {
    const options = opts || {};
    const id = options.id;
    const stage = options.stage;
    const args = { id, stage };
    if (options.runner) args.runner = options.runner;
    const builtRes = await callApi('promptBuild', args);
    if (!builtRes.ok) {
      showToast('Не удалось собрать промт: ' + errorMessage(builtRes.error), 'error');
      return null;
    }
    const built = isPlainObject(builtRes.data) ? builtRes.data : {};
    let currentRunner = built.runner === 'opencode' ? 'opencode' : 'zed';
    let sending = false;
    return openModal({
      title: 'Промт: ' + id + ' · ' + (STAGE_TITLES[stage] || stage),
      size: 'wide',
      build({ body, footer, close }) {
        const info = make('div', {
          className: 'prompt-info',
          children: [
            make('div', { className: 'mono', text: 'Файл: ' + (built.promptPath || '—') }),
            make('div', { className: 'mono', text: 'Хэш: ' + (built.promptHash || '—') }),
            make('div', {
              text: 'Роль: ' + (built.role || '—') + ' · Этап: ' + (STAGE_TITLES[stage] || stage || '—'),
            }),
          ],
        });

        const runnerSelect = make('select', { className: 'select' });
        runnerSelect.appendChild(make('option', { text: 'Zed', attrs: { value: 'zed' } }));
        runnerSelect.appendChild(make('option', { text: 'OpenCode', attrs: { value: 'opencode' } }));
        runnerSelect.value = currentRunner;

        const area = make('textarea', {
          className: 'textarea prompt-textarea',
          attrs: { spellcheck: 'false', rows: '18' },
        });
        area.value = typeof built.promptText === 'string' ? built.promptText : '';

        const sessionCheck = make('input', { attrs: { type: 'checkbox' } });
        sessionCheck.checked = false;
        sessionCheck.disabled = true;
        const sessionLabel = make('label', {
          className: 'checkbox-label',
          children: [sessionCheck, make('span', { text: 'Продолжить существующую сессию (OpenCode)' })],
        });

        const scopeCheck = make('input', { attrs: { type: 'checkbox' } });
        scopeCheck.checked = true;
        const scopeLabel = make('label', {
          className: 'checkbox-label',
          children: [scopeCheck, make('span', { text: 'Одна сессия на задачу (общая для всех этапов)' })],
        });

        const hintEl = make('div', { className: 'hint' });
        function updateHint() {
          if (scopeCheck.checked) {
            hintEl.textContent = currentRunner === 'opencode'
              ? 'OpenCode: промт передаётся в CLI через файл; задача идёт в одной сессии.'
              : 'Zed: промт вставляется в чат через GUI-автоматизацию; задача идёт в одной вкладке.';
          } else {
            hintEl.textContent = currentRunner === 'opencode'
              ? 'OpenCode: промт передаётся в CLI через файл; для ревью создаётся новая сессия.'
              : 'Zed: промт вставляется в чат через GUI-автоматизацию; для ревью откроется новая сессия.';
          }
        }
        function syncSessionControls() {
          sessionCheck.disabled = currentRunner !== 'opencode' || scopeCheck.checked;
          if (sessionCheck.disabled) sessionCheck.checked = false;
        }
        syncSessionControls();
        updateHint();

        scopeCheck.addEventListener('change', () => {
          syncSessionControls();
          updateHint();
        });

        runnerSelect.addEventListener('change', () => {
          currentRunner = runnerSelect.value === 'opencode' ? 'opencode' : 'zed';
          syncSessionControls();
          updateHint();
        });

        const errorEl = make('div', { className: 'inline-error hidden' });
        function setError(msg) {
          if (!msg) {
            errorEl.textContent = '';
            errorEl.classList.add('hidden');
          } else {
            errorEl.textContent = msg;
            errorEl.classList.remove('hidden');
          }
        }

        const copyBtn = make('button', {
          className: 'btn',
          attrs: { type: 'button' },
          text: 'Копировать',
        });
        copyBtn.addEventListener('click', async () => {
          setError('');
          const res = await callApi('clipboardWrite', area.value);
          if (!res.ok) {
            const msg = 'Не удалось скопировать промт: ' + errorMessage(res.error);
            setError(msg);
            showToast(msg, 'error');
            return;
          }
          if (isPlainObject(res.data) && res.data.ok === false) {
            const detail = typeof res.data.error === 'string' && res.data.error
              ? res.data.error
              : 'ошибка буфера обмена.';
            const msg = 'Не удалось скопировать промт: ' + detail;
            setError(msg);
            showToast(msg, 'error');
            return;
          }
          showToast('Промт скопирован в буфер обмена.', 'ok');
        });

        const zedBtn = make('button', {
          className: 'btn',
          attrs: { type: 'button' },
          text: 'Открыть в Zed',
        });
        zedBtn.addEventListener('click', async () => {
          const res = await callApi('openInZed', { id });
          if (!res.ok) {
            showToast('Не удалось открыть в Zed: ' + errorMessage(res.error), 'error');
          } else {
            showToast('Папка задачи открыта в Zed.', 'ok');
          }
        });

        const sendBtn = make('button', {
          className: 'btn btn-primary',
          attrs: { type: 'button' },
          text: 'Отправить',
        });
        sendBtn.addEventListener('click', async () => {
          if (sending) return;
          sending = true;
          sendBtn.disabled = true;
          setError('');
          try {
            const runArgs = {
              id,
              stage,
              runner: currentRunner,
              promptText: area.value,
            };
            if (scopeCheck.checked) {
              runArgs.sessionScope = 'ticket';
            } else if (currentRunner === 'opencode') {
              runArgs.newSession = !sessionCheck.checked;
            }
            const res = await callApi('runStart', runArgs);
            if (!res.ok) {
              const msg = 'Не удалось запустить: ' + errorMessage(res.error);
              setError(msg);
              showToast(msg, 'error');
              return;
            }
            mergeRunResponse(res.data, id);
            close('sent');
            const data = isPlainObject(res.data) ? res.data : {};
            const msg = data.delivery === 'clipboard'
              ? CLIPBOARD_BANNER
              : (data.message || 'Запуск начат.');
            showToast(msg, 'ok');
            await refreshActiveRuns();
            await refreshTickets();
            scheduleDetailRefresh(120);
          } finally {
            sending = false;
            sendBtn.disabled = false;
          }
        });

        body.appendChild(info);
        body.appendChild(field('Агент', runnerSelect));
        body.appendChild(area);
        body.appendChild(scopeLabel);
        body.appendChild(sessionLabel);
        body.appendChild(hintEl);
        body.appendChild(errorEl);

        footer.appendChild(copyBtn);
        footer.appendChild(zedBtn);
        footer.appendChild(make('div', { className: 'spacer' }));
        footer.appendChild(footerActions([
          make('button', {
            className: 'btn',
            attrs: { type: 'button' },
            text: 'Закрыть',
            on: { click: () => close('close') },
          }),
          sendBtn,
        ]));
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Event handling
  // ---------------------------------------------------------------------------

  function handleEvent(evt) {
    if (!isPlainObject(evt)) return;
    livePulse();
    const type = evt.type;

    if (type === 'agent-status') {
      if (typeof state.onAgentStatus === 'function') {
        try {
          state.onAgentStatus(evt);
        } catch (err) {
          console.error(err);
        }
      }
      return;
    }

    if (type === 'ticket-changed' || type === 'artifact-changed' || type === 'history-changed') {
      const id = evt.id;
      if (type === 'ticket-changed' && evt.deleted === true) {
        if (state.detailId === id && state.detailEntry) {
          try {
            state.detailEntry.close('deleted');
          } catch (err) {
            console.error(err);
          }
        }
        schedule('ticketsRefresh', () => {
          refreshTickets().then(() => refreshActiveRuns()).catch((err) => console.error(err));
        }, 150);
        return;
      }
      if (type === 'artifact-changed' && state.detailId === id && typeof state.detailReloadArtifact === 'function') {
        try {
          state.detailReloadArtifact();
        } catch (err) {
          console.error(err);
        }
      }
      if (state.detailId === id) {
        scheduleDetailRefresh(180);
      }
      schedule('ticketsRefresh', () => {
        refreshTickets().then(() => refreshActiveRuns()).catch((err) => console.error(err));
      }, 150);
      return;
    }

    if (type === 'pipeline-status') {
      const pid = typeof evt.id === 'string' ? evt.id : '';
      if (!pid) return;
      const status = typeof evt.status === 'string' ? evt.status : 'running';
      const running = status === 'running';
      const prev = isPlainObject(state.pipelines[pid]) ? state.pipelines[pid] : {};
      state.pipelines[pid] = {
        id: pid,
        running,
        status,
        stage: evt.stage !== undefined ? evt.stage : (prev.stage || null),
        steps: typeof evt.steps === 'number' ? evt.steps : 0,
        attempt: typeof evt.attempt === 'number' ? evt.attempt : 0,
        message: typeof evt.message === 'string' ? evt.message : '',
        runId: typeof evt.runId === 'string' && evt.runId ? evt.runId : null,
        code: typeof evt.code === 'string' ? evt.code : null,
        startedAt: evt.startedAt || prev.startedAt || new Date().toISOString(),
        finishedAt: evt.finishedAt || null,
      };
      if (status === 'done') showToast(evt.message || 'Пайплайн завершён.', 'ok');
      else if (status === 'stopped') showToast(evt.message || 'Пайплайн остановлен.', 'ok');
      else if (status === 'failed') showToast(evt.message || 'Пайплайн завершился с ошибкой.', 'error');
      schedule('ticketsRefresh', () => {
        refreshTickets().then(() => refreshActiveRuns()).catch((err) => console.error(err));
      }, 150);
      if (state.detailId === pid) {
        scheduleDetailRefresh(120);
      }
      return;
    }

    if (type === 'run-started') {
      const runId = typeof evt.runId === 'string' ? evt.runId : '';
      if (runId) {
        const existing = isPlainObject(state.runsByRun[runId]) ? state.runsByRun[runId] : {};
        const rec = Object.assign({}, existing, {
          runId,
          ticket: evt.id !== undefined ? evt.id : existing.ticket,
          stage: evt.stage !== undefined ? evt.stage : existing.stage,
          runner: evt.runner !== undefined ? evt.runner : existing.runner,
          delivery: evt.delivery !== undefined ? evt.delivery : existing.delivery,
          promptHash: evt.promptHash !== undefined ? evt.promptHash : existing.promptHash,
          sessionId: evt.sessionId !== undefined ? evt.sessionId : existing.sessionId,
          status: 'running',
          startedAt: existing.startedAt || new Date().toISOString(),
        });
        state.runsByRun[runId] = rec;
        const active = Array.isArray(state.activeRuns) ? state.activeRuns : [];
        if (!active.some((r) => isPlainObject(r) && r.runId === runId)) {
          state.activeRuns = active.concat([rec]);
        }
      }
      schedule('ticketsRefresh', () => {
        refreshTickets().then(() => refreshActiveRuns()).catch((err) => console.error(err));
      }, 120);
      if (state.detailId === evt.id) {
        scheduleDetailRefresh(150);
      }
      return;
    }

    if (type === 'run-output') {
      const runId = typeof evt.runId === 'string' ? evt.runId : '';
      if (!runId) return;
      const prefix = evt.stream === 'stderr' ? '[stderr] ' : '';
      const chunk = typeof evt.chunk === 'string' ? evt.chunk : '';
      let log = (state.logsByRun[runId] || '') + prefix + chunk;
      if (log.length > 200000) log = log.slice(log.length - 200000);
      state.logsByRun[runId] = log;
      const nodes = document.querySelectorAll('[data-log-run]');
      for (const node of nodes) {
        if (node.getAttribute('data-log-run') === runId) {
          node.textContent = log || 'Лог появится по мере выполнения.';
          node.scrollTop = node.scrollHeight;
        }
      }
      return;
    }

    if (type === 'run-finished') {
      const runId = typeof evt.runId === 'string' ? evt.runId : '';
      if (runId) {
        const existing = isPlainObject(state.runsByRun[runId]) ? state.runsByRun[runId] : {};
        const ok = evt.ok === true;
        const delivery = evt.delivery !== undefined ? evt.delivery : existing.delivery;
        const rec = Object.assign({}, existing, {
          runId,
          ticket: evt.id !== undefined ? evt.id : existing.ticket,
          stage: evt.stage !== undefined ? evt.stage : existing.stage,
          runner: evt.runner !== undefined ? evt.runner : existing.runner,
          delivery,
          promptHash: evt.promptHash !== undefined ? evt.promptHash : existing.promptHash,
          sessionId: evt.sessionId !== undefined ? evt.sessionId : existing.sessionId,
          status: ok ? 'completed' : 'failed',
          ok,
          finishedAt: new Date().toISOString(),
          error: evt.error ? String(evt.error) : (existing.error || null),
        });
        if (evt.exitCode !== undefined) rec.exitCode = evt.exitCode;
        if (delivery === 'clipboard' && ok) rec.message = CLIPBOARD_BANNER;
        state.runsByRun[runId] = rec;
        if (Array.isArray(state.activeRuns)) {
          state.activeRuns = state.activeRuns.filter((r) => !(isPlainObject(r) && r.runId === runId));
        }
        if (ok && delivery === 'clipboard') {
          showToast(CLIPBOARD_BANNER, 'ok');
        } else if (!ok) {
          showToast(
            typeof evt.error === 'string' && evt.error ? evt.error : 'Запуск завершился с ошибкой.',
            'error'
          );
        } else {
          showToast('Запуск завершён.', 'ok');
        }
      }
      schedule('ticketsRefresh', () => {
        refreshTickets().then(() => refreshActiveRuns()).catch((err) => console.error(err));
      }, 120);
      if (state.detailId === evt.id) {
        scheduleDetailRefresh(150);
      }
      return;
    }
  }

  // ---------------------------------------------------------------------------
  // Ticket detail modal
  // ---------------------------------------------------------------------------

  async function openTicketDetail(id, options) {
    const ticketId = typeof id === 'string' ? id.trim() : '';
    if (!ticketId) return;
    if (state.detailEntry && !state.detailEntry.closed) {
      try {
        state.detailEntry.close('replaced');
      } catch (err) {
        console.error(err);
      }
    }
    const [ticketRes, historyRes, activeRes] = await Promise.all([
      callApi('ticketsGet', ticketId),
      callApi('history', ticketId),
      callApi('runsActive'),
    ]);
    if (!ticketRes.ok) {
      showToast('Не удалось открыть задачу: ' + errorMessage(ticketRes.error), 'error');
      return;
    }
    const ticketData = ticketRes.data;
    if (!isPlainObject(ticketData) || typeof ticketData.id !== 'string' || !ticketData.id) {
      showToast('Не удалось открыть задачу: некорректный ответ приложения.', 'error');
      return;
    }
    if (activeRes.ok && Array.isArray(activeRes.data)) {
      applyActiveRuns(activeRes.data);
    }
    const historyData = historyRes.ok && Array.isArray(historyRes.data) ? historyRes.data : [];
    createDetailModal(ticketId, ticketData, historyData, options);
  }

  function createDetailModal(id, initialTicket, initialHistory, options) {
    const opts = isPlainObject(options) ? options : {};
    let ticket = initialTicket;
    let historyData = Array.isArray(initialHistory) ? initialHistory.slice() : [];
    let selectedStage = STAGE_ORDER.includes(ticket.currentStage) ? ticket.currentStage : 'brief';
    let selectedArtifact = ARTIFACTS.some((item) => item.name === opts.initialArtifact)
      ? opts.initialArtifact
      : 'brief.md';
    let editingArtifact = opts.edit === true;
    let artifactEditDirty = false;
    let artifactSaving = false;
    let artifactEditorEl = null;
    let artifactState = { name: null, content: '', size: 0, mtime: null, loading: false, error: null };
    let runnerOverride = null;
    let overrideForm = { stage: selectedStage, status: 'ready', note: '' };
    let jiraState = {
      key: ticket.id || id,
      transitions: [],
      selectedTransition: '',
      comment: '',
      message: '',
      error: '',
    };
    let destroyed = false;
    let artifactRequestSeq = 0;
    let busyAction = false;
    let entry = null;

    let summaryEl = null;
    let stepperEl = null;
    let actionBarEl = null;
    let tabsEl = null;
    let artifactToolbarEl = null;
    let artifactViewEl = null;
    let runsEl = null;
    let timelineEl = null;
    let overridesListEl = null;
    let overrideFormEl = null;
    let overrideStageSelect = null;
    let overrideStatusSelect = null;
    let overrideNoteInput = null;
    let overrideErrorEl = null;
    let overrideSubmitBtn = null;
    let jiraPanelEl = null;
    let jiraSectionEl = null;

    function stageTitle(stageId) {
      return STAGE_TITLES[stageId] || stageId || '—';
    }

    function runnerLabel(runner) {
      return RUNNER_LABELS[runner] || runner || '—';
    }

    function deliveryLabel(delivery) {
      return DELIVERY_LABELS[delivery] || delivery || '—';
    }

    function makeVerdictBadge(verdict) {
      if (typeof verdict !== 'string') return null;
      const value = verdict.trim();
      if (!value) return null;
      if (POSITIVE_VERDICTS.has(value)) {
        return make('span', { className: 'badge badge-verdict-positive', text: value });
      }
      if (NEGATIVE_VERDICTS.has(value)) {
        return make('span', { className: 'badge badge-verdict-negative', text: value });
      }
      return make('span', {
        className: 'badge badge-verdict-unknown',
        text: value + ' · вердикт не распознан',
      });
    }

    function renderSummary() {
      if (!summaryEl || destroyed) return;
      clear(summaryEl);
      const titleRow = make('div', { className: 'ticket-summary-title' });
      titleRow.appendChild(make('span', { text: ticket.id || id }));
      titleRow.appendChild(document.createTextNode(' '));
      const current = STAGE_ORDER.includes(ticket.currentStage) ? ticket.currentStage : 'brief';
      titleRow.appendChild(make('span', { className: 'badge', text: stageTitle(current) }));
      summaryEl.appendChild(titleRow);
      const row = (label, value, mono) => make('div', {
        className: 'ticket-summary-row',
        children: [
          make('span', { text: label }),
          make('span', { className: mono ? 'mono' : '', text: value }),
        ],
      });
      summaryEl.appendChild(row(
        'Папка:',
        typeof ticket.taskDir === 'string' && ticket.taskDir ? ticket.taskDir : '—',
        true
      ));
      if (typeof ticket.taskDir === 'string' && ticket.taskDir) {
        const ticketId = ticket.id || id;
        const reportRow = make('div', {
          className: 'ticket-summary-row',
          children: [
            make('span', { text: 'Отчёт:' }),
            make('span', { className: 'mono', text: 'task/' + ticketId + '/report.pdf' }),
            make('button', {
              className: 'btn btn-sm',
              attrs: { type: 'button' },
              text: 'Открыть PDF',
              on: {
                click: () => {
                  callApi('openReport', ticketId).then((res) => {
                    if (!res.ok) showToast('Не удалось открыть PDF: ' + errorMessage(res.error), 'error');
                  }).catch((err) => console.error(err));
                },
              },
            }),
          ],
        });
        summaryEl.appendChild(reportRow);
      }
      summaryEl.appendChild(row(
        'Бриф:',
        typeof ticket.briefFirstLine === 'string' && ticket.briefFirstLine.trim()
          ? ticket.briefFirstLine
          : 'Бриф не заполнен',
        false
      ));
      summaryEl.appendChild(row('Изменена:', formatDate(ticket.lastModified), false));
    }

    function renderStepper() {
      if (!stepperEl || destroyed) return;
      clear(stepperEl);
      const stages = Array.isArray(ticket.stages) ? ticket.stages : [];
      const pipeline = isPlainObject(state.pipelines[ticket.id]) ? state.pipelines[ticket.id] : null;
      for (const st of stages) {
        if (!isPlainObject(st) || typeof st.id !== 'string') continue;
        const pipelineHere = Boolean(pipeline && pipeline.running && pipeline.stage === st.id);
        const active = activeRunForTicketStage(ticket.id, st.id)
          || (pipelineHere ? { runner: 'pipeline', runId: pipeline.runId || ticket.id, stage: st.id } : null);
        const eff = active ? 'running' : (typeof st.status === 'string' ? st.status : 'not_started');
        const classes = ['stage-item', 'status-' + eff];
        if (st.id === selectedStage) classes.push('stage-selected');

        const middle = make('div', { className: 'stage-middle' });
        middle.appendChild(make('div', {
          className: 'stage-row',
          children: [
            make('span', { className: 'stage-title', text: stageTitle(st.id) }),
            make('span', { className: 'stage-role', text: st.role || STAGE_ROLES[st.id] || '' }),
            make('span', { className: 'stage-status-label', text: STATUS_LABELS[eff] || eff }),
          ],
        }));
        if (eff === 'blocked' && Array.isArray(st.blockedBy) && st.blockedBy.length) {
          middle.appendChild(make('div', {
            className: 'stage-reason',
            text: 'Заблокирован: ' + st.blockedBy.join(', '),
          }));
        }

        const badges = make('div', { className: 'stage-badges' });
        const verdictBadge = makeVerdictBadge(st.verdict);
        if (verdictBadge) badges.appendChild(verdictBadge);
        if (active) {
          badges.appendChild(make('span', {
            className: 'badge badge-running',
            text: runnerLabel(active.runner),
          }));
        }
        if (!badges.firstChild) badges.appendChild(make('span', { text: '' }));

        stepperEl.appendChild(make('button', {
          className: classes.join(' '),
          attrs: { type: 'button' },
          on: { click: () => selectStage(st.id) },
          children: [
            make('span', { className: 'stage-icon', text: STATUS_ICONS[eff] || '○' }),
            middle,
            badges,
          ],
        }));
      }
    }

    function selectStage(stageId) {
      if (!STAGE_ORDER.includes(stageId)) return;
      selectedStage = stageId;
      runnerOverride = null;
      overrideForm.stage = stageId;
      syncOverrideForm();
      renderStepper();
      renderActionBar();
      renderJira();
    }

    function resolveRunner(stageId) {
      if (runnerOverride !== null) return runnerOverride;
      const map = state.config && state.config.stageRunner ? state.config.stageRunner : {};
      const value = map[stageId];
      return value === 'zed' || value === 'opencode' || value === 'none' ? value : 'none';
    }

    function actionInfo() {
      const manual = MANUAL_STAGES.has(selectedStage);
      const runner = manual ? 'none' : resolveRunner(selectedStage);
      const ticketActive = activeRunForTicket(ticket.id);
      const stageActive = activeRunForTicketStage(ticket.id, selectedStage);
      const pipeline = isPlainObject(state.pipelines[ticket.id]) ? state.pipelines[ticket.id] : null;
      const pipelineActive = Boolean(pipeline && pipeline.running);
      const stages = Array.isArray(ticket.stages) ? ticket.stages : [];
      const stage = stages.find((item) => isPlainObject(item) && item.id === selectedStage) || null;
      let reason = '';
      if (manual) {
        reason = 'Ручной этап';
      } else if (ticketActive) {
        reason = 'Этап уже выполняется';
      } else if (!stage) {
        reason = 'Этап не найден';
      } else if (stage.status === 'blocked') {
        reason = Array.isArray(stage.blockedBy) && stage.blockedBy.length
          ? 'Заблокирован: ' + stage.blockedBy.join(', ')
          : 'Этап заблокирован';
      } else if (stage.status === 'running') {
        reason = 'Этап уже выполняется';
      } else if (stage.status === 'not_started') {
        reason = 'Этап ещё недоступен';
      } else if (runner === 'none') {
        reason = 'Агент не выбран';
      }
      return { manual, runner, ticketActive, stageActive, stage, reason, pipeline, pipelineActive };
    }

    function renderActionBar() {
      if (!actionBarEl || destroyed) return;
      clear(actionBarEl);
      const info = actionInfo();
      actionBarEl.appendChild(make('span', {
        className: 'action-bar-title',
        text: 'Этап: ' + stageTitle(selectedStage),
      }));

      const runnerSelect = make('select', { className: 'select' });
      for (const value of ['none', 'zed', 'opencode']) {
        runnerSelect.appendChild(make('option', { text: RUNNER_LABELS[value], attrs: { value } }));
      }
      runnerSelect.value = info.runner;
      runnerSelect.disabled = info.manual;
      runnerSelect.addEventListener('change', () => {
        runnerOverride = ['none', 'zed', 'opencode'].includes(runnerSelect.value)
          ? runnerSelect.value
          : 'none';
        renderActionBar();
      });
      actionBarEl.appendChild(runnerSelect);

      if (info.reason) {
        actionBarEl.appendChild(make('span', { className: 'action-reason', text: info.reason }));
      }
      if (info.pipeline && info.pipeline.running) {
        actionBarEl.appendChild(make('span', {
          className: 'action-reason',
          text: 'Автопайплайн: ' + (info.pipeline.message || 'выполняется'),
        }));
      }
      actionBarEl.appendChild(make('div', { className: 'spacer' }));

      const active = info.stageActive || info.ticketActive;
      if (active || info.pipelineActive) {
        actionBarEl.appendChild(make('button', {
          className: 'btn btn-danger',
          attrs: { type: 'button' },
          text: 'Стоп',
          on: {
            click: () => {
              const targetId = info.pipelineActive
                ? (info.pipeline.runId || ticket.id)
                : active.runId;
              stopRunById(targetId).catch((err) => console.error(err));
            },
          },
        }));
      }

      const promptBtn = make('button', {
        className: 'btn',
        attrs: { type: 'button' },
        text: 'Промт',
        on: {
          click: () => {
            const runnerArg = info.runner === 'zed' || info.runner === 'opencode'
              ? info.runner
              : undefined;
            openPromptModal({ id: ticket.id, stage: selectedStage, runner: runnerArg })
              .catch((err) => console.error(err));
          },
        },
      });
      promptBtn.disabled = info.manual;
      actionBarEl.appendChild(promptBtn);

      const makeBtn = make('button', {
        className: 'btn btn-primary',
        attrs: { type: 'button' },
        text: 'Сделать',
        on: {
          click: () => {
            handleMakeClick(info).catch((err) => console.error(err));
          },
        },
      });
      makeBtn.disabled = Boolean(info.reason) || busyAction;
      actionBarEl.appendChild(makeBtn);

      const briefFilled = Boolean(
        ticket.artifacts && ticket.artifacts.brief && ticket.artifacts.brief.filled
      );
      const currentStage = STAGE_ORDER.includes(ticket.currentStage) ? ticket.currentStage : 'brief';
      const autoBtn = make('button', {
        className: 'btn',
        attrs: { type: 'button' },
        text: 'Запустить всё',
        on: {
          click: () => {
            runAutoPipeline().catch((err) => console.error(err));
          },
        },
      });
      autoBtn.disabled = !briefFilled
        || currentStage === 'brief'
        || currentStage === 'mr'
        || info.pipelineActive
        || Boolean(info.ticketActive)
        || busyAction;
      actionBarEl.appendChild(autoBtn);
    }

    async function runAutoPipeline() {
      if (busyAction || destroyed) return;
      busyAction = true;
      renderActionBar();
      try {
        const res = await startRunForTicket(
          ticket.id,
          ticket.currentStage || 'plan',
          undefined,
          { auto: true }
        );
        if (!res.ok) {
          showToast('Не удалось запустить пайплайн: ' + errorMessage(res.error), 'error');
        } else {
          const data = isPlainObject(res.data) ? res.data : {};
          showToast(data.message || 'Автопайплайн запущен.', 'ok');
          await refreshDetailData(false);
        }
      } finally {
        busyAction = false;
        if (!destroyed) renderActionBar();
      }
    }

    async function handleMakeClick(info) {
      if (busyAction || destroyed) return;
      if (info.reason) return;
      if (info.runner !== 'zed' && info.runner !== 'opencode') return;
      const cfg = state.config || {};
      if (cfg.confirmRun === false) {
        busyAction = true;
        renderActionBar();
        try {
          const res = await startRunForTicket(ticket.id, selectedStage, info.runner);
          if (!res.ok) {
            showToast('Не удалось запустить: ' + errorMessage(res.error), 'error');
          } else {
            const data = isPlainObject(res.data) ? res.data : {};
            const msg = data.delivery === 'clipboard'
              ? CLIPBOARD_BANNER
              : (data.message || 'Запуск начат.');
            showToast(msg, 'ok');
            await refreshDetailData(false);
          }
        } finally {
          busyAction = false;
          if (!destroyed) renderActionBar();
        }
        return;
      }
      await openPromptModal({ id: ticket.id, stage: selectedStage, runner: info.runner });
    }

    function artifactLabel(name) {
      const found = ARTIFACTS.find((item) => item.name === name);
      return found ? found.label : name;
    }

    function renderTabs() {
      if (!tabsEl || destroyed) return;
      clear(tabsEl);
      for (const art of ARTIFACTS) {
        tabsEl.appendChild(make('button', {
          className: 'tab' + (art.name === selectedArtifact ? ' tab-active' : ''),
          attrs: { type: 'button' },
          text: art.label,
          on: { click: () => selectArtifact(art.name) },
        }));
      }
    }

    function renderArtifactToolbar() {
      if (!artifactToolbarEl || destroyed) return;
      clear(artifactToolbarEl);
      artifactToolbarEl.appendChild(make('span', { className: 'mono', text: selectedArtifact }));
      artifactToolbarEl.appendChild(make('span', {
        className: 'artifact-meta',
        text: artifactLabel(selectedArtifact),
      }));
      if (
        artifactState.name === selectedArtifact
        && !artifactState.loading
        && !artifactState.error
      ) {
        artifactToolbarEl.appendChild(make('span', {
          className: 'artifact-meta',
          text: String(artifactState.size || 0) + ' Б · ' + formatDate(artifactState.mtime),
        }));
      }
      artifactToolbarEl.appendChild(make('div', { className: 'spacer' }));
      if (editingArtifact) {
        artifactToolbarEl.appendChild(make('span', {
          className: 'artifact-meta',
          text: 'Режим редактирования',
        }));
        artifactToolbarEl.appendChild(make('button', {
          className: 'btn btn-sm',
          attrs: { type: 'button' },
          text: 'Отмена',
          on: { click: () => cancelEditingArtifact() },
        }));
        artifactToolbarEl.appendChild(make('button', {
          className: 'btn btn-sm btn-primary',
          attrs: { type: 'button' },
          text: 'Сохранить',
          on: {
            click: () => {
              saveArtifactEdit().catch((err) => console.error(err));
            },
          },
        }));
        return;
      }
      artifactToolbarEl.appendChild(make('button', {
        className: 'btn btn-sm',
        attrs: { type: 'button' },
        text: 'Редактировать',
        on: { click: () => startEditingArtifact() },
      }));
      artifactToolbarEl.appendChild(make('button', {
        className: 'btn btn-sm',
        attrs: { type: 'button' },
        text: 'Открыть в редакторе',
        on: {
          click: () => {
            openInZedFile(ticket.id, selectedArtifact).catch((err) => console.error(err));
          },
        },
      }));
    }

    function startEditingArtifact() {
      if (destroyed) return;
      editingArtifact = true;
      artifactEditDirty = false;
      if (artifactEditorEl) {
        const loaded = artifactState.name === selectedArtifact
          && !artifactState.loading
          && !artifactState.error
          && typeof artifactState.content === 'string';
        artifactEditorEl.value = loaded ? artifactState.content : '';
      }
      renderArtifactToolbar();
      renderArtifactView();
    }

    function cancelEditingArtifact() {
      if (destroyed) return;
      editingArtifact = false;
      artifactEditDirty = false;
      if (artifactEditorEl) artifactEditorEl.value = '';
      renderArtifactToolbar();
      renderArtifactView();
    }

    async function saveArtifactEdit() {
      if (destroyed || artifactSaving || !artifactEditorEl) return;
      const value = artifactEditorEl.value;
      artifactSaving = true;
      artifactEditorEl.disabled = true;
      const res = await callApi('artifactSave', ticket.id, selectedArtifact, value);
      artifactSaving = false;
      if (destroyed) return;
      if (!res.ok) {
        if (artifactEditorEl && editingArtifact) artifactEditorEl.disabled = false;
        showToast('Не удалось сохранить артефакт: ' + errorMessage(res.error), 'error');
        return;
      }
      const data = isPlainObject(res.data) ? res.data : {};
      artifactState = {
        name: typeof data.name === 'string' && data.name ? data.name : selectedArtifact,
        content: typeof data.content === 'string' ? data.content : value,
        size: isFiniteNum(data.size) ? data.size : 0,
        mtime: data.mtime !== undefined ? data.mtime : null,
        loading: false,
        error: null,
      };
      editingArtifact = false;
      artifactEditDirty = false;
      if (artifactEditorEl) {
        artifactEditorEl.value = '';
        artifactEditorEl.disabled = true;
      }
      showToast('Артефакт сохранён.', 'ok');
      renderArtifactToolbar();
      renderArtifactView();
      refreshDetailData(false)
        .then(() => refreshTickets())
        .catch((err) => console.error(err));
    }

    async function openInZedFile(ticketId, file) {
      const args = { id: ticketId };
      const clean = typeof file === 'string' ? file.trim() : '';
      if (clean) args.file = clean;
      const res = await callApi('openInZed', args);
      if (!res.ok) {
        showToast('Не удалось открыть в Zed: ' + errorMessage(res.error), 'error');
        return;
      }
      showToast(clean ? 'Файл открыт в Zed.' : 'Папка задачи открыта в Zed.', 'ok');
    }

    function renderArtifactView() {
      if (!artifactViewEl || destroyed) return;
      if (editingArtifact) {
        artifactViewEl.classList.add('hidden');
        if (artifactEditorEl) {
          artifactEditorEl.disabled = false;
          artifactEditorEl.classList.remove('hidden');
        }
        return;
      }
      artifactViewEl.classList.remove('hidden');
      if (artifactEditorEl) {
        artifactEditorEl.disabled = true;
        artifactEditorEl.classList.add('hidden');
      }
      if (artifactState.loading) {
        artifactViewEl.textContent = 'Загрузка…';
        return;
      }
      if (artifactState.error) {
        const err = isPlainObject(artifactState.error) ? artifactState.error : {};
        const msg = typeof err.message === 'string' ? err.message : '';
        const code = typeof err.code === 'string' ? err.code : '';
        const lower = msg.toLowerCase();
        if (code === 'artifact_not_found' || lower.includes('не найден')) {
          artifactViewEl.textContent = 'Артефакт отсутствует: ' + selectedArtifact;
        } else {
          artifactViewEl.textContent = 'Ошибка чтения артефакта: ' + (msg || 'неизвестная ошибка');
        }
        return;
      }
      if (artifactState.name === selectedArtifact && typeof artifactState.content === 'string') {
        artifactViewEl.textContent = artifactState.content || '(пусто)';
      } else {
        artifactViewEl.textContent = '';
      }
    }

    function selectArtifact(name) {
      if (!ARTIFACTS.some((item) => item.name === name)) return;
      if (editingArtifact && name !== selectedArtifact) {
        editingArtifact = false;
        artifactEditDirty = false;
        if (artifactEditorEl) artifactEditorEl.value = '';
      }
      selectedArtifact = name;
      renderTabs();
      if (artifactState.name === name && artifactState.loading) {
        renderArtifactToolbar();
        renderArtifactView();
        return;
      }
      if (artifactState.name === name && !artifactState.error) {
        renderArtifactToolbar();
        renderArtifactView();
        return;
      }
      loadArtifact().catch((err) => console.error(err));
    }

    async function loadArtifact() {
      if (destroyed) return;
      const seq = ++artifactRequestSeq;
      const name = selectedArtifact;
      artifactState = {
        name,
        content: '',
        size: 0,
        mtime: null,
        loading: true,
        error: null,
      };
      renderArtifactToolbar();
      renderArtifactView();
      const res = await callApi('artifactRead', ticket.id, name);
      if (destroyed || seq !== artifactRequestSeq) return;
      if (!res.ok) {
        artifactState = {
          name,
          content: '',
          size: 0,
          mtime: null,
          loading: false,
          error: res.error || { code: 'error', message: 'Неизвестная ошибка.' },
        };
      } else {
        const data = isPlainObject(res.data) ? res.data : {};
        artifactState = {
          name: typeof data.name === 'string' && data.name ? data.name : name,
          content: typeof data.content === 'string' ? data.content : '',
          size: isFiniteNum(data.size) ? data.size : 0,
          mtime: data.mtime !== undefined ? data.mtime : null,
          loading: false,
          error: null,
        };
      }
      if (!destroyed && artifactState.name === selectedArtifact) {
        if (editingArtifact && artifactEditorEl && !artifactEditDirty) {
          artifactEditorEl.value = artifactState.error ? '' : artifactState.content;
        }
        renderArtifactToolbar();
        renderArtifactView();
      }
    }

    function collectRuns() {
      const map = new Map();
      const tid = ticket.id;
      if (isPlainObject(state.runsByRun)) {
        for (const [runId, rec] of Object.entries(state.runsByRun)) {
          if (!isPlainObject(rec)) continue;
          if (rec.ticket !== tid) continue;
          map.set(runId, Object.assign({ runId }, rec));
        }
      }
      if (Array.isArray(state.activeRuns)) {
        for (const run of state.activeRuns) {
          if (!isPlainObject(run) || typeof run.runId !== 'string' || !run.runId) continue;
          if (run.ticket !== tid) continue;
          const existing = map.get(run.runId) || {};
          map.set(run.runId, Object.assign({}, existing, run, {
            runId: run.runId,
            status: 'running',
          }));
        }
      }
      const list = Array.from(map.values());
      list.sort((a, b) => {
        const aRunning = a.status === 'running' ? 1 : 0;
        const bRunning = b.status === 'running' ? 1 : 0;
        if (aRunning !== bRunning) return bRunning - aRunning;
        const at = Date.parse(a.finishedAt || a.startedAt || '') || 0;
        const bt = Date.parse(b.finishedAt || b.startedAt || '') || 0;
        return bt - at;
      });
      return list.slice(0, 10);
    }

    function runStatusBadge(status) {
      const value = typeof status === 'string' ? status : 'running';
      if (value === 'running') return make('span', { className: 'badge badge-running', text: 'Выполняется' });
      if (value === 'completed') return make('span', { className: 'badge badge-ok', text: 'Завершён' });
      if (value === 'failed') return make('span', { className: 'badge badge-error', text: 'Ошибка' });
      if (value === 'stopped') return make('span', { className: 'badge badge-warn', text: 'Остановлен' });
      return make('span', { className: 'badge', text: value });
    }

    function renderRuns() {
      if (!runsEl || destroyed) return;
      clear(runsEl);
      const list = collectRuns();
      if (!list.length) {
        runsEl.appendChild(make('div', { className: 'empty', text: 'Запусков ещё нет.' }));
        return;
      }
      for (const run of list) {
        const runId = run.runId;
        const head = make('div', { className: 'run-item-head' });
        head.appendChild(make('span', { className: 'mono', text: runId }));
        if (run.stage) {
          head.appendChild(make('span', { className: 'badge', text: stageTitle(run.stage) }));
        }
        if (run.runner) {
          head.appendChild(make('span', { className: 'badge', text: runnerLabel(run.runner) }));
        }
        if (run.delivery) {
          const d = typeof run.delivery === 'string' ? run.delivery : '';
          const known = ['gui-auto', 'clipboard', 'cli', 'server'].includes(d);
          head.appendChild(make('span', {
            className: 'badge' + (known ? ' badge-' + d : ''),
            text: deliveryLabel(d),
          }));
        }
        head.appendChild(runStatusBadge(run.status));

        const meta = make('div', { className: 'run-item-meta' });
        meta.appendChild(make('span', { text: 'Начат: ' + formatDate(run.startedAt) }));
        if (run.finishedAt) {
          meta.appendChild(make('span', { text: 'Завершён: ' + formatDate(run.finishedAt) }));
        }
        if (run.exitCode !== undefined && run.exitCode !== null) {
          meta.appendChild(make('span', { text: 'Код выхода: ' + run.exitCode }));
        }
        if (run.sessionId) {
          const sessionSpan = make('span', { text: 'Сессия: ' });
          sessionSpan.appendChild(make('span', { className: 'mono', text: run.sessionId }));
          meta.appendChild(sessionSpan);
        }

        const item = make('div', { className: 'run-item' });
        item.appendChild(head);
        item.appendChild(meta);
        if (run.delivery === 'clipboard') {
          item.appendChild(make('div', { className: 'clipboard-banner', text: CLIPBOARD_BANNER }));
        }
        if (
          typeof run.message === 'string'
          && run.message
          && !(run.delivery === 'clipboard' && run.message === CLIPBOARD_BANNER)
        ) {
          item.appendChild(make('div', { className: 'ok-text', text: run.message }));
        }
        if (typeof run.error === 'string' && run.error) {
          item.appendChild(make('div', { className: 'error-text', text: run.error }));
        }
        if (typeof run.promptPath === 'string' && run.promptPath) {
          item.appendChild(make('div', { className: 'mono', text: 'Промт: ' + run.promptPath }));
        }
        if (typeof run.logPath === 'string' && run.logPath) {
          item.appendChild(make('div', { className: 'mono', text: 'Лог: ' + run.logPath }));
        }
        if (run.status === 'running') {
          item.appendChild(make('button', {
            className: 'btn btn-sm btn-danger',
            attrs: { type: 'button' },
            text: 'Стоп',
            on: {
              click: () => {
                stopRunById(runId).catch((err) => console.error(err));
              },
            },
          }));
        }
        const logPre = make('pre', {
          className: 'log',
          dataset: { logRun: runId },
          text: state.logsByRun[runId] || 'Лог появится по мере выполнения.',
        });
        item.appendChild(logPre);
        runsEl.appendChild(item);
      }
    }

    function renderHistory() {
      if (!timelineEl || destroyed) return;
      clear(timelineEl);
      const list = Array.isArray(historyData) ? historyData : [];
      if (!list.length) {
        timelineEl.appendChild(make('div', { className: 'empty', text: 'История пока пуста.' }));
        return;
      }
      for (const item of list) {
        if (!isPlainObject(item)) continue;
        let label = '';
        let text = '';
        let ts = null;
        if (item.kind === 'git' || item.type === 'git') {
          label = 'Коммит';
          ts = item.ts || item.date || null;
          const hash = typeof item.hash === 'string' ? item.hash.slice(0, 8) : '';
          const author = typeof item.author === 'string' ? item.author : '';
          const subject = typeof item.subject === 'string' ? item.subject : '';
          text = 'Коммит ' + hash + ' · ' + author + ' · ' + subject;
        } else {
          const type = typeof item.type === 'string' ? item.type : '';
          ts = item.ts || null;
          const stTitle = stageTitle(item.stage || '');
          if (type === 'override') {
            label = 'Переопределение';
            const statusLabel = STATUS_LABELS[item.status] || item.status || '';
            text = 'Переопределение: ' + stTitle + ' → ' + statusLabel
              + (item.note ? ' · ' + item.note : '');
          } else if (type === 'run-started') {
            label = 'Запуск начат';
            let line = 'Запуск: ' + stTitle + ' · ' + runnerLabel(item.runner);
            if (item.delivery) line += ' · ' + deliveryLabel(item.delivery);
            if (item.runId) line += ' · ' + item.runId;
            text = line;
          } else if (type === 'run-finished') {
            label = 'Запуск завершён';
            let line = (item.ok ? 'OK' : 'Ошибка') + ': ' + stTitle;
            if (item.runner) line += ' · ' + runnerLabel(item.runner);
            if (item.error) line += ' · ' + item.error;
            text = line;
          } else {
            label = type || 'Событие';
            text = typeof item.message === 'string' ? item.message : '';
          }
        }
        const head = make('div', {
          className: 'timeline-item-head',
          children: [
            make('span', { className: 'timeline-type', text: label }),
            make('span', { text: formatDate(ts) }),
          ],
        });
        timelineEl.appendChild(make('div', {
          className: 'timeline-item',
          children: [head, make('div', { className: 'timeline-item-text', text })],
        }));
      }
    }

    function renderOverrides() {
      if (!overridesListEl || destroyed) return;
      clear(overridesListEl);
      const ov = isPlainObject(ticket.overrides) ? ticket.overrides : {};
      const entries = [];
      for (const [stage, ev] of Object.entries(ov)) {
        if (!isPlainObject(ev)) continue;
        entries.push({ stage, ev });
      }
      if (!entries.length) {
        overridesListEl.appendChild(make('div', { className: 'empty', text: 'Переопределений нет.' }));
        return;
      }
      entries.sort((a, b) => {
        const ai = STAGE_ORDER.indexOf(a.stage);
        const bi = STAGE_ORDER.indexOf(b.stage);
        return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
      });
      for (const { stage, ev } of entries) {
        const row = make('div', { className: 'root-item' });
        row.appendChild(make('span', { className: 'badge', text: stageTitle(stage) }));
        row.appendChild(make('span', { text: STATUS_LABELS[ev.status] || ev.status || '' }));
        row.appendChild(make('span', { className: 'hint', text: formatDate(ev.ts) }));
        if (typeof ev.note === 'string' && ev.note) {
          row.appendChild(make('span', { className: 'hint', text: ev.note }));
        }
        overridesListEl.appendChild(row);
      }
    }

    function syncOverrideForm() {
      if (overrideStageSelect) {
        overrideStageSelect.value = STAGE_ORDER.includes(overrideForm.stage)
          ? overrideForm.stage
          : selectedStage;
      }
      if (overrideStatusSelect) {
        overrideStatusSelect.value = OVERRIDE_STATUSES.includes(overrideForm.status)
          ? overrideForm.status
          : 'ready';
      }
      if (overrideNoteInput && overrideNoteInput.value !== overrideForm.note) {
        overrideNoteInput.value = overrideForm.note;
      }
    }

    function setOverrideError(msg) {
      if (!overrideErrorEl) return;
      if (!msg) {
        overrideErrorEl.textContent = '';
        overrideErrorEl.classList.add('hidden');
      } else {
        overrideErrorEl.textContent = msg;
        overrideErrorEl.classList.remove('hidden');
      }
    }

    function buildOverrideForm() {
      overrideStageSelect = make('select', { className: 'select' });
      for (const stage of STAGE_ORDER) {
        overrideStageSelect.appendChild(make('option', {
          text: STAGE_TITLES[stage],
          attrs: { value: stage },
        }));
      }
      overrideStageSelect.addEventListener('change', () => {
        overrideForm.stage = overrideStageSelect.value;
      });

      overrideStatusSelect = make('select', { className: 'select' });
      for (const status of OVERRIDE_STATUSES) {
        overrideStatusSelect.appendChild(make('option', {
          text: STATUS_LABELS[status],
          attrs: { value: status },
        }));
      }
      overrideStatusSelect.addEventListener('change', () => {
        overrideForm.status = OVERRIDE_STATUSES.includes(overrideStatusSelect.value)
          ? overrideStatusSelect.value
          : 'ready';
      });

      overrideNoteInput = make('input', {
        className: 'input',
        attrs: {
          type: 'text',
          maxlength: '500',
          placeholder: 'Комментарий (необязательно)',
        },
      });
      overrideNoteInput.addEventListener('input', () => {
        overrideForm.note = overrideNoteInput.value;
      });

      overrideErrorEl = make('div', { className: 'inline-error hidden' });
      overrideSubmitBtn = make('button', {
        className: 'btn',
        attrs: { type: 'button' },
        text: 'Добавить переопределение',
        on: {
          click: () => {
            submitOverride().catch((err) => console.error(err));
          },
        },
      });

      overrideFormEl = make('div', {
        className: 'override-form',
        children: [
          field('Этап', overrideStageSelect),
          field('Статус', overrideStatusSelect),
          field('Комментарий', overrideNoteInput),
          overrideSubmitBtn,
        ],
      });
      return overrideFormEl;
    }

    async function submitOverride() {
      if (destroyed || busyAction) return;
      const stage = STAGE_ORDER.includes(overrideForm.stage) ? overrideForm.stage : selectedStage;
      const status = OVERRIDE_STATUSES.includes(overrideForm.status) ? overrideForm.status : 'ready';
      const note = typeof overrideForm.note === 'string' ? overrideForm.note.trim() : '';
      busyAction = true;
      if (overrideSubmitBtn) overrideSubmitBtn.disabled = true;
      setOverrideError('');
      try {
        const args = { id: ticket.id, stage, status };
        if (note) args.note = note;
        const res = await callApi('override', args);
        if (!res.ok) {
          const msg = 'Не удалось добавить переопределение: ' + errorMessage(res.error);
          setOverrideError(msg);
          showToast(msg, 'error');
          return;
        }
        overrideForm.note = '';
        if (overrideNoteInput) overrideNoteInput.value = '';
        setOverrideError('');
        showToast('Переопределение добавлено.', 'ok');
        await refreshDetailData(false);
        await refreshTickets();
      } finally {
        busyAction = false;
        if (overrideSubmitBtn && !destroyed) overrideSubmitBtn.disabled = false;
        if (!destroyed) renderActionBar();
      }
    }

    function renderJira() {
      if (!jiraSectionEl || destroyed) return;
      const enabled = Boolean(state.config && state.config.jira && state.config.jira.enabled);
      if (!enabled) {
        jiraSectionEl.classList.add('hidden');
        return;
      }
      jiraSectionEl.classList.remove('hidden');
      if (!jiraPanelEl) return;
      clear(jiraPanelEl);

      const status = state.jiraStatus || {};
      const statusRow = make('div', { className: 'jira-row' });
      if (status.available === true) {
        statusRow.appendChild(make('span', { className: 'badge badge-ok', text: 'Jira доступна' }));
      } else {
        statusRow.appendChild(make('span', { className: 'badge badge-warn', text: 'Jira недоступна' }));
      }
      if (status.message) {
        statusRow.appendChild(make('span', { className: 'hint', text: status.message }));
      }
      jiraPanelEl.appendChild(statusRow);
      if (status.available !== true) {
        jiraPanelEl.appendChild(make('div', {
          className: 'hint',
          text: 'Задайте переменные окружения JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN.',
        }));
        return;
      }

      const keyInput = make('input', {
        className: 'input',
        attrs: { type: 'text', placeholder: 'TICKET-1', spellcheck: 'false' },
      });
      keyInput.value = jiraState.key || '';
      keyInput.addEventListener('input', () => {
        jiraState.key = keyInput.value;
      });
      const loadBtn = make('button', {
        className: 'btn',
        attrs: { type: 'button' },
        text: 'Загрузить переходы',
        on: {
          click: () => {
            loadJiraTransitions().catch((err) => console.error(err));
          },
        },
      });
      jiraPanelEl.appendChild(make('div', {
        className: 'jira-row',
        children: [field('Ключ задачи Jira', keyInput), loadBtn],
      }));

      if (Array.isArray(jiraState.transitions) && jiraState.transitions.length) {
        const select = make('select', { className: 'select' });
        for (const tr of jiraState.transitions) {
          if (!isPlainObject(tr)) continue;
          const idStr = tr.id !== undefined && tr.id !== null ? String(tr.id) : '';
          if (!idStr) continue;
          const name = typeof tr.name === 'string' && tr.name ? tr.name : idStr;
          select.appendChild(make('option', { text: name, attrs: { value: idStr } }));
        }
        if (jiraState.selectedTransition) select.value = jiraState.selectedTransition;
        select.addEventListener('change', () => {
          jiraState.selectedTransition = select.value;
        });
        const transitionBtn = make('button', {
          className: 'btn',
          attrs: { type: 'button' },
          text: 'Выполнить переход',
          on: {
            click: () => {
              performJiraTransition().catch((err) => console.error(err));
            },
          },
        });
        jiraPanelEl.appendChild(make('div', {
          className: 'jira-row',
          children: [field('Переход', select), transitionBtn],
        }));
      }

      const commentArea = make('textarea', {
        className: 'textarea',
        attrs: { rows: '3', spellcheck: 'false', placeholder: 'Текст комментария' },
      });
      commentArea.value = jiraState.comment || '';
      commentArea.addEventListener('input', () => {
        jiraState.comment = commentArea.value;
      });
      const commentBtn = make('button', {
        className: 'btn',
        attrs: { type: 'button' },
        text: 'Добавить комментарий',
        on: {
          click: () => {
            addJiraComment().catch((err) => console.error(err));
          },
        },
      });
      jiraPanelEl.appendChild(field('Комментарий', commentArea));
      jiraPanelEl.appendChild(make('div', { className: 'jira-row', children: [commentBtn] }));

      if (jiraState.message) {
        jiraPanelEl.appendChild(make('div', { className: 'ok-text', text: jiraState.message }));
      }
      if (jiraState.error) {
        jiraPanelEl.appendChild(make('div', { className: 'error-text', text: jiraState.error }));
      }
    }

    async function loadJiraTransitions() {
      const key = (jiraState.key || '').trim();
      jiraState.error = '';
      jiraState.message = '';
      if (!key) {
        jiraState.error = 'Укажите ключ задачи Jira.';
        renderJira();
        return;
      }
      const res = await callApi('jiraTransitions', key);
      if (destroyed) return;
      if (!res.ok) {
        jiraState.transitions = [];
        jiraState.selectedTransition = '';
        jiraState.error = 'Не удалось загрузить переходы: ' + errorMessage(res.error);
        renderJira();
        return;
      }
      const data = res.data;
      let raw = [];
      if (Array.isArray(data)) raw = data;
      else if (isPlainObject(data) && Array.isArray(data.transitions)) raw = data.transitions;
      const list = [];
      for (const tr of raw) {
        if (!isPlainObject(tr) || tr.id === undefined || tr.id === null) continue;
        const idStr = String(tr.id);
        if (!idStr) continue;
        list.push({
          id: idStr,
          name: typeof tr.name === 'string' && tr.name ? tr.name : idStr,
        });
      }
      jiraState.transitions = list;
      jiraState.selectedTransition = list.length ? list[0].id : '';
      jiraState.message = list.length
        ? 'Переходы загружены: ' + list.length + '.'
        : 'Переходы не найдены.';
      renderJira();
    }

    async function performJiraTransition() {
      const key = (jiraState.key || '').trim();
      jiraState.error = '';
      jiraState.message = '';
      if (!key) {
        jiraState.error = 'Укажите ключ задачи Jira.';
        renderJira();
        return;
      }
      const args = { key };
      if (jiraState.selectedTransition) args.transitionId = jiraState.selectedTransition;
      else args.stage = selectedStage;
      const res = await callApi('jiraTransition', args);
      if (destroyed) return;
      if (!res.ok) {
        jiraState.error = 'Не удалось выполнить переход: ' + errorMessage(res.error);
      } else {
        jiraState.message = 'Переход выполнен.';
      }
      renderJira();
    }

    async function addJiraComment() {
      const key = (jiraState.key || '').trim();
      const text = (jiraState.comment || '').trim();
      jiraState.error = '';
      jiraState.message = '';
      if (!key) {
        jiraState.error = 'Укажите ключ задачи Jira.';
        renderJira();
        return;
      }
      if (!text) {
        jiraState.error = 'Введите текст комментария.';
        renderJira();
        return;
      }
      const res = await callApi('jiraComment', { key, text });
      if (destroyed) return;
      if (!res.ok) {
        jiraState.error = 'Не удалось добавить комментарий: ' + errorMessage(res.error);
      } else {
        jiraState.comment = '';
        jiraState.message = 'Комментарий добавлен.';
      }
      renderJira();
    }

    function renderAll() {
      if (destroyed) return;
      renderSummary();
      renderStepper();
      renderActionBar();
      renderTabs();
      renderArtifactToolbar();
      renderArtifactView();
      renderRuns();
      renderHistory();
      renderOverrides();
      syncOverrideForm();
      renderJira();
    }

    async function refreshDetailData(shouldReloadArtifact) {
      if (destroyed) return;
      const ticketId = ticket.id;
      const [ticketRes, historyRes, activeRes] = await Promise.all([
        callApi('ticketsGet', ticketId),
        callApi('history', ticketId),
        callApi('runsActive'),
      ]);
      if (destroyed) return;
      if (!ticketRes.ok) {
        const code = ticketRes.error && ticketRes.error.code;
        if (code === 'ticket_not_found') {
          showToast('Задача больше не найдена: ' + errorMessage(ticketRes.error), 'error');
          if (entry && !entry.closed) entry.close('gone');
          return;
        }
        showToast('Не удалось обновить задачу: ' + errorMessage(ticketRes.error), 'error');
        return;
      }
      if (isPlainObject(ticketRes.data)) ticket = ticketRes.data;
      if (historyRes.ok && Array.isArray(historyRes.data)) historyData = historyRes.data;
      if (activeRes.ok && Array.isArray(activeRes.data)) {
        applyActiveRuns(activeRes.data);
        renderBoard();
      }
      const stages = Array.isArray(ticket.stages) ? ticket.stages : [];
      const validIds = stages
        .filter((item) => isPlainObject(item) && typeof item.id === 'string')
        .map((item) => item.id);
      if (!validIds.includes(selectedStage)) {
        selectedStage = STAGE_ORDER.includes(ticket.currentStage) ? ticket.currentStage : 'brief';
        overrideForm.stage = selectedStage;
      }
      if (!STAGE_ORDER.includes(overrideForm.stage)) overrideForm.stage = selectedStage;
      state.selectedTicketId = id;
      state.selectedTicket = ticket;
      renderAll();
      if (shouldReloadArtifact) {
        await loadArtifact();
      }
    }

    entry = openModal({
      title: 'Задача ' + id,
      size: 'wide',
      onClose() {
        destroyed = true;
        artifactRequestSeq += 1;
        editingArtifact = false;
        artifactEditDirty = false;
        artifactSaving = false;
        cancelSchedule('detailRefresh');
        if (state.detailEntry === entry) {
          state.detailEntry = null;
          state.detailId = null;
          state.detailRefresh = null;
          state.detailRerender = null;
          state.detailReloadArtifact = null;
        }
        if (state.selectedTicketId === id) {
          state.selectedTicketId = null;
          state.selectedTicket = null;
        }
      },
      build(ctx) {
        const body = ctx.body;
        const footer = ctx.footer;
        const close = ctx.close;

        summaryEl = make('div', { className: 'ticket-summary' });
        body.appendChild(summaryEl);

        const stagesSection = make('div', { className: 'detail-section' });
        stagesSection.appendChild(make('h3', { className: 'section-title', text: 'Этапы' }));
        stepperEl = make('div', { className: 'stepper' });
        actionBarEl = make('div', { className: 'action-bar' });
        stagesSection.appendChild(stepperEl);
        stagesSection.appendChild(actionBarEl);
        body.appendChild(stagesSection);

        const artifactsSection = make('div', { className: 'detail-section' });
        artifactsSection.appendChild(make('h3', { className: 'section-title', text: 'Артефакты' }));
        tabsEl = make('div', { className: 'tabs' });
        artifactToolbarEl = make('div', { className: 'artifact-toolbar' });
        artifactViewEl = make('pre', { className: 'artifact-view' });
        artifactEditorEl = make('textarea', {
          className: 'textarea artifact-editor',
          attrs: { spellcheck: 'false', disabled: true },
        });
        artifactEditorEl.classList.add('hidden');
        artifactEditorEl.addEventListener('input', () => {
          artifactEditDirty = true;
        });
        artifactsSection.appendChild(tabsEl);
        artifactsSection.appendChild(artifactToolbarEl);
        artifactsSection.appendChild(artifactViewEl);
        artifactsSection.appendChild(artifactEditorEl);
        body.appendChild(artifactsSection);

        const runsSection = make('div', { className: 'detail-section' });
        runsSection.appendChild(make('h3', { className: 'section-title', text: 'Запуски' }));
        runsEl = make('div', { className: 'run-panel' });
        runsSection.appendChild(runsEl);
        body.appendChild(runsSection);

        const historySection = make('div', { className: 'detail-section' });
        historySection.appendChild(make('h3', { className: 'section-title', text: 'История' }));
        timelineEl = make('div', { className: 'timeline' });
        historySection.appendChild(timelineEl);
        body.appendChild(historySection);

        const overridesSection = make('div', { className: 'detail-section' });
        overridesSection.appendChild(make('h3', { className: 'section-title', text: 'Переопределения' }));
        overridesListEl = make('div', { className: 'overrides-list' });
        overridesSection.appendChild(overridesListEl);
        overridesSection.appendChild(buildOverrideForm());
        overridesSection.appendChild(overrideErrorEl);
        overridesSection.appendChild(make('div', {
          className: 'hint',
          text: 'Переопределения не меняют вычисленные статусы этапов.',
        }));
        body.appendChild(overridesSection);

        jiraSectionEl = make('div', { className: 'detail-section' });
        jiraSectionEl.appendChild(make('h3', { className: 'section-title', text: 'Jira' }));
        jiraPanelEl = make('div', { className: 'jira-panel' });
        jiraSectionEl.appendChild(jiraPanelEl);
        if (!(state.config && state.config.jira && state.config.jira.enabled)) {
          jiraSectionEl.classList.add('hidden');
        }
        body.appendChild(jiraSectionEl);

        footer.appendChild(make('button', {
          className: 'btn',
          attrs: { type: 'button' },
          text: 'Открыть папку в Zed',
          on: {
            click: () => {
              openInZedFile(ticket.id, '').catch((err) => console.error(err));
            },
          },
        }));
        footer.appendChild(make('button', {
          className: 'btn btn-danger',
          attrs: { type: 'button' },
          text: 'Удалить задачу',
          on: {
            click: () => {
              deleteTicket(ticket.id).catch((err) => console.error(err));
            },
          },
        }));
        footer.appendChild(make('div', { className: 'spacer' }));
        footer.appendChild(footerActions([
          make('button', {
            className: 'btn',
            attrs: { type: 'button' },
            text: 'Обновить',
            on: {
              click: () => {
                refreshDetailData(true)
                  .then(() => refreshTickets())
                  .catch((err) => console.error(err));
              },
            },
          }),
          make('button', {
            className: 'btn btn-primary',
            attrs: { type: 'button' },
            text: 'Закрыть',
            on: { click: () => close('close') },
          }),
        ]));
      },
    });

    if (!entry) return;
    state.detailEntry = entry;
    state.detailId = id;
    state.selectedTicketId = id;
    state.selectedTicket = ticket;
    state.detailRefresh = (flag) => {
      refreshDetailData(flag === true).catch((err) => console.error(err));
    };
    state.detailRerender = () => {
      if (destroyed) return;
      try {
        renderSummary();
        renderStepper();
        renderActionBar();
        renderRuns();
        renderTabs();
        renderArtifactToolbar();
        renderArtifactView();
        renderJira();
        renderBoard();
      } catch (err) {
        console.error(err);
      }
    };
    state.detailReloadArtifact = () => {
      if (!destroyed) loadArtifact().catch((err) => console.error(err));
    };
    renderAll();
    renderBoard();
    loadArtifact().catch((err) => console.error(err));
  }

  // ---------------------------------------------------------------------------
  // Shared editors (settings & wizard)
  // ---------------------------------------------------------------------------

  async function pickDirectory(title) {
    const res = await callApi('selectDirectory', { title: title || 'Выберите папку' });
    if (!res.ok) {
      showToast('Не удалось выбрать папку: ' + errorMessage(res.error), 'error');
      return null;
    }
    if (typeof res.data === 'string' && res.data.trim()) return res.data.trim();
    return null;
  }

  function makeDirEditor(options) {
    const opts = options || {};
    const input = textInput(opts.value || '', { type: 'text', spellcheck: 'false' });
    const checkResultEl = make('div', { className: 'check-result hidden' });

    const pickBtn = make('button', {
      className: 'btn',
      attrs: { type: 'button' },
      text: 'Выбрать папку',
    });
    pickBtn.addEventListener('click', async () => {
      pickBtn.disabled = true;
      try {
        const picked = await pickDirectory(opts.pickTitle || 'Выберите папку');
        if (picked) {
          input.value = picked;
          if (typeof opts.onChange === 'function') opts.onChange(picked);
        }
      } catch (err) {
        showToast('Не удалось выбрать папку: ' + errorMessage(err), 'error');
      } finally {
        pickBtn.disabled = false;
      }
    });

    const checkBtn = make('button', {
      className: 'btn',
      attrs: { type: 'button' },
      text: 'Проверить',
    });
    checkBtn.addEventListener('click', async () => {
      const value = input.value.trim();
      const fallback = typeof opts.defaultPath === 'string' ? opts.defaultPath.trim() : '';
      const target = value || fallback;
      if (!target) {
        setCheckResult(checkResultEl, { ok: false, text: 'Путь не задан.' });
        return;
      }
      checkBtn.disabled = true;
      try {
        setCheckResult(checkResultEl, await checkPath(target, opts.kind || ''));
      } catch (err) {
        setCheckResult(checkResultEl, { ok: false, text: 'Ошибка проверки: ' + errorMessage(err) });
      } finally {
        checkBtn.disabled = false;
      }
    });

    let openBtn = null;
    if (opts.openKind) {
      openBtn = make('button', {
        className: 'btn',
        attrs: { type: 'button' },
        text: 'Открыть папку',
      });
      openBtn.addEventListener('click', async () => {
        const res = await callApi('openFolder', opts.openKind);
        if (!res.ok) {
          showToast('Не удалось открыть папку: ' + errorMessage(res.error), 'error');
        }
      });
    }

    input.addEventListener('input', () => {
      if (typeof opts.onChange === 'function') opts.onChange(input.value);
    });

    const rowChildren = openBtn ? [input, pickBtn, openBtn, checkBtn] : [input, pickBtn, checkBtn];
    const row = make('div', {
      className: 'field-row',
      children: rowChildren,
    });
    return { input, pickBtn, openBtn, checkBtn, row, resultEl: checkResultEl };
  }

  function buildRootsEditor(options) {
    const opts = options || {};
    const list = Array.isArray(opts.list) ? opts.list : [];
    const container = make('div', { className: 'stack' });

    function render() {
      clear(container);
      if (!list.length) {
        container.appendChild(make('div', {
          className: 'empty',
          text: 'Папки проекта пока не добавлены.',
        }));
        return;
      }
      list.forEach((rootValue, idx) => {
        const input = textInput(rootValue, { type: 'text', spellcheck: 'false' });
        input.addEventListener('input', () => {
          if (idx < list.length) list[idx] = input.value;
        });
        const checkResultEl = make('div', {
          className: 'check-result hidden',
          style: { flexBasis: '100%' },
        });
        const checkBtn = make('button', {
          className: 'btn btn-sm',
          attrs: { type: 'button' },
          text: 'Проверить',
        });
        checkBtn.addEventListener('click', async () => {
          const value = String((idx < list.length ? list[idx] : input.value) || '').trim();
          if (!value) {
            setCheckResult(checkResultEl, { ok: false, text: 'Путь не задан.' });
            return;
          }
          checkBtn.disabled = true;
          try {
            setCheckResult(checkResultEl, await checkPath(value, ''));
          } catch (err) {
            setCheckResult(checkResultEl, { ok: false, text: 'Ошибка проверки: ' + errorMessage(err) });
          } finally {
            checkBtn.disabled = false;
          }
        });
        const removeBtn = make('button', {
          className: 'btn btn-sm btn-danger',
          attrs: { type: 'button' },
          text: 'Удалить',
        });
        removeBtn.addEventListener('click', () => {
          if (idx >= 0 && idx < list.length) {
            list.splice(idx, 1);
            render();
          }
        });
        container.appendChild(make('div', {
          className: 'root-item',
          children: [input, checkBtn, removeBtn, checkResultEl],
        }));
      });
    }

    render();
    return { container, render };
  }

  function buildAddRootRow(list, render) {
    const input = textInput('', {
      type: 'text',
      spellcheck: 'false',
      placeholder: 'Путь к папке проекта',
    });
    const pickBtn = make('button', {
      className: 'btn',
      attrs: { type: 'button' },
      text: 'Выбрать папку',
    });
    const addBtn = make('button', {
      className: 'btn',
      attrs: { type: 'button' },
      text: 'Добавить',
    });

    function add() {
      const value = input.value.trim();
      if (!value) {
        showToast('Укажите путь к папке проекта.', 'error');
        return;
      }
      list.push(value);
      input.value = '';
      if (typeof render === 'function') render();
    }

    pickBtn.addEventListener('click', async () => {
      pickBtn.disabled = true;
      try {
        const picked = await pickDirectory('Выберите папку проекта');
        if (picked) input.value = picked;
      } catch (err) {
        showToast('Не удалось выбрать папку: ' + errorMessage(err), 'error');
      } finally {
        pickBtn.disabled = false;
      }
    });
    addBtn.addEventListener('click', add);
    input.addEventListener('keydown', (evt) => {
      if (evt.key === 'Enter') {
        evt.preventDefault();
        add();
      }
    });

    return make('div', {
      className: 'list-row',
      children: [input, pickBtn, addBtn],
    });
  }

  async function afterConfigChanged() {
    const [pathsRes, jiraRes] = await Promise.all([callApi('appPaths'), callApi('jiraStatus')]);
    if (pathsRes.ok) state.paths = isPlainObject(pathsRes.data) ? pathsRes.data : state.paths;
    if (jiraRes.ok) state.jiraStatus = normalizeJiraStatus(jiraRes.data);
    applyTheme();
    renderRootSelect();
    updateBanner();
    await refreshTickets();
    await refreshActiveRuns();
    triggerDetailRefresh(false);
  }

  // ---------------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------------

  function openSettings() {
    if (state.settingsEntry && !state.settingsEntry.closed) {
      try {
        state.settingsEntry.close('reopen');
      } catch (err) {
        console.error(err);
      }
    }
    state.settingsEntry = null;

    const draft = normalizeConfig(cloneJson(state.config));
    let alive = true;
    let modalEntry = null;

    modalEntry = openModal({
      title: 'Настройки',
      size: 'lg',
      onClose() {
        alive = false;
        if (state.settingsEntry === modalEntry) state.settingsEntry = null;
        state.onAgentStatus = null;
      },
      build({ body, footer, close }) {
        function addSection(title) {
          const section = make('div', { className: 'settings-section' });
          section.appendChild(make('h3', { className: 'section-title', text: title }));
          body.appendChild(section);
          return section;
        }

        // --- Section 1: projects and prompts ---
        {
          const section = addSection('Проекты и промты');
          section.appendChild(make('span', { className: 'field-label', text: 'Папки проектов' }));
          const rootsEditor = buildRootsEditor({ list: draft.roots });
          section.appendChild(rootsEditor.container);
          section.appendChild(buildAddRootRow(draft.roots, rootsEditor.render));
          section.appendChild(make('div', {
            className: 'hint',
            text: 'Папка проекта должна содержать каталог task/ (например, project/task/TICKET-1/).',
          }));

          const defaultPromptsDir = isPlainObject(state.paths) && typeof state.paths.promptsDir === 'string'
            ? state.paths.promptsDir
            : '';
          const promptsEditor = makeDirEditor({
            value: draft.promptsDir,
            pickTitle: 'Выберите папку промтов',
            kind: 'prompts',
            defaultPath: defaultPromptsDir,
            openKind: 'prompts',
            onChange: (value) => { draft.promptsDir = value; },
          });
          section.appendChild(field('Папка промтов', promptsEditor.row));
          section.appendChild(promptsEditor.resultEl);
          section.appendChild(make('div', {
            className: 'hint',
            text: 'Если поле пустое, используется встроенная папка промтов (её можно менять). Ожидаются файлы ролей: implementer.md, plan-reviewer.md, sdd-reviewer.md, final-reviewer.md.',
          }));

          const defaultTemplatesDir = isPlainObject(state.paths) && typeof state.paths.templatesDir === 'string'
            ? state.paths.templatesDir
            : '';
          const templatesEditor = makeDirEditor({
            value: draft.templatesDir,
            pickTitle: 'Выберите папку шаблонов',
            kind: 'templates',
            defaultPath: defaultTemplatesDir,
            openKind: 'templates',
            onChange: (value) => { draft.templatesDir = value; },
          });
          section.appendChild(field('Папка шаблонов', templatesEditor.row));
          section.appendChild(templatesEditor.resultEl);
          section.appendChild(make('div', {
            className: 'hint',
            text: 'Если поле пустое, используется встроенная папка шаблонов (её можно менять). Ожидаются brief.md и папка artifacts/ со стартовыми шаблонами; маркер ЗАПОЛНИ означает, что артефакт ещё не заполнен.',
          }));
        }

        // --- Section 2: runners per stage ---
        {
          const section = addSection('Агенты по этапам');
          for (const stage of RUNNER_STAGES) {
            const select = make('select', { className: 'select' });
            for (const value of ['none', 'zed', 'opencode']) {
              select.appendChild(make('option', {
                text: RUNNER_LABELS[value] || value,
                attrs: { value },
              }));
            }
            select.value = draft.stageRunner[stage] || 'none';
            select.addEventListener('change', () => {
              draft.stageRunner[stage] = select.value;
            });
            const promptInput = textInput(draft.promptFiles[stage] || '', {
              type: 'text',
              spellcheck: 'false',
              placeholder: ROLE_DEFAULT_FILES[stage] || '',
            });
            promptInput.addEventListener('input', () => {
              const val = promptInput.value.trim();
              if (val) draft.promptFiles[stage] = val;
              else delete draft.promptFiles[stage];
            });
            section.appendChild(make('div', {
              className: 'inline-fields',
              children: [
                field(STAGE_TITLES[stage] || stage, select),
                field('Файл промта', promptInput),
              ],
            }));
          }
          section.appendChild(checkboxField(
            'Показывать промт перед запуском (подтверждение)',
            draft.confirmRun !== false,
            (checked) => { draft.confirmRun = checked; },
          ));
          section.appendChild(checkboxField(
            'Экономия токенов (краткие промты и выжимки)',
            draft.tokenEconomy !== false,
            (checked) => { draft.tokenEconomy = checked; },
          ));
          section.appendChild(make('div', {
            className: 'hint',
            text: 'Экономия токенов сокращает промты, ограничивает длину ответа и подставляет сжатую выжимку артефактов; полные файлы агент открывает только при необходимости. Отключите для максимальной полноты.',
          }));
          section.appendChild(make('div', {
            className: 'hint',
            text: 'Этапы «Бриф» и «MR» выполняются вручную и агента не запускают.',
          }));
        }

        // --- Section 3: Zed ---
        {
          const section = addSection('Zed');
          const commandInput = textInput(draft.zed.command, { type: 'text', spellcheck: 'false' });
          commandInput.addEventListener('input', () => { draft.zed.command = commandInput.value; });
          section.appendChild(field('Команда запуска', commandInput));
          section.appendChild(make('div', {
            className: 'hint',
            text: 'Пустое поле — команда «zed» ищется в PATH. На Windows укажите путь к Zed.exe, например I:\\Zed\\bin\\Zed.exe: файл-обёртка «zed» без расширения не запускается напрямую и не открывает окно.',
          }));

          const openArgsInput = textareaInput((draft.zed.openArgs || []).join('\n'), 3);
          openArgsInput.addEventListener('input', () => {
            draft.zed.openArgs = openArgsInput.value
              .split(/\r?\n/)
              .map((s) => s.trim())
              .filter(Boolean);
          });
          section.appendChild(field('Аргументы открытия (по одному на строку)', openArgsInput));
          section.appendChild(make('div', {
            className: 'hint',
            text: 'Доступные подстановки: {codeRoot}, {ticket}, {taskDir}, {promptPath}.',
          }));

          section.appendChild(checkboxField('Автоматически отправлять (Enter)', draft.zed.autoSubmit !== false, (checked) => {
            draft.zed.autoSubmit = checked;
          }));
          section.appendChild(checkboxField('Открывать в новом окне', draft.zed.newWindow !== false, (checked) => {
            draft.zed.newWindow = checked;
          }));
          section.appendChild(checkboxField('Фокусировать окно Zed', draft.zed.focusWindow !== false, (checked) => {
            draft.zed.focusWindow = checked;
          }));

          section.appendChild(make('div', {
            className: 'inline-fields',
            children: [
              numberField('Задержка шага, мс', draft.zed.stepDelayMs, { min: '0', step: '50' }, (num) => {
                if (isFiniteNum(num) && num >= 0) draft.zed.stepDelayMs = num;
              }),
              numberField('Задержка фокуса, мс', draft.zed.focusDelayMs, { min: '0', step: '50' }, (num) => {
                if (isFiniteNum(num) && num >= 0) draft.zed.focusDelayMs = num;
              }),
              numberField('Таймаут, с', draft.zed.timeoutSec, { min: '1', step: '1' }, (num) => {
                if (isFiniteNum(num) && num > 0) draft.zed.timeoutSec = num;
              }),
            ],
          }));

          const keyseqListEl = make('div', { className: 'keyseq-list' });

          function renderKeySeqEditor() {
            clear(keyseqListEl);
            if (!Array.isArray(draft.zed.keySequence) || draft.zed.keySequence.length === 0) {
              keyseqListEl.appendChild(make('div', {
                className: 'hint',
                text: 'Шаги не заданы — при сохранении будет использована последовательность по умолчанию.',
              }));
              return;
            }
            draft.zed.keySequence.forEach((item, idx) => {
              if (!isPlainObject(item)) return;
              const actionSelect = make('select', { className: 'select' });
              const actionLabels = {
                keys: 'Клавиши',
                newThread: 'Новый тред',
                pasteClipboard: 'Вставка из буфера',
                sleep: 'Пауза',
              };
              const actionValues = ['keys', 'newThread', 'pasteClipboard', 'sleep'];
              for (const value of actionValues) {
                actionSelect.appendChild(make('option', {
                  text: actionLabels[value],
                  attrs: { value },
                }));
              }
              actionSelect.value = actionValues.includes(item.action) ? item.action : 'keys';
              actionSelect.addEventListener('change', () => {
                const next = actionSelect.value;
                if (next === 'sleep') {
                  draft.zed.keySequence[idx] = { action: 'sleep', ms: 100 };
                } else if (next === 'pasteClipboard') {
                  draft.zed.keySequence[idx] = { action: 'pasteClipboard' };
                } else {
                  const existingKeys = Array.isArray(item.keys) && item.keys.length
                    ? item.keys.slice()
                    : ['enter'];
                  draft.zed.keySequence[idx] = { action: next, keys: existingKeys };
                }
                renderKeySeqEditor();
              });

              const row = make('div', { className: 'keyseq-row', children: [actionSelect] });

              if (item.action === 'keys' || item.action === 'newThread') {
                const keysInput = textInput(
                  (Array.isArray(item.keys) ? item.keys : []).join(', '),
                  {
                    type: 'text',
                    spellcheck: 'false',
                    placeholder: 'ctrl+shift+i, enter',
                  },
                );
                keysInput.addEventListener('input', () => {
                  const target = draft.zed.keySequence[idx];
                  if (!isPlainObject(target)) return;
                  target.keys = keysInput.value.split(',').map((s) => s.trim()).filter(Boolean);
                });
                row.appendChild(keysInput);
              } else if (item.action === 'sleep') {
                const msInput = textInput(item.ms, { type: 'number', min: '0', step: '50' });
                msInput.addEventListener('input', () => {
                  const raw = msInput.value.trim();
                  if (raw === '') return;
                  const num = Number(raw);
                  if (!Number.isFinite(num) || num < 0) return;
                  const target = draft.zed.keySequence[idx];
                  if (isPlainObject(target)) target.ms = num;
                });
                row.appendChild(msInput);
              } else if (item.action === 'pasteClipboard') {
                row.appendChild(make('span', {
                  className: 'hint',
                  text: 'Вставка текста промта из буфера обмена.',
                }));
              }

              const removeBtn = make('button', {
                className: 'btn btn-sm btn-danger',
                attrs: { type: 'button' },
                text: 'Удалить',
              });
              removeBtn.addEventListener('click', () => {
                draft.zed.keySequence.splice(idx, 1);
                renderKeySeqEditor();
              });
              row.appendChild(removeBtn);
              keyseqListEl.appendChild(row);
            });
          }

          section.appendChild(make('span', { className: 'field-label', text: 'Последовательность действий' }));
          section.appendChild(keyseqListEl);
          const addStepBtn = make('button', {
            className: 'btn btn-sm',
            attrs: { type: 'button' },
            text: 'Добавить шаг',
          });
          addStepBtn.addEventListener('click', () => {
            if (!Array.isArray(draft.zed.keySequence)) draft.zed.keySequence = [];
            draft.zed.keySequence.push({ action: 'keys', keys: ['enter'] });
            renderKeySeqEditor();
          });
          section.appendChild(make('div', { className: 'row', children: [addStepBtn] }));
          section.appendChild(make('div', {
            className: 'hint',
            text: 'Это шаги GUI-автоматизации, которые выполняются в окне Zed после его открытия: «Клавиши» — нажать комбинации, «Новый тред» — открыть новый чат агента, «Вставка из буфера» — вставить промт, «Пауза» — подождать указанное число миллисекунд. Типичная последовательность: ctrl+shift+i → Новый тред (ctrl+n) → Вставка из буфера → enter. Зависит от настроенных keybindings Zed. Кнопка «Добавить шаг» добавляет новый шаг в конец последовательности.',
          }));
          section.appendChild(make('div', {
            className: 'hint',
            text: 'Клавиши указываются через запятую, например: ctrl+shift+i, enter.',
          }));
          renderKeySeqEditor();

          const calibrationBox = make('div', { className: 'calibration-box' });
          let calBusy = false;

          function renderCalibrationBox() {
            clear(calibrationBox);
            const cal = isPlainObject(state.calibration)
              ? state.calibration
              : { confirmed: false, lastResult: null, ts: null };

            calibrationBox.appendChild(make('div', {
              className: 'row',
              children: [
                make('span', {
                  className: 'badge ' + (cal.confirmed ? 'badge-ok' : 'badge-warn'),
                  text: cal.confirmed ? 'Калибровка подтверждена' : 'Калибровка не подтверждена',
                }),
                make('span', {
                  className: 'hint',
                  text: 'Последняя проверка: ' + formatDate(cal.ts),
                }),
              ],
            }));

            const actions = make('div', { className: 'calibration-actions' });
            const testBtn = make('button', {
              className: 'btn btn-sm',
              attrs: { type: 'button' },
              text: calBusy ? 'Проверка…' : 'Проверить доставку в Zed',
            });
            testBtn.disabled = calBusy;
            testBtn.addEventListener('click', async () => {
              if (calBusy) return;
              calBusy = true;
              renderCalibrationBox();
              try {
                const res = await callApi('zedTestDelivery');
                if (!res.ok) {
                  showToast('Не удалось проверить доставку: ' + errorMessage(res.error), 'error');
                } else if (alive) {
                  const data = isPlainObject(res.data) ? res.data : {};
                  if (isPlainObject(data.calibration)) {
                    state.calibration = normalizeCalibration(data.calibration);
                  } else {
                    state.calibration = normalizeCalibration({
                      confirmed: state.calibration.confirmed,
                      lastResult: isPlainObject(data.result) ? data.result : null,
                      ts: data.ts || new Date().toISOString(),
                    });
                  }
                }
              } catch (err) {
                showToast('Не удалось проверить доставку: ' + errorMessage(err), 'error');
              } finally {
                calBusy = false;
                if (alive) renderCalibrationBox();
              }
            });
            actions.appendChild(testBtn);
            calibrationBox.appendChild(actions);

            if (isPlainObject(cal.lastResult)) {
              const result = cal.lastResult;
              const deliveryLabel = DELIVERY_LABELS[result.delivery] || result.delivery || '—';
              calibrationBox.appendChild(make('div', {
                className: 'row',
                children: [
                  make('span', { className: 'badge', text: 'Доставка: ' + deliveryLabel }),
                  make('span', {
                    className: 'badge ' + (result.ok === true ? 'badge-ok' : 'badge-error'),
                    text: result.ok === true ? 'OK' : 'Ошибка',
                  }),
                ],
              }));
              if (result.reason) {
                const raw = String(result.reason);
                const label = ZED_REASON_LABELS[raw];
                calibrationBox.appendChild(make('div', {
                  className: 'hint',
                  text: label ? label + ' (' + raw + ')' : raw,
                }));
              }
              if (result.message) {
                calibrationBox.appendChild(make('div', {
                  className: result.ok === true ? 'ok-text' : 'error-text',
                  text: String(result.message),
                }));
              }
              if (result.error) {
                calibrationBox.appendChild(make('div', {
                  className: 'error-text',
                  text: String(result.error),
                }));
              }
              if (Array.isArray(result.steps) && result.steps.length) {
                const stepsEl = make('div', { className: 'stack' });
                for (const step of result.steps) {
                  if (!isPlainObject(step)) continue;
                  const parts = [];
                  if (step.name) parts.push(String(step.name));
                  if (step.status) parts.push('— ' + String(step.status));
                  if (step.error) parts.push('(' + String(step.error) + ')');
                  stepsEl.appendChild(make('div', {
                    className: 'hint mono',
                    text: parts.join(' ') || '—',
                  }));
                }
                calibrationBox.appendChild(stepsEl);
              }

              const yesBtn = make('button', {
                className: 'btn btn-sm btn-primary',
                attrs: { type: 'button' },
                text: 'Да, текст появился',
              });
              const noBtn = make('button', {
                className: 'btn btn-sm',
                attrs: { type: 'button' },
                text: 'Нет',
              });
              const confirm = async (value) => {
                try {
                  const res = await callApi('zedConfirmCalibration', value);
                  if (res.ok && isPlainObject(res.data)) {
                    state.calibration = normalizeCalibration(res.data);
                    if (alive) renderCalibrationBox();
                  } else if (!res.ok) {
                    showToast('Не удалось сохранить калибровку: ' + errorMessage(res.error), 'error');
                  }
                } catch (err) {
                  showToast('Не удалось сохранить калибровку: ' + errorMessage(err), 'error');
                }
              };
              yesBtn.addEventListener('click', () => {
                confirm(true).catch((err) => console.error(err));
              });
              noBtn.addEventListener('click', () => {
                confirm(false).catch((err) => console.error(err));
              });
              calibrationBox.appendChild(make('div', {
                className: 'row',
                children: [
                  make('span', { className: 'field-label', text: 'Текст появился в чате Zed?' }),
                  yesBtn,
                  noBtn,
                ],
              }));
            }

            calibrationBox.appendChild(make('div', {
              className: 'hint',
              text: 'Проверка копирует тестовый текст в буфер обмена, открывает Zed с папкой проекта, выполняет шаги последовательности и ждёт появления текста в чате агента. Затем подтвердите, появился ли текст.',
            }));
            calibrationBox.appendChild(make('div', {
              className: 'hint',
              text: 'Проверка использует сохранённые настройки. Сначала сохраните изменения, если меняли их.',
            }));
          }

          section.appendChild(make('span', { className: 'field-label', text: 'Калибровка доставки' }));
          section.appendChild(calibrationBox);
          renderCalibrationBox();
        }

        // --- Section 4: OpenCode ---
        {
          const section = addSection('OpenCode');
          const commandInput = textInput(draft.opencode.command, { type: 'text', spellcheck: 'false', placeholder: 'opencode' });
          commandInput.addEventListener('input', () => { draft.opencode.command = commandInput.value; });
          section.appendChild(field('Команда запуска', commandInput));
          section.appendChild(make('div', {
            className: 'hint',
            text: 'Пустое поле — команда «opencode» ищется в PATH, а затем в типовых местах установки (включая ресурсы GUI-приложения OpenCode). GUI OpenCode не добавляет CLI в PATH: если агент не найден, укажите полный путь к opencode-cli.exe, например C:\\Users\\<имя>\\AppData\\Local\\Programs\\ai.opencode.desktop\\resources\\opencode-cli.exe.',
          }));

          const modeSelect = make('select', { className: 'select' });
          modeSelect.appendChild(make('option', { text: 'CLI', attrs: { value: 'cli' } }));
          modeSelect.appendChild(make('option', { text: 'Server', attrs: { value: 'server' } }));
          modeSelect.value = draft.opencode.mode === 'server' ? 'server' : 'cli';
          modeSelect.addEventListener('change', () => {
            draft.opencode.mode = modeSelect.value === 'server' ? 'server' : 'cli';
          });
          section.appendChild(field('Режим', modeSelect));
          section.appendChild(make('div', {
            className: 'hint',
            text: 'CLI — SDLC Deck сам запускает отдельный процесс OpenCode на каждый промт (команда + «Аргументы запуска», например run --file {promptPath}). Server — подключение к уже запущенному внешнему HTTP-серверу OpenCode; API сервера не подтверждён локальной справкой, поэтому режим не поддерживается. SDLC Deck не запускает собственный сервер и не занимает порты.',
          }));

          const argsInput = textareaInput((draft.opencode.argsTemplate || []).join('\n'), 3);
          argsInput.addEventListener('input', () => {
            draft.opencode.argsTemplate = argsInput.value
              .split(/\r?\n/)
              .map((s) => s.trim())
              .filter(Boolean);
          });
          section.appendChild(field('Аргументы запуска (по одному на строку)', argsInput));
          section.appendChild(make('div', {
            className: 'hint',
            text: 'Подстановки: {promptPath}, {codeRoot}, {ticket}, {taskDir}.',
          }));

          const cwdInput = textInput(draft.opencode.cwd, { type: 'text', spellcheck: 'false' });
          cwdInput.addEventListener('input', () => { draft.opencode.cwd = cwdInput.value; });
          section.appendChild(field('Рабочая папка', cwdInput));

          const newSessionInput = textareaInput((draft.opencode.newSessionArgs || []).join('\n'), 2);
          newSessionInput.addEventListener('input', () => {
            draft.opencode.newSessionArgs = newSessionInput.value
              .split(/\r?\n/)
              .map((s) => s.trim())
              .filter(Boolean);
          });
          section.appendChild(field('Аргументы новой сессии (по одному на строку)', newSessionInput));

          section.appendChild(make('div', {
            className: 'inline-fields',
            children: [
              numberField('Таймаут, с', draft.opencode.timeoutSec, { min: '1', step: '1' }, (num) => {
                if (isFiniteNum(num) && num > 0) draft.opencode.timeoutSec = num;
              }),
            ],
          }));

          const envInput = textareaInput(
            Object.entries(draft.opencode.env || {}).map(([k, v]) => k + '=' + v).join('\n'),
            3,
          );
          envInput.addEventListener('input', () => {
            const env = {};
            for (const line of envInput.value.split(/\r?\n/)) {
              const trimmed = line.trim();
              if (!trimmed) continue;
              const idx = trimmed.indexOf('=');
              if (idx <= 0) continue;
              const key = trimmed.slice(0, idx).trim();
              const val = trimmed.slice(idx + 1).trim();
              if (key) env[key] = val;
            }
            draft.opencode.env = env;
          });
          section.appendChild(field('Переменные окружения (KEY=VALUE, по одной на строку)', envInput));

          if (!isPlainObject(draft.opencode.server)) {
            draft.opencode.server = {
              host: '127.0.0.1',
              port: 4096,
              startArgs: [],
              sessionCreate: {},
              sessionSend: {},
            };
          }
          const serverBox = make('div', { className: 'stack' });
          serverBox.appendChild(make('div', {
            className: 'hint',
            text: 'Режим Server не поддерживается: API сервера не подтверждён локальной справкой. Используйте CLI.',
          }));
          const hostInput = textInput(draft.opencode.server.host || '127.0.0.1', {
            type: 'text',
            spellcheck: 'false',
          });
          hostInput.addEventListener('input', () => {
            draft.opencode.server.host = hostInput.value;
          });
          serverBox.appendChild(field('Server: хост', hostInput));
          serverBox.appendChild(make('div', {
            className: 'hint',
            text: 'Разрешён только loopback: 127.0.0.1, localhost или ::1.',
          }));
          serverBox.appendChild(make('div', {
            className: 'inline-fields',
            children: [
              numberField('Server: порт', draft.opencode.server.port, { min: '1', max: '65535', step: '1' }, (num) => {
                if (Number.isInteger(num) && num >= 1 && num <= 65535) {
                  draft.opencode.server.port = num;
                }
              }),
            ],
          }));
          function updateModeVisibility() {
            if (modeSelect.value === 'server') serverBox.classList.remove('hidden');
            else serverBox.classList.add('hidden');
          }
          modeSelect.addEventListener('change', updateModeVisibility);
          updateModeVisibility();
          section.appendChild(serverBox);

          const agentsResultEl = make('div', { className: 'agents-result' });

          function renderAgentsResult(payload) {
            clear(agentsResultEl);
            const data = isPlainObject(payload) ? payload : {};
            const entries = [['zed', 'Zed'], ['opencode', 'OpenCode']];
            for (const [key, label] of entries) {
              const info = isPlainObject(data[key]) ? data[key] : null;
              const card = make('div', { className: 'agent-card' });
              card.appendChild(make('div', {
                className: 'row',
                children: [
                  make('strong', { text: label }),
                  info
                    ? make('span', {
                      className: 'badge ' + (info.found === true ? 'badge-ok' : 'badge-error'),
                      text: info.found === true ? 'Найден' : 'Не найден',
                    })
                    : make('span', { className: 'badge badge-warn', text: 'Нет данных' }),
                ],
              }));
              if (!info) {
                card.appendChild(make('div', { className: 'hint', text: 'Нет данных о проверке.' }));
              } else {
                if (typeof info.message === 'string' && info.message) {
                  card.appendChild(make('div', {
                    className: info.found === true ? 'ok-text' : 'error-text',
                    text: info.message,
                  }));
                }
                if (typeof info.command === 'string' && info.command) {
                  card.appendChild(make('div', { className: 'hint', text: 'Команда: ' + info.command }));
                }
                if (typeof info.path === 'string' && info.path) {
                  card.appendChild(make('div', { className: 'hint mono', text: info.path }));
                }
                if (typeof info.mode === 'string' && info.mode) {
                  card.appendChild(make('div', { className: 'hint', text: 'Режим: ' + info.mode }));
                }
                if (typeof info.version === 'string' && info.version) {
                  card.appendChild(make('div', { className: 'hint', text: 'Версия: ' + info.version }));
                }
              }
              agentsResultEl.appendChild(card);
            }
            if (data.checkedAt) {
              agentsResultEl.appendChild(make('div', {
                className: 'hint',
                text: 'Проверено: ' + formatDate(data.checkedAt),
              }));
            } else {
              agentsResultEl.appendChild(make('div', {
                className: 'hint',
                text: 'Нажмите «Проверить агентов» для проверки доступности.',
              }));
            }
          }

          section.appendChild(make('span', { className: 'field-label', text: 'Доступность агентов' }));
          section.appendChild(agentsResultEl);
          const agentsCheckBtn = make('button', {
            className: 'btn btn-sm',
            attrs: { type: 'button' },
            text: 'Проверить агентов',
          });
          agentsCheckBtn.addEventListener('click', async () => {
            agentsCheckBtn.disabled = true;
            try {
              const res = await callApi('agentsCheck');
              if (res.ok) {
                if (alive) renderAgentsResult(res.data);
              } else {
                showToast('Не удалось проверить агентов: ' + errorMessage(res.error), 'error');
              }
            } catch (err) {
              showToast('Не удалось проверить агентов: ' + errorMessage(err), 'error');
            } finally {
              agentsCheckBtn.disabled = false;
            }
          });
          section.appendChild(make('div', { className: 'row', children: [agentsCheckBtn] }));
          renderAgentsResult(null);
          callApi('agentsStatus').then((res) => {
            if (alive && res.ok) renderAgentsResult(res.data);
          }).catch((err) => console.error(err));
          state.onAgentStatus = (payload) => {
            if (!alive) return;
            try {
              renderAgentsResult(payload);
            } catch (err) {
              console.error(err);
            }
          };
        }

        // --- Section 5: Jira ---
        {
          const section = addSection('Jira');
          section.appendChild(checkboxField('Включить Jira', draft.jira.enabled === true, (checked) => {
            draft.jira.enabled = checked;
          }));
          section.appendChild(checkboxField('Автоматически переводить статус', draft.jira.autoTransition === true, (checked) => {
            draft.jira.autoTransition = checked;
          }));

          const boardInput = textInput(draft.jira.boardId || '', { type: 'text', spellcheck: 'false' });
          boardInput.addEventListener('input', () => {
            draft.jira.boardId = boardInput.value.trim();
          });
          section.appendChild(field('ID доски', boardInput));

          const projectInput = textInput(draft.jira.projectKey || '', { type: 'text', spellcheck: 'false' });
          projectInput.addEventListener('input', () => {
            draft.jira.projectKey = projectInput.value.trim();
          });
          section.appendChild(field('Ключ проекта', projectInput));

          if (!isPlainObject(draft.jira.statusMap)) draft.jira.statusMap = {};
          section.appendChild(make('span', { className: 'field-label', text: 'Соответствие этапов и статусов' }));
          for (const stage of STAGE_ORDER) {
            const statusInput = textInput(draft.jira.statusMap[stage] || '', {
              type: 'text',
              spellcheck: 'false',
            });
            statusInput.addEventListener('input', () => {
              if (!isPlainObject(draft.jira.statusMap)) draft.jira.statusMap = {};
              const val = statusInput.value.trim();
              if (val) draft.jira.statusMap[stage] = val;
              else delete draft.jira.statusMap[stage];
            });
            section.appendChild(make('div', {
              className: 'jira-row',
              children: [
                make('span', { className: 'field-label', text: STAGE_TITLES[stage] || stage }),
                statusInput,
              ],
            }));
          }
          section.appendChild(make('div', {
            className: 'hint',
            text: 'Учётные данные задаются только через переменные окружения: JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN, JIRA_BOARD_ID, JIRA_PROJECT_KEY. В настройках секреты не хранятся.',
          }));

          const jiraStatusEl = make('div', { className: 'jira-panel' });

          function renderJiraStatus() {
            clear(jiraStatusEl);
            const st = isPlainObject(state.jiraStatus)
              ? state.jiraStatus
              : { enabled: false, available: false, configured: false, message: '' };
            jiraStatusEl.appendChild(make('div', {
              className: 'row',
              children: [
                make('span', {
                  className: 'badge ' + (st.available ? 'badge-ok' : 'badge-warn'),
                  text: st.available ? 'Jira доступна' : 'Jira недоступна',
                }),
                make('span', { className: 'hint', text: st.message || '' }),
              ],
            }));
          }

          section.appendChild(make('span', { className: 'field-label', text: 'Статус подключения' }));
          section.appendChild(jiraStatusEl);
          const jiraStatusBtn = make('button', {
            className: 'btn btn-sm',
            attrs: { type: 'button' },
            text: 'Проверить статус Jira',
          });
          jiraStatusBtn.addEventListener('click', async () => {
            jiraStatusBtn.disabled = true;
            try {
              const res = await callApi('jiraStatus');
              if (res.ok) {
                state.jiraStatus = normalizeJiraStatus(res.data);
                if (alive) renderJiraStatus();
              } else {
                showToast('Не удалось получить статус Jira: ' + errorMessage(res.error), 'error');
              }
            } catch (err) {
              showToast('Не удалось получить статус Jira: ' + errorMessage(err), 'error');
            } finally {
              jiraStatusBtn.disabled = false;
            }
          });
          renderJiraStatus();
          section.appendChild(make('div', { className: 'row', children: [jiraStatusBtn] }));
        }

        // --- Section 6: UI ---
        {
          const section = addSection('Интерфейс');
          const themeSelect = make('select', { className: 'select' });
          const themeLabels = { auto: 'Как в системе', light: 'Светлая', dark: 'Тёмная' };
          for (const value of ['auto', 'light', 'dark']) {
            themeSelect.appendChild(make('option', { text: themeLabels[value], attrs: { value } }));
          }
          const currentTheme = isPlainObject(draft.ui) && ['auto', 'light', 'dark'].includes(draft.ui.theme)
            ? draft.ui.theme
            : 'auto';
          themeSelect.value = currentTheme;
          themeSelect.addEventListener('change', () => {
            if (!isPlainObject(draft.ui)) draft.ui = { theme: 'auto' };
            draft.ui.theme = ['auto', 'light', 'dark'].includes(themeSelect.value)
              ? themeSelect.value
              : 'auto';
          });
          section.appendChild(field('Тема', themeSelect));
        }

        // --- Footer ---
        const saveErrorEl = make('div', { className: 'inline-error hidden' });
        footer.appendChild(saveErrorEl);
        footer.appendChild(make('div', { className: 'spacer' }));

        const cancelBtn = make('button', {
          className: 'btn',
          attrs: { type: 'button' },
          text: 'Отмена',
        });
        cancelBtn.addEventListener('click', () => close('cancel'));

        const saveBtn = make('button', {
          className: 'btn btn-primary',
          attrs: { type: 'button' },
          text: 'Сохранить',
        });
        let saving = false;
        saveBtn.addEventListener('click', async () => {
          if (saving) return;
          saving = true;
          saveBtn.disabled = true;
          saveErrorEl.classList.add('hidden');
          saveErrorEl.textContent = '';
          try {
            const payload = normalizeConfig(draft);
            const res = await callApi('configSet', payload);
            if (!res.ok) {
              const msg = 'Не удалось сохранить настройки: ' + errorMessage(res.error);
              saveErrorEl.textContent = msg;
              saveErrorEl.classList.remove('hidden');
              showToast(msg, 'error');
              return;
            }
            state.config = normalizeConfig(res.data);
            applyTheme();
            close('saved');
            showToast('Настройки сохранены.', 'ok');
            try {
              await afterConfigChanged();
            } catch (err) {
              showToast('Не удалось обновить данные: ' + errorMessage(err), 'error');
            }
          } catch (err) {
            const msg = 'Не удалось сохранить настройки: ' + errorMessage(err);
            saveErrorEl.textContent = msg;
            saveErrorEl.classList.remove('hidden');
            showToast(msg, 'error');
          } finally {
            saving = false;
            saveBtn.disabled = false;
          }
        });

        footer.appendChild(footerActions([cancelBtn, saveBtn]));
      },
    });

    if (modalEntry) state.settingsEntry = modalEntry;
    return modalEntry;
  }

  // ---------------------------------------------------------------------------
  // First-run wizard
  // ---------------------------------------------------------------------------

  function openWizard() {
    return openModal({
      title: 'Первичная настройка',
      size: 'md',
      closeOnBackdrop: false,
      onClose() {
        state.wizardShown = true;
        updateBanner();
      },
      build({ body, footer, close }) {
        const roots = Array.isArray(state.config.roots) ? state.config.roots.slice() : [];
        let saving = false;

        const wizard = make('div', { className: 'wizard' });
        body.appendChild(wizard);

        // Step 1: project folder
        const step1 = make('div', { className: 'wizard-step' });
        step1.appendChild(make('span', { className: 'field-label', text: '1. Папка проекта' }));
        step1.appendChild(make('div', {
          className: 'hint',
          text: 'Папка проекта, внутри которой лежат задачи (project/task/TICKET-1/).',
        }));
        const rootsEditor = buildRootsEditor({ list: roots });
        step1.appendChild(rootsEditor.container);
        step1.appendChild(buildAddRootRow(roots, rootsEditor.render));
        step1.appendChild(make('div', {
          className: 'hint',
          text: 'Промты и шаблоны уже встроены в приложение. Их можно изменить позже в настройках (кнопка «Открыть папку»).',
        }));
        wizard.appendChild(step1);

        const errorEl = make('div', { className: 'inline-error hidden' });
        function setError(msg) {
          if (msg) {
            errorEl.textContent = msg;
            errorEl.classList.remove('hidden');
          } else {
            errorEl.textContent = '';
            errorEl.classList.add('hidden');
          }
        }
        wizard.appendChild(errorEl);

        const guideBtn = make('button', {
          className: 'btn',
          attrs: { type: 'button' },
          text: 'Как это работает',
        });
        guideBtn.addEventListener('click', () => openGuide());
        footer.appendChild(guideBtn);
        footer.appendChild(make('div', { className: 'spacer' }));

        const skipBtn = make('button', {
          className: 'btn',
          attrs: { type: 'button' },
          text: 'Пропустить',
        });
        skipBtn.addEventListener('click', () => close('skip'));

        const saveBtn = make('button', {
          className: 'btn btn-primary',
          attrs: { type: 'button' },
          text: 'Сохранить и продолжить',
        });
        saveBtn.addEventListener('click', async () => {
          if (saving) return;
          const cleanRoots = roots.map((r) => String(r).trim()).filter(Boolean);
          if (!cleanRoots.length) {
            setError('Добавьте хотя бы одну папку проекта.');
            return;
          }
          saving = true;
          saveBtn.disabled = true;
          setError('');
          try {
            const next = normalizeConfig(cloneJson(state.config));
            next.roots = cleanRoots;
            const res = await callApi('configSet', next);
            if (!res.ok) {
              const msg = 'Не удалось сохранить настройки: ' + errorMessage(res.error);
              setError(msg);
              showToast(msg, 'error');
              return;
            }
            state.config = normalizeConfig(res.data);
            applyTheme();
            close('saved');
            showToast('Настройки сохранены.', 'ok');
            try {
              await afterConfigChanged();
            } catch (err) {
              showToast('Не удалось обновить данные: ' + errorMessage(err), 'error');
            }
          } catch (err) {
            const msg = 'Не удалось сохранить настройки: ' + errorMessage(err);
            setError(msg);
            showToast(msg, 'error');
          } finally {
            saving = false;
            saveBtn.disabled = false;
          }
        });

        footer.appendChild(footerActions([skipBtn, saveBtn]));
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Guide
  // ---------------------------------------------------------------------------

  function openGuide() {
    const pages = (typeof window !== 'undefined' && Array.isArray(window.GUIDE_PAGES))
      ? window.GUIDE_PAGES.filter(isPlainObject)
      : [];
    if (!pages.length) {
      showToast('Руководство недоступно.', 'error');
      return null;
    }
    let current = 0;

    return openModal({
      title: 'Как это работает',
      size: 'lg',
      build({ body, footer, close, entry }) {
        const layout = make('div', { className: 'guide-layout' });
        const toc = make('div', { className: 'guide-toc' });
        const content = make('div', { className: 'guide-content' });
        layout.appendChild(toc);
        layout.appendChild(content);
        body.appendChild(layout);

        function renderToc() {
          clear(toc);
          pages.forEach((page, i) => {
            const btn = make('button', {
              className: 'guide-toc-btn' + (i === current ? ' active' : ''),
              attrs: { type: 'button' },
              text: page.title || '',
            });
            btn.addEventListener('click', () => {
              goTo(i);
            });
            toc.appendChild(btn);
          });
        }

        function renderContent() {
          clear(content);
          const page = isPlainObject(pages[current]) ? pages[current] : {};
          content.appendChild(make('h3', { className: 'guide-title', text: page.title || '' }));
          const blocks = Array.isArray(page.blocks) ? page.blocks : [];
          for (const block of blocks) {
            if (!isPlainObject(block)) continue;
            const type = ['p', 'example', 'remember'].includes(block.type) ? block.type : 'p';
            content.appendChild(make('div', {
              className: 'guide-block guide-' + type,
              text: typeof block.text === 'string' ? block.text : '',
            }));
          }
          if (typeof page.svg === 'string' && page.svg.trim()) {
            try {
              const parsed = new DOMParser().parseFromString('<div>' + page.svg + '</div>', 'text/html');
              const svgEl = parsed && parsed.body ? parsed.body.querySelector('svg') : null;
              if (svgEl) {
                const wrap = make('div', { className: 'guide-svg' });
                wrap.appendChild(document.importNode(svgEl, true));
                content.appendChild(wrap);
              }
            } catch (err) {
              console.error(err);
            }
          }
        }

        const prevBtn = make('button', {
          className: 'btn btn-sm',
          attrs: { type: 'button' },
          text: 'Назад',
        });
        const indicator = make('span', { className: 'guide-page-indicator' });
        const nextBtn = make('button', {
          className: 'btn btn-sm btn-primary',
          attrs: { type: 'button' },
          text: 'Далее',
        });
        const closeBtn = make('button', {
          className: 'btn',
          attrs: { type: 'button' },
          text: 'Закрыть',
        });
        closeBtn.addEventListener('click', () => close('close'));

        function updateNav() {
          prevBtn.disabled = current === 0;
          indicator.textContent = 'стр. ' + (current + 1) + ' из ' + pages.length;
          nextBtn.textContent = current >= pages.length - 1 ? 'Понятно, к задачам' : 'Далее';
        }

        function goTo(index) {
          if (index < 0 || index >= pages.length) return;
          current = index;
          renderToc();
          renderContent();
          updateNav();
        }

        prevBtn.addEventListener('click', () => goTo(current - 1));
        nextBtn.addEventListener('click', () => {
          if (current < pages.length - 1) goTo(current + 1);
          else close('done');
        });

        renderToc();
        renderContent();
        updateNav();

        footer.appendChild(prevBtn);
        footer.appendChild(indicator);
        footer.appendChild(nextBtn);
        footer.appendChild(make('div', { className: 'spacer' }));
        footer.appendChild(footerActions([closeBtn]));

        entry.onKey = (evt) => {
          if (!evt) return false;
          if (evt.key === 'ArrowLeft') {
            if (current > 0) goTo(current - 1);
            return true;
          }
          if (evt.key === 'ArrowRight') {
            if (current < pages.length - 1) goTo(current + 1);
            return true;
          }
          return false;
        };
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Init and boot
  // ---------------------------------------------------------------------------

  let initialized = false;

  async function reloadAll() {
    const [configRes, pathsRes, calRes, jiraRes, runsRes] = await Promise.all([
      callApi('configGet'),
      callApi('appPaths'),
      callApi('zedGetCalibration'),
      callApi('jiraStatus'),
      callApi('runsActive'),
    ]);
    if (configRes.ok) state.config = normalizeConfig(configRes.data);
    if (pathsRes.ok) state.paths = isPlainObject(pathsRes.data) ? pathsRes.data : state.paths;
    if (calRes.ok) state.calibration = normalizeCalibration(calRes.data);
    if (jiraRes.ok) state.jiraStatus = normalizeJiraStatus(jiraRes.data);
    if (runsRes.ok && Array.isArray(runsRes.data)) applyActiveRuns(runsRes.data);
    applyTheme();
    renderRootSelect();
    updateBanner();
    await refreshTickets();
    await refreshActiveRuns();
    if (state.paths && state.paths.needsSetup && !state.wizardShown) {
      state.wizardShown = true;
      openWizard();
    }
  }

  function bindClick(id, handler) {
    const el = byId(id);
    if (!el) return;
    el.addEventListener('click', (evt) => {
      try {
        const res = handler(evt);
        if (res && typeof res.catch === 'function') {
          res.catch((err) => console.error(err));
        }
      } catch (err) {
        console.error(err);
      }
    });
  }

  async function init() {
    if (initialized) return;
    initialized = true;

    window.addEventListener('keydown', onGlobalKeydown);

    const mq = typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null;
    if (mq) {
      const onChange = () => applyTheme();
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange);
      else if (typeof mq.addListener === 'function') mq.addListener(onChange);
    }

    bindClick('refresh-btn', async () => {
      try {
        await refreshTickets();
        await refreshActiveRuns();
        await refreshBranch();
        showToast('Обновлено.', 'ok');
      } catch (err) {
        showToast('Не удалось обновить: ' + errorMessage(err), 'error');
      }
    });
    bindClick('guide-btn', () => { openGuide(); });
    bindClick('settings-btn', () => { openSettings(); });
    bindClick('new-task-btn', () => { openNewTask(); });
    bindClick('banner-setup-btn', () => {
      const roots = Array.isArray(state.config.roots)
        ? state.config.roots.filter((r) => typeof r === 'string' && r.trim())
        : [];
      const needs = Boolean(state.paths && state.paths.needsSetup);
      if (needs && !roots.length) openWizard();
      else openSettings();
    });
    bindClick('banner-guide-btn', () => { openGuide(); });

    const rootSelect = byId('root-select');
    if (rootSelect) {
      rootSelect.addEventListener('change', () => {
        const value = rootSelect.value;
        if (value === ROOT_ACTION_ADD) {
          addProjectFromPicker().catch((err) => {
            showToast('Не удалось добавить проект: ' + errorMessage(err), 'error');
            renderRootSelect();
          });
          return;
        }
        if (value === ROOT_ACTION_MANAGE) {
          renderRootSelect();
          openSettings();
          return;
        }
        switchActiveRoot(value).catch((err) => {
          showToast('Не удалось переключить проект: ' + errorMessage(err), 'error');
        });
      });
    }

    const searchInput = byId('search-input');
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        state.filters.search = searchInput.value;
        renderBoard();
      });
    }

    if (window.api && typeof window.api.onEvent === 'function') {
      try {
        window.api.onEvent(handleEvent);
      } catch (err) {
        console.error(err);
      }
    }

    try {
      await reloadAll();
    } catch (err) {
      showToast('Не удалось инициализировать приложение: ' + errorMessage(err), 'error');
    }
  }

  function boot() {
    init().catch((err) => {
      console.error(err);
      showToast('Не удалось запустить приложение: ' + errorMessage(err), 'error');
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
