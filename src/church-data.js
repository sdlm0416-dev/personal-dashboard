import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { atomicWrite } from './storage.js';
import { fields, InputError, isDate, isRecordId, requireValid } from './validation.js';
import { validateConversations } from './church-conversations.js';

const stretch = promisify(scrypt);
export const PRIVATE_LIMIT = 2 * 1024 * 1024;
export const BACKUP_LIMIT = 3 * 1024 * 1024;
const minPassphraseLength = 8;
const maxPassphraseBytes = 256;
export const PASSPHRASE_POLICY = `密語去除首尾空白後須至少 ${minPassphraseLength} 個字元，整段最多 ${maxPassphraseBytes} 位元組。`;
const backupFormat = 'personal-dashboard.church-private';
const memoryFormat = 'personal-dashboard.church-memory';
const seedFormat = 'personal-dashboard.church-seeds';
const seedFields = ['id', 'key', 'type', 'content', 'source', 'recorded_on', 'status', 'sensitivity', 'scope'];
const types = ['preference', 'fact', 'value', 'observation', 'event'];
const statuses = ['active', 'pending', 'superseded', 'withdrawn'];
const decisions = ['unreviewed', 'approved', 'disabled', 'withdrawn'];
const hasText = (value, limit) => typeof value === 'string' && value.length <= limit && value.trim().length > 0;
const validKey = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,119}$/.test(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function validPassphrase(value) {
  return typeof value === 'string' && value.trim().length >= minPassphraseLength && Buffer.byteLength(value) <= maxPassphraseBytes;
}

async function derive(passphrase, salt) {
  return stretch(passphrase, Buffer.from(salt, 'hex'), 64, { N: 32768, maxmem: 64 * 1024 * 1024 });
}

const fresh = () => ({ revision: randomUUID(), records: [], withdrawals: [] });
const validId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value);
const withdrawalOf = ({ id, key }) => ({ id, key });

function withdrawalIndex(withdrawals) {
  const ids = new Set(withdrawals.map(entry => entry.id));
  const keys = new Set(withdrawals.map(entry => entry.key));
  return seed => ids.has(seed.id) || keys.has(seed.key);
}

function mergeWithdrawals(entries) {
  return [...new Map(entries.map(entry => [JSON.stringify([entry.id, entry.key]), entry])).values()];
}

function normalizeSeed(seed) {
  fields(seed, seedFields);
  requireValid(validId(seed.id), '種子識別碼不符。');
  const key = typeof seed.key === 'string' && /^[A-Za-z0-9._ -]+$/.test(seed.key) ? seed.key.trim().toLowerCase() : '';
  requireValid(validKey(key), '語意鍵格式不符。');
  requireValid(types.includes(seed.type) && statuses.includes(seed.status), '種子類型或狀態不符。');
  requireValid(hasText(seed.content, 8000) && hasText(seed.source, 1000), '種子內容或來源不符。');
  requireValid(isDate(seed.recorded_on), '種子日期須為有效的 YYYY-MM-DD。');
  requireValid(seed.sensitivity === 'private' && seed.scope === 'zhiyuan_private', '種子敏感度或範圍不符。');
  return { ...Object.fromEntries(seedFields.map(name => [name, seed[name]])), key };
}

function loadSeeds(input) {
  fields(input, ['format', 'version', 'seeds']);
  requireValid(input.format === seedFormat && input.version === 1, '種子包格式或版本不符。');
  requireValid(Array.isArray(input.seeds) && input.seeds.length > 0 && input.seeds.length <= 500, '種子包須含 1 至 500 筆。');
  return input.seeds.map(normalizeSeed);
}

function validateState(state) {
  fields(state, ['revision', 'records', 'withdrawals'], ['conversations']);
  requireValid(isRecordId(state.revision), '私密資料版本不符。');
  requireValid(Array.isArray(state.records) && state.records.length <= 1000, '私密資料最多 1,000 筆。');
  requireValid(Array.isArray(state.withdrawals) && state.withdrawals.length <= 2000, '撤回索引不符或超限。');
  for (const entry of state.withdrawals) {
    fields(entry, ['id', 'key']);
    requireValid(validId(entry.id) && validKey(entry.key), '撤回識別碼或語意鍵格式不符。');
  }
  const isWithdrawn = withdrawalIndex(state.withdrawals);
  const ids = new Set();
  const keys = new Set();
  requireValid(mergeWithdrawals(state.withdrawals).length === state.withdrawals.length, '撤回索引重複。');
  for (const record of state.records) {
    fields(record, ['seed', 'decision'], ['amendedContent']);
    const seed = normalizeSeed(record.seed);
    requireValid(seed.key === record.seed.key && !ids.has(seed.id) && !keys.has(seed.key), '私密資料的識別碼或語意鍵重複。');
    requireValid(decisions.includes(record.decision) && (record.decision === 'withdrawn') === isWithdrawn(seed), '種子審閱狀態不符。');
    requireValid(record.decision !== 'approved' || seed.status === 'active', '非啟用種子不可批准。');
    requireValid(seed.status !== 'withdrawn' || record.decision === 'withdrawn', '撤回種子不可恢復。');
    requireValid(!Object.hasOwn(record, 'amendedContent') || hasText(record.amendedContent, 8000), '修訂的記憶內容不符。');
    ids.add(seed.id);
    keys.add(seed.key);
  }
  if (Object.hasOwn(state, 'conversations')) validateConversations(state.conversations);
  return state;
}

const approvedRecords = state => state.records.filter(record => record.seed.scope === 'zhiyuan_private' &&
  record.seed.status === 'active' && record.decision === 'approved').map(record => ({
  ...record.seed, content: record.amendedContent ?? record.seed.content
}));

function encodeState(state) {
  const encoded = JSON.stringify(validateState(state));
  if (Buffer.byteLength(encoded) > PRIVATE_LIMIT) throw new InputError('私密資料超過 2 MiB。', 413);
  return encoded;
}

const hex = (value, bytes) => typeof value === 'string' && value.length === bytes * 2 && /^[a-f0-9]+$/.test(value);
const associatedData = (format, salt) => `${format}/1/${salt}`;

function encrypt(encoded, salt, key, format = backupFormat) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(associatedData(format, salt)));
  const ciphertext = Buffer.concat([cipher.update(encoded, 'utf8'), cipher.final()]);
  return {
    format, version: 1, salt, iv: iv.toString('hex'),
    tag: cipher.getAuthTag().toString('hex'), ciphertext: ciphertext.toString('base64')
  };
}

function validateEnvelope(envelope) {
  fields(envelope, ['format', 'version', 'salt', 'iv', 'tag', 'ciphertext']);
  requireValid(envelope.format === backupFormat && envelope.version === 1, '私密備份格式或版本不符。');
  requireValid(hex(envelope.salt, 16) && hex(envelope.iv, 12) && hex(envelope.tag, 16), '私密備份驗證欄位不符。');
  const text = envelope.ciphertext;
  requireValid(typeof text === 'string' && text.length > 0 && text.length <= Math.ceil(PRIVATE_LIMIT / 3) * 4, '私密備份容量不符。');
  const bytes = Buffer.from(text, 'base64');
  requireValid(bytes.length <= PRIVATE_LIMIT && bytes.toString('base64') === text, '私密備份編碼不符。');
  return bytes;
}

function decrypt(envelope, key) {
  const bytes = validateEnvelope(envelope);
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'hex'));
    decipher.setAAD(Buffer.from(associatedData(envelope.format, envelope.salt)));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'hex'));
    const decoded = Buffer.concat([decipher.update(bytes), decipher.final()]);
    return validateState(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decoded)));
  } catch {
    throw new InputError('無法驗證私密備份。請核對檔案和匯出時的密語。');
  }
}

async function readEnvelope(file) {
  if ((await stat(file)).size > BACKUP_LIMIT) throw new Error('Private file too large');
  const raw = await readFile(file, 'utf8');
  if (Buffer.byteLength(raw) > BACKUP_LIMIT) throw new Error('Private file too large');
  return JSON.parse(raw);
}

function planImport(state, seeds) {
  const ids = new Map(state.records.map(record => [record.seed.id, record.seed]));
  const keys = new Map(state.records.map(record => [record.seed.key, record.seed]));
  const isWithdrawn = withdrawalIndex(state.withdrawals);
  const additions = [];
  const entries = seeds.map(seed => {
    const byId = ids.get(seed.id);
    const byKey = keys.get(seed.key);
    let action = 'add';
    if (byId && same(normalizeSeed(byId), seed)) action = 'unchanged';
    else if (byId) action = 'id-conflict';
    else if (byKey) action = 'key-conflict';
    else if (isWithdrawn(seed)) action = 'withdrawn';
    else {
      ids.set(seed.id, seed);
      keys.set(seed.key, seed);
      additions.push(seed);
    }
    return { id: seed.id, key: seed.key, action };
  });
  const blocked = entries.some(entry => !['add', 'unchanged'].includes(entry.action));
  return { entries, blocked, additions };
}

export async function openChurchData(directory, passphrase, write = atomicWrite) {
  requireValid(validPassphrase(passphrase), PASSPHRASE_POLICY);
  const main = join(directory, 'private.json');
  const previous = join(directory, 'before-restore.json');
  let envelope;
  try {
    envelope = await readEnvelope(main);
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('無法讀取私密資料原檔。');
    // A missing main file with a safety copy is a recovery case, not first setup.
    try {
      await stat(previous);
      throw new Error('私密主檔遺失，請先回復原檔。');
    } catch (backupError) {
      if (backupError.code !== 'ENOENT') throw backupError;
    }
  }
  if (envelope !== undefined) validateEnvelope(envelope);
  const salt = envelope?.salt ?? randomBytes(16).toString('hex');
  const material = await derive(passphrase, salt);
  const key = Buffer.from(material.subarray(32));
  const verifier = Buffer.from(material.subarray(0, 32));
  material.fill(0);
  let state = envelope ? decrypt(envelope, key) : fresh();
  let pending = Promise.resolve();

  async function save(next) {
    const encoded = encodeState(next);
    const nextEnvelope = encrypt(encoded, salt, key);
    await write(main, JSON.stringify(nextEnvelope));
    state = next;
    envelope = nextEnvelope;
  }

  if (!envelope) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await save(state);
  }

  function serial(guard, operation) {
    const result = pending.then(() => {
      guard();
      return operation();
    });
    pending = result.catch(() => {});
    return result;
  }

  return {
    async verify(passphrase) {
      const candidate = await derive(passphrase, salt);
      const valid = timingSafeEqual(candidate.subarray(0, 32), verifier);
      candidate.fill(0);
      return valid;
    },
    read: guard => serial(guard, () => ({ revision: state.revision, records: state.records })),
    retrieve: guard => serial(guard, () => ({ records: approvedRecords(state) })),
    preview: (input, guard) => serial(guard, () => {
      const seeds = loadSeeds(input);
      const { entries, blocked } = planImport(state, seeds);
      const digest = createHash('sha256').update(JSON.stringify(seeds)).digest('hex');
      return { revision: state.revision, digest, entries, blocked };
    }),
    commit: (input, plan, guard) => serial(guard, async () => {
      const seeds = loadSeeds(input);
      const digest = createHash('sha256').update(JSON.stringify(seeds)).digest('hex');
      if (state.revision !== plan.revision || digest !== plan.digest) throw new InputError('資料已變更，請重新預檢。', 409);
      const { additions, blocked } = planImport(state, seeds);
      if (blocked) throw new InputError('請先處理種子識別碼、語意鍵或撤回衝突。', 409);
      if (additions.length) {
        const records = additions.map(seed => ({ seed, decision: seed.status === 'withdrawn' ? 'withdrawn' : 'unreviewed' }));
        const withdrawals = additions.filter(seed => seed.status === 'withdrawn').map(withdrawalOf);
        await save({ ...state, revision: randomUUID(), records: [...state.records, ...records], withdrawals: [...state.withdrawals, ...withdrawals] });
      }
      return { added: additions.length };
    }),
    review: (input, guard) => serial(guard, async () => {
      fields(input, ['id', 'decision', 'revision']);
      if (state.revision !== input.revision) throw new InputError('資料已變更，請重新整理。', 409);
      const record = state.records.find(record => record.seed.id === input.id);
      requireValid(record && ['approved', 'disabled', 'withdrawn'].includes(input.decision) &&
        (record.decision !== 'withdrawn' || input.decision === 'withdrawn'), '審閱操作不符。');
      requireValid(input.decision === 'withdrawn' || (record.seed.status === 'active' && record.decision !== 'withdrawn'), '此種子不可批准。');
      if (record.decision === input.decision) return { saved: true };
      const withdrawals = input.decision === 'withdrawn' ? [...state.withdrawals, withdrawalOf(record.seed)] : state.withdrawals;
      const records = state.records.map(item => item === record ? { ...item, decision: input.decision } : item);
      await save({ ...state, revision: randomUUID(), records, withdrawals });
      return { saved: true };
    }),
    changeMemory: (input, guard) => serial(guard, async () => {
      if (state.revision !== input?.revision) throw new InputError('記憶已變更，請重新載入。', 409);
      let records;
      if (input.action === 'candidate') {
        fields(input, ['action', 'revision', 'key', 'type', 'content', 'date']);
        const seed = normalizeSeed({ id: randomUUID(), key: input.key, type: input.type, content: input.content,
          source: '使用者新增候選', recorded_on: input.date, status: 'active', sensitivity: 'private', scope: 'zhiyuan_private' });
        const plan = planImport(state, [seed]);
        if (plan.blocked) throw new InputError('語意鍵已存在或已撤回。', 409);
        records = [...state.records, { seed, decision: 'unreviewed' }];
      } else if (input.action === 'revise') {
        fields(input, ['action', 'revision', 'id', 'content']);
        const prior = state.records.find(record => record.seed.id === input.id);
        requireValid(prior && prior.decision !== 'withdrawn' && hasText(input.content, 8000), '此記憶不可修訂或修訂內容不符。');
        records = state.records.map(record => record === prior ? { ...record, decision: 'unreviewed', amendedContent: input.content } : record);
      } else throw new InputError('記憶操作不符。');
      await save({ ...state, revision: randomUUID(), records });
      return { saved: true };
    }),
    readConversations: guard => serial(guard, () => state.conversations ?? []),
    changeConversations: (guard, operation) => serial(guard, () => operation(state.conversations ?? [], conversations => {
      guard();
      return save({ ...state, conversations });
    }, approvedRecords(state))),
    export: guard => serial(guard, () => envelope),
    exportMemory: guard => serial(guard, () => {
      const { revision, records, withdrawals } = state;
      return encrypt(encodeState({ revision, records, withdrawals }), salt, key, memoryFormat);
    }),
    restore: (replacement, sourcePassphrase, guard) => serial(guard, async () => {
      validateEnvelope(replacement);
      const restoredKey = await derive(sourcePassphrase, replacement.salt);
      let restored;
      try {
        restored = decrypt(replacement, restoredKey.subarray(32));
      } finally {
        restoredKey.fill(0);
      }
      const carried = [...state.withdrawals, ...restored.withdrawals];
      const isWithdrawn = withdrawalIndex(carried);
      const records = restored.records.map(record => isWithdrawn(record.seed) ? { ...record, decision: 'withdrawn' } : record);
      const withdrawals = mergeWithdrawals([...carried, ...records.filter(record => record.decision === 'withdrawn').map(record => withdrawalOf(record.seed))]);
      const next = { ...restored, revision: randomUUID(), records, withdrawals };
      encodeState(next);
      guard();
      await write(previous, JSON.stringify(envelope));
      guard();
      await save(next);
      return { restored: true };
    })
  };
}
