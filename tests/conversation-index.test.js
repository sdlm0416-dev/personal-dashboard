import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { originalChatLink, readExportConversations } from '../public/chatgpt-export.js';
import { dashboardServer, listen } from '../src/server.js';

const id = '11111111-2222-4333-8444-555555555555';
const link = 'https://chatgpt.com/c/' + id;
const projectLink = 'https://chatgpt.com/g/g-p-example/c/' + id;
const date = '2026-12-01T01:00:00.000Z';
const original = { title: 'AI 自學範例', date, link };
const file = (name, contents) => new File([JSON.stringify(contents)], name);

test('只投影對話標題、日期和安全連結，支援編號檔及重複來源', async () => {
  const raw = {
    title: ' AI 自學範例 ',
    conversation_id: id,
    create_time: Date.parse(date) / 1000,
    conversation_url: projectLink + '?secret=ignored#fragment',
    mapping: { message: 'Synthetic private message' }
  };
  const first = file('conversations.json', [raw, { title: '沒有日期的對話', mapping: {} }, { title: '' }]);
  const second = file('conversations-001.json', [{ ...raw, conversation_url: '' }]);
  assert.deepEqual(await readExportConversations([first, second]), {
    records: [{ ...original, link: projectLink }, { title: '沒有日期的對話', date: null, link: '' }],
    excluded: 2
  });
  assert.deepEqual((await readExportConversations([second])).records, [original]);
  for (const url of ['javascript:alert(1)', 'https://chatgpt.com.example.test/c/' + id,
    'https://chatgpt.com/share/' + id, 'https://demo:secret@chatgpt.com/c/' + id, 'https://chatgpt.com:123/c/' + id]) {
    assert.equal(originalChatLink(url), '');
  }
  await assert.rejects(readExportConversations([file('user.json', [])]), /對話 JSON/);
  await assert.rejects(readExportConversations([file('conversations_002.json', {})]), /格式不符/);
  await assert.rejects(readExportConversations([new File(['broken{'], 'conversations.json')]), /無法讀取/);
});

test('本機 API 只保存所選索引，拒絕全文、未知專案和跨站寫入，並可重啟及還原', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ChatGPT index test '));
  const clock = () => new Date(2026, 11, 1, 12);
  const start = () => listen(dashboardServer({ dataDir: directory, clock }), 0);
  let server = await start();
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const origin = () => 'http://127.0.0.1:' + server.address().port;
  const request = (path, init) => fetch(origin() + path, init);
  const post = (path, data, headers) => request(path, { method: 'POST', body: JSON.stringify(data),
    headers: { Origin: origin(), 'Content-Type': 'application/json', ...headers } });
  const base = '/api/ai-dashboard';
  const route = base + '/conversations/import';
  const createProject = async name => (await (await post(base, { action: 'project.save', name, id: '' })).json()).projectId;
  const project = await createProject('AI 自學');
  const secondProject = await createProject('其他分類');
  const importData = { action: 'conversation.import', project, entries: [original] };
  assert.equal((await post(route, { ...importData, entries: [{ ...original, mapping: { message: 'synthetic-text' } }] })).status, 400);
  assert.equal((await post(route, { ...importData, entries: [{ ...original, date: 'invalid' }] })).status, 400);
  assert.equal((await post(route, { ...importData, entries: [{ ...original, link: link + '?token=private' }] })).status, 400);
  assert.equal((await post(route, { ...importData, project: 'missing' })).status, 400);
  assert.equal((await post(route, importData, { Origin: 'https://example.test' })).status, 403);
  assert.equal((await (await request(base)).json()).conversations, undefined);

  const response = await post(route, importData);
  assert.equal(response.status, 200);
  const first = await response.json();
  assert.equal(first.imported, 1);
  const localId = first.dashboard.conversations[0].id;
  assert.deepEqual(first.dashboard.conversations, [{ ...original, id: localId, project }]);
  const duplicate = await (await post(route, { ...importData, project: secondProject,
    entries: [{ ...original, link: projectLink }] })).json();
  assert.equal(duplicate.imported, 0);
  assert.equal(duplicate.skipped, 1);
  assert.equal(duplicate.dashboard.conversations[0].project, project);
  assert.equal((await post(base, { action: 'conversation.project', id: localId, project: secondProject })).status, 200);
  const readBackup = async () => (await (await request('/api/backup')).json());
  const backup = await readBackup();
  assert.deepEqual(backup.aiDashboard.conversations, [{ ...original, id: localId, project: secondProject }]);
  assert.doesNotMatch(await readFile(join(directory, 'dashboard.json'), 'utf8'), /synthetic-text|mapping|token=private/);
  await new Promise(resolve => server.close(resolve));
  server = await start();
  assert.deepEqual((await (await request(base)).json()).conversations, backup.aiDashboard.conversations);
  assert.equal((await post(base, { action: 'conversation.remove', id: localId })).status, 200);
  const restore = data => post('/api/restore', data, { 'X-Dashboard-Date': '2026-12-01' });
  const malformed = structuredClone(backup);
  malformed.aiDashboard.conversations[0].content = 'synthetic-text';
  assert.equal((await restore(malformed)).status, 400);
  assert.deepEqual((await readBackup()).aiDashboard.conversations, []);
  assert.equal((await restore(backup)).status, 200);
  assert.deepEqual((await readBackup()).aiDashboard.conversations, backup.aiDashboard.conversations);
});
