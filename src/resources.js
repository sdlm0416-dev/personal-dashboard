import { randomUUID } from 'node:crypto';
import { fields, InputError, isRecordId, isTimestamp, requireValid } from './validation.js';
import { versionTransferOptions } from '../public/version-transfer.js';

const required = ['name', 'type'];
const optional = ['url', 'description', 'content', 'category', 'source', 'license', 'sourceVersion'];
const recordFields = [...required, ...optional];

function validateText(value, max, label, needed = false) {
  requireValid(typeof value === 'string' && value.length <= max && (!needed || value.trim() !== ''),
    label + (needed ? '為必填，' : '') + '最多 ' + max.toLocaleString('zh-TW') + ' 字元。');
}

const builtins = new Map([['asset', '素材連結'], ['prompt', '提示詞'], ['template', '模板'], ['module', '程式模組']]);

function validateTypes(types) {
  requireValid(Array.isArray(types), '資源類型必須為陣列。');
  const ids = new Set(builtins.keys());
  const names = new Set(builtins.values());
  for (const type of types) {
    fields(type, ['id', 'name']);
    validateText(type.name, 40, '類型名稱', true);
    const key = type.name.normalize('NFKC').toLowerCase();
    requireValid(isRecordId(type.id) && !ids.has(type.id), '資源類型識別碼無效或重複。');
    requireValid(type.name === type.name.trim() && !names.has(key), '類型名稱重複或格式不符。');
    ids.add(type.id);
    names.add(key);
  }
  return ids;
}

function validateResource(resource, types) {
  validateText(resource.name, 120, '名稱', true);
  validateText(resource.category, 40, '資源分類');
  requireValid(resource.name === resource.name.trim() && resource.category === resource.category.trim(),
    '名稱或分類格式不符。');
  requireValid(types.has(resource.type), '請選擇仍存在的資源類型。');
  const isAsset = resource.type === 'asset';
  validateText(resource.url, 2048, '素材連結', isAsset);
  validateText(resource.description, 2000, '描述');
  validateText(resource.content, 20000, '文字內容', !isAsset);
  validateText(resource.source, 500, '來源');
  validateText(resource.license, 500, '授權');
  validateText(resource.sourceVersion, 120, '來源版本');
  if (isAsset) {
    const parsed = URL.parse(resource.url);
    requireValid(/^https?:\/\/[^/]/i.test(resource.url) && !/[\s\\\u0000-\u001f\u007f]/.test(resource.url)
      && parsed?.hostname && !parsed.username && !parsed.password,
    '素材連結須為完整的 HTTP 或 HTTPS 網址，且不可包含帳號密碼。');
    requireValid(resource.content === '', '素材連結請使用描述欄位。');
  } else {
    requireValid(resource.url === '' && resource.description === '', '請使用文字內容欄位。');
  }
}

export function validateResources(resources, customTypes = []) {
  const types = validateTypes(customTypes);
  requireValid(Array.isArray(resources), '倉庫資源必須為陣列。');
  const ids = new Set();
  const transferIds = new Set();
  for (const resource of resources) {
    fields(resource, ['id', ...recordFields, 'createdAt', 'updatedAt'], ['transferId']);
    validateResource(resource, types);
    requireValid(isRecordId(resource.id) && !ids.has(resource.id), '資源識別碼無效或重複。');
    ids.add(resource.id);
    requireValid(isTimestamp(resource.createdAt) && isTimestamp(resource.updatedAt)
      && resource.updatedAt >= resource.createdAt, '資源的建立或更新時間不符。');
    if (Object.hasOwn(resource, 'transferId')) {
      requireValid(isRecordId(resource.transferId) && !transferIds.has(resource.transferId), '轉存預覽識別碼無效或重複。');
      transferIds.add(resource.transferId);
    }
  }
}

function requireVersionTransfer(data, input) {
  requireValid([input.transferId, input.researchId, input.versionId].every(isRecordId), '轉存預覽或作品版本識別碼無效。');
  const item = data.forgeProduction?.find(entry => entry.researchId === input.researchId);
  const version = item?.versions?.find(entry => entry.id === input.versionId);
  if (!version) throw new InputError('找不到轉存來源版本，請重新開啟作品版本。', 404);
  const option = versionTransferOptions(version.outcome).find(entry => entry.key === input.choice);
  requireValid(option && option.type === input.type, '此作品版本沒有該項可轉存的成果。');
}

function findResource(resources, id) {
  requireValid(isRecordId(id), '資源識別碼不符。');
  const resource = resources.find(entry => entry.id === id);
  if (!resource) throw new InputError('找不到此資源，請重新讀取清單。', 404);
  return resource;
}

export function createResources(storage) {
  return {
    types: async () => (await storage.read()).resourceTypes ?? [],
    list: async () => ((await storage.read()).resources ?? [])
      .map(({ id, name, type, category, updatedAt }) => ({ id, name, type, category, updatedAt }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name, 'zh-TW') || a.id.localeCompare(b.id)),
    detail: async id => findResource((await storage.read()).resources ?? [], id),
    change: input => storage.transact((data, now) => {
      if (input?.action === 'type.create') {
        fields(input, ['action', 'name']);
        const type = { id: randomUUID(), name: typeof input.name === 'string' ? input.name.trim() : input.name };
        (data.resourceTypes ??= []).push(type);
        validateTypes(data.resourceTypes);
        return type;
      }
      if (input?.action === 'type.delete') {
        fields(input, ['action', 'id']);
        requireValid(isRecordId(input.id), '只能刪除自訂類型。');
        const index = data.resourceTypes?.findIndex(type => type.id === input.id) ?? -1;
        if (index < 0) throw new InputError('類型已不存在，請重新整理。', 409);
        if (data.resources?.some(resource => resource.type === input.id)) {
          throw new InputError('此類型仍有資源使用，請先編輯資源改選其他類型。', 409);
        }
        data.resourceTypes.splice(index, 1);
        if (!data.resourceTypes.length) delete data.resourceTypes;
        return { id: input.id };
      }
      if (input?.action === 'delete') {
        fields(input, ['action', 'id', 'expectedUpdatedAt']);
        const resource = findResource(data.resources ?? [], input.id);
        if (resource.updatedAt !== input.expectedUpdatedAt) {
          throw new InputError('資源已更新，請重新確認內容後再刪除。', 409);
        }
        data.resources.splice(data.resources.indexOf(resource), 1);
        return { id: input.id };
      }
      const editing = input?.action === 'update';
      const transferring = input?.action === 'version.transfer';
      requireValid(editing || transferring || input?.action === 'create', '找不到此資源操作。');
      fields(input, ['action', ...required, ...(editing ? ['id', 'expectedUpdatedAt'] : []),
        ...(transferring ? ['transferId', 'researchId', 'versionId', 'choice'] : [])], optional);
      if (transferring) {
        requireValid(isRecordId(input.transferId), '轉存預覽識別碼無效。');
        const existing = data.resources?.find(resource => resource.transferId === input.transferId);
        if (existing) return existing;
        requireVersionTransfer(data, input);
      }
      const content = Object.fromEntries(recordFields.map(key => {
        const value = Object.hasOwn(input, key) ? input[key] : '';
        const trim = key !== 'content' && key !== 'description';
        return [key, trim && typeof value === 'string' ? value.trim() : value];
      }));
      validateResource(content, validateTypes(data.resourceTypes ?? []));
      if (!editing) {
        const at = now.toISOString();
        const resource = { id: randomUUID(), ...content, createdAt: at, updatedAt: at };
        if (transferring) resource.transferId = input.transferId;
        (data.resources ??= []).push(resource);
        return resource;
      }
      const resource = findResource(data.resources ?? [], input.id);
      requireValid(isTimestamp(input.expectedUpdatedAt), '請提供資源的更新時間。');
      if (resource.updatedAt !== input.expectedUpdatedAt) {
        throw new InputError('此資源已更新。請保留需要的文字，重新開啟資源再編輯。', 409);
      }
      if (recordFields.every(key => resource[key] === content[key])) return resource;
      const updatedAt = new Date(Math.max(now.getTime(), Date.parse(resource.updatedAt) + 1)).toISOString();
      return Object.assign(resource, content, { updatedAt });
    })
  };
}
