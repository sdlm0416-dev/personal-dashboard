import { deskArtifacts } from './desk-artifacts.js';
import { createChatSkills } from './chat-skills.js';
import { chatAgents } from '../public/chat-agents.js';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fields, InputError, isRecordId, isTimestamp, requireValid } from './validation.js';
import { parseScheduleTime } from './schedules.js';
import { shiftDate } from './config.js';
import { roles } from '../public/guild-catalog.js';
import { agentInstructions, agentOptions, agentSettingsDigest, defaultAgentSettings,
  validateAgentSettings } from './agent-adk-settings.js';
import { agentTemplates, createAgentRegistry } from './agent-registry.js';
import { deskPreview, deskDigest, imageModel, quotaMessage, validateImage } from './reception-desk.js';
import { receptionFiles, fileErrors } from './reception-files.js';
import { planDeskTurn } from './reception-chat.js';
import { receptionThreads } from './reception-threads.js';

const resultLimit = 8_000;
const retryable = new Set(['failed', 'timed-out', 'interrupted']);
const cancellable = new Set(['scheduled', 'queued', 'running', 'held']);
const failures = {
  ...fileErrors,
  permission: '此金鑰缺少存取權限，請檢查模型與專案授權。',
  grounding: '未取得可核對的搜尋來源或網頁內容，未採用回覆。請改用公開網址或調整問題。',
  model: '目前專案無法使用所選模型或工具，請檢查模型和額度。',
  'model-missing': 'API 回報找不到模型或端點（HTTP 404），可能已下架、改名或不再對此帳戶開放。請核對官方模型清單。',
  connection: '無法連線到 Gemini，請確認本機網路與服務狀態。',
  timeout: '執行逾時。',
  scope: 'Gemini 設定或確認內容已變更，請重新安排。',
  knowledge: '館藏版本已變更或無法讀取，請重新檢視來源後安排。',
  format: '回覆格式不符，未保存成果。',
  tool: '執行要求使用未授權的工具。',
  prototype: '隔離原型的測試結果與預期不符，未保存成果。',
  quota: 'Gemini 回報 HTTP 429，請確認專案速率、配額及工具限制。',
  credential: 'Gemini 拒絕目前的憑證或權限。',
  service: 'Gemini 服務暫時不可用。',
  execution: '執行未完成，請查閱本機服務狀態。'
};
function failureText(desk, code, quota) {
  const platform = { gemini: 'Google', groq: 'Groq', openrouter: 'OpenRouter', nvidia: 'NVIDIA NIM', local: '本機' }[desk.provider] ?? 'Google';
  const reason = code === 'quota' ? platform === 'Google' ? quotaMessage(quota) :
    'HTTP 429，請求或用量受限。' + (quota?.seconds ? '建議等待 ' + quota.seconds + ' 秒。' : '') :
    ({ credential: '金鑰無效，請確認憑證。', model: '模型不可用或不支援此要求。', connection: '連線中斷，請檢查網路。',
      service: '服務暫時不可用。', scope: '模型或設定已變更。' }[code] ?? failures[code] ?? failures.execution);
  return platform + ' · ' + desk.model + '｜' + reason;
}
const scheduledFailure = job => job.status === 'interrupted' ? '服務在執行期間停止，任務未自動重跑。'
  : job.status === 'timed-out' ? failures.timeout
  : job.status === 'failed' ? (Object.hasOwn(failures, job.failureCode) ? failures[job.failureCode] : failures.execution)
  : null;
const reviewDigest = job => createHash('sha256').update(JSON.stringify([job.id, job.result, job.source])).digest('hex');

export function createAdkTaskService(directory, run, clock, gemini, context, timeoutMs = 60_000) {
  mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(join(directory, 'reception-adk.sqlite'));
  const previews = new Map();
  db.exec('CREATE TABLE IF NOT EXISTS desk_images (id TEXT PRIMARY KEY, mimeType TEXT NOT NULL, data BLOB NOT NULL)');
  db.exec(`CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY, status TEXT NOT NULL, dueAt TEXT, createdAt TEXT NOT NULL,
    startedAt TEXT, finishedAt TEXT, result TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT 'offline', requestDigest TEXT, parentId TEXT, pendingLast INTEGER NOT NULL DEFAULT 1,
    source TEXT
  );`);
  const columns = new Set(db.prepare('PRAGMA table_info(runs)').all().map(({ name }) => name));
  if (!columns.has('mode')) db.exec("ALTER TABLE runs ADD COLUMN mode TEXT NOT NULL DEFAULT 'offline'");
  if (!columns.has('requestDigest')) db.exec('ALTER TABLE runs ADD COLUMN requestDigest TEXT');
  if (!columns.has('parentId')) db.exec('ALTER TABLE runs ADD COLUMN parentId TEXT');
  if (!columns.has('pendingLast')) db.exec('ALTER TABLE runs ADD COLUMN pendingLast INTEGER NOT NULL DEFAULT 1');
  if (!columns.has('source')) db.exec('ALTER TABLE runs ADD COLUMN source TEXT');
  if (!columns.has('reviewedAt')) db.exec('ALTER TABLE runs ADD COLUMN reviewedAt TEXT');
  if (!columns.has('failureCode')) db.exec('ALTER TABLE runs ADD COLUMN failureCode TEXT');
  if (!columns.has('model')) db.exec('ALTER TABLE runs ADD COLUMN model TEXT');
  if (!columns.has('usage')) db.exec('ALTER TABLE runs ADD COLUMN usage INTEGER');
  if (!columns.has('requestCount')) db.exec('ALTER TABLE runs ADD COLUMN requestCount INTEGER');
  if (!columns.has('roleId')) db.exec("ALTER TABLE runs ADD COLUMN roleId TEXT NOT NULL DEFAULT 'reception'");
  if (!columns.has('handoffId')) db.exec('ALTER TABLE runs ADD COLUMN handoffId TEXT');
  if (!columns.has('knowledgeId')) db.exec('ALTER TABLE runs ADD COLUMN knowledgeId TEXT');
  if (!columns.has('prototypeId')) db.exec('ALTER TABLE runs ADD COLUMN prototypeId TEXT');
  if (!columns.has('scheduleTrigger')) db.exec('ALTER TABLE runs ADD COLUMN scheduleTrigger TEXT');
  if (!columns.has('retryOf')) db.exec('ALTER TABLE runs ADD COLUMN retryOf TEXT');
  db.exec('BEGIN');
  try {
    if (!columns.has('agentSettings')) {
      db.exec('ALTER TABLE runs ADD COLUMN agentSettings TEXT');
      if (columns.has('receptionSettings')) db.exec('UPDATE runs SET agentSettings = receptionSettings WHERE receptionSettings IS NOT NULL');
    }
    db.exec('CREATE TABLE IF NOT EXISTS agent_settings (roleId TEXT PRIMARY KEY, settings TEXT NOT NULL)');
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'reception_settings'").get()) {
      db.exec("INSERT OR IGNORE INTO agent_settings (roleId, settings) SELECT 'reception', settings FROM reception_settings WHERE id = 1");
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS adk_schedule_retry_once ON runs(retryOf) WHERE retryOf IS NOT NULL');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS adk_handoff_once ON runs(handoffId) WHERE handoffId IS NOT NULL');
  db.exec('CREATE TABLE IF NOT EXISTS role_controls (roleId TEXT PRIMARY KEY, accepting INTEGER NOT NULL, paused INTEGER NOT NULL)');
  const registry = createAgentRegistry(db);
  const readSettings = db.prepare('SELECT settings FROM agent_settings WHERE roleId = ?');
  const currentSettings = roleId => {
    const stored = readSettings.get(roleId);
    if (stored) return JSON.parse(stored.settings);
    if (roleId !== 'reception' || !context?.desk || !gemini) return null;
    return { ...defaultAgentSettings(roleId), mode: 'gemini', skillIds: ['documents', 'summary', 'classification'] };
  };
  const savedSettings = job => JSON.parse(job.agentSettings);
  const cloudDigest = (roleId, profile, settings) => settings ? agentSettingsDigest(roleId, profile, settings) : profile.digest;
  const roleControls = db.prepare('SELECT accepting, paused FROM role_controls WHERE roleId = ?');
  const profiles = context?.profiles ?? {};
  const models = context?.chatModels ?? [];
  const files = context?.desk ? receptionFiles(db, clock) : null;
  const desks = new Map(context?.desk ? Object.keys(chatAgents).map(id => [id, receptionThreads(db, clock, id)]) : []);
  const artifacts = context?.desk ? deskArtifacts(db, desks, files, clock) : null;
  const transfers = new Map();
  const threads = desks.get('reception') ?? null;
  const chatRoom = id => desks.has(id);
  const loadClerk = () => effectiveSettings('reception', 'gemini');
  const chatLibrary = context?.desk ? createChatSkills(db, registry, clock, loadClerk) : null;
  function chatSettings(id, input) {
    const equipped = chatLibrary.resolve(id, input);
    // Keep the prior desk identity; never copy simulation or local-only prompts into chats.
    const base = id === 'reception' ? loadClerk() : null;
    return { ...(base ?? defaultAgentSettings(id)), chatRole: id, ...equipped };
  }
  const images = context?.imageService;
  const imageReady = images?.free === true && typeof images.generate === 'function';
  const noImages = '尚未設定免費生圖服務。未傳送提示詞，也未使用付費額度。';
  const roleProfile = roleId => Object.hasOwn(profiles, roleId) ? profiles[roleId] : undefined;
  const requireRole = roleId => requireValid(registry.agent(roleId) || (typeof roleId === 'string' &&
    Object.hasOwn(roles, roleId) && (roleId === 'reception' || roleProfile(roleId))), '找不到此 Agent。');
  const optionsFor = roleId => agentOptions(roleId, registry.skills(), registry.agent(roleId));
  function effectiveSettings(roleId, mode) {
    const identity = registry.agent(roleId);
    const current = currentSettings(roleId);
    if (!current && !identity) return null;
    const settings = current ?? defaultAgentSettings(roleId);
    const shared = registry.skills();
    const available = agentOptions(roleId, shared, identity).skills;
    const skillIds = settings.skillIds.filter(id => Object.hasOwn(available, id) && (mode !== 'gemini' || !isRecordId(id)));
    const skillDefinitions = Object.fromEntries(skillIds.filter(isRecordId).map(id => [id, available[id]]));
    const skillRevisions = Object.fromEntries(shared.filter(skill => Object.hasOwn(skillDefinitions, skill.id))
      .map(({ id, version, source, reviewStatus }) => [id, { version, source, reviewStatus }]));
    return { ...settings, skillIds,
      ...(Object.keys(skillDefinitions).length ? { skillDefinitions, skillRevisions } : {}),
      ...(identity ? { identity: { name: identity.name, duties: identity.duties, templateId: identity.templateId } } : {}) };
  }
  const cloudProfile = roleId => gemini && (roleId === 'reception' ? gemini : roleProfile(roleId));
  const rows = db.prepare(`SELECT *,
    EXISTS(SELECT 1 FROM runs child WHERE child.parentId = runs.id
      AND child.status NOT IN ('failed', 'timed-out', 'cancelled', 'interrupted')) AS followed
    FROM runs WHERE roleId = ? AND (? = 0 OR json_extract(source,'$.thread') IS NULL) AND (roleId='reception' OR json_extract(source,'$.kind') IS NOT 'desk')
    ORDER BY (id = ?) DESC,
    CASE WHEN ? AND (status IN ('ready', 'queued', 'held', 'scheduled', 'running') OR
      (status = 'done' AND reviewedAt IS NULL)) THEN 0 ELSE 1 END,
    createdAt DESC, rowid DESC LIMIT ? OFFSET ?`);
  const getParent = db.prepare("SELECT * FROM runs WHERE id = ? AND status = 'done' AND roleId = 'reception' AND parentId IS NULL");
  const getHandoff = db.prepare("SELECT id, result FROM runs WHERE id = ? AND roleId = 'mine' AND status = 'done' AND reviewedAt IS NOT NULL AND json_extract(source,'$.kind') IS NOT 'desk'");
  const hasHandoff = db.prepare('SELECT id FROM runs WHERE handoffId = ?');
  const getPrototypeSource = db.prepare(`SELECT * FROM runs WHERE id = ? AND roleId = 'forge' AND mode = 'offline'
    AND status = 'done' AND reviewedAt IS NOT NULL AND handoffId IS NOT NULL AND prototypeId IS NULL`);
  const existingPrototype = db.prepare(`SELECT id FROM runs WHERE prototypeId = ?
    AND status NOT IN ('failed', 'cancelled', 'timed-out', 'interrupted')`);
  const prototype = context?.prototype;
  const prototypeDigest = job => createHash('sha256').update(JSON.stringify([prototype.version, reviewDigest(job)])).digest('hex');
  const canAccept = roleId => {
    const custom = registry.agent(roleId);
    return custom ? custom.status === 'active' : roleControls.get(roleId)?.accepting !== 0;
  };
  const controlsFor = roleId => ({
    accepting: canAccept(roleId),
    paused: roleControls.get(roleId)?.paused === 1 || Boolean(registry.agent(roleId) && !canAccept(roleId))
  });
  const counts = db.prepare(`SELECT
    COUNT(CASE WHEN status = 'running' THEN 1 END) AS running,
    COUNT(CASE WHEN status = 'queued' THEN 1 END) AS queued,
    COUNT(CASE WHEN status = 'done' AND reviewedAt IS NULL THEN 1 END) AS pendingReview
    FROM runs WHERE roleId = ?`);
  const usageRows = db.prepare(`SELECT roleId, model, COUNT(*) AS runs,
    SUM(requestCount) AS requests, COUNT(*) - COUNT(requestCount) AS unknownRequests,
    SUM(usage) AS tokens, COUNT(*) - COUNT(usage) AS unknownTokens
    FROM runs WHERE mode IN ('gemini','openrouter','groq') AND model IS NOT NULL AND startedAt >= ? AND startedAt <= ?
    GROUP BY roleId, model ORDER BY roleId, model`);
  db.exec(`CREATE TABLE IF NOT EXISTS agent_budget (
    id INTEGER PRIMARY KEY CHECK (id = 1), metric TEXT NOT NULL, ceiling INTEGER NOT NULL
  )`);
  const readBudget = db.prepare('SELECT metric, ceiling FROM agent_budget WHERE id = 1');
  const taipeiDate = now => Temporal.Instant.from(now.toISOString()).toZonedDateTimeISO('Asia/Taipei').toPlainDate().toString();
  function budgetOverview() {
    const now = clock();
    const through = taipeiDate(now);
    const from = through.slice(0, 7) + '-01';
    const budget = readBudget.get();
    if (!budget) return { from, through, limit: null, metric: 'requests', status: 'unset' };
    const { metric, ceiling: limit } = budget;
    const rows = usageRows.all(parseScheduleTime(from, '00:00'), now.toISOString());
    const missingKey = metric === 'requests' ? 'unknownRequests' : 'unknownTokens';
    const used = rows.reduce((total, row) => total + (row[metric] ?? 0), 0);
    const missing = rows.reduce((total, row) => total + row[missingKey], 0);
    const remaining = missing && used < limit ? null : Math.max(0, limit - used);
    const status = used > limit ? 'exceeded' : used === limit ? 'reached' : missing ? 'incomplete' : 'within';
    return { from, through, metric, limit, used, missing, remaining, status };
  }
  function usageOverview() {
    const now = clock();
    const today = taipeiDate(now);
    return [7, 30].map(days => {
      const from = shiftDate(today, 1 - days);
      return { days, from, through: today, rows: usageRows.all(parseScheduleTime(from, '00:00'), now.toISOString()) };
    });
  }
  function overview(roleId = 'reception') {
    requireRole(roleId);
    const custom = registry.agents();
    const names = new Map([...Object.entries(roles).map(([id, role]) => [id, role.name]),
      ...custom.map(agent => [agent.id, agent.name])]);
    const equipped = new Map();
    for (const { roleId: id, settings } of db.prepare('SELECT roleId, settings FROM agent_settings').all()) {
      for (const skill of JSON.parse(settings).skillIds) {
        if (!equipped.has(skill)) equipped.set(skill, []);
        if (names.has(id)) equipped.get(skill).push(names.get(id));
      }
    }
    for (const { name, ids } of chatLibrary?.assignments() ?? []) {
      for (const id of ids) {
        if (!equipped.has(id)) equipped.set(id, []);
        equipped.get(id).push(name + '（對話）');
      }
    }
    return {
      roles: [
        ...Object.keys(roles).filter(id => id === 'reception' || roleProfile(id))
          .map(id => ({ id, name: roles[id].name, ...controlsFor(id), ...counts.get(id) })),
        ...custom.map(agent => ({ ...agent, custom: true, ...controlsFor(agent.id), ...counts.get(agent.id) }))
      ],
      settings: currentSettings(roleId) ?? defaultAgentSettings(roleId),
      options: optionsFor(roleId),
      skills: registry.skills().map(skill => ({ ...skill, usedBy: equipped.get(skill.id) ?? [] })),
      templates: agentTemplates,
      usage: usageOverview(),
      budget: budgetOverview(),
      geminiQuotaStatus: gemini ? 'unavailable' : 'not-configured',
      geminiAvailable: Boolean(cloudProfile(roleId))
    };
  }
  const standaloneSchedule = `r.mode = 'offline' AND r.knowledgeId IS NULL AND r.parentId IS NULL
    AND r.handoffId IS NULL AND r.prototypeId IS NULL AND (r.dueAt IS NOT NULL OR r.retryOf IS NOT NULL)`;
  const scheduleRows = db.prepare(`SELECT r.id, r.roleId, r.status, r.createdAt, r.startedAt, r.finishedAt,
    r.failureCode, r.scheduleTrigger, r.retryOf, r.agentSettings, COALESCE(r.dueAt, original.dueAt) AS dueAt,
    EXISTS(SELECT 1 FROM runs attempt WHERE attempt.retryOf = r.id) AS retried
    FROM runs r LEFT JOIN runs original ON r.retryOf = original.id WHERE ${standaloneSchedule}
    ORDER BY r.createdAt DESC, r.rowid DESC LIMIT 50`);
  const getSchedule = db.prepare(`SELECT r.* FROM runs r WHERE r.id = ? AND ${standaloneSchedule}`);
  const hasRetry = db.prepare('SELECT id FROM runs WHERE retryOf = ?');
  function settingsStillAllowed(raw) {
    const saved = JSON.parse(raw);
    if (saved?.chatVersions) return Boolean(chatLibrary?.allowed(saved));
    const ids = saved?.skillIds;
    if (!ids?.length) return true;
    const allowed = new Set(registry.skills().filter(skill => skill.enabled).map(skill => skill.id));
    return ids.every(id => allowed.has(id));
  }
  const listSchedules = () => ({
    roles: ['reception', ...Object.keys(profiles)].filter(canAccept),
    runs: scheduleRows.all().map(({ retried, agentSettings, ...job }) => ({
      ...job, reason: scheduledFailure(job),
      canRetry: !job.retryOf && !retried && retryable.has(job.status) && canAccept(job.roleId) && settingsStillAllowed(agentSettings),
      canResume: job.status === 'held',
      canCancel: cancellable.has(job.status)
    }))
  });
  const followUpDigest = parent => createHash('sha256').update(JSON.stringify([
    cloudDigest('reception', gemini, savedSettings(parent)), parent.id, parent.result, parent.pendingLast
  ])).digest('hex');
  const changes = db.prepare(`UPDATE runs SET status = ?, finishedAt = ?, result = ?, failureCode = ?, usage = ?
    WHERE id = ? AND status = 'running'`);
  const startup = clock().toISOString();
  db.prepare("UPDATE runs SET status = 'interrupted', finishedAt = ?, result = '' WHERE status = 'running'").run(startup);
  db.prepare("UPDATE runs SET status = 'held' WHERE status = 'queued' OR (status = 'scheduled' AND dueAt <= ?)").run(startup);
  const viewers = new Map();
  // A cancelled request still occupies its slot until its worker settles.
  const active = new Map();
  const platformLimit = Number.isSafeInteger(context?.platformLimit) && context.platformLimit > 0
    ? context.platformLimit : 2;
  let closed = false;
  const snapshot = (roleId = 'reception', focusId = '', page = 0, shared = false) => {
    if (!chatRoom(roleId)) requireRole(roleId);
    const settings = effectiveSettings(roleId, 'gemini');
    const profile = cloudProfile(roleId);
    const custom = registry.agent(roleId);
    const historyPage = custom && Number.isSafeInteger(page) && page >= 0 && page <= Math.floor(Number.MAX_SAFE_INTEGER / 20) ? page : 0;
    const found = rows.all(roleId, Number(shared), focusId, Number(Boolean(custom)), custom ? 21 : 20, historyPage * 20);
    // Shared snapshots and SSE never publish a new Agent's private turns. The
    // composer refreshes its own authorised history on each queue notification.
    const protectedChat = chatRoom(roleId) && (shared || roleId !== 'reception');
    return {
      controls: controlsFor(roleId),
      ...(chatRoom(roleId) ? { desk: { configured: Boolean(profile), imageModel, models, threads: Boolean(threads), skillLibrary: chatLibrary.view(roleId), ...(protectedChat && { privateHistory: true }) } } : {}),
      agentSettings: settings,
      fixtureTitle: custom ? agentTemplates[custom.templateId] : roleProfile(roleId)?.title,
      ...(custom ? { historyPage, hasOlderRuns: found.length > 20 } : {}),
      runs: found.slice(0, 20).map(({ requestDigest, agentSettings, receptionSettings: _legacy, ...job }) => {
        const saved = JSON.parse(agentSettings);
        const canFollow = roleId === 'reception' && JSON.parse(job.source)?.kind !== 'desk' && canAccept(roleId) && Boolean(context?.followUpQuestion) &&
          job.status === 'done' && !job.knowledgeId && !job.parentId && !job.followed &&
          job.result.length <= resultLimit && settingsStillAllowed(agentSettings) &&
          (job.mode !== 'gemini' || Boolean(gemini && requestDigest === cloudDigest(roleId, gemini, saved)));
        return {
          ...job, task_id: job.id, agentSettings: saved, source: publicSource(job.source),
          reviewDigest: job.status === 'done' && !job.reviewedAt && custom?.status !== 'archived' ? reviewDigest(job) : undefined,
          prototypeDigest: roleId === 'forge' && prototype && canAccept(roleId) && job.mode === 'offline' &&
            job.status === 'done' && job.reviewedAt && job.handoffId && !job.prototypeId && !existingPrototype.get(job.id)
            ? prototypeDigest(job) : undefined,
          canHandoff: roleId === 'mine' && Boolean(roleProfile('forge')) && canAccept('forge') && job.status === 'done' &&
            !!job.reviewedAt && !hasHandoff.get(job.id),
          canFollow,
          followUpSettingsDigest: canFollow && job.mode === 'gemini' ? cloudDigest(roleId, gemini, saved) : undefined,
          followUpInstructions: canFollow && job.mode === 'gemini' ? agentInstructions(roleId, saved) : undefined
        };
      }),
      followUpQuestion: context?.followUpQuestion,
      canReadKnowledge: roleId === 'reception' && Boolean(context?.readKnowledge),
      gemini: profile ? {
        model: settings?.model ?? profile.model, document: profile.document,
        digest: cloudDigest(roleId, profile, settings), instructions: agentInstructions(roleId, settings),
        reference: roleId === 'reception' ? context?.reference : undefined
      } : null
    };
  };
  function publicSource(raw) {
    if (!raw) return null;
    const source = JSON.parse(raw);
    if (source?.kind === 'desk') {
      delete source.owner;
      delete source.fingerprint;
    }
    return source;
  }
  const frame = (roleId, focusId, task) => 'data: ' + JSON.stringify({ ...snapshot(roleId, focusId, 0, true), task_id: task?.id }) + '\n\n';

  // Context is rebuilt from completed turns in the same tab and provider, never from a meeting or library.
  const priorTurns = db.prepare(`SELECT source, result FROM runs WHERE roleId=? AND status='done'
    AND mode=? AND rowid < (SELECT rowid FROM runs WHERE id=?)
    AND json_extract(source,'$.thread')=? AND json_extract(source,'$.kind')='desk'
    AND json_extract(source,'$.owner') IS ? AND json_extract(source,'$.reference') IS NULL AND json_extract(source,'$.tool') NOT IN ('image','url','local','web') AND json_extract(source,'$.attachment') IS NULL ORDER BY rowid DESC LIMIT 4`);
  function conversation(job, desk) {
    let remaining = 6000;
    const history = [];
    if (desk.rewritePrevious) {
      const last = db.prepare(`SELECT source, result, mode FROM runs WHERE roleId=? AND status='done'
        AND json_extract(source,'$.thread')=? AND json_extract(source,'$.owner') IS ? AND json_extract(source,'$.tool') NOT IN ('image','local')
        ORDER BY rowid DESC LIMIT 1`).get(job.roleId, desk.thread, desk.owner ?? null);
      if (!last || last.mode !== job.mode || (JSON.parse(last.source).attachment || JSON.parse(last.source).reference)) throw Object.assign(new Error(), { code: 'previous' });
      const source = JSON.parse(last.source);
      desk.links = source.links ?? [];
      return [{ question: source.objective.slice(0, 1000), answer: last.result.slice(0, 5000) }];
    }
    for (const row of priorTurns.all(job.roleId, job.mode, job.id, desk.thread, desk.owner ?? null)) {
      const question = JSON.parse(row.source).objective.slice(0, 1200);
      if (remaining < question.length + 100) break;
      const answer = row.result.slice(0, Math.min(2400, remaining - question.length));
      history.unshift({ question, answer });
      remaining -= question.length + answer.length;
    }
    return history;
  }

  function publish(task) {
    if (!viewers.size) return;
    const frames = new Map();
    for (const [response, { roleId, focusId }] of viewers) {
      if (task && (task.roleId !== roleId || (focusId && focusId !== task.id))) continue;
      if (response.writableLength > 128 * 1024) response.destroy();
      else {
        const key = roleId + ':' + focusId;
        if (!frames.has(key)) frames.set(key, frame(roleId, focusId, task));
        response.write(frames.get(key));
      }
    }
  }

  async function work() {
    if (closed) return;
    const now = clock().toISOString();
    // Only claim an eligible row. A saturated provider must not block another provider.
    const slots = JSON.stringify([...active.values()].map(({ roleId, mode }) => ({ roleId, mode })));
    const job = db.prepare(`UPDATE runs SET status = 'running', startedAt = ?,
      scheduleTrigger = CASE WHEN status = 'scheduled' THEN 'due' WHEN retryOf IS NOT NULL THEN 'retry'
        WHEN dueAt IS NOT NULL THEN 'manual' END
      WHERE id = (SELECT id FROM runs WHERE (status = 'queued' OR (status = 'scheduled' AND dueAt <= ?))
      AND NOT EXISTS (SELECT 1 FROM role_controls WHERE role_controls.roleId = runs.roleId AND paused = 1)
      AND NOT EXISTS (SELECT 1 FROM custom_agents WHERE custom_agents.id = runs.roleId AND status <> 'active')
      AND NOT EXISTS (SELECT 1 FROM json_each(?) slot WHERE json_extract(slot.value,'$.roleId')=runs.roleId)
      AND (SELECT count(*) FROM json_each(?) slot WHERE json_extract(slot.value,'$.mode')=runs.mode) < ?
      ORDER BY createdAt, rowid LIMIT 1)
      RETURNING id, mode, requestDigest, parentId, pendingLast, roleId, handoffId, knowledgeId, prototypeId, agentSettings, source`).get(now, now, slots, slots, platformLimit);
    if (!job) return;
    const parent = job.parentId ? getParent.get(job.parentId) : undefined;
    const handoff = job.handoffId ? getHandoff.get(job.handoffId) : undefined;
    const prototypeSource = job.prototypeId ? getPrototypeSource.get(job.prototypeId) : undefined;
    const profile = cloudProfile(job.roleId);
    const settings = savedSettings(job);
    const source = JSON.parse(job.source);
    const desk = source?.kind === 'desk' ? source : undefined;
    const chat = Boolean(desk?.thread);
    const modelAllowed = desk?.tool === 'image' ? imageReady && desk.model === images.model &&
      job.mode === images.provider && desk.imageApproved === true :
      chat && desk.tool === 'local' ? job.mode === 'local' && desk.provider === 'local' && desk.model === 'local-only' :
      chat ? models.some(item => item.id === desk.selectedModel && item.provider === job.mode &&
      desk.provider === job.mode && desk.model === item.id)
      : job.mode === 'gemini';
    if (desk && (!context?.desk || (chat ? !chatRoom(job.roleId) || (desk.agentId ?? 'reception') !== job.roleId : job.roleId !== 'reception') || !modelAllowed || job.requestDigest !== deskDigest(desk) ||
      !settingsStillAllowed(job.agentSettings) || job.parentId || job.knowledgeId || job.prototypeId || job.handoffId)) {
      transfers.delete(job.id);
      files?.release(job.id);
      changes.run('failed', clock().toISOString(), failures.scope, 'scope', null, job.id);
      publish();
      queueMicrotask(tick);
      return;
    }
    if ((!chat && job.roleId !== 'reception' && !roleProfile(job.roleId) &&
          (!registry.agent(job.roleId) || !settings?.identity || job.mode !== 'offline')) ||
        (job.handoffId && (!handoff || job.roleId !== 'forge' || job.mode !== 'offline')) ||
        (job.prototypeId && (!prototype || !prototypeSource || job.roleId !== 'forge' || job.mode !== 'offline' ||
          job.requestDigest !== prototypeDigest(prototypeSource))) ||
        (job.knowledgeId && (job.roleId !== 'reception' || job.mode !== 'offline' || !context?.readKnowledge)) ||
        (job.parentId && (!parent || parent.result.length > resultLimit)) || (!chat && job.mode === 'gemini' && (!profile ||
        (parent && parent.requestDigest !== cloudDigest(job.roleId, profile, savedSettings(parent))) ||
        job.requestDigest !== (desk ? deskDigest(desk) : parent ? followUpDigest(parent) : cloudDigest(job.roleId, profile, settings))))) {
      transfers.delete(job.id);
      files?.release(job.id);
      changes.run('failed', clock().toISOString(), failures.scope, 'scope', null, job.id);
      publish();
      queueMicrotask(tick);
      return;
    }
    db.prepare('UPDATE runs SET model = ?, source = ?, requestCount = ? WHERE id = ?').run(
      desk ? desk.model : job.prototypeId ? null : job.mode === 'gemini' ? settings?.model ?? profile.model : 'offline-fixture',
      desk ? job.source : job.roleId === 'reception' && !job.knowledgeId && context?.reference ? JSON.stringify(context.reference) : null,
      job.mode === 'gemini' || chat ? 0 : null, job.id);
    const controller = new AbortController();
    active.set(job.id, { roleId: job.roleId, mode: job.mode, controller });
    queueMicrotask(tick);
    const update = db.prepare("UPDATE runs SET result = ? WHERE id = ? AND status = 'running'");
    const trackRequest = db.prepare("UPDATE runs SET requestCount = requestCount + 1 WHERE id = ? AND status = 'running'");
    const timeout = setTimeout(() => {
      changes.run('timed-out', clock().toISOString(), failures.timeout, 'timeout', null, job.id);
      controller.abort();
      publish(job);
    }, timeoutMs).unref();
    let partial = '';
    publish(job);
    try {
      let knowledge;
      if (job.knowledgeId) {
        try {
          knowledge = await context.readKnowledge(job.knowledgeId);
        } catch {
          throw Object.assign(new Error('Local library source unavailable'), { code: 'knowledge' });
        }
        if (closed || controller.signal.aborted) return;
        if (!knowledge || knowledge.digest !== job.requestDigest) {
          throw Object.assign(new Error('Local library source changed'), { code: 'knowledge' });
        }
        const { id, title, excerpt, version } = knowledge;
        db.prepare("UPDATE runs SET source = ? WHERE id = ? AND status = 'running'")
          .run(JSON.stringify({ id, title, excerpt, version }), job.id);
        publish(job);
      }
      const emit = text => {
        if (closed || controller.signal.aborted) return;
        if (partial.length + text.length > resultLimit) throw Object.assign(new Error('ADK result exceeds local limit'), { code: 'format' });
        partial += text;
        update.run(partial, job.id);
        publish(job);
      };
      const ref = transfers.get(job.id);
      const transfer = ref && artifacts.resolve(job.roleId, desk, ref);
      if (desk?.reference && transfer?.digest !== desk.reference.digest) {
        throw Object.assign(new Error('Missing handoff'), { code: 'scope' });
      }
      const file = desk?.attachment ? files.get(job.id) : undefined;
      const final = desk?.tool === 'local' ? await files.produce(job, desk, null, controller.signal)
        : desk?.tool === 'image' ? await images.generate({ prompt: desk.objective, signal: controller.signal,
          onRequest: () => { controller.signal.throwIfAborted(); trackRequest.run(job.id); } })
        : job.prototypeId ? await prototype.run(emit, controller.signal)
        : await run(emit, controller.signal, job.mode, { previous: parent?.result, pendingLast: Boolean(job.pendingLast),
        ...(job.mode === 'gemini' || chat ? { onRequest: () => {
          controller.signal.throwIfAborted();
          if (transfer) artifacts.checkSource(ref);
          if (chat && !chatLibrary.allowed(settings)) throw Object.assign(new Error('Skill no longer available'), { code: 'scope' });
          trackRequest.run(job.id);
        } } : {}),
        ...(chat && { task_id: job.id }), ...(settings ? { agentSettings: settings } : {}),
        ...(desk ? { desk: transfer ? { ...desk, excerpt: transfer.text, referenceImage: transfer.image } : file ? { ...desk, excerpt: file.excerpt } : desk } : {}),
        ...(chat ? { history: transfer || file || desk.tool === 'web' ? [] : conversation(job, desk) } : {}),
        ...(job.roleId === 'reception' ? {} : { roleId: job.roleId }),
        ...(handoff ? { handoff: handoff.result.slice(0, 1200) } : {}),
        ...(knowledge ? { knowledge: knowledge.excerpt } : {}) });
      if (desk?.rewritePrevious && desk.links?.length && typeof final === 'object') final.links = desk.links;
      const text = typeof final === 'string' ? final : final?.text;
      const usage = final?.totalTokens;
      if (typeof text !== 'string' || !text.trim() || text.length > resultLimit) {
        throw Object.assign(new Error('Invalid ADK result'), { code: 'format' });
      }
      if (!closed && !controller.signal.aborted) {
        if (desk) {
          if (chat && desk.document && desk.owner && desk.tool !== 'local' && desk.tool !== 'image' && !final.searchOnly) {
            await files.produce(job, desk, final, controller.signal);
            controller.signal.throwIfAborted();
          }
          if (desk.tool === 'image') {
            const image = validateImage(final.image);
            db.prepare('INSERT INTO desk_images VALUES (?, ?, ?)').run(job.id, image.mimeType, image.data);
            desk.imageType = image.mimeType;
          }
          desk.links = final.links ?? [];
          if (final.searchOnly) {
            desk.searchOnly = true;
            desk.issue = failureText(desk, final.failureCode, final.quota);
          }
          db.prepare('UPDATE runs SET source = ? WHERE id = ?').run(JSON.stringify(desk), job.id);
        }
        changes.run('done', clock().toISOString(), text, null,
          Number.isSafeInteger(usage) && usage >= 0 ? usage : null, job.id);
      }
    } catch (error) {
      const code = Object.hasOwn(failures, error?.code) ? error.code : 'execution';
      const message = (error?.unverified ? '未完成即時查證。' : '') + (desk ? failureText(desk, code, error.quota) : failures[code]);
      if (!closed && !controller.signal.aborted) changes.run('failed', clock().toISOString(), message, code, null, job.id);
    } finally {
      transfers.delete(job.id);
      files?.release(job.id);
      clearTimeout(timeout);
      active.delete(job.id);
      if (!closed) queueMicrotask(tick);
      if (!closed) publish(job);
    }
  }

  function tick() {
    void work().catch(() => console.error('ADK 任務儲存失敗'));
  }
  const timer = setInterval(tick, 500).unref();

  return {
    snapshot,
    files,
    threads,
    threadsFor: id => desks.get(id),
    overview,
    unsupportedRoom: (roleId, chatOnly = false) => !(chatOnly && chatRoom(roleId)) && roleId !== 'reception' && Object.hasOwn(roles, roleId) && !roleProfile(roleId),
    image(id, roleId = 'reception', thread, access) {
      const owner = db.prepare("SELECT json_extract(source,'$.owner') AS auth FROM runs WHERE id=? AND roleId=?").get(id, roleId)?.auth;
      if (owner && (!isRecordId(thread) || !isRecordId(access) || deskDigest([thread, access]) !== owner)) return;
      if (roleId !== 'reception' || owner) {
        const row = db.prepare("SELECT id FROM runs WHERE id=? AND roleId=? AND json_extract(source,'$.thread')=?").get(id, roleId, thread);
        if (!row) return;
        desks.get(roleId).verify({ thread, access });
      }
      return db.prepare(`SELECT mimeType, data FROM desk_images JOIN runs USING (id)
        WHERE id = ? AND roleId = ? AND status = 'done'`).get(id, roleId);
    },
    saveBudget(input) {
      fields(input, ['metric', 'limit']);
      requireValid(['requests', 'tokens'].includes(input.metric) && (input.limit === null ||
        Number.isSafeInteger(input.limit) && input.limit > 0 && input.limit <= 1_000_000_000_000),
      '請選擇用量單位並輸入正整數上限（最多一兆），或留空清除。');
      if (input.limit === null) db.exec('DELETE FROM agent_budget WHERE id = 1');
      else db.prepare(`INSERT INTO agent_budget (id, metric, ceiling) VALUES (1, ?, ?)
        ON CONFLICT(id) DO UPDATE SET metric = excluded.metric, ceiling = excluded.ceiling`).run(input.metric, input.limit);
      return budgetOverview();
    },
    changeRegistry(input, roleId) {
      if (typeof input?.action === 'string' && input.action.startsWith('agent.')) {
        roleId = registry.changeAgent(input);
      } else {
        requireRole(roleId);
        registry.changeSkill(input);
        chatLibrary?.revoke();
      }
      publish();
      tick();
      return { roleId, ...overview(roleId) };
    },
    saveAgentSettings(roleId, input) {
      requireRole(roleId);
      if (registry.agent(roleId)?.status === 'archived') throw new InputError('封存角色僅供查閱。', 409);
      const settings = validateAgentSettings(roleId, input, optionsFor(roleId));
      if (input.version !== (currentSettings(roleId)?.version ?? 0)) {
        throw new InputError('此角色設定已在其他頁面更新，請重新載入。', 409);
      }
      db.prepare(`INSERT INTO agent_settings (roleId, settings) VALUES (?, ?)
        ON CONFLICT(roleId) DO UPDATE SET settings = excluded.settings`).run(roleId, JSON.stringify(settings));
      publish();
      return overview(roleId);
    },
    listSchedules,
    changeSchedule(input, pendingLast) {
      if (input?.action === 'create') {
        fields(input, ['action', 'roleId', 'date', 'time']);
        requireValid(!registry.agent(input.roleId), '自訂 Agent 目前由駕駛艙手動啟動。');
        this.change({ action: 'schedule', dueAt: parseScheduleTime(input.date, input.time) }, pendingLast, input.roleId);
        return listSchedules();
      }
      fields(input, ['action', 'id']);
      requireValid(isRecordId(input.id) && ['retry', 'resume', 'cancel'].includes(input.action), '排程操作不符。');
      const source = getSchedule.get(input.id);
      if (!source) throw new InputError('找不到這筆離線排程。', 404);
      if (input.action === 'cancel' || input.action === 'resume') {
        if (input.action === 'resume' && source.status !== 'held') throw new InputError('任務目前無須續行。', 409);
        this.change({ action: input.action === 'resume' ? 'start' : 'cancel', id: source.id }, pendingLast, source.roleId);
        return listSchedules();
      }
      requireRole(source.roleId);
      if (source.retryOf || hasRetry.get(source.id) || !retryable.has(source.status) || !canAccept(source.roleId)) {
        throw new InputError('目前無法重試這筆排程。', 409);
      }
      if (!settingsStillAllowed(source.agentSettings)) throw new InputError('原任務的 Skill 已停用或移除，請重新安排。', 409);
      db.prepare(`INSERT INTO runs (id, status, createdAt, roleId, mode, retryOf, pendingLast, agentSettings)
        VALUES (?, 'queued', ?, ?, 'offline', ?, ?, ?)`)
        .run(randomUUID(), clock().toISOString(), source.roleId, source.id, source.pendingLast, source.agentSettings);
      publish();
      tick();
      return listSchedules();
    },
    stream(response, roleId = 'reception', focusId = '') {
      if (!chatRoom(roleId)) requireRole(roleId);
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
      response.write(frame(roleId, focusId));
      viewers.set(response, { roleId, focusId });
      response.on('close', () => viewers.delete(response));
    },
    change(input, pendingLast = true, roleId = 'reception') {
      if (!chatRoom(roleId) || !['desk.chat','desk.skills','cancel'].includes(input?.action)) requireRole(roleId);
      const now = clock().toISOString();
      const custom = registry.agent(roleId);
      if (custom?.status === 'archived') throw new InputError('封存角色僅供查閱。', 409);
      if (input?.action === 'desk.skills') {
        requireValid(chatRoom(roleId), '找不到此對話角色。');
        const skillLibrary = chatLibrary.save(roleId, input);
        publish();
        return { skillLibrary };
      }
      if (input?.action === 'desk.chat') {
        requireValid(chatRoom(roleId), '此角色尚未開放對話。');
        const manager = desks.get(roleId);
        manager.verify(input);
        if (!canAccept(roleId)) throw new InputError(chatAgents[roleId].title + '已停收任務。', 409);
        if (controlsFor(roleId).paused) throw new InputError(chatAgents[roleId].title + '佇列暫停中。', 409);
        const fingerprint = deskDigest(Object.entries(input).filter(([key]) => key !== 'skillConsentId' && key !== 'referenceConsent').sort(([a], [b]) => a.localeCompare(b)));
        if (isRecordId(input.requestId)) {
          const prior = db.prepare("SELECT id, source FROM runs WHERE roleId=? AND json_extract(source,'$.requestId')=?").get(roleId, input.requestId);
          if (prior) {
            if (JSON.parse(prior.source).fingerprint !== fingerprint) throw new InputError('此要求識別碼已用於其他內容。', 409);
            return { id: prior.id, task_id: prior.id };
          }
        }
        const { chatSkills: _legacy, skillDigest: _digest, skillConsentId, reference, referenceConsent, ...turn } = input;
        const settings = chatSettings(roleId, input);
        const desk = planDeskTurn(turn, settings, models);
        if (roleId !== 'reception') desk.agentId = roleId;
        if (!['local','image'].includes(desk.tool)) {
          desk.chatSkills = settings.skillIds;
          desk.skillLabels = settings.skillIds.map(key => settings.skillDefinitions[key][0]);
        }
        if (desk.tool === 'private-text') throw new InputError('未即時查證。請只提供簡短的公開搜尋關鍵字。');
        if (desk.tool === 'page-reference') throw new InputError('此模型無法閱讀網址，請改選支援網址的 Gemini 或貼上內文。');
        if (reference !== undefined && desk.tool === 'image') throw new InputError('生圖不接受引用。');
        if (desk.tool === 'image') {
          if (!imageReady) throw new InputError(noImages, 409);
          if (input.confirmImage !== true) return { needsImageConsent: true, model: images.model };
          Object.assign(desk, { imageApproved: true, provider: images.provider, model: images.model, label: images.model });
        }
        if (db.prepare(`SELECT 1 FROM runs WHERE roleId=? AND status IN ('running','queued')
            AND json_extract(source,'$.thread')=?`).get(roleId, desk.thread)) throw new InputError('請等待這次回覆完成。', 409);
        const id = randomUUID();
        files.bind(desk, input);
        const transfer = artifacts.prepare(roleId, desk, input, settings);
        if (transfer?.needsReferenceConsent) return transfer;
        const preview = chatLibrary.authorise(roleId, desk, input, settings.chatExternal);
        if (preview) return preview;
        if (desk.tool === 'image' || desk.tool === 'local') {
          // These paths do not invoke the chat model or use its prompt skills.
          delete desk.instructions;
          Object.assign(settings, { skillIds: [], skillDefinitions: {}, chatVersions: {}, chatExternal: [] });
        }
        const consent = files.authorize(input, desk, id);
        if (consent) return consent;
        if (input.requestId) Object.assign(desk, { requestId: input.requestId, fingerprint });
        db.prepare(`INSERT INTO runs (id, status, createdAt, mode, roleId, requestDigest, agentSettings, source)
          VALUES (?, 'queued', ?, ?, ?, ?, ?, ?)`)
          .run(id, now, desk.provider, roleId, deskDigest(desk), JSON.stringify(settings), JSON.stringify(desk));
        if (transfer) transfers.set(id, transfer);
        artifacts.consume(referenceConsent);
        chatLibrary.consume(skillConsentId);
        manager.touch(input);
        publish();
        tick();
        return { id, task_id: id };
      }
      if (input?.action === 'desk.preview' || input?.action === 'desk.confirm') {
        requireValid(roleId === 'reception' && context?.desk, '僅櫃檯可使用此功能。');
        if (!gemini) throw new InputError('請先設定 Gemini 金鑰 GEMINI_API_KEY 並重新啟動工作台。', 409);
        if (!canAccept(roleId)) throw new InputError('櫃檯 Agent 已停收任務。', 409);
        const settings = effectiveSettings(roleId, 'gemini');
        for (const [id, item] of previews) if (item.expires <= Date.parse(now)) previews.delete(id);
        if (input.action === 'desk.preview') {
          const desk = deskPreview(input, settings);
          if (desk.tool === 'image' && (!imageReady || images.model !== imageModel || images.provider !== 'gemini')) throw new InputError(noImages, 409);
          const previewId = randomUUID();
          if (previews.size >= 16) previews.delete(previews.keys().next().value);
          previews.set(previewId, { desk, settings, expires: Date.parse(now) + 300_000 });
          return { previewId, desk };
        }
        fields(input, ['action', 'previewId', 'confirmGemini'], ['confirmImage']);
        const preview = previews.get(input.previewId);
        if (!preview || JSON.stringify(settings) !== JSON.stringify(preview.settings)) {
          throw new InputError('預覽已過期、已送出或設定已變更，請重新預覽。', 409);
        }
        const { desk } = preview;
        requireValid(input.confirmGemini === true && (desk.tool !== 'image' || input.confirmImage === true),
          '請確認外送內容，生圖另需確認。');
        if (desk.tool === 'image') desk.imageApproved = true;
        const id = randomUUID();
        db.prepare(`INSERT INTO runs (id, status, createdAt, mode, roleId, requestDigest, agentSettings, source)
          VALUES (?, 'queued', ?, 'gemini', 'reception', ?, ?, ?)`)
          .run(id, now, deskDigest(desk), JSON.stringify(settings), JSON.stringify(desk));
        previews.delete(input.previewId);
        publish();
        tick();
        return { id };
      } else if (input?.action === 'role.set') {
        requireValid(!custom, '請在駕駛艙管理自訂 Agent 狀態。');
        fields(input, ['action'], ['accepting', 'paused']);
        const keys = ['accepting', 'paused'].filter(key => Object.hasOwn(input, key));
        requireValid(keys.length && keys.every(key => typeof input[key] === 'boolean'), 'Agent 狀態不符。');
        const previous = roleControls.get(roleId) ?? { accepting: 1, paused: 0 };
        db.prepare(`INSERT INTO role_controls (roleId, accepting, paused) VALUES (?, ?, ?)
          ON CONFLICT(roleId) DO UPDATE SET accepting = excluded.accepting, paused = excluded.paused`)
          .run(roleId, Number(input.accepting ?? previous.accepting), Number(input.paused ?? previous.paused));
      } else if (input?.action === 'schedule') {
        fields(input, ['action', 'dueAt'], ['mode', 'confirmGemini', 'expectedDigest', 'roleId', 'knowledgeId', 'settingsVersion']);
        requireValid(!Object.hasOwn(input, 'roleId') || input.roleId === roleId, 'Agent 與目前操作台不符。');
        if (!canAccept(roleId)) throw new InputError('此 Agent 已停收新任務。', 409);
        const mode = Object.hasOwn(input, 'mode') ? input.mode : 'offline';
        const settings = effectiveSettings(roleId, mode);
        if (Object.hasOwn(input, 'settingsVersion') && input.settingsVersion !== (settings?.version ?? 0)) {
          throw new InputError('此角色設定已更新，請重新核對。', 409);
        }
        requireValid(['offline', 'gemini'].includes(mode), '請選擇可用的執行方式。');
        const knowledgeId = input.knowledgeId ?? null;
        if (Object.hasOwn(input, 'knowledgeId')) {
          requireValid(roleId === 'reception' && mode === 'offline' && context?.readKnowledge && isRecordId(knowledgeId) &&
            typeof input.expectedDigest === 'string' && /^[a-f0-9]{64}$/.test(input.expectedDigest), '請先預覽離線館藏來源。');
        }
        if (mode === 'gemini') {
          requireValid(!custom, '自訂 Agent 只使用離線合成任務。');
          const profile = cloudProfile(roleId);
          if (!profile) throw new InputError('本機服務尚未設定 Gemini 金鑰。', 409);
          requireValid(input.confirmGemini === true, '請先確認合成文書的送出範圍。');
          if (input.expectedDigest !== cloudDigest(roleId, profile, settings)) throw new InputError('送出內容已變更，請重新開啟操作台確認。', 409);
        }
        requireValid(!custom || input.dueAt === null, '自訂 Agent 目前由駕駛艙手動啟動。');
        requireValid(input.dueAt === null || (isTimestamp(input.dueAt) && input.dueAt > now), '請選擇未來的執行時間。');
        db.prepare(`INSERT INTO runs (id, status, dueAt, createdAt, mode, requestDigest, pendingLast, roleId, knowledgeId, agentSettings)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(randomUUID(), input.dueAt ? 'scheduled' : 'ready', input.dueAt, now, mode,
            mode === 'gemini' ? cloudDigest(roleId, cloudProfile(roleId), settings) : knowledgeId ? input.expectedDigest : null,
            Number(pendingLast), roleId, knowledgeId, settings ? JSON.stringify(settings) : null);
      } else if (input?.action === 'follow-up') {
        fields(input, ['action', 'id'], ['confirmGemini', 'expectedDigest']);
        requireValid(roleId === 'reception' && context?.followUpQuestion && isRecordId(input.id), '找不到可追問的會議。');
        if (!canAccept(roleId)) throw new InputError('此 Agent 已停收新任務。', 409);
        const parent = getParent.get(input.id);
        if (!parent || JSON.parse(parent.source)?.kind === 'desk' || parent.knowledgeId || parent.result.length > resultLimit || db.prepare(`SELECT id FROM runs WHERE parentId = ?
          AND status NOT IN ('failed', 'timed-out', 'cancelled', 'interrupted')`).get(input.id)) {
          throw new InputError('找不到可追問的會議，或此會議已有追問。', 409);
        }
        if (!settingsStillAllowed(parent.agentSettings)) throw new InputError('原任務的 Skill 已停用或移除，請重新安排。', 409);
        if (parent.mode === 'gemini') {
          const digest = gemini && cloudDigest(roleId, gemini, savedSettings(parent));
          if (!digest || input.expectedDigest !== digest || parent.requestDigest !== digest) {
            throw new InputError('Gemini 設定已變更，請重新開啟櫃檯確認。', 409);
          }
          requireValid(input.confirmGemini === true, '請先確認追問的外送範圍。');
        }
        db.prepare(`INSERT INTO runs (id, status, createdAt, mode, requestDigest, parentId, pendingLast, agentSettings)
          VALUES (?, 'queued', ?, ?, ?, ?, ?, ?)`).run(randomUUID(), now, parent.mode,
          parent.mode === 'gemini' ? followUpDigest(parent) : null, parent.id, parent.pendingLast, parent.agentSettings);
      } else if (input?.action === 'handoff') {
        fields(input, ['action', 'id']);
        requireValid(roleId === 'mine' && roleProfile('forge') && isRecordId(input.id), '只可交接已審查的礦山成果。');
        const source = getHandoff.get(input.id);
        if (!source || hasHandoff.get(input.id) || !canAccept('forge')) {
          throw new InputError('成果尚未審查、已交接，或鐵匠已停收任務。', 409);
        }
        const settings = effectiveSettings('forge', 'offline');
        db.prepare(`INSERT INTO runs (id, status, createdAt, roleId, mode, handoffId, agentSettings)
          VALUES (?, 'ready', ?, 'forge', 'offline', ?, ?)`).run(randomUUID(), now, source.id, settings ? JSON.stringify(settings) : null);
      } else if (input?.action === 'prototype.prepare') {
        fields(input, ['action', 'id', 'expectedDigest']);
        requireValid(roleId === 'forge' && prototype && isRecordId(input.id), '找不到可執行的隔離原型。');
        const source = getPrototypeSource.get(input.id);
        if (!canAccept(roleId) || !source || input.expectedDigest !== prototypeDigest(source) || existingPrototype.get(source.id)) {
          throw new InputError('草稿尚未審查、預覽已變更、已有驗證，或鐵匠已停收。', 409);
        }
        db.prepare(`INSERT INTO runs (id, status, createdAt, roleId, mode, prototypeId, requestDigest)
          VALUES (?, 'ready', ?, 'forge', 'offline', ?, ?)`).run(randomUUID(), now, source.id, input.expectedDigest);
      } else if (input?.action === 'cancel') {
        fields(input, ['action', 'id'], ['thread', 'access']);
        requireValid(isRecordId(input.id), '找不到可取消的任務。');
        if (chatRoom(roleId)) {
          const record = db.prepare('SELECT source FROM runs WHERE id=? AND roleId=?').get(input.id, roleId);
          const desk = record && JSON.parse(record.source);
          if (desk?.kind === 'desk' && desk.thread && (roleId !== 'reception' || desk.owner || input.thread)) {
            if (desk.owner) requireValid(isRecordId(input.access) && deskDigest([input.thread, input.access]) === desk.owner,
              '無權取消其他對話的任務。');
            desks.get(roleId).verify(input);
            requireValid(desk.thread === input.thread, '此任務不屬於目前對話。');
          } else {
            requireRole(roleId);
            requireValid(!input.thread, '此任務不屬於目前對話。');
          }
        }
        const { changes: cancelled } = db.prepare(`UPDATE runs SET status = 'cancelled', finishedAt = ?, result = ''
          WHERE id = ? AND roleId = ? AND status IN ('ready', 'scheduled', 'queued', 'running', 'held')`).run(now, input.id, roleId);
        if (!cancelled) throw new InputError('找不到可取消的任務。', 409);
        transfers.delete(input.id);
        files?.release(input.id);
        active.get(input.id)?.controller.abort();
      } else if (input?.action === 'review') {
        fields(input, ['action', 'id', 'expectedDigest']);
        requireValid(isRecordId(input.id), '找不到可審查的任務。');
        const job = db.prepare("SELECT * FROM runs WHERE id = ? AND roleId = ? AND status = 'done' AND reviewedAt IS NULL").get(input.id, roleId);
        if (!job || input.expectedDigest !== reviewDigest(job)) {
          throw new InputError('成果已審查或與預覽不符，請重新查看。', 409);
        }
        db.prepare('UPDATE runs SET reviewedAt = ? WHERE id = ?').run(now, job.id);
      } else {
        fields(input, ['action', 'id']);
        requireValid(input.action === 'start' && isRecordId(input.id), 'ADK 任務操作不符。');
        if (custom && !canAccept(roleId)) throw new InputError('此 Agent 已停用，請啟用後再開始任務。', 409);
        const { changes: started } = db.prepare("UPDATE runs SET status = 'queued' WHERE id = ? AND roleId = ? AND status IN ('ready', 'scheduled', 'held')")
          .run(input.id, roleId);
        if (!started) throw new InputError('找不到可啟動的任務。', 409);
      }
      publish();
      tick();
      return snapshot(roleId, '', 0, true);
    },
    close() {
      if (closed) return;
      closed = true;
      transfers.clear();
      files?.close();
      clearInterval(timer);
      for (const worker of active.values()) worker.controller.abort();
      for (const response of viewers.keys()) response.end();
      db.close();
    }
  };
}
