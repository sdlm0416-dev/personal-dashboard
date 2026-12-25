import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { guildLimits, roles, skills } from '../public/guild-catalog.js';
import { fields, InputError, isRecordId, isTimestamp, requireValid } from './validation.js';
import { validateSpecification } from './production.js';
import {
  receptionDocument, receptionErrors, receptionModel, receptionProfile, receptionRequestDigest
} from './reception-gemini.js';

const emptyGuild = () => ({ roles: {}, commissions: [] });
const textValid = (value, limit) => typeof value === 'string' && value.length <= limit;
const modelValid = value => typeof value === 'string' && /^gemini-[a-z0-9.-]{1,80}$/.test(value);
const active = job => job.status === 'queued' || job.status === 'running';
const canRetrySimulation = job => job?.status === 'failed' && !job.retryOf && !job.geminiSource && !job.productionInput && job.roleId !== 'reception';
const formKeys = ['roleId', 'objective', 'projectId', 'constraints', 'deliverables', 'acceptanceCriteria', 'inputRefs'];
const previewLifetime = 5 * 60_000;
const maxReceptionPreviews = 32;
const receptionTimeout = 60_000;
const sample = {
  'guild-master': { kind: 'plan', text: '先界定里程碑，再比較優先順序與風險，最後核對驗收條件。' },
  reception: { kind: 'summary', text: '依主題分類，整理摘要、來源和待確認事項。' },
  mine: { kind: 'candidate', text: '候選機制：在有限回合內選擇探索或整備。比較短回合決策與資源累積的取捨。' },
  forge: { kind: 'specification', text: '規格草案：每回合選一次行動，記錄資源變化，測試資源耗盡與回合結束。' }
};
// A result can encode each of its 160 units as a six-byte JSON escape.
// Reserve another 128 bytes while queued for the transition to running.
export function guildReservedBytes(guild) {
  return guild?.commissions.reduce((bytes, job) => bytes +
    (job.status === 'queued' ? 1280 : job.status === 'running' ? 1152 : 0) +
    (job.geminiSource && active(job) ? 640 : 0), 0) ?? 0;
}

function validateRole(role, roleId) {
  fields(role, ['guidance', 'skillIds'], roleId === 'reception' ? ['acceptingCommissions'] : []);
  if (Object.hasOwn(role, 'acceptingCommissions')) {
    requireValid(role.acceptingCommissions === false, '櫃檯委託接收設定不符。');
  }
  requireValid(textValid(role.guidance, guildLimits.guidance), '角色指引超過 2,000 字或格式不符。');
  requireValid(Array.isArray(role.skillIds) && role.skillIds.length <= Object.keys(skills).length &&
    role.skillIds.every(id => typeof id === 'string' && Object.hasOwn(skills, id)) &&
    new Set(role.skillIds).size === role.skillIds.length, 'Skills 設定不符。');
}

function validateForm(job, projects, prior) {
  requireValid(typeof job.roleId === 'string' && Object.hasOwn(roles, job.roleId), '找不到此角色。');
  requireValid(job.projectId === '' || projects.has(job.projectId), '找不到委託專案。');
  for (const key of ['objective', 'constraints', 'deliverables', 'acceptanceCriteria']) {
    requireValid(textValid(job[key], guildLimits[key]), '委託文字欄位格式不符或超過 500 字。');
  }
  requireValid(job.objective.trim().length > 0, '請輸入委託目標。');
  requireValid(Array.isArray(job.inputRefs) && job.inputRefs.length <= 1 && job.inputRefs.every(id => {
    const source = prior.get(id);
    return job.roleId === 'forge' && source?.roleId === 'mine' && source.status === 'done';
  }), '請選擇已完成的礦山候選機制。');
}

const cancelledBeforeStart = job => job.status === 'cancelled' && job.log.length === 2;

function validateExecution(job) {
  const receptionStop = job.roleId === 'reception' && ['cancelled', 'timed-out'].includes(job.status);
  requireValid((receptionStop || ['queued', 'running', 'done', 'failed'].includes(job.status)) &&
    Array.isArray(job.log), '委託狀態或紀錄不符。');
  const events = job.status === 'queued' || cancelledBeforeStart(job) ? ['queued'] : ['queued', 'running'];
  if (!active(job)) {
    const event = job.log[events.length]?.event;
    const restored = job.geminiSource && cancelledBeforeStart(job) && event === 'restore-cancelled';
    requireValid(event === job.status || (job.status === 'failed' && event === 'interrupted') || restored,
      '委託結束紀錄不符。');
    events.push(event);
  }
  requireValid(job.log.length === events.length, '委託狀態或紀錄不符。');
  job.log.forEach((entry, index) => {
    fields(entry, ['event', 'at']);
    requireValid(entry.event === events[index] && isTimestamp(entry.at) &&
      (index === 0 || entry.at >= job.log[index - 1].at), '委託時間或紀錄順序不符。');
  });
  if (job.status === 'done') {
    fields(job.result, ['kind', 'text']);
    requireValid(job.result.kind === sample[job.roleId].kind && textValid(job.result.text, 160) &&
      job.result.text.trim() && job.error === '', '模擬成果不符。');
  } else {
    requireValid(job.result === null && textValid(job.error, 100) &&
      (job.status === 'failed' ? job.error.trim() : job.error === ''), '模擬錯誤紀錄不符。');
  }
}

function validateProductionInput(job) {
  const input = job.productionInput;
  fields(input, ['researchId', 'revision', 'name', 'description'], ['specification', 'gameDnaName']);
  requireValid(job.roleId === 'forge' && isRecordId(input.researchId) && isRecordId(input.revision)
    && textValid(input.name, 120) && input.name.trim()
    && textValid(input.description, 4000), '製作項目委託的輸入格式不符。');
  if (Object.hasOwn(input, 'specification')) {
    fields(input.specification, ['name', 'goal', 'rules', 'verification']);
    validateSpecification(input.specification);
  }
  if (Object.hasOwn(input, 'gameDnaName')) {
    requireValid(textValid(input.gameDnaName, 120) && input.gameDnaName.trim(), 'Game DNA 參考名稱不符。');
  }
}

export function validateGuild(guild, projects = []) {
  fields(guild, ['roles', 'commissions'], ['meetingPendingLast']);
  if (Object.hasOwn(guild, 'meetingPendingLast')) {
    requireValid(typeof guild.meetingPendingLast === 'boolean', '櫃檯會議偏好不符。');
  }
  fields(guild.roles, [], Object.keys(roles));
  for (const [id, settings] of Object.entries(guild.roles)) validateRole(settings, id);
  requireValid(Array.isArray(guild.commissions), '委託清單格式不符。');
  const projectIds = new Set(projects.map(project => project.id));
  const prior = new Map();
  const retried = new Set();
  let pending = false;
  for (const job of guild.commissions) {
    fields(job, ['id', ...formKeys, 'dependencies', 'status', 'error', 'log', 'result'],
      ['productionInput', 'roleSettings', 'reviewedAt', 'geminiSource', 'geminiModel', 'geminiDigest', 'geminiResult', 'retryOf']);
    requireValid(isRecordId(job.id) && !prior.has(job.id), '委託 ID 不符或重複。');
    requireValid(Array.isArray(job.dependencies) && job.dependencies.length === 0, '此階段的相依任務應留空。');
    validateForm(job, projectIds, prior);
    if (Object.hasOwn(job, 'retryOf')) {
      const source = prior.get(job.retryOf);
      requireValid(canRetrySimulation(source) && formKeys.every(key => JSON.stringify(source[key]) === JSON.stringify(job[key])) && !job.geminiSource && !job.productionInput &&
        !retried.has(job.retryOf), '模擬重試來源不符或已使用。');
      retried.add(job.retryOf);
    }
    if (Object.hasOwn(job, 'productionInput')) validateProductionInput(job);
    if (Object.hasOwn(job, 'roleSettings')) {
      requireValid(job.roleId === 'reception', '此角色尚未支援委託設定快照。');
      validateRole(job.roleSettings);
    }
    validateExecution(job);
    if (Object.hasOwn(job, 'geminiSource')) {
      requireValid(job.roleId === 'reception' && typeof job.geminiSource === 'string' &&
        /^S[0-9]{2}$/.test(job.geminiSource) && modelValid(job.geminiModel) &&
        typeof job.geminiDigest === 'string' && /^[a-f0-9]{64}$/.test(job.geminiDigest), '櫃檯 Gemini 委託不符。');
      requireValid((job.status === 'done') === Object.hasOwn(job, 'geminiResult'), '櫃檯 Gemini 成果狀態不符。');
    }
    requireValid(!(Object.hasOwn(job, 'geminiModel') || Object.hasOwn(job, 'geminiDigest')) ||
      Object.hasOwn(job, 'geminiSource'), '櫃檯 Gemini 請求設定不符。');
    if (Object.hasOwn(job, 'geminiResult')) {
      fields(job.geminiResult, ['category', 'actions', 'modelVersion']);
      const { category, actions, modelVersion } = job.geminiResult;
      requireValid(Object.hasOwn(job, 'geminiSource') && textValid(category, 20) && category.trim() &&
        Array.isArray(actions) && actions.length <= 2 &&
        actions.every(action => textValid(action, 45) && action.trim()) && new Set(actions).size === actions.length &&
        (modelVersion === null || modelValid(modelVersion)), '櫃檯 Gemini 成果不符。');
    }
    if (Object.hasOwn(job, 'reviewedAt')) {
      requireValid(job.roleId === 'reception' && job.status === 'done' && isTimestamp(job.reviewedAt) &&
        job.reviewedAt >= job.log.at(-1).at, '櫃檯成果審查紀錄不符。');
    }
    requireValid(!pending || job.status === 'queued' || cancelledBeforeStart(job), '委託執行順序不符。');
    pending ||= active(job);
    prior.set(job.id, job);
  }
}

function advance(job, status, now, event = status) {
  job.status = status;
  job.log.push({ event, at: new Date(Math.max(now.getTime(), Date.parse(job.log.at(-1).at))).toISOString() });
}

export function interruptGuild(guild, now) {
  const running = guild?.commissions.find(job => job.status === 'running');
  if (!running) return;
  advance(running, 'failed', now, 'interrupted');
  running.error = '模擬執行中斷。排隊項目可繼續處理。';
}

export function restoreGuild(guild, now) {
  interruptGuild(guild, now);
  for (const job of guild?.commissions ?? []) {
    if (job.geminiSource && job.status === 'queued') advance(job, 'cancelled', now, 'restore-cancelled');
  }
}

async function simulateLocally(job, signal) {
  await delay(1500, undefined, { signal, ref: false });
  if (job.productionInput) {
    const { name, specification, description } = job.productionInput;
    const context = (specification?.rules || description.trim() || name).replace(/\s+/g, ' ').trim();
    const excerpt = context.length > 54
      ? context.slice(0, 54).replace(/[\uD800-\uDBFF]$/, '') + '…'
      : context;
    return {
      kind: 'specification',
      text: '模擬規格草案\n輸入摘錄：' + excerpt + '\n本機範本：先寫出玩家目標，再列出每回合可做的行動、結束條件及計分方式。待驗證：首回合能否開始、結束判定是否只執行一次。'
    };
  }
  return { ...sample[job.roleId] };
}

function queuedJob(form, id, now) {
  return { ...form, id, dependencies: [], status: 'queued', error: '', result: null,
    log: [{ event: 'queued', at: now.toISOString() }] };
}

function receptionSettings(guild) {
  const settings = guild?.roles.reception ?? roles.reception;
  if (settings.acceptingCommissions === false) {
    throw new InputError('櫃檯小姐已停止接收新委託。請先在角色設定重新開啟。', 409);
  }
  return { guidance: settings.guidance, skillIds: [...settings.skillIds] };
}

export function createGuild(storage, simulate = simulateLocally, receptionTimeoutMs = receptionTimeout, runGemini) {
  const receptionPreviews = new Map();
  let generation = 0;
  let requested = false;
  let worker;
  let attempt;
  let enabled = false;
  let awaitingResume = false;

  function pause(guild) {
    generation++;
    receptionPreviews.clear();
    requested = false;
    enabled = false;
    awaitingResume = guild?.commissions.some(active) ?? false;
    attempt?.controller.abort();
  }

  async function run(job, signal) {
    if (job.geminiSource) {
      if (!runGemini) return { error: receptionErrors.configuration };
      if (!receptionDocument(job.geminiSource) || job.geminiDigest !== receptionRequestDigest(job.geminiSource)) {
        return { error: 'Gemini 請求內容已變更，請重新預覽並確認。' };
      }
      try {
        const outcome = await runGemini(job.geminiSource, job.geminiModel, signal);
        if (outcome.status === 'pending_review') {
          const { summary, category, actions } = outcome.draft;
          return { result: { kind: 'summary', text: summary },
            geminiResult: { category, actions, modelVersion: outcome.modelVersion } };
        }
        return { error: receptionErrors[outcome.code] ?? receptionErrors.service, timedOut: outcome.code === 'timeout' };
      } catch {
        return { error: receptionErrors.service };
      }
    }
    try {
      const result = await simulate(job, signal);
      if (result?.kind === sample[job.roleId].kind && textValid(result.text, 160) && result.text.trim()) {
        return { result: { kind: result.kind, text: result.text } };
      }
    } catch {
      return { error: '本機模擬執行失敗。' };
    }
    return { error: job.roleId === 'reception' ? '本機模擬未產生符合格式的摘要。' : '本機模擬執行失敗。' };
  }

  async function drain() {
    while (requested) {
      const current = generation;
      requested = false;
      const job = await storage.transact((data, now) => {
        if (current !== generation) return;
        const jobs = data.guild?.commissions ?? [];
        if (jobs.some(item => item.status === 'running')) return;
        const next = jobs.find(item => item.status === 'queued');
        if (next) advance(next, 'running', now);
        return next;
      });
      if (!job || current !== generation) continue;
      const controller = new AbortController();
      const { signal } = controller;
      attempt = { id: job.id, controller };
      const stopped = new Promise(resolve => signal.addEventListener('abort', () => resolve(null), { once: true }));
      let timedOut = false;
      const timer = job.roleId === 'reception' ? setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, receptionTimeoutMs).unref() : undefined;
      const simulation = run(job, signal);
      try {
        const outcome = await Promise.race([simulation, stopped]);
        clearTimeout(timer);
        await storage.transact((data, now) => {
          if (current !== generation) return;
          const running = data.guild?.commissions.find(item => item.id === job.id && item.status === 'running');
          if (!running) return;
          if (timedOut || outcome?.timedOut) {
            advance(running, 'timed-out', now);
          } else if (outcome?.result) {
            advance(running, 'done', now);
            running.result = outcome.result;
            if (outcome.geminiResult) running.geminiResult = outcome.geminiResult;
          } else {
            advance(running, 'failed', now);
            running.error = outcome?.error ?? '本機模擬執行失敗。';
          }
        });
      } finally {
        // Keep the worker slot until the simulator has actually stopped.
        await simulation;
        attempt = undefined;
      }
      if (current === generation) requested = true;
    }
  }

  function start() {
    if (awaitingResume) return;
    enabled = true;
    requested = true;
    worker ??= drain().catch(error => console.error('模擬佇列儲存失敗', error)).finally(() => {
      worker = undefined;
      if (requested) start();
      else enabled = false;
    });
  }

  async function previewReception(input) {
    const gemini = input.action === 'commission.previewGemini';
    fields(input, gemini ? ['action', 'sourceId'] : ['action', ...formKeys]);
    const { action, ...draft } = input;
    const geminiSource = gemini ? draft.sourceId : undefined;
    const document = gemini && typeof geminiSource === 'string' && receptionDocument(geminiSource);
    if (gemini) {
      requireValid(document, '請選擇內建合成文書。');
      if (!runGemini) throw new InputError(receptionErrors.configuration, 409);
    }
    const form = gemini ? {
      roleId: 'reception', objective: '整理合成文書 ' + geminiSource, projectId: '', constraints: '',
      deliverables: '', acceptanceCriteria: '', inputRefs: []
    } : draft;
    requireValid(form.roleId === 'reception', '目前僅支援櫃檯委託預覽。');
    const current = generation;
    const data = await storage.read();
    if (current !== generation) throw new InputError('工作台已重新載入，請重新預覽。', 409);
    const projects = data.aiDashboard?.projects ?? [];
    validateForm(form, new Set(projects.map(project => project.id)), new Map());
    const roleSettings = receptionSettings(data.guild);
    const projectName = projects.find(project => project.id === form.projectId)?.name ?? '';
    const now = Date.now();
    for (const [id, preview] of receptionPreviews) {
      if (preview.expires <= now) receptionPreviews.delete(id);
    }
    if (receptionPreviews.size >= maxReceptionPreviews) {
      receptionPreviews.delete(receptionPreviews.keys().next().value);
    }
    const previewId = randomUUID();
    const preview = gemini
      ? { form, geminiSource, gemini: { model: receptionModel, document, profile: receptionProfile } }
      : { form, roleSettings, projectName };
    receptionPreviews.set(previewId, { ...preview, expires: now + previewLifetime,
      geminiDigest: gemini ? receptionRequestDigest(geminiSource) : undefined });
    return { previewId, ...preview };
  }

  async function confirmReception(input) {
    fields(input, ['action', 'previewId']);
    const id = input.previewId;
    requireValid(isRecordId(id), '櫃檯委託預覽識別碼不符。');
    const created = await storage.transact((data, now) => {
      const existing = data.guild?.commissions.find(job => job.id === id);
      if (existing?.roleId === 'reception') return false;
      const preview = receptionPreviews.get(id);
      if (!preview || preview.expires <= Date.now()) {
        throw new InputError('委託預覽已失效，請重新預覽。', 409);
      }
      const { form, roleSettings, projectName, geminiSource, gemini, geminiDigest } = preview;
      const currentSettings = receptionSettings(data.guild);
      const currentName = data.aiDashboard?.projects.find(project => project.id === form.projectId)?.name ?? '';
      if ((form.projectId && (!currentName || currentName !== projectName))
        || (roleSettings && JSON.stringify(currentSettings) !== JSON.stringify(roleSettings))) {
        throw new InputError('角色設定或專案已變更，請重新預覽。', 409);
      }
      (data.guild ??= emptyGuild()).commissions.push({
        ...queuedJob(form, id, now),
        ...(gemini ? { geminiSource, geminiModel: gemini.model, geminiDigest } : { roleSettings })
      });
      return true;
    });
    receptionPreviews.delete(id);
    if (created) start();
    return { id };
  }

  async function cancelReception(input) {
    fields(input, ['action', 'id']);
    const { id } = input;
    requireValid(isRecordId(id), '櫃檯委託識別碼不符。');
    const cancelledGeneration = await storage.transact((data, now) => {
      const job = data.guild?.commissions.find(item => item.id === id && item.roleId === 'reception');
      if (!job) throw new InputError('找不到此櫃檯模擬委託。', 404);
      if (job.status === 'cancelled') return;
      if (!active(job)) throw new InputError('此模擬委託已結束。', 409);
      advance(job, 'cancelled', now);
      return generation;
    });
    if (cancelledGeneration === generation && attempt?.id === id) attempt.controller.abort();
    return { id };
  }

  async function reviewReception(input) {
    fields(input, ['action', 'id', 'expectedText'], ['expectedDetails']);
    const { id, expectedText, expectedDetails } = input;
    requireValid(isRecordId(id) && textValid(expectedText, 160), '櫃檯成果識別碼或預覽內容不符。');
    return storage.transact((data, now) => {
      const job = data.guild?.commissions.find(item => item.id === id && item.roleId === 'reception');
      if (!job) throw new InputError('找不到此櫃檯模擬委託。', 404);
      if (job.status !== 'done' || job.result.text !== expectedText ||
        JSON.stringify(job.geminiResult) !== expectedDetails) {
        throw new InputError('此委託沒有可確認的成果，或成果已變更。請重新查看歷史。', 409);
      }
      job.reviewedAt ??= new Date(Math.max(now.getTime(), Date.parse(job.log.at(-1).at))).toISOString();
      return { id, reviewedAt: job.reviewedAt };
    });
  }

  return {
    pause,
    async meetingPendingLast() {
      return (await storage.read()).guild?.meetingPendingLast ?? true;
    },
    recover: () => storage.transact((data, now) => {
      interruptGuild(data.guild, now);
      awaitingResume = data.guild?.commissions.some(active) ?? false;
    }),
    async view() {
      const data = await storage.read();
      const guild = data.guild ?? emptyGuild();
      const paused = guild.commissions.some(active) && !enabled;
      return { ...guild, paused };
    },
    async viewProduction(researchId) {
      requireValid(isRecordId(researchId), '製作項目識別碼無效。');
      const data = await storage.read();
      const commissions = (data.guild?.commissions ?? []).filter(job => job.productionInput?.researchId === researchId);
      return { commissions, paused: !enabled && commissions.some(active) };
    },
    async createProductionCommission(input) {
      const result = await storage.transact((data, now) => {
        fields(input, ['researchId', 'expectedRevision', 'previewId']);
        const { researchId, expectedRevision, previewId } = input;
        requireValid([researchId, expectedRevision, previewId].every(isRecordId), '製作項目、版本或預覽識別碼無效。');
        const existing = data.guild?.commissions.find(job => job.id === previewId);
        if (existing) {
          if (existing.productionInput?.researchId !== researchId || existing.productionInput.revision !== expectedRevision) {
            throw new InputError('預覽已被使用，請重新開啟委託預覽。', 409);
          }
          return { id: existing.id, created: false };
        }
        const item = data.forgeProduction?.find(record => record.researchId === researchId);
        if (!item) throw new InputError('找不到此製作項目，請重新讀取清單。', 404);
        if (item.revision !== expectedRevision) {
          throw new InputError('製作項目已更新。請重新載入並核對本次委託使用的內容。', 409);
        }
        const { revision, name, description, specification, gameDna } = item;
        const productionInput = { researchId, revision, name, description };
        if (specification) productionInput.specification = { ...specification };
        if (gameDna) productionInput.gameDnaName = gameDna.name;
        const form = {
          roleId: 'forge', objective: '整理規格：' + name, projectId: '', constraints: '',
          deliverables: '', acceptanceCriteria: '', inputRefs: [], productionInput
        };
        (data.guild ??= emptyGuild()).commissions.push(queuedJob(form, previewId, now));
        return { id: previewId, created: true };
      });
      if (result.created) start();
      return { id: result.id };
    },
    async change(input) {
      if (['commission.preview', 'commission.previewGemini'].includes(input?.action)) return previewReception(input);
      if (input?.action === 'commission.confirm') return confirmReception(input);
      if (input?.action === 'commission.cancel') return cancelReception(input);
      if (input?.action === 'commission.review') return reviewReception(input);
      if (input?.action === 'resume') {
        fields(input, ['action'], ['localOnly']);
        requireValid(input.localOnly === undefined || input.localOnly === true, '繼續佇列模式不符。');
        const resumedGeneration = await storage.transact((data, now) => {
          if (input.localOnly && data.guild?.commissions.some(job => job.geminiSource && active(job))) {
            throw new InputError('有外部模型委託待處理，無法只繼續本機模擬佇列。', 409);
          }
          if (!worker) interruptGuild(data.guild, now);
          return generation;
        });
        if (resumedGeneration === generation) {
          awaitingResume = false;
          start();
        }
        return {};
      }
      const result = await storage.transact((data, now) => {
        const guild = data.guild ??= emptyGuild();
        if (input?.action === 'meeting.preference') {
          fields(input, ['action', 'pendingLast']);
          requireValid(typeof input.pendingLast === 'boolean', '櫃檯會議偏好不符。');
          guild.meetingPendingLast = input.pendingLast;
          return { pendingLast: guild.meetingPendingLast };
        }
        if (input?.action === 'role.save') {
          fields(input, ['action', 'roleId', 'settings'], ['acceptingCommissions']);
          requireValid(typeof input.roleId === 'string' && Object.hasOwn(roles, input.roleId), '找不到此角色。');
          validateRole(input.settings);
          if (Object.hasOwn(input, 'acceptingCommissions')) {
            requireValid(input.roleId === 'reception' && typeof input.acceptingCommissions === 'boolean',
              '櫃檯委託接收設定不符。');
          }
          const accepting = input.acceptingCommissions ?? guild.roles[input.roleId]?.acceptingCommissions;
          guild.roles[input.roleId] = accepting === false
            ? { ...input.settings, acceptingCommissions: false }
            : input.settings;
          return {};
        }
        if (input?.action === 'commission.retry') {
          fields(input, ['action', 'id']);
          const source = guild.commissions.find(job => job.id === input.id);
          requireValid(canRetrySimulation(source), '此委託無法直接重試。');
          const existing = guild.commissions.find(job => job.retryOf === source.id);
          if (existing) return { id: existing.id, existing: true };
          if (guild.commissions.some(job => job.geminiSource && active(job))) throw new InputError('有外部模型委託待處理，請先個別核對。', 409);
          const form = Object.fromEntries(formKeys.map(key => [key, source[key]]));
          const job = { ...queuedJob(form, randomUUID(), now), retryOf: source.id };
          guild.commissions.push(job);
          return { id: job.id };
        }
        requireValid(input?.action === 'commission.create', '找不到此公會操作。');
        fields(input, ['action', ...formKeys]);
        const { action, ...form } = input;
        if (form.roleId === 'reception') {
          throw new InputError('請先預覽並確認櫃檯模擬委託。', 409);
        }
        const job = queuedJob(form, randomUUID(), now);
        guild.commissions.push(job);
        return { id: job.id };
      });
      if (result.id && !result.existing) start();
      return result.existing ? { id: result.id } : result;
    }
  };
}
