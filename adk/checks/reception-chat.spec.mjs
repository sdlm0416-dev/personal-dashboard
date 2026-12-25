import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { planDeskTurn, chatModels } from '../../src/reception-chat.js';
import { createAdkTaskService } from '../../src/adk-task-service.js';
import { runReceptionAdk, geminiMeeting } from '../reception-runner.mjs';

const keys = { gemini: 'fixture-A', groq: 'fixture-B', openrouter: 'fixture-C' };
const models = chatModels(keys);
const thread = randomUUID();
const request = (objective, model = models[0].id) => ({ action: 'desk.chat', thread, objective, model });
const plan = (...args) => planDeskTurn(request(...args), null, models);
const page = '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2F">範例 &amp; 說明</a>' +
  '<a class="result__snippet"><b>合成摘要</b></a><a class="result__a" href="javascript:bad()">無效</a>';
const html = body => new Response(body, { headers: { 'content-type': 'text/html' } });
const stream = value => new Response('data: ' + JSON.stringify(value) + '\r\n\r\n', { headers: { 'content-type': 'text/event-stream' } });
const reply = () => stream({ candidates: [{ content: { role: 'model', parts: [{ text: '合成回覆' }] }, finishReason: 'STOP' }] });
const execute = desk => runReceptionAdk(() => {}, new AbortController().signal, { desk, chatKeys: keys, mode: desk.provider });

test('模型清單只顯示已配置的提供者，對話拒絕自選工具、未配置模型與任意端點', () => {
  const google = chatModels({ gemini: 'fixture' });
  assert.deepEqual(google.map(item => item.id), ['gemini-3.1-flash-lite', 'gemini-3.8-flash', 'gemini-3.5-flash-lite',
    'gemma-4-26b-a4b-it', 'gemma-4-31b-it']);
  assert.equal(chatModels({}).length, 0);
  assert.ok(!JSON.stringify(models).includes('fixture'));
  assert.throws(() => planDeskTurn({ ...request('你好'), tool: 'image' }, null, models));
  assert.throws(() => planDeskTurn(request('測試', 'openrouter/free'), null, google));
  assert.throws(() => plan('問題', 'https://example.org'));
  assert.equal(plan('幫我寫一份會議紀錄').tool, 'document');
  assert.equal(plan('幫我生成一張圖片').tool, 'image');
  assert.equal(plan('如何生成一張圖片').tool, 'text');
  assert.equal(plan('請閱讀 https://example.org/').tool, 'url');
  assert.throws(() => plan('摘要 https://localhost/'));
  assert.equal(plan('不要連網，幫我查最新價格').tool, 'text');
  assert.equal(plan('搜尋 token 123456789').tool, 'private-text');
});

test('搜尋只送關鍵字，不夾帶下段資料，不使用原生付費工具，一次產生回覆', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (endpoint, options) => {
    const url = new URL(endpoint);
    calls.push(url.hostname);
    if (url.hostname === 'html.duckduckgo.com') {
      assert.equal(url.searchParams.get('q'), 'Gemini有哪些開源模型');
      assert.ok(!JSON.stringify(options.headers).includes('fixture'));
      return html(page);
    }
    const body = JSON.parse(options.body);
    assert.ok(!body.tools?.length);
    assert.match(JSON.stringify(body.contents), /合成摘要/);
    return reply();
  });
  const result = await execute(plan('Gemini有哪些開源模型？\n下段保留資料'));
  assert.equal(result.text, '合成回覆');
  assert.deepEqual(result.links, [{ href: 'https://example.org/', title: '範例 & 說明' }]);
  assert.deepEqual(calls, ['html.duckduckgo.com', 'generativelanguage.googleapis.com']);
});

test('搜尋異常有明確標記，模型受限時保留網路摘要', async t => {
  let limited = false;
  t.mock.method(globalThis, 'fetch', async url => {
    if (new URL(url).hostname === 'html.duckduckgo.com') return html(limited ? page : 'challenge');
    return limited ? new Response('{}', { status: 429 }) : reply();
  });
  assert.match((await execute(plan('請上網查詢最新資訊'))).text, /未做即時查證/);
  limited = true;
  const result = await execute(plan('請上網查詢最新資訊'));
  assert.equal(result.searchOnly, true);
  assert.match(result.text, /合成摘要/);
  assert.equal(result.links.length, 1);
});

test('所有選單模型由同一 ADK 流程分派，憑證與端點配對，忽略非公開推理', async t => {
  for (const item of models) {
    let count = 0;
    t.mock.method(globalThis, 'fetch', async (endpoint, options) => {
      count++;
      const host = new URL(endpoint).hostname;
      const body = JSON.parse(options.body);
      if (item.provider === 'gemini') {
        assert.equal(host, 'generativelanguage.googleapis.com');
        assert.ok(new URL(endpoint).pathname.includes(item.id));
        assert.match(JSON.stringify(body.contents), /合成問題/);
        return reply();
      }
      assert.equal(host, item.provider === 'groq' ? 'api.groq.com' : 'openrouter.ai');
      assert.equal(options.headers.Authorization, 'Bearer ' + keys[item.provider]);
      assert.equal(body.model, item.id);
      return stream({ choices: [{ delta: { content: '合成回覆', reasoning: '不顯示' }, finish_reason: 'stop' }] });
    });
    assert.equal((await execute(plan('合成問題', item.id))).text, '合成回覆');
    assert.equal(count, 1);
    t.mock.restoreAll();
  }
});

test('直接送出、同供應商對話、跨供應商及分頁隔離、圖片額外確認', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'pd-chat-'));
  const calls = [];
  const service = createAdkTaskService(directory, async (_emit, _signal, mode, context) => {
    calls.push({ mode, ...context });
    context.onRequest();
    return { text: '合成答案' };
  }, () => new Date(), geminiMeeting, { desk: true, chatModels: models,
    imageService: { free: true, model: 'test-image', provider: 'gemini', generate: () => assert.fail('未授權生圖') } });
  t.after(async () => { service.close(); await rm(directory, { recursive: true, force: true }); });
  const submit = async input => {
    const { id } = service.change(input);
    await delay(5);
    const run = service.snapshot().runs.find(job => job.id === id);
    assert.equal(run.status, 'done');
    assert.equal(run.canFollow, false);
  };
  assert.equal(service.change(request('畫一張海報')).needsImageConsent, true);
  assert.equal(calls.length, 0);
  await submit(request('第一題'));
  await submit(request('接著整理', models[1].id));
  assert.deepEqual(calls[1].history, [{ question: '第一題', answer: '合成答案' }]);
  await submit(request('第三題', 'openrouter/free'));
  assert.deepEqual(calls[2].history, []);
  await submit({ ...request('另一分頁'), thread: randomUUID() });
  assert.deepEqual(calls[3].history, []);
});
