import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dashboardServer, listen } from '../src/server.js';
import { localDate } from '../src/config.js';
import { filterEntries, readLibraryImport } from '../public/library.js';

const api = '/api/library';
const note = {
  title: '  Node 學習  ', type: 'note', content: '第一行\n第二行',
  category: ' 後端 ', tags: ['Node', ' 測試 '], source: '測試手冊',
  url: 'https://example.test/guide'
};

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'dashboard-library-'));
  const now = new Date('2026-12-06T02:00:00.000Z');
  const open = () => listen(dashboardServer({ dataDir: directory, clock: () => now }), 0);
  let server = await open();
  const close = () => new Promise(resolve => server.close(resolve));
  t.after(async () => {
    await close();
    await rm(directory, { recursive: true, force: true });
  });
  async function request(path, { input, status = 200, origin } = {}) {
    const base = 'http://127.0.0.1:' + server.address().port;
    const response = await fetch(base + path, input === undefined ? undefined : {
      method: 'POST', headers: {
        Origin: origin ?? base, 'Content-Type': 'application/json', 'X-Dashboard-Date': localDate(now)
      }, body: JSON.stringify(input)
    });
    const data = await response.json();
    if (Array.isArray(status)) {
      assert.ok(status.includes(response.status), JSON.stringify(data));
      return { status: response.status, data };
    }
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }
  return {
    directory, request, now,
    create: input => request(api, { input: { action: 'create', ...input } }),
    detail: id => request(api + '/item?id=' + id),
    restore: input => request('/api/restore', { input }),
    restart: async () => { await close(); server = await open(); }
  };
}

test('館藏交換接受版本化 JSON 或原樣文字，建立新條目時沿用原驗證', async t => {
  const { create, detail } = await fixture(t);
  const text = readLibraryImport('機制.md', '# 機制\n<code>保持純文字</code>');
  const original = await create(text);
  const copy = await create(readLibraryImport('export.json',
    JSON.stringify({ format: 'guild-library-entry-v1', entry: original })));
  assert.notEqual(original.id, copy.id);
  assert.equal(copy.content, original.content);
  assert.equal((await detail(original.id)).content, text.content);
  assert.throws(() => readLibraryImport('backup.json', '{"version":1}'), /公會圖書館條目/);
  assert.throws(() => readLibraryImport('logic.js', 'alert(1)'), /請選擇/);
});

test('圖書館新增、讀取、編輯、修訂，並防止並行及重複編輯覆寫', async t => {
  const { request, create, detail, restart, now, directory } = await fixture(t);
  assert.deepEqual(await request(api), []);
  assert.deepEqual(await readdir(directory), []);
  const entry = await create(note);
  assert.equal(entry.title, 'Node 學習');
  assert.equal(entry.category, '後端');
  assert.deepEqual(entry.tags, ['Node', '測試']);
  assert.equal(entry.createdAt, now.toISOString());
  assert.equal(entry.updatedAt, entry.createdAt);
  assert.deepEqual(entry.revisions, []);
  assert.equal(entry.source, note.source);
  assert.equal(entry.url, note.url);
  assert.equal(entry.content, note.content);
  assert.deepEqual(await detail(entry.id), entry);
  assert.deepEqual(await request(api), [{
    id: entry.id, title: entry.title, type: entry.type, category: entry.category, tags: entry.tags, updatedAt: entry.updatedAt
  }]);

  const update = { action: 'update', id: entry.id, expectedUpdatedAt: entry.updatedAt, ...note, content: '已更新' };
  const results = await Promise.all([1, 2].map(() => request(api, { input: update, status: [200, 409] })));
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  const updated = results.find(result => result.status === 200).data;
  assert.equal(updated.id, entry.id);
  assert.equal(updated.createdAt, entry.createdAt);
  assert.ok(updated.updatedAt > entry.updatedAt);
  assert.deepEqual(updated.revisions, [{ at: updated.updatedAt, changed: ['content'] }]);
  const noChange = await request(api, { input: { ...update, expectedUpdatedAt: updated.updatedAt } });
  assert.deepEqual(noChange, updated);
  await restart();
  assert.deepEqual(await detail(entry.id), updated);
});

test('圖書館標題查詢可與分類及標籤交集篩選', () => {
  const entries = [
    { title: 'Ｎｏｄｅ 學習', category: '後端', tags: ['測試'] },
    { title: 'Node 部署', category: '後端', tags: ['發行'] },
    { title: 'Node 工具', category: '工具', tags: ['測試'] },
    { title: '資料整理', category: '後端', tags: ['Node'] }
  ];
  assert.deepEqual(filterEntries(entries), entries);
  assert.deepEqual(filterEntries(entries, { query: ' node ' }), entries.slice(0, 3));
  assert.deepEqual(filterEntries(entries, { query: 'node', category: '後端', tag: '測試' }), [entries[0]]);
  assert.deepEqual(filterEntries(entries, { query: 'node', category: '工具', tag: '發行' }), []);
});

test('圖書館拒絕無效資料和跨站寫入，原檔保留', async t => {
  const { request, create, directory } = await fixture(t);
  const entry = await create({ title: '技術文件', type: 'document', content: '學習摘要' });
  assert.deepEqual([entry.category, entry.tags, entry.source, entry.url], ['', [], '', '']);
  const path = join(directory, 'dashboard.json');
  const before = await readFile(path);
  for (const invalid of [
    { title: ' ' }, { type: 'other' }, { content: '\t ' }, { content: '字'.repeat(20001) },
    { category: null }, { tags: ['重複', ' 重複 '] }, { tags: ['含，逗號'] }, { tags: Array(13).fill('多') },
    { url: 'javascript:alert(1)' }, { url: 'https://user:pass@example.test' }, { url: 'https://bad host' }
  ]) {
    const error = await request(api, { input: { action: 'create', ...note, ...invalid }, status: 400 });
    assert.ok(error.error);
  }
  await request(api, { input: { action: 'create', ...note }, origin: 'https://example.test', status: 403 });
  await request(api + '/item?id=invalid', { status: 400 });
  assert.deepEqual(await readFile(path), before);
});

test('圖書館讀取舊備份，新備份保留來源、識別碼與修訂並可還原', async t => {
  const { request, create, detail, restore, restart, directory, now } = await fixture(t);
  const day = localDate(now);
  await request('/api/actions', { input: { action: 'task.create', date: day, content: { name: '舊版測試任務' } } });
  const old = await request('/api/backup');
  assert.equal(Object.hasOwn(old, 'library'), false);
  await restore(old);
  assert.deepEqual(await request(api), []);
  const entry = await create(note);
  const updated = await request(api, { input: {
    ...note, action: 'update', id: entry.id, expectedUpdatedAt: entry.updatedAt, source: '修訂後的來源'
  } });
  const backup = await request('/api/backup');
  assert.deepEqual(backup.library, [updated]);
  assert.deepEqual(backup.tasks, old.tasks);
  const currentRaw = await readFile(join(directory, 'dashboard.json'));
  const corrupt = structuredClone(backup);
  corrupt.library[0].revisions[0].at = entry.createdAt;
  const savedBackups = await readdir(join(directory, 'backups'));
  await request('/api/restore', { input: corrupt, status: 400 });
  assert.deepEqual(await readFile(join(directory, 'dashboard.json')), currentRaw);
  assert.deepEqual(await readdir(join(directory, 'backups')), savedBackups);
  const { backup: previous } = await restore(old);
  assert.deepEqual(await request(api), []);
  assert.deepEqual(await readFile(join(directory, 'backups', previous)), currentRaw);
  await request(api + '/item?id=' + entry.id, { status: 404 });
  await restore(backup);
  await restart();
  assert.deepEqual(await detail(entry.id), updated);
  assert.deepEqual((await request('/api/backup')).tasks, old.tasks);
});
