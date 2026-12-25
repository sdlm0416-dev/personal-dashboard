import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { modelKeys } from '../../src/model-keys.js';
import { agentDashboard } from '../../src/agent-dashboard.js';
import { chatModels, planDeskTurn } from '../../src/reception-chat.js';
import { dashboardServer, listen } from '../../src/server.js';
import { createAdkTaskService } from '../../src/adk-task-service.js';
import { processFile } from '../../src/reception-files.js';
import { unpack, zip } from '../../src/document-package.js';
import { runReceptionAdk, geminiMeeting } from '../reception-runner.mjs';
import { DatabaseSync } from 'node:sqlite';
import { receptionThreads } from '../../src/reception-threads.js';

const keys = { gemini: 'fixture-a', groq: 'fixture-b', openrouter: 'fixture-c', nvidia: 'fixture-d' };
const models = chatModels(keys);
const thread = randomUUID(), access = randomUUID();
const chat = (objective, model = models[0].id) => ({ thread, access, action: 'desk.chat', objective, model, requestId: randomUUID() });
const plan = (s, id) => planDeskTurn(chat(s, id), null, models);
const csv = '品項,金額\n紙張,120\n墨水,80';
async function fixture(t, run = async () => assert.fail('unexpected model call'), available = models, timeout = 60000, platformLimit = 2, imageService) {
  const dataDir = await mkdtemp(join(tmpdir(), 'desk-v2-'));
  let time = Date.now();
  const service = createAdkTaskService(dataDir, run, () => new Date(time), geminiMeeting, { desk: true, chatModels: available, platformLimit, imageService }, timeout);
  const server = await listen(dashboardServer({ dataDir, getAdkTasks: () => service, geminiKey: '' }), 0);
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const api = (path, options = {}, key = access) => fetch(origin + '/api/guild/reception-adk' + path, {
    ...options, headers: { Origin: origin, 'X-Desk-Access': key, ...options.headers }
  });
  async function upload(body = csv, name = 'items.csv', type = 'text/csv', role = 'reception') {
    const response = await api('/attachments?thread=' + thread + '&role=' + role, { method: 'POST', body,
      headers: { 'Content-Type': type, 'X-File-Name': encodeURIComponent(name) } });
    if (!response.ok) throw Error(await response.text());
    return (await response.json()).id;
  }
  async function done(id) {
    for (let i = 0; i < 500; i++) {
      const job = service.snapshot().runs.find(item => item.id === id);
      if (job && !['queued','running'].includes(job.status)) return job;
      await wait(15);
    }
    assert.fail('timeout');
  }
  return { service, dataDir, api, upload, done, advance: n => { time += n; } };
}

test('A01 · 主服務隔離啟動不探測外部端點，無金鑰仍啟用本機模式', async t => {
  const http = globalThis.fetch;
  const external = t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected external request'); });
  for (const config of [{}, { nvidia: keys.nvidia }, keys]) {
    const dataDir = await mkdtemp(join(tmpdir(), 'desk-launch-'));
    const server = await listen(await agentDashboard({ dataDir, keys: config,
      codexConnect() { throw Error('offline'); } }), 0);
    try {
      const base = 'http://127.0.0.1:' + server.address().port;
      const snapshot = await (await http(base + '/api/guild/reception-adk?role=reception')).json();
      assert.equal(snapshot.enabled, true);
      assert.deepEqual(snapshot.desk.models, chatModels(config));
      assert.doesNotMatch(JSON.stringify(snapshot), /fixture-[abcd]\b/);
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      await rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
    }
  }
  assert.equal(external.mock.callCount(), 0);
});

test('A01 · 本機金鑰白名單、空值、優先順序及零探測', async t => {
  const { dataDir } = await fixture(t);
  const path = join(dataDir, '.env');
  let calls = 0;
  t.mock.method(globalThis, 'fetch', () => { calls++; throw Error(); });
  assert.deepEqual(chatModels(modelKeys({}, path)), []);
  await writeFile(path, 'GEMINI_API_KEY=fixture\nGROQ_API_KEY=fixture\nOPENROUTER_API_KEY=fixture\nNVIDIA_API_KEY=fixture\nOTHER=unapproved');
  const loaded = modelKeys({ GEMINI_API_KEY: 'existing', GROQ_API_KEY: ' ' }, path);
  assert.equal(loaded.gemini, 'existing');
  assert.equal(loaded.groq, '');
  assert.equal(chatModels(modelKeys({}, path)).length, 11);
  assert.equal(chatModels({ nvidia: 'fake' }).length, 1);
  assert.doesNotMatch(JSON.stringify(models), /fixture|unapproved/);
  assert.equal(calls, 0);
});

test('A03 · 四平台 HTTP 錯誤、網路中斷及 429，單次要求不轉送', async t => {
  for (const [id, host] of [[models[0].id, 'generativelanguage.googleapis.com'], ['openai/gpt-oss-120b','api.groq.com'],
    ['openrouter/free','openrouter.ai'], ['nvidia/nemotron-3.5-bolt-e4b','integrate.api.nvidia.com']]) {
    for (const [status, code] of [[401,'credential'], [403,'permission'], [404,host === 'generativelanguage.googleapis.com' ? 'model' : 'model-missing'], [429,'quota'], [0,'connection']]) {
      let count = 0;
      t.mock.method(globalThis, 'fetch', async (url, options) => {
        count++;
        assert.equal(new URL(url).hostname, host);
        if (host === 'integrate.api.nvidia.com') assert.equal(options.headers.Authorization, 'Bearer fixture-d');
        if (!status) throw Error('sensitive');
        return new Response('sensitive', { status, headers: { 'retry-after': '12' } });
      });
      const desk = plan('測試', id);
      await assert.rejects(runReceptionAdk(() => {}, new AbortController().signal,
        { mode: desk.provider, chatKeys: keys, desk }), e => e.code === code && !e.message.includes('sensitive') &&
        (status !== 429 || e.quota?.seconds === 12));
      assert.equal(count, 1);
      t.mock.restoreAll();
    }
  }
});

test('A03 · 冪等、取消、逾時及遲到串流', async t => {
  let calls = 0;
  const { service, done } = await fixture(t, async (emit, signal) => {
    calls++;
    await wait(75);
    emit('late');
    return { text: 'late' };
  }, models, 25);
  const input = chat('測試');
  const { id } = service.change(input);
  assert.equal(service.change(input).id, id);
  assert.throws(() => service.change({ ...input, objective: 'changed' }), /識別碼/);
  assert.throws(() => service.change({ action:'cancel', id, thread:input.thread, access:randomUUID() }));
  service.change({ action: 'cancel', id, thread:input.thread, access:input.access });
  assert.equal((await done(id)).status, 'cancelled');
  const second = service.change(chat('逾時'));
  assert.equal((await done(second.id)).status, 'timed-out');
  await wait(100);
  assert.equal(calls, 2);
  assert.ok(service.snapshot().runs.every(r => !r.result.includes('late')));
});

test('A04 · 只有本機，真實附件 HTTP、公式與成果隔離、期限', async t => {
  let calls = 0;
  const { service, done, upload, api, advance } = await fixture(t, () => { calls++; }, []);
  const attachmentIds = [await upload()];
  const input = { ...chat('把 CSV 轉成 Excel 文件並合計金額', 'local-only'), attachmentIds };
  for (const field of ['access', 'thread']) assert.throws(() => service.change({ ...input, [field]: randomUUID() }));
  const response = await api('', { method: 'POST', body: JSON.stringify(input), headers: { 'Content-Type': 'application/json' } });
  const job = await done((await response.json()).id);
  assert.equal(job.status, 'done', job.result);
  assert.match(job.result, /200/);
  assert.equal(job.requestCount, 0);
  assert.equal(calls, 0);
  assert.doesNotMatch(JSON.stringify(service.snapshot()), /紙張|墨水/);
  const path = '/artifacts/' + job.source.artifacts[0].id + '?thread=' + thread;
  const file = await api(path);
  assert.equal(file.status, 200);
  const data = Buffer.from(await file.arrayBuffer());
  const sheet = unpack(data).get('xl/worksheets/sheet1.xml');
  assert.match(sheet, /<f>SUM\(B2:B3\)<\/f><v>200<\/v>/);
  assert.deepEqual((await processFile({ data, format: 'xlsx' })).sheets[0].rows, [['品項','金額'],['紙張','120'],['墨水','80'],['合計','200']]);
  assert.equal((await api(path, {}, randomUUID())).status, 404);
  assert.equal((await api(path + '&role=mine')).status, 404);
  assert.equal((await api(path.replace(thread, randomUUID()))).status, 404);
  advance(86400001);
  assert.equal((await api(path)).status, 404);
});

test('A05 · 七種格式實際寫入與讀回、中文分頁、表格及公式注入', async () => {
  for (const format of ['txt','md','csv','xlsx','docx','pptx','pdf']) {
    const text = ['csv','xlsx'].includes(format) ? '資料,值\n繁體中文,=unsafe\n"紙,張",12' :
      '# 繁體中文\n' + '內文\n'.repeat(40) + '## 第二節\n品項\t金額\n紙張\t120';
    const file = await processFile({ format, doc: { text }, prompt: '' });
    const read = await processFile({ format, data: file.bytes });
    assert.match(read.text, /繁體中文/);
    if (format === 'xlsx') assert.doesNotMatch(unpack(Buffer.from(file.bytes)).get('xl/worksheets/sheet1.xml'), /<f>/);
    if (format === 'csv') assert.equal(read.sheets[0].rows[1][1], "'=unsafe");
    if (format === 'docx') assert.deepEqual(read.tables[0][1], ['紙張','120']);
    if (format === 'pptx' || format === 'pdf') assert.ok(read.pages.length > 1);
  }
});

test('DOCX 多行附件要求及 Markdown 排版', async () => {
  const request = { ...chat('請分析附件，\n提出三項建議，\n並整理成一份 Word 報告，不要搜尋。'), attachmentIds: [randomUUID()] };
  const desk = planDeskTurn(request, null, models);
  assert.equal(desk.tool, 'document');
  assert.equal(desk.format, 'docx');
  const { bytes } = await processFile({ format: 'docx', doc: { text: '### 採購\n> **來源**\n> ```\n> 資料\n> ```\n- 紙張\n1. 墨水\n---\n1. 後續\n| **品項** | 金額 |\n| --- | --- |\n| 紙張 | 120 |' }, prompt: '' });
  const files = unpack(Buffer.from(bytes));
  const xml = files.get('word/document.xml');
  assert.match(xml, /Heading3/);
  assert.match(xml, /<w:b\/>/);
  assert.match(xml, /<w:ind w:left="360"\/>/);
  assert.match(xml, /<w:numPr>/);
  assert.match(xml, /<w:pBdr>/);
  assert.doesNotMatch(xml, /\*\*|###|&gt; 來源|`/);
  assert.ok(files.has('word/numbering.xml'));
  assert.match(files.get('word/numbering.xml'), /<w:num w:numId="3">/);
});

test('A05 · 損壞、加密、巨集、解壓上限、不符 MIME、跨角色及過期', async t => {
  const { service, upload, advance } = await fixture(t);
  await assert.rejects(upload('plain', 'bad.docx', 'application/octet-stream'));
  await assert.rejects(upload('plain', 'a.txt', 'application/pdf'));
  await assert.rejects(upload('plain', 'a.txt', 'text/plain', 'mine'));
  await assert.rejects(upload('%PDF-1.7\n/Encrypt 1 0 R\n%%EOF', 'a.pdf', 'application/pdf'));
  await assert.rejects(upload(zip({ 'word/vbaProject.bin': 'test' }), 'a.docx', 'application/octet-stream'));
  const invalid = zip({ 'xl/workbook.xml': '<x/>' });
  invalid.writeUInt32LE(35000000, invalid.indexOf(Buffer.from('504b0102','hex')) + 24);
  assert.throws(() => unpack(invalid), { code: 'limit' });
  const id = await upload();
  advance(1800001);
  assert.throws(() => service.change({ ...chat('轉成 TXT'), attachmentIds: [id] }), /失效/);
});

test('A05 · 綁定模型與實際摘錄授權，原文不進歷史，拒絕重放', async t => {
  const calls = [];
  const { service, api, upload, done } = await fixture(t, async (_, signal, mode, context) => {
    calls.push(context);
    return { text: '## 整理\n合成回答' };
  });
  const id = await upload('開頭' + '合成'.repeat(1600) + '不可傳出', 'doc.txt', 'text/plain');
  const input = { ...chat('整理重點並產出 Markdown'), attachmentIds: [id] };
  const preview = service.change(input);
  assert.equal(calls.length, 0);
  assert.equal(preview.excerpt.length, 3000);
  assert.match(await (await api('/attachments?thread=' + thread + '&id=' + id)).text(), /不可傳出/);
  input.consentId = preview.consentId;
  assert.throws(() => service.change({ ...input, model: 'openrouter/free' }), /確認/);
  assert.throws(() => service.change({ ...input, objective: '其他' }), /確認/);
  const job = await done(service.change(input).id);
  assert.equal(job.status, 'done', job.result);
  assert.equal(calls[0].desk.excerpt, preview.excerpt);
  assert.doesNotMatch(JSON.stringify(service.snapshot()), /開頭|不可傳出/);
  assert.doesNotMatch(JSON.stringify(calls[0]), /不可傳出/);
  assert.throws(() => service.change({ ...input, requestId: randomUUID() }));
  await done(service.change(chat('下一題')).id);
  assert.deepEqual(calls[1].history, []);
});

test('A06/A07 · 明確禁止外送、最少查詢、來源保留與生圖預設關閉', async t => {
  const { service, done } = await fixture(t, async () =>
    ({ text: '合成摘要', searchOnly: true, failureCode: 'quota', links: [{ title: '合成', href: 'https://example.org/' }] }));
  for (const objective of ['只在本機處理，搜尋今日新聞', '離線改寫這份文字', '只允許在本機做，請搜尋今日股價',
    '不准外傳，幫我改寫', 'write this text offline', '僅本機，畫一隻貓', '搜尋電話 0912-345-678',
    '請搜尋今天 0912-345-678 是誰的手機', '看這個網站 https://example.org/?token=xxxx', '畫一隻簡約風格的貓咪圖示。']) {
    assert.throws(() => service.change(chat(objective)), objective);
  }
  assert.equal(service.snapshot().runs.length, 0);
  assert.equal(plan('不要搜尋，請改寫我的模型說明').tool, 'text');
  assert.equal(plan('請搜尋 Gemini 有哪些開放權重模型，附上來源。').query, 'Gemini 有哪些開放權重模型');
  const job = await done(service.change(chat('查最新新聞', 'openrouter/free')).id);
  assert.match(job.source.issue, /OpenRouter.*openrouter\/free.*429/);
  assert.equal(job.source.links.length, 1);
  const exported = await done(service.change(chat('把上面的結果整理成一份文件', 'openrouter/free')).id);
  assert.equal(exported.status, 'done', exported.result);
  assert.equal(exported.requestCount, 0);
  assert.equal(exported.source.links[0].href, 'https://example.org/');
});

test('A05 · 指定頁面授權不擴及其他頁面，範圍不明時停止', async t => {
  const { service, upload } = await fixture(t);
  const { bytes } = await processFile({ format: 'pptx', doc: { text: '## 甲\n一\n## 乙\n二\n## 丙\n三' }, prompt: '' });
  const attachmentIds = [await upload(bytes, 'sample.pptx', 'application/octet-stream')];
  const preview = objective => service.change({ ...chat(objective), attachmentIds });
  for (const objective of ['只摘要第二頁', '只看第２頁並摘要', '摘要第2-3頁']) {
    const p = preview(objective);
    assert.ok(p.needsFileConsent);
    assert.match(p.label, /Google/);
    assert.doesNotMatch(p.excerpt, /甲/);
    assert.match(p.excerpt, /乙/);
    assert.equal(p.excerpt.includes('丙'), objective.includes('-3'));
  }
  for (const s of ['摘要第 2 到 5 頁', '僅摘要最後一頁', '摘要第 1、3 頁']) assert.throws(() => preview(s));
  assert.equal(service.snapshot().runs.length, 0);
});

test('A04/A05 · 不誤合計其他數值欄、不接受模型不等長資料列', async () => {
  await assert.rejects(processFile({ format: 'xlsx', doc: { text: '編號,金額\n101,120\n102,待確認' },
    prompt: '合計金額' }), { code: 'sum' });
  await assert.rejects(processFile({ format: 'xlsx', doc: { text: '品項,單價\n紙張,100,200' },
    fromModel: true, prompt: '' }), { code: 'document' });
});

test('A06/A07 · 禁止傳輸與生圖不退回文字模型', async t => {
  const { service } = await fixture(t);
  for (const s of ['不要把內容傳給 Google，幫我改寫', '資料不得離開這台電腦，協助改寫',
    '請勿讓資料離開我的電腦，摘要文字', 'do not upload any data, rewrite',
    '請搜尋 Gemini 最新版本，備註：合成內容不能公開']) assert.throws(() => service.change(chat(s)), /本機/);
  for (const s of ['幫我畫貓', '請生成一張貓的圖', '生成一張貓咪照片', '請你畫可愛的小貓圖示', 'draw a cat', '我想生圖：一隻貓']) {
    assert.throws(() => service.change(chat(s)), /尚未設定免費生圖/);
  }
  assert.equal(plan('請搜尋 Gemini 最新版本，備註：合成案例').query, 'Gemini 最新版本');
  assert.equal(plan('不要搜尋，請幫我改寫').tool, 'text');
  assert.equal(service.snapshot().runs.length, 0);
});

test('對話管理 · 舊對話承接、隔離、搜尋、封存及持久化', async t => {
  const { service, api, done, dataDir } = await fixture(t, async () => ({ text: '合成答案' }));
  const browser = randomUUID(), other = randomUUID();
  const request = (path = '', body, key = browser, owner = access) => api('/threads' + path, {
    method: body ? 'POST' : 'GET', headers: { 'X-Desk-Browser': key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  }, owner);
  await done(service.change(chat('舊對話合成內容')).id);
  assert.equal((await request('', { action: 'adopt', id: thread, access: other })).status, 400);
  const legacy = await (await request('', { action: 'adopt', id: thread, access })).json();
  assert.equal(legacy.threads[0].title, '舊對話合成內容');
  const created = await (await request('', { action: 'create' })).json();
  const input = { ...chat('新對話測試'), thread: created.id, access: browser };
  assert.throws(() => service.change({ ...input, access: other }), /授權/);
  await done(service.change(input).id);
  const scoped = await (await request('/history?thread=' + created.id, undefined, browser, browser)).json();
  assert.equal(scoped.runs.length, 1);
  assert.equal(scoped.runs[0].source.objective, '新對話測試');
  assert.equal(scoped.runs[0].source.owner, undefined);
  assert.equal((await request('/history?thread=' + created.id, undefined, other, browser)).status, 404);
  assert.equal((await request('/history?thread=' + created.id, undefined, browser, other)).status, 400);
  assert.equal((await request('', { action: 'rename', id: created.id, title: '不允許' }, other)).status, 404);
  await request('', { action: 'rename', id: created.id, title: '新名稱' });
  const matches = await (await request('?search=' + encodeURIComponent('新對話測試'))).json();
  assert.deepEqual(matches.threads.map(item => item.id), [created.id]);
  await request('', { action: 'archive', id: created.id, archived: true });
  assert.throws(() => service.change({ ...input, requestId: randomUUID() }), /解除封存/);
  assert.equal((await request('', { action: 'delete', id: created.id })).status, 400);
  const db = new DatabaseSync(join(dataDir, 'reception-adk.sqlite'));
  try {
    const restored = receptionThreads(db, () => new Date());
    assert.equal(restored.list(browser).find(item => item.id === created.id).archived, 1);
    assert.equal(restored.history(created.id, browser, browser).runs.length, 1);
  } finally { db.close(); }
  await request('', { action: 'archive', id: created.id, archived: false });
  assert.equal((await done(service.change({ ...input, requestId: randomUUID() }).id)).status, 'done');
});

test('六位場景 Agent 共用模型及佇列，角色、Skill、對話授權與上下文隔離', async t => {
  const calls = [];
  const { service, api } = await fixture(t, async (emit, signal, mode, options) => {
    calls.push(options);
    emit('合成回覆');
    return { text: '合成回覆' };
  });
  const { chatAgents } = await import('../../public/chat-agents.js');
  const client = randomUUID();
  const browser = { 'X-Desk-Browser': client, 'Content-Type': 'application/json' };
  const ids = Object.keys(chatAgents).filter(id => id !== 'reception');
  assert.equal(ids.length, 6);
  const threads = new Map();
  for (const role of ids) {
    const path = '/threads?role=' + role;
    const response = await api(path, { method: 'POST', headers: browser, body: JSON.stringify({ action: 'create' }) }, client);
    assert.equal(response.status, 200);
    const { id, threads: list } = await response.json();
    assert.deepEqual(list.map(row => row.id), [id]);
    threads.set(role, id);
    const skill = Object.keys(chatAgents[role].skills)[0];
    const body = { ...chat('請用繁體中文說明你的職責，請勿搜尋。'), thread: id, access: client, chatSkills: [skill] };
    const send = data => api('?role=' + role, { method: 'POST', headers: browser, body: JSON.stringify(data) }, client);
    const accepted = await send(body);
    assert.equal(accepted.status, 200, await accepted.clone().text());
    const runId = (await accepted.json()).id;
    assert.equal((await (await send(body)).json()).id, runId);
    const latest = () => service.threadsFor(role).history(id, client, client).runs[0];
    for (let i = 0; i < 80 && latest()?.status !== 'done'; i++) await wait(10);
    const job = latest();
    assert.equal(service.snapshot(role).runs.length, 0);
    const snapshot = await (await api('?role=' + role + '&chat=1')).json();
    assert.equal(snapshot.enabled, true);
    assert.ok(!JSON.stringify(snapshot).includes(body.objective));
    assert.ok(!JSON.stringify(snapshot).includes('合成回覆'));
    assert.throws(() => service.change({ action: 'cancel', id: runId }, true, role));
    assert.equal((await api('/threads/history?role=' + role + '&thread=' + id, { headers: { ...browser, 'X-Desk-Browser': randomUUID() } }, client)).status, 404);
    assert.equal(calls.at(-1).roleId, role);
    assert.equal(job.status, 'done', job.result);
    assert.equal(job.id, runId);
    assert.equal(job.source.agentId, role);
    const secondSkill = Object.keys(chatAgents[role].skills)[1];
    assert.equal((await send({ ...body, requestId: randomUUID(), chatSkills: [secondSkill, secondSkill] })).status, 400);
    assert.equal((await send({ ...body, requestId: randomUUID(), chatSkills: ['__proto__'] })).status, 400);
    assert.ok(calls.at(-1).desk.instructions.includes(chatAgents[role].title));
    assert.ok(calls.at(-1).desk.instructions.includes(chatAgents[role].skills[skill][1]));
    assert.equal(calls.at(-1).knowledge, undefined);
    assert.deepEqual(calls.at(-1).history, []);
    assert.equal((await send({ ...body, requestId: randomUUID(), chatSkills: ['not-allowed'] })).status, 400);
    assert.equal((await api('/threads/history?role=' + role + '&thread=' + id, { headers: browser }, client)).status, 200);
    assert.equal((await api('/threads/history?role=reception&thread=' + id, { headers: browser }, client)).status, 404);
  }
  assert.equal(calls.length, 6);
  assert.equal(service.snapshot().runs.length, 0);
  assert.throws(() => service.change({ ...chat('跨角色測試'), thread: threads.get('mine'), access: client }, true, 'forge'));
  assert.throws(() => service.change({ ...chat('跨角色測試'), thread: threads.get('mentor'), access: client }));
  assert.throws(() => service.change(chat('不允許的角色'), true, 'toString'));
  assert.throws(() => service.change({ action: 'create' }, true, 'mentor'));
});
test('共用庫：七角色獨立裝備、版本衝突、重啟、撤銷與空配置', async t => {
  const calls = [];
  const { service, api, dataDir } = await fixture(t, async (_,signal,mode,ctx) => {
    calls.push(ctx);
    return { text: '模擬回覆' };
  });
  const { chatAgents, specialtyId } = await import('../../public/chat-agents.js');
  const pick = id => service.snapshot(id).desk.skillLibrary;
  const save = (role, skillIds, prior = pick(role)) => service.change({
    action: 'desk.skills', version: prior.version, digest: prior.digest, skillIds
  }, true, role).skillLibrary;
  const shared = pick('reception').items;
  const forge = specialtyId('forge', Object.keys(chatAgents.forge.skills)[0]);
  const selected = new Map();
  const client = randomUUID();
  for (const [index,role] of Object.keys(chatAgents).entries()) {
    const prior = pick(role);
    assert.deepEqual(prior.items, shared);
    const skillIds = [shared[index].id,forge];
    const result = save(role,skillIds);
    assert.deepEqual(result.selected,skillIds);
    selected.set(role,result.selected);
    assert.throws(() => save(role,[],prior), {status:409});
    assert.throws(() => save(role,['summary','summary']));
    assert.throws(() => save(role,['constructor']));
    assert.throws(() => save(role,shared.slice(0,13).map(item => item.id)));
    assert.equal((await api('?role=' + role + '&chat=1')).status,200);
    const {id} = service.threadsFor(role).change({action:'create'},client);
    const body = { ...chat('請協助整理合成的任務'), access:client, thread:id, skillDigest:result.digest };
    const { id: run } = service.change(body,true,role);
    for (let i=0;i<80 && service.threadsFor(role).history(id,client,client).runs[0]?.status!=='done';i++) await wait(15);
    const current = service.threadsFor(role).history(id,client,client).runs[0];
    assert.equal(current.id,run);
    assert.equal(current.status,'done', current.result);
    const instructions = calls.at(-1).desk.instructions;
    assert.ok(instructions.includes(shared[index].description));
    assert.ok(instructions.includes(shared.find(item => item.id===forge).description));
    assert.ok(instructions.includes(chatAgents[role].title));
  }
  assert.equal(calls.length,7);
  assert.equal(service.changeRegistry({action:'skill.disable',id:forge},'reception').skills.find(item=>item.id===forge).enabled,false);
  for (const [id,ids] of selected) {
    assert.deepEqual(pick(id).selected,[ids[0]]);
    assert.ok(!pick(id).items.some(item=>item.id===forge));
  }
  service.changeRegistry({action:'skill.enable',id:forge},'reception');
  assert.deepEqual(save('mentor',[]).selected,[]);
  selected.set('mentor',[]);
  service.close();
  const reopened = createAdkTaskService(dataDir, async()=>assert.fail('unexpected provider call'), () => new Date(), geminiMeeting,
    {desk:true,chatModels:models});
  try {
    for (const [role,ids] of selected) assert.deepEqual(reopened.snapshot(role).desk.skillLibrary.selected,ids);
  } finally { reopened.close(); }
});

test('已審查自訂 Skill 每次外送要綁定要求、版本、角色和模型，與檔案同意獨立', async t => {
  const used = [];
  const { service, done, upload, advance } = await fixture(t, async (_emit,_signal,_mode,context) => {
    used.push(context);
    return { text:'已完成整理' };
  });
  const source = '本機來源識別不外送';
  const name = '合成版型', description = '將回答切成可執行的三步驟。';
  const skill = service.changeRegistry({action:'skill.add',name,description,source},'reception').skills.find(row=>row.name===name);
  const view = () => service.snapshot().desk.skillLibrary;
  const save = (skillIds) => service.change({action:'desk.skills', version:view().version, digest:view().digest,skillIds});
  assert.throws(()=>save([skill.id]));
  const review = (status, version = 1) => service.changeRegistry({action:'skill.review',id:skill.id,version,status},'reception');
  review('approved');
  save([skill.id,'summary']);
  const body = {...chat('合成資料檢查，請勿上網。'),skillDigest:view().digest};
  const preview = service.change(body);
  assert.equal(preview.needsSkillConsent,true);
  assert.deepEqual(preview.skills, [{name,description,version:1}]);
  assert.ok(!JSON.stringify(preview).includes(source));
  assert.equal(used.length,0);
  assert.equal(service.snapshot().runs.length,0);
  const accept = {...body,skillConsentId:preview.skillConsentId};
  for (const changes of [{objective:'不同要求'}, {requestId:randomUUID()}, {model:models[1].id}, {skillConsentId:randomUUID()}]) {
    assert.throws(()=>service.change({...accept,...changes}));
  }
  advance(300001);
  assert.throws(()=>service.change(accept));
  const retry = {...body,requestId:randomUUID()};
  const token = service.change(retry).skillConsentId;
  const submit = {...retry,skillConsentId:token};
  const job = service.change(submit);
  assert.equal(service.change(submit).id,job.id);
  assert.equal((await done(job.id)).status,'done');
  assert.equal(used.length,1);
  assert.ok(used[0].desk.instructions.includes(description));
  assert.ok(!used[0].desk.instructions.includes(source));
  assert.throws(()=>service.change({...submit,requestId:randomUUID()}));
  assert.equal(service.change({...body,requestId:randomUUID()}).needsSkillConsent,true);
  const fileId = await upload('合成資料', 'sample.txt', 'text/plain');
  const attached = {...chat('請摘要此附件'),attachmentIds:[fileId],skillDigest:view().digest};
  const before = service.change(attached);
  assert.ok(before.needsSkillConsent);
  assert.equal(used.length,1);
  attached.skillConsentId = before.skillConsentId;
  const excerpt = service.change(attached);
  assert.ok(excerpt.needsFileConsent);
  assert.equal(used.length,1);
  assert.throws(()=>service.change({...attached,skillConsentId:randomUUID(),consentId:excerpt.consentId}));
  const document = await done(service.change({...attached,consentId:excerpt.consentId}).id);
  assert.equal(document.status,'done',document.result);
  assert.equal(used.length,2);
  const original = {...chat('原本的內容'),skillDigest:view().digest};
  const stale = service.change(original).skillConsentId;
  service.changeRegistry({action:'skill.edit',id:skill.id,version:1,name,description:'新版本',source},'reception');
  assert.ok(!view().items.some(item=>item.id===skill.id));
  assert.throws(()=>service.change({...original,skillConsentId:stale}));
  review('approved',2);
  assert.throws(()=>service.change({...original,skillDigest:view().digest,skillConsentId:stale}));
  const newer = service.change({...original,skillDigest:view().digest});
  assert.equal(newer.skills[0].version,2);
  review('pending',2);
  assert.throws(()=>service.change({...original,skillConsentId:newer.skillConsentId}));
  assert.equal(used.length,2);
});

test('共用庫：排隊途中撤銷審查即阻擋；維持單一執行者，舊偏好可轉存共用技能', async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const calls = [];
  let active = 0, peak = 0;
  const { service, done } = await fixture(t, async (_emit,signal,mode,ctx) => {
    peak = Math.max(++active,peak);
    calls.push(ctx);
    if (calls.length === 1) await gate;
    active--;
    return { text:'隔離測試完成' };
  }, models, 60000, 1);
  t.after(release);
  const client = randomUUID();
  const open = role => service.threadsFor(role).change({action:'create'},client).id;
  const task = (role,id) => ({ ...chat('只做本次資料的整理'), access: client, thread:id,
    skillDigest:service.snapshot(role).desk.skillLibrary.digest });
  const configure = (role,skillIds) => {
    const {digest,version}=service.snapshot(role).desk.skillLibrary;
    return service.change({action:'desk.skills',digest,version,skillIds},true,role).skillLibrary;
  };
  const custom = service.changeRegistry({action:'skill.add',name:'離線待測試',description:'只說明合成案例。'},'reception').skills.find(row=>!row.builtIn);
  service.changeRegistry({action:'skill.review',id:custom.id,version:1,status:'approved'},'reception');
  const miner = open('mine');
  const first = service.change({...chat('只做合成測試'),thread:miner,access:client,chatSkills:['discovery']},true,'mine');
  for(let i=0;i<70 && !calls.length;i++) await wait(10);
  assert.equal(calls.length,1);
  const mineView = service.snapshot('mine').desk.skillLibrary;
  const oldId = mineView.items.find(entry=>entry.id.startsWith('chat:mine:')).id;
  assert.deepEqual(configure('mine',[oldId,'summary']).selected,['summary',oldId]);
  const threadId = open('mentor');
  configure('mentor',[custom.id]);
  const next = task('mentor',threadId);
  const pending = service.change(next,true,'mentor');
  const approved = {...next,skillConsentId:pending.skillConsentId};
  const accepted = service.change(approved,true,'mentor');
  assert.equal(service.threadsFor('mentor').history(threadId,client,client).runs[0].status,'queued');
  service.changeRegistry({action:'skill.review',id:custom.id,version:1,status:'pending'},'reception');
  release();
  assert.equal(await Promise.resolve(first.id.length),36);
  for(let i=0;i<80 && service.threadsFor('mentor').history(threadId,client,client).runs[0].status==='queued';i++)await wait(10);
  const blocked = service.threadsFor('mentor').history(threadId,client,client).runs[0];
  assert.equal(blocked.id,accepted.id);
  assert.equal(blocked.status,'failed');
  assert.equal(blocked.failureCode,'scope');
  assert.equal(calls.length,1);
  assert.equal(peak,1);
  assert.equal(service.snapshot('mentor').desk.skillLibrary.selected.length,0);
});

test('共用庫：內建技能可停用且不覆寫角色職責，不以儲存動作呼叫模型', async t => {
  const { service } = await fixture(t);
  const old = service.snapshot().desk.skillLibrary;
  const item = old.items.find(item=>item.builtIn);
  const save = {action:'desk.skills',version:old.version,digest:old.digest,skillIds:[item.id]};
  assert.throws(()=>service.change({...save,skillIds:[item.id,item.id]}));
  const state = service.change(save).skillLibrary;
  assert.deepEqual(state.selected,[item.id]);
  const cockpit = service.changeRegistry({action:'skill.disable',id:item.id},'reception');
  const next = service.snapshot().desk.skillLibrary;
  assert.ok(!next.items.some(skill=>skill.id===item.id));
  assert.equal(next.selected.length,0);
  assert.throws(()=>service.change({...chat('合成資料'), skillDigest:state.digest}),{status:409});
  assert.equal(service.snapshot().runs.length,0);
  assert.ok(!cockpit.skills.find(skill=>skill.id===item.id).enabled);
  assert.throws(()=>service.change({ ...save, roleId:'mine' }));
  assert.throws(()=>service.change(save,true,'church'));
});

test('platform slots, SSE task isolation, queue bypass and scoped artifact consent', async t => {
  const gates = new Map(), calls = [];
  const { service } = await fixture(t, async (emit,signal,mode,context) => {
    calls.push(context);
    emit(context.desk.objective);
    if (context.desk.objective.startsWith('hold')) {
      await new Promise(resolve => {
        gates.set(context.task_id,resolve);
        signal.addEventListener('abort',resolve,{once:true});
      });
    }
    return { text: 'result ' + context.desk.objective };
  });
  t.after(() => { for (const unlock of gates.values()) unlock(); });
  const client = randomUUID();
  function open(role, objective, model = models[0].id) {
    const thread = service.threadsFor(role).change({ action:'create' },client).id;
    const body = { ...chat(objective,model), thread, access:client };
    return { body, send: data=>service.change(data ?? body,true,role),
      read: () => service.threadsFor(role).history(thread,client,client).runs[0] };
  }
  const events = [];
  const stream = { writeHead(){}, on(){}, end(){}, write(frame){events.push(JSON.parse(frame.slice(6)));} };
  service.stream(stream,'mine');
  const a = open('mine','hold A'), b = open('mentor','hold B'), c = open('reception','third');
  const d = open('forge','fourth',models.find(m=>m.provider==='groq').id);
  const one = a.send(), two = b.send(), three = c.send(), four = d.send();
  assert.equal(one.id,one.task_id);
  assert.notEqual(one.id,two.id);
  assert.equal(a.read().result,'hold A');
  assert.equal(b.read().result,'hold B');
  assert.equal(c.read().status,'queued');
  const sameRole = open('mine','same role',models.find(m=>m.provider==='groq').id);
  const extra = sameRole.send();
  assert.equal(sameRole.read().status,'queued');
  service.change({action:'cancel',id:extra.id,thread:sameRole.body.thread,access:client},true,'mine');
  assert.equal(sameRole.read().status,'cancelled');
  assert.equal(d.read().id,four.id);
  assert.equal(calls.length,3);
  assert.ok(events.some(row=>row.task_id===one.id));
  assert.ok(!events.some(row=>row.task_id===two.id || JSON.stringify(row).includes('hold B')));
  const waitDone = async entry => {
    for(let i=0;i<100 && entry.read()?.status!=='done';i++) await wait(10);
    assert.equal(entry.read().status,'done',entry.read().result);
  };
  await waitDone(d);
  assert.equal(c.read().status,'queued');
  service.change({action:'cancel', id:two.id, thread:b.body.thread, access:client},true,'mentor');
  await waitDone(c);
  assert.equal(a.read().status,'running');
  assert.equal(b.read().status,'cancelled');
  assert.equal(b.read().artifact,undefined);
  assert.equal(c.read().artifact.task_id,three.id);
  const shared = [];
  service.stream({...stream,write(frame){shared.push(JSON.parse(frame.slice(6)));}},'reception');
  assert.ok(!JSON.stringify(shared).includes('third'));
  assert.equal(shared[0].desk.privateHistory,true);
  gates.get(one.id)();
  await waitDone(a);
  const target = open('mentor','summarize');
  const reference = { roleId:'mine', task_id:one.id, thread:a.body.thread, access:client };
  const body = { ...target.body, reference };
  assert.throws(()=>target.send({...body,reference:{...reference,access:randomUUID()}}));
  assert.throws(()=>target.send({...body,reference:{...reference,task_id:two.id}}));
  const consent = target.send(body);
  assert.equal(consent.needsReferenceConsent,true);
  assert.equal(consent.text,'result hold A');
  const other = open('reception','summarize');
  assert.throws(()=>other.send({...body,thread:other.body.thread,referenceConsent:consent.referenceConsent}));
  assert.equal(calls.length,4);
  const approved = { ...body, referenceConsent:consent.referenceConsent };
  assert.throws(()=>target.send({...approved, objective:'modified'}));
  const accepted = target.send(approved);
  assert.equal(target.send(approved).id,accepted.id);
  await waitDone(target);
  assert.equal(calls.length,5);
  assert.equal(calls.at(-1).desk.excerpt,consent.text);
  assert.deepEqual(calls.at(-1).history,[]);
  assert.ok(!JSON.stringify(target.read()).includes(client));
  assert.throws(()=>target.send({...approved,requestId:randomUUID()}));
  const sheet = open('mine','轉成 CSV\nitem,amount\nink,120','local-only');
  const local = sheet.send();
  await waitDone(sheet);
  assert.equal(sheet.read().artifact.files.length,1);
  const hand = open('mentor','summarize');
  const sheetRequest = {...hand.body,reference:{...reference,thread:sheet.body.thread,task_id:local.id}};
  const file = hand.send(sheetRequest);
  assert.match(file.text,/ink/);
  assert.ok(!file.text.includes(client));
  hand.send({...sheetRequest,referenceConsent:file.referenceConsent});
  await waitDone(hand);
  assert.equal(calls.at(-1).desk.excerpt,file.text);
  assert.ok(!JSON.stringify(calls.at(-1).desk.reference).includes(client));
  const lock = open('mentor','hold archive');
  const held = lock.send();
  const next = open('mentor','review');
  const req = {...next.body,reference};
  const ticket = next.send(req);
  const queued = next.send({...req,referenceConsent:ticket.referenceConsent});
  assert.equal(next.read().status,'queued');
  service.threadsFor('mine').change({action:'archive',id:a.body.thread,archived:true},client);
  const count = calls.length;
  gates.get(held.id)();
  for(let i=0;i<100 && next.read().status==='queued';i++) await wait(10);
  assert.equal(next.read().id,queued.id);
  assert.equal(next.read().status,'failed');
  assert.equal(count,calls.length);
});

test('image artifact: owner, consent, model and byte isolation', async t => {
  const data = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  let received;
  const { service, done } = await fixture(t,async (_emit,_signal,_mode,ctx) => {
    received = ctx.desk.referenceImage;
    return {text:'offline observation'};
  },models,60000,2,{free:true,provider:'gemini',model:'test-image',generate:async()=>({
    text:'合成像素',image:{ mimeType:'image/png',data }
  })});
  const client = randomUUID();
  const open = role => service.threadsFor(role).change({action:'create'},client).id;
  const src = open('reception'), dest = open('mentor');
  const prompt = {...chat('請畫一張像素圖'),thread:src,access:client};
  assert.ok(service.change(prompt).needsImageConsent);
  const {id} = service.change({...prompt,confirmImage:true});
  assert.equal((await done(id)).status,'done');
  assert.equal(service.image(id),undefined);
  assert.deepEqual(Buffer.from(service.image(id,'reception',src,client).data),data);
  const request = {...chat('說明此圖',models.find(m=>m.id.startsWith('gemini-')).id),
    thread:dest,access:client,reference:{thread:src,roleId:'reception',task_id:id,access:client}};
  const send = body=>service.change(body,true,'mentor');
  assert.throws(()=>send({...request,model:models.find(m=>m.provider==='groq').id}));
  const preview = send(request);
  assert.equal(preview.imageType,'image/png');
  assert.equal(received,undefined);
  const accepted = send({...request,referenceConsent:preview.referenceConsent});
  for(let i=0;i<100 && !received;i++) await wait(10);
  assert.deepEqual(Buffer.from(received.data),data);
  assert.equal(service.threadsFor('mentor').history(dest,client,client).runs[0].id,accepted.id);
});
