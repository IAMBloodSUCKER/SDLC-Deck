'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const childProcess = require('child_process');

const { AppError } = require('./errors');
const {
  DEFAULT_CONFIG,
  clone,
  loadConfig,
  saveConfig,
  needsSetup,
  ensureDir,
} = require('./config');
const {
  validateTicketId,
  buildTicket,
  listTickets: scanTickets,
  findTicketRoot,
  readArtifact,
  getTemplatesInfo,
  artifactPathFor,
  ARTIFACT_WHITELIST,
  ARTIFACT_KEYS,
  safeTaskDir,
  MAX_ARTIFACT_BYTES,
  validateArtifactName,
} = require('./scanner');
const {
  MAX_PROMPT_BYTES,
  detectDir,
  listPromptFiles,
  buildPrompt,
} = require('./prompt');
const { getStage, STAGE_IDS } = require('./status');
const { appendEvent, getOverrides, getHistory: readHistory } = require('./history');
const { createSessionsStore } = require('./sessions');
const { createStateStore } = require('./state');
const { createRunner } = require('./runner');
const { createPipeline } = require('./pipeline');
const { renderReport, renderReportHtml, writeReport, writeReportPdf } = require('./report');
const zedModule = require('./runners/zed');
const opencodeModule = require('./runners/opencode');
const clipboardModule = require('./runners/clipboard');
const { createJiraClient } = require('./jira');

const OVERRIDE_STATUSES = ['not_started', 'ready', 'done', 'returned', 'blocked'];
const MAX_NOTE_LENGTH = 500;

const LEGACY_DEFAULT_BRIEF = [
  '# Бриф задачи <TICKET>',
  '',
  '## Цель',
  'Кратко опиши, что нужно сделать.',
  '',
  '## Контекст',
  'Ссылка на источник задачи: <ссылка>',
  '',
  '## Пункт 1',
  'Опиши требования.',
  '',
  '## Критерии готовности',
  '- [ ] ...',
  '',
].join('\n');

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isDirectory(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function copyDirSync(src, dst) {
  try {
    fs.mkdirSync(dst, { recursive: true });
  } catch {
    return;
  }
  let entries;
  try {
    entries = fs.readdirSync(src);
  } catch {
    return;
  }
  for (const name of entries) {
    const from = path.join(src, name);
    const to = path.join(dst, name);
    let st;
    try {
      st = fs.statSync(from);
    } catch {
      continue;
    }
    try {
      if (st.isDirectory()) copyDirSync(from, to);
      else if (st.isFile()) {
        if (fs.existsSync(to)) continue;
        fs.writeFileSync(to, fs.readFileSync(from));
      }
    } catch {
      // Best-effort; continue merging other entries.
    }
  }
}

function seedDir(source, target) {
  if (!source || !target) return;
  try {
    if (path.resolve(source) === path.resolve(target)) return;
    copyDirSync(source, target);
  } catch {
    // Seeding is best-effort; bundled sources remain available as fallback.
  }
}

function normalizeBriefText(text) {
  let value = String(text);
  if (value.charCodeAt(0) === 0xfeff) value = value.slice(1);
  return value.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
}

function migrateDefaultBrief(targetDir, bundledTemplatesDir) {
  if (!targetDir || !bundledTemplatesDir) return;
  try {
    if (path.resolve(targetDir) === path.resolve(bundledTemplatesDir)) return;
  } catch {
    return;
  }
  const target = path.join(targetDir, 'brief.md');
  const source = path.join(bundledTemplatesDir, 'brief.md');
  try {
    if (!fs.statSync(target).isFile()) return;
    if (!fs.statSync(source).isFile()) return;
    const current = fs.readFileSync(target, 'utf8');
    if (normalizeBriefText(current) !== normalizeBriefText(LEGACY_DEFAULT_BRIEF)) return;
    fs.writeFileSync(target, fs.readFileSync(source));
  } catch {
    // Migration is best-effort; custom briefs must not be touched.
  }
}

function createCore(options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const deps = isPlainObject(opts.deps) ? opts.deps : {};

  const rawConfigPath = typeof opts.configPath === 'string' ? opts.configPath.trim() : '';
  const configPath = rawConfigPath ? path.resolve(rawConfigPath) : '';

  let dataDir;
  if (typeof opts.dataDir === 'string' && opts.dataDir.trim()) {
    dataDir = path.resolve(opts.dataDir.trim());
  } else if (configPath) {
    dataDir = path.dirname(configPath);
  } else {
    dataDir = path.join(os.tmpdir(), 'sdlc-deck');
  }

  const tmpDir = typeof opts.tmpDir === 'string' && opts.tmpDir.trim()
    ? path.resolve(opts.tmpDir.trim())
    : path.join(dataDir, 'tmp');

  const rawSearchDirs = Array.isArray(opts.searchDirs) ? opts.searchDirs : [];
  const searchDirs = [];
  for (const dir of rawSearchDirs) {
    if (typeof dir !== 'string' || !dir.trim()) continue;
    const resolved = path.resolve(dir.trim());
    if (!searchDirs.includes(resolved)) searchDirs.push(resolved);
  }

  const userPromptsDir = path.join(dataDir, 'prompts');
  const userTemplatesDir = path.join(dataDir, 'templates');
  const bundledTemplatesDir = detectDir('templates', searchDirs);
  seedDir(detectDir('prompts', searchDirs), userPromptsDir);
  seedDir(bundledTemplatesDir, userTemplatesDir);
  migrateDefaultBrief(userTemplatesDir, bundledTemplatesDir);

  const env = opts.env && typeof opts.env === 'object' ? opts.env : process.env;
  const platform = typeof opts.platform === 'string' ? opts.platform : process.platform;
  const watch = opts.watch === true;

  const eventsFile = path.join(dataDir, 'events.jsonl');
  const sessionsFile = path.join(dataDir, 'sessions.json');
  const stateFile = path.join(dataDir, 'state.json');
  const logsDir = path.join(dataDir, 'logs');

  const sessions = createSessionsStore(sessionsFile);
  const state = createStateStore(stateFile);

  const selectDirectoryFn = typeof opts.selectDirectory === 'function'
    ? opts.selectDirectory
    : (typeof deps.selectDirectory === 'function' ? deps.selectDirectory : null);
  const openPathFn = typeof opts.openPath === 'function'
    ? opts.openPath
    : (typeof deps.openPath === 'function' ? deps.openPath : null);
  const revealPathFn = typeof opts.revealPath === 'function'
    ? opts.revealPath
    : (typeof deps.revealPath === 'function' ? deps.revealPath : null);
  const selectFilesFn = typeof opts.selectFiles === 'function'
    ? opts.selectFiles
    : (typeof deps.selectFiles === 'function' ? deps.selectFiles : null);
  const renderPdfFn = typeof opts.renderPdf === 'function'
    ? opts.renderPdf
    : (typeof deps.renderPdf === 'function' ? deps.renderPdf : null);

  // ---------------------------------------------------------------------------
  // Event bus
  // ---------------------------------------------------------------------------
  const listeners = new Set();

  function onEvent(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }

  function emitEvent(type, payload) {
    const base = payload && typeof payload === 'object' ? payload : {};
    const envelope = { ...base, type };
    for (const fn of Array.from(listeners)) {
      try {
        fn(envelope);
      } catch {
        // Listener failures must not break core operations.
      }
    }
    return envelope;
  }

  // ---------------------------------------------------------------------------
  // Config
  // ---------------------------------------------------------------------------
  let config = loadConfig({ configPath });
  if (typeof config.templatesDir === 'string' && config.templatesDir.trim()) {
    migrateDefaultBrief(path.resolve(config.templatesDir.trim()), bundledTemplatesDir);
  }

  function ensureAllDirs() {
    const dirs = [
      dataDir,
      tmpDir,
      logsDir,
      userPromptsDir,
      userTemplatesDir,
      path.join(userTemplatesDir, 'artifacts'),
    ];
    if (configPath) dirs.push(path.dirname(configPath));
    if (typeof config.promptsDir === 'string' && config.promptsDir.trim()) {
      dirs.push(path.resolve(config.promptsDir.trim()));
    }
    if (typeof config.templatesDir === 'string' && config.templatesDir.trim()) {
      const templatesDir = path.resolve(config.templatesDir.trim());
      dirs.push(templatesDir, path.join(templatesDir, 'artifacts'));
    }
    for (const dir of dirs) {
      try {
        ensureDir(dir);
      } catch {
        // Best-effort; a missing data directory must not block startup.
      }
    }
    for (const root of configuredRoots()) {
      if (!isDirectory(root)) continue;
      try {
        ensureDir(path.join(root, 'task'));
      } catch {
        // Best-effort; project roots can be read-only.
      }
    }
  }

  ensureAllDirs();

  function getConfig() {
    return clone(config);
  }

  function configuredRoots() {
    const roots = Array.isArray(config.roots) ? config.roots : [];
    const out = [];
    for (const root of roots) {
      if (typeof root !== 'string' || !root.trim()) continue;
      const resolved = path.resolve(root.trim());
      if (!out.includes(resolved)) out.push(resolved);
    }
    return out;
  }

  function findExec(command) {
    const fn = typeof deps.findExecutable === 'function'
      ? deps.findExecutable
      : opencodeModule.resolveOpenCodeExecutable;
    try {
      const found = fn(command, { env, platform });
      return typeof found === 'string' && found ? found : null;
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // Agents
  // ---------------------------------------------------------------------------
  function computeAgentsStatus() {
    const zedCfg = isPlainObject(config.zed) ? config.zed : {};
    const ocCfg = isPlainObject(config.opencode) ? config.opencode : {};
    const zedCommand = typeof zedCfg.command === 'string' && zedCfg.command.trim()
      ? zedCfg.command.trim()
      : 'zed';
    const opencodeCommand = typeof ocCfg.command === 'string' && ocCfg.command.trim()
      ? ocCfg.command.trim()
      : 'opencode';
    const zedFound = findExec(zedCommand);
    const opencodeFound = findExec(opencodeCommand);
    return {
      zed: {
        command: zedCommand,
        found: Boolean(zedFound),
        path: zedFound || null,
        message: zedFound ? 'Найден' : 'Zed не найден. Укажите путь в настройках.',
        version: null,
      },
      opencode: {
        command: opencodeCommand,
        found: Boolean(opencodeFound),
        path: opencodeFound || null,
        mode: ocCfg.mode === 'server' ? 'server' : 'cli',
        message: opencodeFound ? 'Найден' : 'OpenCode не найден, укажите путь в настройках.',
        version: null,
      },
      checkedAt: new Date().toISOString(),
    };
  }

  let agentsCache = computeAgentsStatus();

  function agentsStatus() {
    return clone(agentsCache);
  }

  function probeVersion(spawnFn, exePath) {
    return new Promise((resolve) => {
      let child;
      try {
        child = spawnFn(exePath, ['--version'], {
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch {
        resolve(null);
        return;
      }
      if (!child || typeof child.on !== 'function') {
        resolve(null);
        return;
      }
      let out = '';
      let settled = false;
      let timer = null;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(value);
      };
      const collect = (chunk) => {
        if (out.length < 400) out += String(chunk);
      };
      if (child.stdout && typeof child.stdout.on === 'function') child.stdout.on('data', collect);
      if (child.stderr && typeof child.stderr.on === 'function') child.stderr.on('data', collect);
      child.on('error', () => finish(null));
      child.on('close', () => {
        const text = out.trim().slice(0, 200);
        finish(text || null);
      });
      timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // ignore
        }
        finish(null);
      }, 1500);
      if (timer && typeof timer.unref === 'function') timer.unref();
    });
  }

  async function agentsCheck() {
    const spawnFn = typeof deps.spawn === 'function' ? deps.spawn : childProcess.spawn;
    const base = computeAgentsStatus();
    const zedVersion = base.zed.found && base.zed.path
      ? await probeVersion(spawnFn, base.zed.path)
      : null;
    const opencodeVersion = base.opencode.found && base.opencode.path
      ? await probeVersion(spawnFn, base.opencode.path)
      : null;
    agentsCache = {
      zed: { ...base.zed, version: zedVersion },
      opencode: { ...base.opencode, version: opencodeVersion },
      checkedAt: new Date().toISOString(),
    };
    emitEvent('agent-status', clone(agentsCache));
    return clone(agentsCache);
  }

  // ---------------------------------------------------------------------------
  // Runner
  // ---------------------------------------------------------------------------
  const runner = createRunner({
    getConfig: () => config,
    resolveRoot: (id) => findTicketRoot(configuredRoots(), id),
    getPaths,
    sessions,
    spawn: deps.spawn,
    findExecutable: typeof deps.findExecutable === 'function'
      ? deps.findExecutable
      : opencodeModule.resolveOpenCodeExecutable,
    platform,
    env,
    now: deps.now,
    random: deps.random,
    isCalibrated: () => state.getZedCalibration().confirmed === true,
    deliverZed: typeof deps.deliverZed === 'function' ? deps.deliverZed : zedModule.deliverZed,
    journal: (event) => {
      try {
        appendEvent(eventsFile, event);
      } catch {
        // Journal failures must not break runs.
      }
    },
    emit: (type, payload) => emitEvent(type, payload),
    clipboard: (typeof deps.clipboard === 'function'
      || (deps.clipboard && typeof deps.clipboard.writeClipboard === 'function'))
      ? deps.clipboard
      : undefined,
    runDriver: deps.runDriver,
    scriptPath: deps.scriptPath,
  });

  async function regenerateReport(root, id, ticket) {
    try {
      if (!root) return null;
      const texts = {};
      for (const name of ARTIFACT_WHITELIST) {
        const key = ARTIFACT_KEYS[name];
        if (!key) continue;
        try {
          const res = readArtifact(root, id, name);
          if (res && typeof res.content === 'string') texts[key] = res.content;
        } catch {
          // Artifact may be absent or unreadable; report tolerates gaps.
        }
      }
      let branch = '';
      try {
        const br = await projectBranch({});
        if (br && typeof br.branch === 'string') branch = br.branch;
        else if (br && br.detached) branch = 'detached';
      } catch {
        branch = '';
      }
      let t = ticket && typeof ticket === 'object' ? ticket : null;
      if (!t) {
        try {
          t = buildTicket(root, id, { activeStage: runner.activeStageForTicket(id) });
        } catch {
          t = null;
        }
      }
      const reportParams = {
        ticket: t || id,
        stages: t && Array.isArray(t.stages) ? t.stages : [],
        artifactsTexts: texts,
        branch,
        date: new Date().toISOString().slice(0, 10),
      };
      const content = renderReport(reportParams);
      const res = writeReport(root, id, content);
      if (typeof renderPdfFn !== 'function') {
        return { ...res, pdfPath: null, pdfWritten: false, pdfError: 'unavailable' };
      }
      try {
        const html = renderReportHtml(reportParams);
        const pdf = await renderPdfFn(html);
        if (!Buffer.isBuffer(pdf) && !(pdf instanceof Uint8Array)) {
          throw new Error('PDF renderer returned no data');
        }
        const pdfRes = writeReportPdf(root, id, Buffer.from(pdf));
        return { ...res, pdfPath: pdfRes.path, pdfWritten: pdfRes.written, pdfError: null };
      } catch (err) {
        return {
          ...res,
          pdfPath: null,
          pdfWritten: false,
          pdfError: err && err.message ? err.message : String(err),
        };
      }
    } catch {
      return null;
    }
  }

  const pipeline = createPipeline({
    runner,
    getConfig: () => config,
    resolveRoot: (id) => {
      try {
        return findTicketRoot(configuredRoots(), id);
      } catch {
        return null;
      }
    },
    buildTicket,
    validateTicketId,
    getStage,
    emit: (type, payload) => emitEvent(type, payload),
    regenerateReport: (root, id, t) => regenerateReport(root, id, t),
    now: deps.now,
    sleep: deps.sleep,
    options: deps.pipelineOptions,
  });

  // ---------------------------------------------------------------------------
  // Paths
  // ---------------------------------------------------------------------------
  function effectivePromptsDir() {
    const cfg = typeof config.promptsDir === 'string' ? config.promptsDir.trim() : '';
    if (cfg) return path.resolve(cfg);
    if (isDirectory(userPromptsDir)) return userPromptsDir;
    return detectDir('prompts', searchDirs) || null;
  }

  function effectiveTemplatesDir() {
    const cfg = typeof config.templatesDir === 'string' ? config.templatesDir.trim() : '';
    if (cfg) return path.resolve(cfg);
    if (isDirectory(userTemplatesDir)) return userTemplatesDir;
    return detectDir('templates', searchDirs) || null;
  }

  function artifactTemplatesDir() {
    const templatesDir = effectiveTemplatesDir();
    if (templatesDir) {
      const dir = path.join(templatesDir, 'artifacts');
      if (isDirectory(dir)) return dir;
    }
    const detected = detectDir('templates', searchDirs);
    if (detected) {
      const dir = path.join(detected, 'artifacts');
      if (isDirectory(dir)) return dir;
    }
    return null;
  }

  function getPaths() {
    const promptsDir = effectivePromptsDir();
    const templatesDir = effectiveTemplatesDir();
    return {
      configPath,
      dataDir,
      eventsFile,
      sessionsFile,
      stateFile,
      logsDir,
      tmpDir,
      searchDirs: searchDirs.slice(),
      promptsDir,
      templatesDir,
      templates: getTemplatesInfo(templatesDir),
      needsSetup: needsSetup(config, {
        promptsDir: promptsDir || null,
        templatesDir: templatesDir || null,
      }),
    };
  }

  function setConfig(raw) {
    const candidate = isPlainObject(raw) && isPlainObject(raw.config) ? raw.config : raw;
    if (!isPlainObject(candidate)) {
      throw new AppError('invalid_args', 'Некорректные аргументы.');
    }
    const saved = saveConfig({ configPath, config: candidate });
    config = clone(saved);
    ensureAllDirs();
    agentsCache = computeAgentsStatus();
    emitEvent('agent-status', clone(agentsCache));
    restartWatchers();
    return clone(config);
  }

  // ---------------------------------------------------------------------------
  // Jira
  // ---------------------------------------------------------------------------
  function jiraClient() {
    return createJiraClient({
      config,
      env,
      fetch: typeof deps.fetch === 'function' ? deps.fetch : globalThis.fetch,
    });
  }

  function jiraStatus() {
    return jiraClient().status();
  }

  async function jiraIssues() {
    const client = jiraClient();
    return client.getBoardIssues();
  }

  async function jiraIssue(key) {
    const client = jiraClient();
    return client.getIssue(key);
  }

  async function jiraTransitions(key) {
    const client = jiraClient();
    return client.getTransitions(key);
  }

  async function jiraTransition(args = {}) {
    const a = isPlainObject(args) ? args : {};
    const client = jiraClient();
    const key = a.key;
    let transitionId = a.transitionId;
    if ((transitionId === undefined || transitionId === null || transitionId === '')
      && a.stage !== undefined && a.stage !== null && a.stage !== '') {
      const trs = await client.getTransitions(key);
      const match = client.findTransitionForStage(a.stage, trs);
      if (!match) {
        throw new AppError(
          'jira_transition_not_found',
          'Jira недоступна: переход для этапа не найден в statusMap.',
        );
      }
      transitionId = match.id;
    }
    if (transitionId === undefined || transitionId === null || transitionId === '') {
      throw new AppError('invalid_args', 'Не указан переход или этап.');
    }
    const result = await client.transitionIssue({ key, transitionId });
    return { ok: true, key, transitionId, result };
  }

  async function jiraComment(args = {}) {
    const a = isPlainObject(args) ? args : {};
    const client = jiraClient();
    return client.addComment({ key: a.key, text: a.text });
  }

  // ---------------------------------------------------------------------------
  // Tickets
  // ---------------------------------------------------------------------------
  function resolveRootArg(rootArg) {
    const roots = configuredRoots();
    if (!roots.length) {
      throw new AppError('root_not_allowed', 'Корни проектов не настроены.');
    }
    if (rootArg !== undefined && rootArg !== null && rootArg !== '') {
      if (typeof rootArg !== 'string' || !rootArg.trim()) {
        throw new AppError('root_not_allowed', 'Папка проекта не входит в настроенные корни.');
      }
      const resolved = path.resolve(rootArg.trim());
      const matches = roots.some((root) => root === resolved
        || (platform === 'win32' && root.toLowerCase() === resolved.toLowerCase()));
      if (!matches) {
        throw new AppError('root_not_allowed', 'Папка проекта не входит в настроенные корни.');
      }
      return resolved;
    }
    for (const root of roots) {
      try {
        if (fs.statSync(root).isDirectory()) return root;
      } catch {
        // continue
      }
    }
    return roots[0];
  }

  function projectBranch(args = {}) {
    const a = isPlainObject(args) ? args : {};
    const roots = configuredRoots();
    if (!roots.length) return { branch: null, detached: false, root: null };
    let root;
    try {
      root = resolveRootArg(a.root);
    } catch (err) {
      if (err instanceof AppError && err.code === 'root_not_allowed') {
        return { branch: null, detached: false, root: null };
      }
      throw err;
    }
    const spawnFn = typeof deps.spawn === 'function' ? deps.spawn : childProcess.spawn;
    return new Promise((resolve) => {
      let settled = false;
      let out = '';
      let timer = null;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(result);
      };
      let child;
      try {
        child = spawnFn('git', ['-C', root, '--no-pager', 'rev-parse', '--abbrev-ref', 'HEAD'], {
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch {
        finish({ branch: null, detached: false, root });
        return;
      }
      if (!child || typeof child.on !== 'function') {
        finish({ branch: null, detached: false, root });
        return;
      }
      timer = setTimeout(() => {
        try {
          if (typeof child.kill === 'function') child.kill();
        } catch {
          // ignore
        }
        finish({ branch: null, detached: false, root });
      }, 3000);
      if (typeof timer.unref === 'function') timer.unref();
      if (child.stdout && typeof child.stdout.on === 'function') {
        child.stdout.on('data', (chunk) => {
          if (out.length < 4096) out += String(chunk);
        });
      }
      if (child.stderr && typeof child.stderr.on === 'function') {
        child.stderr.on('data', () => {});
      }
      child.on('error', () => {
        finish({ branch: null, detached: false, root });
      });
      child.on('close', (code) => {
        if (code !== 0) {
          finish({ branch: null, detached: false, root });
          return;
        }
        const branch = String(out).trim().split(/\r?\n/)[0].trim();
        if (!branch) {
          finish({ branch: null, detached: false, root });
          return;
        }
        if (branch === 'HEAD') {
          finish({ branch: null, detached: true, root });
          return;
        }
        finish({ branch, detached: false, root });
      });
    });
  }

  function listTickets(args = {}) {
    const a = isPlainObject(args) ? args : {};
    const root = resolveRootArg(a.root);
    return scanTickets(root, {
      activeStage: (id) => runner.activeStageForTicket(id),
    });
  }

  function validateTemplateName(args) {
    if (args.template === undefined || args.template === null || args.template === '') {
      return 'brief.md';
    }
    if (typeof args.template !== 'string') {
      throw new AppError('invalid_args', 'Некорректное имя шаблона.');
    }
    const raw = args.template.trim();
    if (!raw
      || raw === '.'
      || raw === '..'
      || raw.includes('/')
      || raw.includes('\\')
      || raw.includes('\0')
      || raw.startsWith('.')
      || path.basename(raw) !== raw) {
      throw new AppError('invalid_args', 'Некорректное имя шаблона.');
    }
    return raw;
  }

  function resolveTemplateName(raw) {
    if (raw === undefined || raw === null || raw === '') return 'brief.md';
    return validateTemplateName({ template: raw });
  }

  function templateDirOrThrow() {
    const templatesDir = effectiveTemplatesDir();
    if (!templatesDir) {
      throw new AppError('template_not_found', 'Папка шаблонов не найдена.');
    }
    return templatesDir;
  }

  function readTemplate(args = {}) {
    const a = isPlainObject(args) ? args : {};
    const rawName = a.name !== undefined ? a.name : a.template;
    const name = resolveTemplateName(rawName);
    const templatesDir = templateDirOrThrow();
    const filePath = path.join(templatesDir, name);
    let st;
    try {
      st = fs.statSync(filePath);
    } catch {
      st = null;
    }
    if (!st || !st.isFile()) {
      throw new AppError('template_not_found', `Шаблон ${name} не найден.`);
    }
    let content;
    try {
      content = fs.readFileSync(filePath, 'utf8');
    } catch {
      throw new AppError('template_not_found', `Не удалось прочитать шаблон ${name}.`);
    }
    const size = Buffer.byteLength(content, 'utf8');
    if (size > MAX_PROMPT_BYTES) {
      throw new AppError('template_too_large', 'Шаблон превышает допустимый размер 2 МБ.');
    }
    return {
      name,
      path: filePath,
      dir: templatesDir,
      content,
      size,
      mtime: typeof st.mtimeMs === 'number' ? st.mtimeMs : null,
    };
  }

  function revealTemplate(args = {}) {
    const a = isPlainObject(args) ? args : {};
    const rawName = a.name !== undefined ? a.name : a.template;
    const hasName = rawName !== undefined && rawName !== null && rawName !== '';
    const templatesDir = templateDirOrThrow();
    let target;
    let name = null;
    if (hasName) {
      name = resolveTemplateName(rawName);
      target = path.join(templatesDir, name);
      let st;
      try {
        st = fs.statSync(target);
      } catch {
        st = null;
      }
      if (!st || !st.isFile()) {
        throw new AppError('template_not_found', `Шаблон ${name} не найден.`);
      }
    } else {
      if (!isDirectory(templatesDir)) {
        throw new AppError('path_not_found', 'Папка шаблонов не найдена.');
      }
      target = templatesDir;
    }
    const fn = typeof a.revealPath === 'function' ? a.revealPath : revealPathFn;
    if (typeof fn !== 'function') {
      throw new AppError('open_unavailable', 'Показ расположения файла недоступен.');
    }
    try {
      fn(target);
    } catch (err) {
      throw new AppError(
        'open_failed',
        `Не удалось показать расположение: ${err && err.message ? err.message : String(err)}`,
      );
    }
    return { ok: true, path: target, dir: templatesDir, name };
  }

  function importTemplate(args = {}) {
    const a = isPlainObject(args) ? args : {};
    const sourceRaw = a.sourcePath;
    if (typeof sourceRaw !== 'string' || !sourceRaw.trim()) {
      throw new AppError('invalid_args', 'Не указан файл шаблона.');
    }
    const sourcePath = path.resolve(sourceRaw.trim());
    let st;
    try {
      st = fs.statSync(sourcePath);
    } catch {
      st = null;
    }
    if (!st || !st.isFile()) {
      throw new AppError('path_not_found', 'Файл шаблона не найден.');
    }
    const base = path.basename(sourcePath);
    if (
      !base
      || base.startsWith('.')
      || base.includes('\0')
      || /[\\/]/.test(base)
      || base.length <= 3
      || path.extname(base).toLowerCase() !== '.md'
    ) {
      throw new AppError('invalid_args', 'Шаблон должен быть markdown-файлом (.md).');
    }
    let text;
    try {
      text = fs.readFileSync(sourcePath, 'utf8');
    } catch {
      throw new AppError('path_not_found', 'Не удалось прочитать файл шаблона.');
    }
    if (Buffer.byteLength(text, 'utf8') > MAX_PROMPT_BYTES) {
      throw new AppError('template_too_large', 'Шаблон превышает допустимый размер 2 МБ.');
    }
    const templatesDir = effectiveTemplatesDir() || userTemplatesDir;
    try {
      fs.mkdirSync(templatesDir, { recursive: true });
    } catch {
      throw new AppError('write_failed', 'Не удалось создать папку шаблонов.');
    }
    const dest = path.join(templatesDir, base);
    if (path.resolve(sourcePath) !== path.resolve(dest) && fs.existsSync(dest)) {
      throw new AppError('conflict', `Шаблон с именем ${base} уже существует.`);
    }
    try {
      fs.writeFileSync(dest, text, 'utf8');
    } catch {
      throw new AppError('write_failed', `Не удалось сохранить шаблон ${base}.`);
    }
    return {
      ok: true,
      name: base,
      path: dest,
      dir: templatesDir,
      templates: getTemplatesInfo(templatesDir).templates,
    };
  }

  async function selectFiles(optsArg = {}) {
    const a = isPlainObject(optsArg) ? optsArg : {};
    const fn = typeof a.selectFiles === 'function' ? a.selectFiles : selectFilesFn;
    if (typeof fn !== 'function') {
      throw new AppError('dialog_unavailable', 'Диалог выбора файлов недоступен.');
    }
    const result = await fn(a);
    if (typeof result === 'string' && result) return [result];
    if (!Array.isArray(result)) return [];
    const out = [];
    for (const item of result) {
      if (typeof item === 'string' && item) out.push(item);
    }
    return out;
  }

  function createTicket(args = {}) {
    const a = isPlainObject(args) ? args : {};
    const id = a.id;
    validateTicketId(id);
    const root = resolveRootArg(a.root);
    const templateName = validateTemplateName(a);
    let briefContent;
    if (a.briefContent !== undefined && a.briefContent !== null) {
      if (typeof a.briefContent !== 'string') {
        throw new AppError('invalid_args', 'Некорректное содержимое брифа.');
      }
      if (Buffer.byteLength(a.briefContent, 'utf8') > MAX_PROMPT_BYTES) {
        throw new AppError('brief_too_large', 'Бриф превышает допустимый размер 2 МБ.');
      }
      if (a.briefContent.trim()) briefContent = a.briefContent;
    }
    const taskDir = path.join(root, 'task', id);
    let exists = false;
    try {
      exists = fs.statSync(taskDir).isDirectory();
    } catch {
      exists = false;
    }
    if (exists) {
      throw new AppError('conflict', `Задача ${id} уже существует.`);
    }
    fs.mkdirSync(taskDir, { recursive: true });

    const cfgTemplates = effectiveTemplatesDir() || '';
    const templatePath = cfgTemplates ? path.join(cfgTemplates, templateName) : '';
    const targetBrief = path.join(taskDir, 'brief.md');
    if (briefContent !== undefined) {
      try {
        fs.writeFileSync(targetBrief, briefContent.split('<TICKET>').join(id), 'utf8');
      } catch {
        // Writing the edited brief is best-effort; the task directory still exists.
      }
    } else if (templatePath) {
      try {
        if (fs.statSync(templatePath).isFile() && !fs.existsSync(targetBrief)) {
          const templateText = fs.readFileSync(templatePath, 'utf8');
          fs.writeFileSync(targetBrief, templateText.split('<TICKET>').join(id), 'utf8');
        }
      } catch {
        // Missing or unreadable template still leaves the task directory created.
      }
    }

    const artifactTemplates = artifactTemplatesDir();
    if (artifactTemplates) {
      let entries = [];
      try {
        entries = fs.readdirSync(artifactTemplates, { withFileTypes: true });
      } catch {
        entries = [];
      }
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const name = entry.name;
        if (name === 'brief.md' || !ARTIFACT_WHITELIST.includes(name)) continue;
        const target = path.join(taskDir, name);
        if (fs.existsSync(target)) continue;
        try {
          const text = fs.readFileSync(path.join(artifactTemplates, name), 'utf8');
          fs.writeFileSync(target, text.split('<TICKET>').join(id), 'utf8');
        } catch {
          // Best-effort per artifact.
        }
      }
    }

    const ticket = buildTicket(root, id, {
      activeStage: runner.activeStageForTicket(id),
    });
    emitEvent('ticket-changed', { id, currentStage: ticket.currentStage });
    emitEvent('history-changed', { id });
    restartWatchers();
    return ticket;
  }

  function getTicket(args = {}) {
    const a = isPlainObject(args) ? args : {};
    const id = a.id;
    validateTicketId(id);
    const root = findTicketRoot(configuredRoots(), id);
    if (!root) {
      throw new AppError('ticket_not_found', `Задача ${id} не найдена в настроенных корнях.`);
    }
    const ticket = buildTicket(root, id, {
      activeStage: runner.activeStageForTicket(id),
    });
    const overrides = getOverrides(eventsFile);
    const ticketOverrides = overrides && isPlainObject(overrides[id]) ? overrides[id] : {};
    return { ...ticket, overrides: ticketOverrides };
  }

  function getArtifact(args = {}) {
    const a = isPlainObject(args) ? args : {};
    const id = a.id;
    validateTicketId(id);
    const root = findTicketRoot(configuredRoots(), id);
    if (!root) {
      throw new AppError('ticket_not_found', `Задача ${id} не найдена в настроенных корнях.`);
    }
    return readArtifact(root, id, a.name);
  }

  function saveArtifact(args = {}) {
    const a = isPlainObject(args) ? args : {};
    const id = a.id;
    validateTicketId(id);
    const name = validateArtifactName(a.name);
    if (typeof a.content !== 'string') {
      throw new AppError('invalid_args', 'Текст артефакта должен быть строкой.');
    }
    if (Buffer.byteLength(a.content, 'utf8') > MAX_ARTIFACT_BYTES) {
      throw new AppError('artifact_too_large', 'Артефакт превышает допустимый размер 2 МБ.');
    }
    const root = findTicketRoot(configuredRoots(), id);
    if (!root) {
      throw new AppError('ticket_not_found', `Задача ${id} не найдена в настроенных корнях.`);
    }
    const filePath = artifactPathFor(root, id, name);
    try {
      fs.writeFileSync(filePath, a.content, 'utf8');
    } catch {
      throw new AppError('write_failed', 'Не удалось сохранить артефакт.');
    }
    const ticket = buildTicket(root, id, { activeStage: runner.activeStageForTicket(id) });
    emitEvent('artifact-changed', { id, file: name });
    emitEvent('ticket-changed', { id, currentStage: ticket.currentStage });
    emitEvent('history-changed', { id });
    async function tryRegenerate() {
      try {
        await regenerateReport(root, id, ticket);
      } catch {
        // Report regeneration is best-effort.
      }
    }
    tryRegenerate();
    restartWatchers();
    return readArtifact(root, id, name);
  }

  async function deleteTicket(args = {}) {
    const a = isPlainObject(args) ? args : {};
    const id = a.id;
    validateTicketId(id);
    const root = findTicketRoot(configuredRoots(), id);
    if (!root) {
      throw new AppError('ticket_not_found', `Задача ${id} не найдена в настроенных корнях.`);
    }
    const taskDir = safeTaskDir(root, id);
    for (const r of runner.activeRuns()) {
      if (!r || r.ticket !== id) continue;
      try {
        await runner.stopRun(r.runId);
      } catch {
        // Stopping may fail if the run already finished.
      }
    }
    if (pipeline.isRunning(id)) {
      try {
        await pipeline.stop(id);
      } catch {
        // ignore
      }
      try {
        await pipeline.wait(id);
      } catch {
        // ignore
      }
    }
    try {
      fs.rmSync(taskDir, { recursive: true, force: true });
    } catch {
      throw new AppError('delete_failed', 'Не удалось удалить задачу.');
    }
    emitEvent('ticket-changed', { id, deleted: true });
    emitEvent('history-changed', { id });
    restartWatchers();
    return { ok: true, id, root, taskDir };
  }

  async function getHistory(args = {}) {
    const a = isPlainObject(args) ? args : {};
    const id = a.id;
    validateTicketId(id);
    const root = findTicketRoot(configuredRoots(), id);
    if (!root) {
      throw new AppError('ticket_not_found', `Задача ${id} не найдена в настроенных корнях.`);
    }
    return readHistory({
      eventsFile,
      root,
      ticket: id,
      spawn: typeof deps.spawn === 'function' ? deps.spawn : undefined,
    });
  }

  function override(args = {}) {
    const a = isPlainObject(args) ? args : {};
    const id = a.id;
    validateTicketId(id);
    const stageInfo = typeof a.stage === 'string' ? getStage(a.stage) : null;
    if (!stageInfo || !STAGE_IDS.includes(stageInfo.id)) {
      throw new AppError('invalid_stage', 'Неизвестный этап.');
    }
    if (!OVERRIDE_STATUSES.includes(a.status)) {
      throw new AppError('invalid_override', 'Недопустимый статус переопределения.');
    }
    let note = a.note;
    if (note === undefined || note === null) note = '';
    if (typeof note !== 'string') {
      throw new AppError('invalid_note', 'Заметка должна быть строкой.');
    }
    note = note.trim();
    if (note.length > MAX_NOTE_LENGTH) {
      throw new AppError('invalid_note', 'Заметка не должна превышать 500 символов.');
    }
    const ev = appendEvent(eventsFile, {
      type: 'override',
      ticket: id,
      stage: stageInfo.id,
      status: a.status,
      note,
    });
    emitEvent('history-changed', { id });
    return ev;
  }

  function promptBuild(args = {}) {
    const a = isPlainObject(args) ? args : {};
    const id = a.id;
    validateTicketId(id);
    const stageInfo = typeof a.stage === 'string' ? getStage(a.stage) : null;
    if (!stageInfo || !STAGE_IDS.includes(stageInfo.id)) {
      throw new AppError('invalid_stage', 'Неизвестный этап.');
    }
    const root = findTicketRoot(configuredRoots(), id);
    if (!root) {
      throw new AppError('ticket_not_found', `Задача ${id} не найдена в настроенных корнях.`);
    }
    if (stageInfo.manual) {
      throw new AppError('manual_stage', 'Этот этап выполняется вручную, промт не требуется.');
    }
    let runnerName = a.runner;
    if (runnerName === undefined || runnerName === null || runnerName === '') {
      runnerName = config.stageRunner[stageInfo.id];
    }
    if (runnerName !== 'zed' && runnerName !== 'opencode') {
      throw new AppError(
        'invalid_runner',
        'Агент не выбран или указан недопустимый агент. Доступны Zed и OpenCode.',
      );
    }
    const built = buildPrompt({
      ticketId: id,
      stage: stageInfo.id,
      root,
      promptsDir: effectivePromptsDir() || '',
      promptFiles: config.promptFiles,
      searchDirs,
      tmpDir,
      economy: config.tokenEconomy !== false,
    });
    return { ...built, runner: runnerName };
  }

  async function startRun(args) {
    const a = isPlainObject(args) ? args : {};
    if (a.auto === true) {
      const id = a.id !== undefined && a.id !== null ? a.id : a.ticket;
      return pipeline.start({ id });
    }
    return runner.startRun(args);
  }

  async function stopRun(runId) {
    let pStop = null;
    try {
      pStop = await pipeline.stopByRun(runId);
    } catch {
      pStop = null;
    }
    if (!pStop || !pStop.stopped) {
      if (pipeline.isRunning(runId)) {
        try {
          pStop = await pipeline.stop(runId);
        } catch {
          // ignore
        }
      }
    }
    try {
      return await runner.stopRun(runId);
    } catch (err) {
      if (pStop && pStop.stopped) return { runId, ok: true, stopped: true };
      throw err;
    }
  }

  function getRun(runId) {
    const res = runner.getRun(runId);
    if (res === null || res === undefined) {
      throw new AppError('run_not_found', 'Запуск не найден или уже завершён.');
    }
    return res;
  }

  function activeRuns() {
    return runner.activeRuns();
  }

  async function stopAll() {
    try {
      await pipeline.stopAll();
    } catch {
      // ignore
    }
    return runner.stopAll();
  }

  // ---------------------------------------------------------------------------
  // Clipboard / dialog / path checks / Zed helpers
  // ---------------------------------------------------------------------------
  async function writeClipboard(text) {
    if (typeof text !== 'string') {
      throw new AppError('invalid_args', 'Текст должен быть строкой.');
    }
    if (Buffer.byteLength(text, 'utf8') > MAX_PROMPT_BYTES) {
      throw new AppError('prompt_too_large', 'Промт превышает допустимый размер 2 МБ.');
    }
    const fn = typeof deps.writeClipboard === 'function'
      ? deps.writeClipboard
      : clipboardModule.writeClipboard;
    try {
      const res = await fn(text, {
        platform,
        spawnFn: typeof deps.spawn === 'function' ? deps.spawn : undefined,
      });
      if (res && res.ok === true) return { ok: true };
      return {
        ok: false,
        error: res && typeof res.error === 'string' && res.error ? res.error : 'clipboard_failed',
      };
    } catch (err) {
      return {
        ok: false,
        error: err && err.message ? err.message : String(err),
      };
    }
  }

  async function selectDirectory(optsArg = {}) {
    const a = isPlainObject(optsArg) ? optsArg : {};
    const fn = typeof a.selectDirectory === 'function'
      ? a.selectDirectory
      : selectDirectoryFn;
    if (typeof fn !== 'function') {
      throw new AppError('dialog_unavailable', 'Диалог выбора папки недоступен.');
    }
    const result = await fn(a);
    return typeof result === 'string' && result ? result : null;
  }

  async function openFolder(args = {}) {
    const a = isPlainObject(args) ? args : {};
    const kind = typeof a.kind === 'string' ? a.kind.trim() : '';
    if (kind !== 'prompts' && kind !== 'templates') {
      throw new AppError('invalid_args', 'Неизвестный тип папки.');
    }
    const paths = getPaths();
    const target = kind === 'prompts' ? paths.promptsDir : paths.templatesDir;
    if (!target || !isDirectory(target)) {
      throw new AppError('path_not_found', 'Папка не найдена.');
    }
    const fn = typeof a.openPath === 'function' ? a.openPath : openPathFn;
    if (typeof fn !== 'function') {
      throw new AppError('open_unavailable', 'Открытие папки недоступно.');
    }
    let res;
    try {
      res = await fn(target);
    } catch (err) {
      throw new AppError(
        'open_failed',
        `Не удалось открыть папку: ${err && err.message ? err.message : String(err)}`,
      );
    }
    if (typeof res === 'string' && res.trim()) {
      throw new AppError('open_failed', res.trim());
    }
    return { ok: true, path: target };
  }

  async function openReport(args = {}) {
    const a = isPlainObject(args) ? args : {};
    const id = a.id;
    validateTicketId(id);
    const root = findTicketRoot(configuredRoots(), id);
    if (!root) {
      throw new AppError('ticket_not_found', `Задача ${id} не найдена в настроенных корнях.`);
    }
    const pdfPath = path.join(safeTaskDir(root, id), 'report.pdf');
    if (!fs.existsSync(pdfPath)) {
      await regenerateReport(root, id, null);
      if (!fs.existsSync(pdfPath)) {
        throw new AppError(
          'report_not_found',
          'PDF-отчёт недоступен. Сначала сгенерируй отчёт или проверь настройки.',
        );
      }
    }
    const fn = typeof a.openPath === 'function' ? a.openPath : openPathFn;
    if (typeof fn !== 'function') {
      throw new AppError('open_unavailable', 'Открытие отчёта недоступно.');
    }
    let res;
    try {
      res = await fn(pdfPath);
    } catch (err) {
      throw new AppError(
        'open_failed',
        `Не удалось открыть отчёт: ${err && err.message ? err.message : String(err)}`,
      );
    }
    if (typeof res === 'string' && res.trim()) {
      throw new AppError('open_failed', res.trim());
    }
    return { ok: true, path: pdfPath };
  }

  function pathsCheck(args = {}) {
    const a = isPlainObject(args) ? args : {};
    const targetPath = a.path;
    if (typeof targetPath !== 'string' || !targetPath.trim()) {
      throw new AppError('invalid_args', 'Некорректный путь.');
    }
    let kindRaw = a.kind;
    if (kindRaw === undefined || kindRaw === null) kindRaw = '';
    if (typeof kindRaw !== 'string') {
      throw new AppError('invalid_args', 'Неизвестный тип проверки пути.');
    }
    const kind = kindRaw.trim();
    const resolved = path.resolve(targetPath.trim());
    let exists = false;
    let isDirectory = false;
    try {
      const st = fs.statSync(resolved);
      exists = true;
      isDirectory = st.isDirectory();
    } catch {
      exists = false;
      isDirectory = false;
    }
    let taskDirExists = false;
    try {
      taskDirExists = fs.statSync(path.join(resolved, 'task')).isDirectory();
    } catch {
      taskDirExists = false;
    }
    const base = {
      path: resolved,
      exists,
      isDirectory,
      taskDirExists,
    };
    if (!kind) return base;
    if (kind === 'prompts') {
      return { ...base, prompts: listPromptFiles(resolved) };
    }
    if (kind === 'templates') {
      return { ...base, ...getTemplatesInfo(resolved) };
    }
    throw new AppError('invalid_args', 'Неизвестный тип проверки пути.');
  }

  function openInZed(args = {}) {
    const a = isPlainObject(args) ? args : {};
    const id = a.id;
    validateTicketId(id);
    const root = findTicketRoot(configuredRoots(), id);
    if (!root) {
      throw new AppError('ticket_not_found', `Задача ${id} не найдена в настроенных корнях.`);
    }
    const hasFile = a.file !== undefined && a.file !== null && a.file !== '';
    const target = hasFile
      ? artifactPathFor(root, id, a.file)
      : path.join(root, 'task', id);
    const zedCfg = isPlainObject(config.zed) ? config.zed : DEFAULT_CONFIG.zed;
    const command = typeof zedCfg.command === 'string' && zedCfg.command.trim()
      ? zedCfg.command.trim()
      : 'zed';
    const resolved = findExec(command);
    if (!resolved) {
      throw new AppError('zed_not_found', 'Zed не найден. Укажите путь в настройках.');
    }
    let spawnArgs;
    if (hasFile) {
      spawnArgs = [target];
    } else {
      const template = Array.isArray(zedCfg.openArgs) ? zedCfg.openArgs : ['-n', '{codeRoot}'];
      const built = zedModule.buildOpenArgs(template, {
        codeRoot: root,
        ticket: id,
        taskDir: path.join(root, 'task', id),
        promptPath: '',
      });
      spawnArgs = Array.isArray(built) ? built : [root];
    }
    const spawnFn = typeof deps.spawn === 'function' ? deps.spawn : childProcess.spawn;
    let child;
    try {
      child = spawnFn(resolved, spawnArgs, {
        shell: false,
        windowsHide: true,
        stdio: 'ignore',
      });
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        throw new AppError('zed_not_found', 'Zed не найден. Укажите путь в настройках.');
      }
      throw new AppError(
        'spawn_failed',
        `Не удалось открыть Zed: ${err && err.message ? err.message : String(err)}`,
      );
    }
    if (child && typeof child.unref === 'function') {
      try {
        child.unref();
      } catch {
        // ignore
      }
    }
    if (child && typeof child.on === 'function') {
      try {
        child.on('error', () => {});
      } catch {
        // ignore
      }
    }
    return { ok: true, path: target };
  }

  async function testZedDelivery() {
    const cfgClone = clone(config);
    const zedCfg = isPlainObject(cfgClone.zed) ? cfgClone.zed : clone(DEFAULT_CONFIG.zed);
    const command = typeof zedCfg.command === 'string' && zedCfg.command.trim()
      ? zedCfg.command.trim()
      : 'zed';
    const resolved = findExec(command);
    if (resolved) zedCfg.command = resolved;
    zedCfg.autoSubmit = true;
    cfgClone.zed = zedCfg;
    const deliverFn = typeof deps.deliverZed === 'function'
      ? deps.deliverZed
      : zedModule.deliverZed;
    const roots = configuredRoots();
    const result = await deliverFn({
      promptText: 'SDLC Deck: проверка доставки промта в Zed.',
      config: cfgClone,
      codeRoot: roots[0] || process.cwd(),
      ticket: 'TEST',
      taskDir: '',
      promptPath: '',
      deps: {
        spawn: typeof deps.spawn === 'function' ? deps.spawn : childProcess.spawn,
        clipboard: deps.clipboard,
        runDriver: deps.runDriver,
        isCalibrated: () => true,
        platform,
        scriptPath: deps.scriptPath,
      },
    });
    const patch = { lastResult: result, ts: new Date().toISOString() };
    if (result && result.ok === true && result.delivery === 'gui-auto') patch.confirmed = true;
    state.setZedCalibration(patch);
    return { result, calibration: state.getZedCalibration() };
  }

  function confirmCalibration(value) {
    const confirmed = value === true
      || (isPlainObject(value) && value.confirmed === true);
    state.setZedCalibration({
      confirmed: confirmed === true,
      ts: new Date().toISOString(),
    });
    return state.getZedCalibration();
  }

  function getCalibration() {
    return state.getZedCalibration();
  }

  // ---------------------------------------------------------------------------
  // Watchers (chokidar, lazily required)
  // ---------------------------------------------------------------------------
  let watchers = [];
  const watchTimers = new Map();
  let watchChain = Promise.resolve();
  let watchersStopped = false;

  function handleWatchEvent(watchedRoot, taskPath, filePath) {
    if (!watchersStopped) {
      // continue
    }
    let rel;
    try {
      rel = path.relative(taskPath, filePath);
    } catch {
      return;
    }
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return;
    const segments = rel.split(path.sep);
    if (segments.length !== 2) return;
    const ticket = segments[0];
    const file = segments[1];
    try {
      validateTicketId(ticket);
    } catch {
      return;
    }
    if (!ARTIFACT_WHITELIST.includes(file)) return;
    const key = `${ticket}|${file}`;
    if (watchTimers.has(key)) clearTimeout(watchTimers.get(key));
    const timer = setTimeout(() => {
      watchTimers.delete(key);
      let root = null;
      try {
        root = findTicketRoot(configuredRoots(), ticket) || watchedRoot;
      } catch {
        root = watchedRoot;
      }
      if (!root) return;
      let currentStage = null;
      let t = null;
      try {
        t = buildTicket(root, ticket, {
          activeStage: runner.activeStageForTicket(ticket),
        });
        currentStage = t.currentStage;
      } catch {
        currentStage = null;
      }
      emitEvent('artifact-changed', { id: ticket, file });
      emitEvent('ticket-changed', { id: ticket, currentStage });
      emitEvent('history-changed', { id: ticket });
      regenerateReport(root, ticket, t).catch(() => {});
    }, 120);
    watchTimers.set(key, timer);
  }

  async function stopWatchers() {
    for (const timer of watchTimers.values()) clearTimeout(timer);
    watchTimers.clear();
    const list = watchers;
    watchers = [];
    await Promise.all(list.map(async (watcher) => {
      try {
        await watcher.close();
      } catch {
        // ignore
      }
    }));
  }

  async function startWatchers() {
    if (!watch) return;
    await stopWatchers();
    if (watchersStopped) return;
    let chokidar;
    try {
      // eslint-disable-next-line global-require
      chokidar = require('chokidar');
    } catch {
      return;
    }
    if (!chokidar || typeof chokidar.watch !== 'function') return;
    const roots = configuredRoots();
    for (const root of roots) {
      const taskPath = path.join(root, 'task');
      let isDir = false;
      try {
        isDir = fs.statSync(taskPath).isDirectory();
      } catch {
        isDir = false;
      }
      if (!isDir) continue;
      let watcher;
      try {
        watcher = chokidar.watch(taskPath, {
          ignoreInitial: true,
          depth: 4,
          awaitWriteFinish: {
            stabilityThreshold: 150,
            pollInterval: 50,
          },
        });
      } catch {
        continue;
      }
      const onChange = (filePath) => handleWatchEvent(root, taskPath, filePath);
      try {
        watcher.on('add', onChange);
        watcher.on('change', onChange);
        watcher.on('unlink', onChange);
        watcher.on('error', () => {});
      } catch {
        // ignore
      }
      watchers.push(watcher);
    }
  }

  function restartWatchers() {
    if (!watch) return;
    watchChain = watchChain.then(() => startWatchers()).catch(() => {});
  }

  async function shutdown() {
    watchersStopped = true;
    try {
      await watchChain.catch(() => {});
    } catch {
      // ignore
    }
    await stopWatchers();
    try {
      await pipeline.stopAll();
    } catch {
      // ignore
    }
    await runner.stopAll();
    return { ok: true };
  }

  if (watch) {
    restartWatchers();
  }

  return {
    onEvent,
    configPath,
    dataDir,
    eventsFile,
    sessionsFile,
    stateFile,
    logsDir,
    tmpDir,
    runner,
    pipeline,
    state,
    sessions,
    configuredRoots,
    getConfig,
    setConfig,
    getPaths,
    agentsStatus,
    agentsCheck,
    jiraStatus,
    jiraIssues,
    jiraIssue,
    jiraTransitions,
    jiraTransition,
    jiraComment,
    listTickets,
    createTicket,
    getTicket,
    getArtifact,
    saveArtifact,
    deleteTicket,
    getHistory,
    override,
    promptBuild,
    startRun,
    stopRun,
    getRun,
    activeRuns,
    stopAll,
    writeClipboard,
    selectDirectory,
    selectFiles,
    projectBranch,
    readTemplate,
    revealTemplate,
    importTemplate,
    openFolder,
    openReport,
    pathsCheck,
    openInZed,
    testZedDelivery,
    confirmCalibration,
    getCalibration,
    startWatchers,
    stopWatchers,
    restartWatchers,
    regenerateReport,
    shutdown,
  };
}

module.exports = { createCore };
