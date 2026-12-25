import { randomUUID } from 'node:crypto';
import { researchTextFields as textFields, researchUrlError, validResearchUrl } from '../public/research-fields.js';
import { fields, InputError, isRecordId, isTimestamp, requireValid } from './validation.js';

const textKeys = Object.keys(textFields);
const optional = [...textKeys.filter(key => key !== 'name'), 'tags', 'featured'];
const contentKeys = ['name', 'status', ...optional];
const preserveWhitespace = ['question', 'observations', 'summary'];
const statuses = ['pending', 'researching', 'organized'];
const trim = value => typeof value === 'string' ? value.trim() : value;

function validateContent(entry) {
  requireValid(typeof entry.name === 'string' && entry.name.trim(), '請填寫主題名稱。');
  for (const [key, [max, label]] of Object.entries(textFields)) {
    const value = entry[key];
    requireValid(typeof value === 'string' && value.length <= max, label + '最多 ' + max + ' 字元。');
    if (!preserveWhitespace.includes(key)) requireValid(value === value.trim(), label + '格式不符。');
  }
  requireValid(statuses.includes(entry.status), '請選擇有效的研究狀態。');
  requireValid(entry.status !== 'organized' || entry.summary.trim(), '標為「已整理」前，請填寫成果摘要。');
  requireValid(typeof entry.featured === 'boolean', '精選設定不符。');
  requireValid(Array.isArray(entry.tags) && entry.tags.length <= 12, '最多可填 12 個標籤。');
  requireValid(entry.tags.every(tag => typeof tag === 'string' && tag.length >= 1 && tag.length <= 30
    && tag.trim() === tag && !/[,，\r\n]/.test(tag)) && new Set(entry.tags).size === entry.tags.length,
  '標籤須各為 1 至 30 字元，且不可重複或包含逗號及換行。');
  requireValid(validResearchUrl(entry.url), researchUrlError);
}

export function validateResearch(entries) {
  requireValid(Array.isArray(entries), '礦山研究紀錄必須為陣列。');
  const ids = new Set();
  for (const entry of entries) {
    fields(entry, ['id', 'revision', 'createdAt', 'updatedAt', ...contentKeys]);
    validateContent(entry);
    requireValid(isRecordId(entry.id) && !ids.has(entry.id) && isRecordId(entry.revision),
      '研究紀錄識別碼或版本無效。');
    ids.add(entry.id);
    requireValid(isTimestamp(entry.createdAt) && isTimestamp(entry.updatedAt) && entry.updatedAt >= entry.createdAt,
      '研究紀錄的建立或更新時間不符。');
  }
}

function findEntry(entries, id) {
  requireValid(isRecordId(id), '研究紀錄識別碼不符。');
  const entry = entries.find(item => item.id === id);
  if (!entry) throw new InputError('找不到此研究紀錄，請重新讀取清單。', 404);
  return entry;
}

export function validateResearchHandoffs(handoffs) {
  requireValid(Array.isArray(handoffs), '鐵匠鋪研究交接必須為陣列。');
  const sources = new Set();
  for (const handoff of handoffs) {
    fields(handoff, ['researchId', 'name', 'summary', 'handedOffAt']);
    requireValid(isRecordId(handoff.researchId) && !sources.has(handoff.researchId), '交接的研究識別碼無效或重複。');
    requireValid(typeof handoff.name === 'string' && handoff.name.trim() && handoff.name.length <= textFields.name[0],
      '交接的研究名稱無效。');
    requireValid(typeof handoff.summary === 'string' && handoff.summary.trim() && handoff.summary.length <= textFields.summary[0],
      '交接的成果摘要無效。');
    requireValid(isTimestamp(handoff.handedOffAt), '交接時間無效。');
    sources.add(handoff.researchId);
  }
}

export function createResearch(storage) {
  return {
    list: async (includeSources = false) => ((await storage.read()).mineResearch ?? [])
      .map(({ id, name, status, category, tags, featured, updatedAt, source, url }) => ({
        id, name, status, category, tags, featured, updatedAt, ...(includeSources ? { source, url } : {})
      }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name, 'zh-TW') || a.id.localeCompare(b.id)),
    detail: async id => findEntry((await storage.read()).mineResearch ?? [], id),
    handoffs: async researchId => {
      const handoffs = (await storage.read()).forgeResearchHandoffs ?? [];
      if (researchId === null) return handoffs.sort((a, b) => b.handedOffAt.localeCompare(a.handedOffAt));
      requireValid(isRecordId(researchId), '研究紀錄識別碼不符。');
      return handoffs.find(item => item.researchId === researchId) ?? null;
    },
    handoff: input => storage.transact((data, now) => {
      fields(input, ['researchId', 'expectedRevision']);
      requireValid(isRecordId(input.researchId) && isRecordId(input.expectedRevision), '研究紀錄識別碼或版本無效。');
      const existing = data.forgeResearchHandoffs?.find(item => item.researchId === input.researchId);
      if (existing) return existing;
      const entry = findEntry(data.mineResearch ?? [], input.researchId);
      if (entry.status !== 'organized') throw new InputError('原研究目前尚未整理。標為「已整理」後才可交接。', 409);
      if (input.expectedRevision !== entry.revision) {
        throw new InputError('原研究已更新。請關閉確認畫面並重新開啟原研究，再確認交接內容。', 409);
      }
      const handoff = { researchId: entry.id, name: entry.name, summary: entry.summary, handedOffAt: now.toISOString() };
      (data.forgeResearchHandoffs ??= []).push(handoff);
      return handoff;
    }),
    change: input => storage.transact((data, now) => {
      const editing = input?.action === 'update';
      requireValid(editing || input?.action === 'create', '找不到此研究操作。');
      fields(input, ['action', 'name', ...(editing ? ['id', 'status', 'expectedRevision'] : [])], optional);
      const content = Object.fromEntries(textKeys.map(key => {
        const value = Object.hasOwn(input, key) ? input[key] : '';
        return [key, preserveWhitespace.includes(key) ? value : trim(value)];
      }));
      content.status = editing ? input.status : 'pending';
      content.tags = Array.isArray(input.tags) ? input.tags.map(trim) : input.tags === undefined ? [] : input.tags;
      content.featured = input.featured === undefined ? false : input.featured;
      validateContent(content);
      if (!editing) {
        const at = now.toISOString();
        const entry = { id: randomUUID(), revision: randomUUID(), ...content, createdAt: at, updatedAt: at };
        (data.mineResearch ??= []).push(entry);
        return entry;
      }
      const entry = findEntry(data.mineResearch ?? [], input.id);
      requireValid(isRecordId(input.expectedRevision), '請提供編輯時的研究紀錄版本。');
      if (entry.revision !== input.expectedRevision) {
        throw new InputError('此紀錄已在別處更新。本次輸入仍在表單中。請先複製要保留的內容，再重新開啟紀錄比對。', 409);
      }
      const changed = contentKeys.some(key => key === 'tags'
        ? JSON.stringify(entry.tags) !== JSON.stringify(content.tags) : entry[key] !== content[key]);
      if (!changed) return entry;
      const updatedAt = new Date(Math.max(now.getTime(), Date.parse(entry.updatedAt) + 1)).toISOString();
      return Object.assign(entry, content, { updatedAt, revision: randomUUID() });
    })
  };
}
