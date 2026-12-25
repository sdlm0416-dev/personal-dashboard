import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStorage, emptyData } from '../src/storage.js';

const instant = '2026-11-29T00:00:00.000Z';

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), '工作台 測試 '));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, storage: createStorage(directory, () => new Date(instant)) };
}

test('空白資料與並行寫入，重開後兩筆資料仍存在', async t => {
  const { directory, storage } = await fixture(t);
  assert.deepEqual(await storage.read(), emptyData(instant));
  await Promise.all([1, 2].map(day => storage.transact(data => {
    data.dailyReviews.push({ date: '2026-11-0' + day, ratings: { start: day } });
  })));
  assert.equal((await createStorage(directory).read()).dailyReviews.length, 2);
});

test('還原保護現有資料並拒絕無效匯入', async t => {
  const { directory, storage } = await fixture(t);
  const original = emptyData(instant);
  original.dailyReviews.push({ date: '2026-11-29', ratings: { motivation: 3 } });
  await storage.transact(data => Object.assign(data, original));
  await assert.rejects(storage.restore({ ...original, meta: { ...original.meta, version: 2 } }));
  assert.deepEqual(await storage.read(), original);
  const backup = await storage.restore(emptyData(instant));
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'backups', backup), 'utf8')), original);
  assert.deepEqual(await storage.read(), emptyData(instant));
});

test('損毀主檔拒絕一般寫入，明確還原時逐位元備份', async t => {
  const { directory, storage } = await fixture(t);
  const main = join(directory, 'dashboard.json');
  await writeFile(main, '{ broken');
  await assert.rejects(storage.read(), /原檔已保留/);
  await assert.rejects(storage.transact(() => {}), /原檔已保留/);
  await assert.rejects(storage.restore({ meta: null }));
  assert.equal(await readFile(main, 'utf8'), '{ broken');
  assert.deepEqual(await readdir(directory), ['dashboard.json']);
  const backup = await storage.restore(emptyData(instant));
  assert.equal(await readFile(join(directory, 'backups', backup), 'utf8'), '{ broken');
  assert.deepEqual(await storage.read(), emptyData(instant));
});
