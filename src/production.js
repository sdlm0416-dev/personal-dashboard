import { randomUUID } from 'node:crypto';
import { gameDnaCategory, researchTextFields, validResearchUrl } from '../public/research-fields.js';
import { fields, InputError, isRecordId, isTimestamp, requireValid } from './validation.js';

const statuses = ['pending', 'in-progress', 'completed'];
const canReference = entry => entry.category === gameDnaCategory && entry.status === 'organized';
const specificationFields = ['name', 'goal', 'rules', 'verification'];
const outcomeFields = ['prototypeUrl', 'codeUrl', 'notes'];
const verificationFields = ['kind', 'title', 'subject', 'result'];
const verificationKinds = ['technical', 'acceptance'];
const verificationResults = ['passed', 'failed', 'blocked'];
const trim = value => typeof value === 'string' ? value.trim() : value;
const versionNameKey = name => name.replace(/[A-Z]/g, letter => letter.toLowerCase());

function validateContent({ name, description, status }) {
  requireValid(typeof name === 'string' && name.trim() && name.length <= 120 && name === name.trim(),
    '製作項目名稱必須為 1 至 120 字元。');
  requireValid(typeof description === 'string' && description.length <= 4000,
    '製作說明最多 4,000 字元。');
  requireValid(statuses.includes(status), '請選擇有效的製作狀態。');
}

export function validateSpecification({ name, goal, rules, verification }) {
  requireValid(typeof name === 'string' && name.trim() && name === name.trim() && name.length <= 120,
    '規格名稱必須為 1 至 120 字元。');
  requireValid(typeof rules === 'string' && rules.trim() && rules.length <= 8000,
    '核心規則必須為 1 至 8,000 字元。');
  requireValid(typeof goal === 'string' && goal.length <= 2000, '玩家目標最多 2,000 字元。');
  requireValid(typeof verification === 'string' && verification.length <= 4000, '待驗證條件最多 4,000 字元。');
}

function validateOutcome({ prototypeUrl, codeUrl, notes }) {
  for (const [label, url] of [['原型連結', prototypeUrl], ['程式碼連結', codeUrl]]) {
    requireValid(typeof url === 'string' && url.length <= 2048 && url === url.trim() && validResearchUrl(url),
      label + '須為完整的 HTTP 或 HTTPS 網址（最多 2,048 字元），且不可包含帳號密碼。');
  }
  requireValid(typeof notes === 'string' && notes.length <= 4000, '成果說明最多 4,000 字元。');
  requireValid(prototypeUrl || codeUrl || notes.trim(), '請至少填寫一項成果。');
}

function validateVerification({ kind, title, subject, result, notes }) {
  requireValid(verificationKinds.includes(kind), '請選擇紀錄類型。');
  requireValid(typeof title === 'string' && title.trim() && title === title.trim() && title.length <= 120,
    '驗證項目必須為 1 至 120 字元。');
  requireValid(typeof subject === 'string' && subject.trim() && subject === subject.trim() && subject.length <= 200,
    '受測版本或成果必須為 1 至 200 字元。');
  requireValid(verificationResults.includes(result), '請選擇結果。');
  requireValid(typeof notes === 'string' && notes.length <= 4000, '結果說明最多 4,000 字元。');
  requireValid(result === 'passed' || notes.trim(), '結果為「未通過」或「受阻」時，請填寫結果說明。');
}

function validateVerificationRecords(records) {
  requireValid(Array.isArray(records), '測試及人工驗收紀錄必須為陣列。');
  const ids = new Set();
  for (const record of records) {
    fields(record, ['id', 'recordedAt', ...verificationFields, 'notes']);
    requireValid(isRecordId(record.id) && !ids.has(record.id), '驗證紀錄識別碼無效或重複。');
    requireValid(isTimestamp(record.recordedAt), '驗證紀錄時間無效。');
    validateVerification(record);
    ids.add(record.id);
  }
}

function validateVersionContent({ name, notes }) {
  requireValid(typeof name === 'string' && name.trim() && name === name.trim() && name.length <= 120,
    '版本名稱必須為 1 至 120 字元。');
  requireValid(typeof notes === 'string' && notes.trim() && notes.length <= 4000,
    '改良說明必須為 1 至 4,000 字元。');
}

function validateVersions(versions, verificationRecords) {
  requireValid(Array.isArray(versions), '作品版本必須為陣列。');
  const names = new Set();
  const ids = new Set();
  const verificationIds = new Set(verificationRecords.map(record => record.id));
  for (const version of versions) {
    fields(version, ['id', 'recordedAt', 'name', 'notes'], ['outcome', 'verificationId']);
    validateVersionContent(version);
    requireValid(isRecordId(version.id) && !ids.has(version.id), '作品版本識別碼無效或重複。');
    requireValid(isTimestamp(version.recordedAt), '作品版本登錄時間無效。');
    const name = versionNameKey(version.name);
    requireValid(!names.has(name), '同一項目不可使用重複的版本名稱。');
    if (Object.hasOwn(version, 'outcome')) {
      fields(version.outcome, outcomeFields);
      validateOutcome(version.outcome);
    }
    if (Object.hasOwn(version, 'verificationId')) {
      requireValid(verificationIds.has(version.verificationId), '版本僅可關聯同一製作項目的測試或人工驗收紀錄。');
    }
    names.add(name);
    ids.add(version.id);
  }
}

function requireCurrent(item, revision, conflictMessage = '此製作項目或其內容已在別處更新。請先複製要保留的輸入，再取消編輯並重新開啟項目比對。') {
  if (!item) throw new InputError('找不到此製作項目，請重新讀取清單。', 404);
  requireValid(isRecordId(revision), '請提供編輯時的製作項目版本。');
  if (item.revision !== revision) {
    throw new InputError(conflictMessage, 409);
  }
}

function saveRecord(item, key, record) {
  if (Object.keys(record).every(field => record[field] === item[key]?.[field])) return item;
  return Object.assign(item, { [key]: record, revision: randomUUID() });
}

export function validateProduction(items) {
  requireValid(Array.isArray(items), '鐵匠鋪製作清單必須為陣列。');
  const sources = new Set();
  for (const item of items) {
    fields(item, ['researchId', 'revision', 'name', 'description', 'status'],
      ['gameDna', 'specification', 'outcome', 'verificationRecords', 'versions']);
    requireValid(isRecordId(item.researchId) && !sources.has(item.researchId) && isRecordId(item.revision),
      '製作項目來源重複或識別碼無效。');
    validateContent(item);
    if (Object.hasOwn(item, 'gameDna')) {
      fields(item.gameDna, ['researchId', 'name']);
      const { researchId, name } = item.gameDna;
      requireValid(isRecordId(researchId) && typeof name === 'string' && name.trim() && name === name.trim()
        && name.length <= researchTextFields.name[0], 'Game DNA 參考的研究識別碼或名稱無效。');
    }
    if (Object.hasOwn(item, 'specification')) {
      fields(item.specification, specificationFields);
      validateSpecification(item.specification);
    }
    if (Object.hasOwn(item, 'outcome')) {
      fields(item.outcome, outcomeFields);
      validateOutcome(item.outcome);
    }
    if (Object.hasOwn(item, 'verificationRecords')) validateVerificationRecords(item.verificationRecords);
    if (Object.hasOwn(item, 'versions')) validateVersions(item.versions, item.verificationRecords ?? []);
    sources.add(item.researchId);
  }
}

function resolveReference(research, current, requestedId) {
  if (requestedId === undefined || requestedId === current?.researchId) return current;
  if (requestedId === null) return undefined;
  requireValid(isRecordId(requestedId), 'Game DNA 參考的研究識別碼無效。');
  const entry = research.find(item => item.id === requestedId && canReference(item));
  if (!entry) {
    throw new InputError('選取的研究目前無法作為 Game DNA 參考。請重新選擇，或移除參考再儲存。', 409);
  }
  return { researchId: entry.id, name: entry.name };
}

export function createProduction(storage) {
  return {
    candidates: async () => ((await storage.read()).mineResearch ?? [])
      .filter(canReference)
      .map(({ id, name, summary, source, url }) => ({ id, name, summary, source, url }))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-TW') || a.id.localeCompare(b.id)),
    view: async researchId => {
      const items = (await storage.read()).forgeProduction ?? [];
      if (researchId === null) return items.slice().reverse();
      requireValid(isRecordId(researchId), '交接識別碼無效。');
      return items.find(item => item.researchId === researchId) ?? null;
    },
    saveSpecification: input => storage.transact(data => {
      fields(input, ['researchId', 'expectedRevision', 'name', 'rules'], ['goal', 'verification']);
      requireValid(isRecordId(input.researchId), '製作項目識別碼無效。');
      const item = data.forgeProduction?.find(record => record.researchId === input.researchId);
      requireCurrent(item, input.expectedRevision);
      const specification = {
        name: trim(input.name),
        goal: Object.hasOwn(input, 'goal') ? input.goal : '',
        rules: input.rules,
        verification: Object.hasOwn(input, 'verification') ? input.verification : ''
      };
      validateSpecification(specification);
      return saveRecord(item, 'specification', specification);
    }),
    saveOutcome: input => storage.transact(data => {
      fields(input, ['researchId', 'expectedRevision'], outcomeFields);
      requireValid(isRecordId(input.researchId), '製作項目識別碼無效。');
      const item = data.forgeProduction?.find(record => record.researchId === input.researchId);
      requireCurrent(item, input.expectedRevision);
      const outcome = {
        prototypeUrl: Object.hasOwn(input, 'prototypeUrl') ? trim(input.prototypeUrl) : '',
        codeUrl: Object.hasOwn(input, 'codeUrl') ? trim(input.codeUrl) : '',
        notes: Object.hasOwn(input, 'notes') ? input.notes : ''
      };
      validateOutcome(outcome);
      return saveRecord(item, 'outcome', outcome);
    }),
    appendVerification: input => storage.transact((data, now) => {
      fields(input, ['researchId', 'expectedRevision', ...verificationFields], ['notes']);
      requireValid(isRecordId(input.researchId), '製作項目識別碼無效。');
      const item = data.forgeProduction?.find(record => record.researchId === input.researchId);
      requireCurrent(item, input.expectedRevision, '此製作項目已在別處更新。草稿已保留，請重新載入並核對後再儲存。');
      const record = {
        kind: input.kind,
        title: trim(input.title),
        subject: trim(input.subject),
        result: input.result,
        notes: Object.hasOwn(input, 'notes') ? input.notes : ''
      };
      validateVerification(record);
      (item.verificationRecords ??= []).push({ id: randomUUID(), recordedAt: now.toISOString(), ...record });
      item.revision = randomUUID();
      return item;
    }),
    appendVersion: input => storage.transact((data, now) => {
      fields(input, ['researchId', 'expectedRevision', 'name', 'notes'], ['verificationId']);
      requireValid(isRecordId(input.researchId), '製作項目識別碼無效。');
      const item = data.forgeProduction?.find(record => record.researchId === input.researchId);
      requireCurrent(item, input.expectedRevision, '此製作項目已在別處更新。草稿已保留，請重新載入並核對成果及紀錄後再登錄。');
      const content = { name: trim(input.name), notes: input.notes };
      validateVersionContent(content);
      const name = versionNameKey(content.name);
      requireValid(!item.versions?.some(version => versionNameKey(version.name) === name),
        '同一項目不可使用重複的版本名稱。');
      if (Object.hasOwn(input, 'verificationId')) {
        requireValid(item.verificationRecords?.some(record => record.id === input.verificationId),
          '版本僅可關聯同一製作項目的測試或人工驗收紀錄。');
      }
      const version = { id: randomUUID(), recordedAt: now.toISOString(), ...content };
      if (item.outcome) version.outcome = { ...item.outcome };
      if (input.verificationId) version.verificationId = input.verificationId;
      (item.versions ??= []).push(version);
      item.revision = randomUUID();
      return item;
    }),
    change: input => storage.transact(data => {
      const editing = input?.action === 'update';
      requireValid(editing || input?.action === 'create', '找不到此製作操作。');
      fields(input, ['action', 'researchId', 'name', ...(editing ? ['status', 'expectedRevision'] : [])],
        editing ? ['description', 'gameDnaResearchId'] : ['description']);
      const { researchId } = input;
      requireValid(isRecordId(researchId), '交接識別碼無效。');
      const existing = data.forgeProduction?.find(item => item.researchId === researchId);
      if (!editing && existing) return existing;

      const content = {
        name: trim(input.name),
        description: Object.hasOwn(input, 'description') ? input.description : '',
        status: editing ? input.status : 'pending'
      };
      validateContent(content);
      if (editing) {
        requireCurrent(existing, input.expectedRevision);
        const gameDna = resolveReference(data.mineResearch ?? [], existing.gameDna, input.gameDnaResearchId);
        if (gameDna === existing.gameDna && Object.keys(content).every(key => content[key] === existing[key])) return existing;
        if (gameDna) existing.gameDna = gameDna;
        else delete existing.gameDna;
        return Object.assign(existing, content, { revision: randomUUID() });
      }
      if (!data.forgeResearchHandoffs?.some(handoff => handoff.researchId === researchId)) {
        throw new InputError('目前無法讀取來源交接，請重新開啟研究交接。', 404);
      }
      const item = { researchId, revision: randomUUID(), ...content };
      (data.forgeProduction ??= []).push(item);
      return item;
    })
  };
}
