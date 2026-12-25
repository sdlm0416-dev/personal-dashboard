import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createAdkTaskService } from '../src/adk-task-service.js';
import { deskPreview, publicLink, validateImage } from '../src/reception-desk.js';
import { defaultAgentSettings } from '../src/agent-adk-settings.js';
import { dashboardServer, listen } from '../src/server.js';

const task = { action: 'desk.preview', objective: '測試用合成委託', tool: 'text' };
const confirm = previewId => ({ action: 'desk.confirm', previewId, confirmGemini: true });
const image = { mimeType: 'image/png', data: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') };

async function fixture(t, run, key = true) {
  const dataDir = await mkdtemp(join(tmpdir(), 'desk-'));
  let time = Date.now();
  const service = createAdkTaskService(dataDir, run, () => new Date(time),
    key ? { model: 'test', digest: 'test' } : undefined, { desk: true, followUpQuestion: '合成追問',
      imageService: { free: true, model: 'gemini-3.1-flash-image', provider: 'gemini', generate: run } });
  t.after(async () => {
    service.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  return { dataDir, service, expire: () => { time += 300001; } };
}

test('櫃檯僅接受公開 HTTPS 網址，拒絕未知工具、額外欄位、第二個網址與損壞圖片', () => {
  for (const url of ['http://example.org', 'https://localhost/', 'https://2130706433/',
    'https://192.168.1.20', 'https://[::1]', 'https://a.local', 'https://user:pass@example.org/']) {
    assert.equal(publicLink(url), null);
  }
  assert.throws(() => deskPreview({ ...task, tool: 'command' }));
  assert.throws(() => deskPreview({ ...task, path: 'private.txt' }));
  const web = { ...task, tool: 'url', url: 'https://example.org/' };
  assert.throws(() => deskPreview({ ...web, url: web.url + '?token=private' }));
  assert.throws(() => deskPreview(web, { ...defaultAgentSettings('reception'), prompt: 'https://example.com' }));
  assert.equal(deskPreview(web).url, web.url);
  assert.equal(validateImage(image), image);
  for (const end of [24, image.data.length - 1]) {
    assert.throws(() => validateImage({ ...image, data: image.data.subarray(0, end) }), { code: 'format' });
  }
  assert.throws(() => validateImage({ ...image, mimeType: 'image/svg+xml' }));
});

test('無金鑰時只允許離線，停收與預覽版本、期限、確認權限由伺服器檢查', async t => {
  const disabled = await fixture(t, () => assert.fail(), false);
  assert.throws(() => disabled.service.change(task), /金鑰/);
  const { service, expire } = await fixture(t, () => assert.fail());
  assert.equal(service.snapshot().agentSettings.mode, 'gemini');
  assert.equal(service.overview().settings.mode, 'gemini');
  const a = service.change(task);
  assert.throws(() => service.change({ ...confirm(a.previewId), confirmGemini: false }));
  assert.throws(() => service.change({ ...confirm(a.previewId), objective: '篡改' }));
  expire();
  assert.throws(() => service.change(confirm(a.previewId)), /過期/);
  const b = service.change(task);
  service.saveAgentSettings('reception', { ...defaultAgentSettings('reception'), prompt: '補充' });
  assert.throws(() => service.change(confirm(b.previewId)), /變更/);
  assert.equal(service.change(task).desk.instructions.includes('補充'), true);
  service.change({ action: 'role.set', accepting: false });
  assert.throws(() => service.change(task), /停收/);
  assert.equal(service.snapshot().runs.length, 0);
});

test('搜尋受到限制時保留原始委託及處置建議，沒有自動切換或重送', async t => {
  let calls = 0;
  const { service } = await fixture(t, async () => {
    calls++;
    throw Object.assign(new Error('private-marker'), { code: 'quota', quota: { scope: 'minute', seconds: 25 } });
  });
  const { previewId } = service.change({ ...task, tool: 'search' });
  service.change(confirm(previewId));
  await delay(10);
  const { runs } = service.snapshot();
  assert.equal(runs.length, 1);
  assert.equal(runs[0].source.tool, 'search');
  assert.equal(runs[0].failureCode, 'quota');
  assert.match(runs[0].result, /429.*每分鐘.*25 秒/);
  assert.doesNotMatch(runs[0].result, /private-marker/);
  assert.equal(calls, 1);
});

test('櫃檯任務共用暫停、取消、用量與審查，回覆不混入合成會議', async t => {
  let calls = 0;
  const { service } = await fixture(t, async (emit, signal, mode, context) => {
    assert.equal(mode, 'gemini');
    assert.equal(context.desk.objective, task.objective);
    assert.equal(context.knowledge, undefined);
    calls++;
    context.onRequest();
    emit('合成');
    return { text: '合成摘要', totalTokens: 10 };
  });
  service.change({ action: 'role.set', paused: true });
  const preview = service.change(task);
  const { id } = service.change(confirm(preview.previewId));
  assert.throws(() => service.change(confirm(preview.previewId)), /已送出/);
  assert.equal(calls, 0);
  service.change({ action: 'cancel', id });
  service.change({ action: 'role.set', paused: false });
  service.change(confirm(service.change(task).previewId));
  await delay(10);
  const [job] = service.snapshot().runs;
  assert.equal(calls, 1);
  assert.equal(job.result, '合成摘要');
  assert.equal(job.source.kind, 'desk');
  assert.equal(job.canFollow, false);
  assert.equal(job.requestCount, 1);
  assert.equal(job.usage, 10);
  service.change({ action: 'review', id: job.id, expectedDigest: job.reviewDigest });
  assert.ok(service.snapshot().runs[0].reviewedAt);
});

test('櫃檯 API 雙重確認後提供圖片，其他房間及無同源授權的請求不得使用', async t => {
  let calls = 0;
  const { service, dataDir } = await fixture(t, async () => { calls++; return { text: '測試圖', image }; });
  const server = await listen(dashboardServer({ dataDir, getAdkTasks: () => service, geminiKey: '' }), 0);
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const route = origin + '/api/guild/reception-adk';
  const post = (body, from = origin) => fetch(route, { method: 'POST', headers: { Origin: from,
    'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post(task, 'https://example.com')).status, 403);
  assert.deepEqual(await (await fetch(route + '?role=mine')).json(), { enabled: false });
  const { previewId } = await (await post({ ...task, tool: 'image' })).json();
  assert.equal((await post(confirm(previewId))).status, 400);
  assert.equal(calls, 0);
  const { id } = await (await post({ ...confirm(previewId), confirmImage: true })).json();
  assert.equal(calls, 1);
  const result = await fetch(route + '/image?run=' + id);
  assert.equal(result.headers.get('content-type'), image.mimeType);
  assert.deepEqual(Buffer.from(await result.arrayBuffer()), image.data);
  assert.equal((await fetch(route + '/image?role=mine&run=' + id)).status, 404);
});
