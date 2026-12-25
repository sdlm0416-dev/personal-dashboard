import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DATA_VERSION, MAX_DATA_BYTES } from './config.js';
import { InputError, validateData } from './validation.js';
import { guildReservedBytes } from './guild.js';
import { expeditionReservedBytes } from './expedition.js';

export function emptyData(now) {
  return {
    meta: { version: DATA_VERSION, createdAt: now, updatedAt: now },
    recurringTasks: [], tasks: [], dailyReviews: [],
    settings: { generated: [], continued: [], priorities: [] }
  };
}

export async function atomicWrite(destination, content) {
  const temporary = destination + '.' + randomUUID() + '.tmp';
  try {
    const file = await open(temporary, 'wx', 0o600);
    try {
      await file.writeFile(content);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, destination);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

export function fitsStorageLimit(encoded, data) {
  return Buffer.byteLength(encoded) + guildReservedBytes(data?.guild) + expeditionReservedBytes(data?.expedition) <= MAX_DATA_BYTES;
}

function encodeData(data) {
  validateData(data);
  const encoded = JSON.stringify(data);
  if (!fitsStorageLimit(encoded, data)) throw new InputError('資料連同進行中或排隊的紀錄所需空間超過 5 MiB，無法儲存。', 413);
  return encoded;
}

export function createStorage(directory, clock = () => new Date()) {
  const main = join(directory, 'dashboard.json');
  let pending = Promise.resolve();

  function enqueue(operation) {
    const next = pending.then(operation);
    pending = next.catch(() => {});
    return next;
  }

  async function readRaw() {
    try {
      return await readFile(main);
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async function load() {
    const raw = await readRaw();
    if (raw === null) return emptyData(clock().toISOString());
    try {
      if (raw.length > MAX_DATA_BYTES) throw new Error('資料過大');
      return validateData(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)));
    } catch {
      throw new InputError('現有資料無法讀取或驗證，原檔已保留。', 500);
    }
  }

  async function save(encoded) {
    await mkdir(directory, { recursive: true });
    await atomicWrite(main, encoded);
  }

  return {
    read: () => enqueue(load),
    transact: operation => enqueue(async () => {
      const data = await load();
      const before = JSON.stringify(data);
      const now = clock();
      const result = await operation(data, now);
      if (JSON.stringify(data) !== before) {
        data.meta.updatedAt = new Date(Math.max(now.getTime(), Date.parse(data.meta.updatedAt))).toISOString();
        await save(encodeData(data));
      }
      return result;
    }),
    restore: (replacement, guard = () => {}, { prepare, onRestored } = {}) => enqueue(async () => {
      let encoded = encodeData(replacement);
      const raw = await readRaw();
      const now = clock();
      guard(now);
      if (prepare) {
        prepare(replacement, now);
        encoded = encodeData(replacement);
      }
      const backupDirectory = join(directory, 'backups');
      await mkdir(backupDirectory, { recursive: true });
      const backupName = 'before-restore-' + randomUUID() + '.json';
      await atomicWrite(join(backupDirectory, backupName), raw ?? JSON.stringify(emptyData(now.toISOString()), null, 2) + '\n');
      await save(encoded);
      onRestored?.();
      return backupName;
    })
  };
}
