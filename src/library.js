import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { fields, InputError, isRecordId, isTimestamp, requireValid } from './validation.js';

const required = ['title', 'type', 'content'];
const optional = ['category', 'tags', 'source', 'url'];
const contentKeys = [...required, ...optional];
const trimmed = value => typeof value === 'string' ? value.trim() : value;

function validateText(value, max, label, needed = false) {
  requireValid(typeof value === 'string' && value.length <= max && (!needed || value.trim() !== ''),
    label + (needed ? '為必填，' : '') + '最多 ' + max.toLocaleString('zh-TW') + ' 字元。');
}

function validateContent(entry) {
  validateText(entry.title, 120, '標題', true);
  requireValid(entry.title.trim() === entry.title, '標題格式不符。');
  requireValid(entry.type === 'note' || entry.type === 'document', '請選擇學習筆記或技術文件。');
  validateText(entry.content, 20000, '文字內容', true);
  validateText(entry.category, 40, '分類');
  requireValid(entry.category.trim() === entry.category, '分類格式不符。');
  requireValid(Array.isArray(entry.tags) && entry.tags.length <= 12, '最多可填 12 個標籤。');
  requireValid(entry.tags.every(tag => typeof tag === 'string' && tag.length > 0 && tag.length <= 30
    && tag.trim() === tag && !/[,，\r\n]/.test(tag)) && new Set(entry.tags).size === entry.tags.length,
  '標籤須各為 1 至 30 字元，且不可重複或包含逗號及換行。');
  validateText(entry.source, 500, '來源文字');
  validateText(entry.url, 2048, '來源連結');
  if (entry.url) {
    const parsed = URL.parse(entry.url);
    requireValid(/^https?:\/\//i.test(entry.url) && !/[\s\\\u0000-\u001f\u007f]/.test(entry.url)
      && parsed && (parsed.protocol === 'https:' || parsed.protocol === 'http:') && !parsed.username && !parsed.password,
    '來源連結須為完整的 HTTP 或 HTTPS 網址，且不可包含帳號密碼。');
  }
}

export function validateLibrary(entries) {
  requireValid(Array.isArray(entries), '圖書館條目必須為陣列。');
  const ids = new Set();
  for (const entry of entries) {
    fields(entry, ['id', ...contentKeys, 'createdAt', 'updatedAt', 'revisions']);
    validateContent(entry);
    requireValid(isRecordId(entry.id) && !ids.has(entry.id), '圖書館條目識別碼無效或重複。');
    ids.add(entry.id);
    requireValid(isTimestamp(entry.createdAt) && isTimestamp(entry.updatedAt) && Array.isArray(entry.revisions),
      '圖書館條目的時間或修訂紀錄不符。');
    let last = entry.createdAt;
    for (const revision of entry.revisions) {
      fields(revision, ['at', 'changed']);
      requireValid(isTimestamp(revision.at) && revision.at > last, '圖書館修訂時間順序不符。');
      requireValid(Array.isArray(revision.changed) && revision.changed.length > 0
        && revision.changed.every(key => contentKeys.includes(key)) && new Set(revision.changed).size === revision.changed.length,
      '圖書館修訂欄位不符。');
      last = revision.at;
    }
    requireValid(entry.updatedAt === last, '圖書館更新時間與修訂紀錄不一致。');
  }
}

function findEntry(entries, id) {
  requireValid(isRecordId(id), '圖書館條目識別碼不符。');
  const entry = entries.find(record => record.id === id);
  if (!entry) throw new InputError('找不到此圖書館條目，請重新讀取清單。', 404);
  return entry;
}

export function createLibrary(storage) {
  return {
    list: async () => ((await storage.read()).library ?? [])
      .map(({ id, title, type, category, tags, updatedAt }) => ({ id, title, type, category, tags, updatedAt }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title, 'zh-TW') || a.id.localeCompare(b.id)),
    detail: async id => findEntry((await storage.read()).library ?? [], id),
    knowledge: async id => {
      const entry = findEntry((await storage.read()).library ?? [], id);
      const excerpt = entry.content.slice(0, 1200);
      const digest = createHash('sha256').update(JSON.stringify([entry.id, entry.updatedAt, entry.title, entry.content])).digest('hex');
      return { id: entry.id, title: entry.title, version: entry.updatedAt, excerpt, digest };
    },
    change: input => storage.transact((data, now) => {
      const editing = input?.action === 'update';
      requireValid(editing || input?.action === 'create', '找不到此圖書館操作。');
      fields(input, ['action', ...required, ...(editing ? ['id', 'expectedUpdatedAt'] : [])], optional);
      const content = {
        title: trimmed(input.title), type: input.type, content: input.content,
        category: trimmed(input.category === undefined ? '' : input.category),
        tags: Array.isArray(input.tags) ? input.tags.map(trimmed) : input.tags === undefined ? [] : input.tags,
        source: trimmed(input.source === undefined ? '' : input.source),
        url: trimmed(input.url === undefined ? '' : input.url)
      };
      validateContent(content);
      if (!editing) {
        const at = now.toISOString();
        const entry = { id: randomUUID(), ...content, createdAt: at, updatedAt: at, revisions: [] };
        (data.library ??= []).push(entry);
        return entry;
      }
      const entry = findEntry(data.library ?? [], input.id);
      requireValid(isTimestamp(input.expectedUpdatedAt), '請提供圖書館條目的更新時間。');
      if (entry.updatedAt !== input.expectedUpdatedAt) {
        throw new InputError('此條目已更新。請保留需要的文字，重新開啟條目再編輯。', 409);
      }
      const changed = contentKeys.filter(key => key === 'tags'
        ? JSON.stringify(entry.tags) !== JSON.stringify(content.tags) : entry[key] !== content[key]);
      if (!changed.length) return entry;
      const at = new Date(Math.max(now.getTime(), Date.parse(entry.updatedAt) + 1)).toISOString();
      entry.revisions.push({ at, changed });
      return Object.assign(entry, content, { updatedAt: at });
    })
  };
}
