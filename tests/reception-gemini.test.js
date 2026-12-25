import test from 'node:test';
import assert from 'node:assert/strict';
import { receptionCases, receptionModel, receptionModels, runReceptionGemini } from '../src/reception-gemini.js';

const key = 'synthetic-api-key';
const draft = { sourceId: 'S01', summary: '核對展板。', category: '會議', actionRefs: [1] };
const candidate = (text, more = {}) => ({
  finishReason: 'STOP', content: { parts: [{ text }] }, ...more
});

test('櫃檯使用固定文書技能指引，只傳送本筆文書且保留不確定狀態', async () => {
  let body;
  const result = await runReceptionGemini('S09', { key, request(_url, request) {
    body = JSON.parse(request.body);
    return Response.json({ candidates: [candidate(JSON.stringify({
      sourceId: 'S09', summary: '預計提交兩份清單。甲件已完成，乙件日期未知。', category: '交付', actionRefs: []
    }))] });
  } });
  assert.equal(result.status, 'pending_review');
  const prompt = body.systemInstruction.parts[0].text;
  for (const phrase of ['繁體中文', '文件處理', '摘要', '分類', '待確認', '只回傳符合結構的 JSON']) {
    assert.ok(prompt.includes(phrase), phrase);
  }
  assert.equal(body.contents.length, 1);
  assert.equal(JSON.parse(body.contents[0].parts[0].text).sourceId, 'S09');
  assert.equal(Object.hasOwn(body, 'tools'), false);
  assert.deepEqual(result.draft.actions, []);
});

test('十份內建合成文書依指定模型發送，每份只送一次且只預覽結果', async () => {
  for (const model of receptionModels) {
    for (const sourceId of receptionCases) {
      let calls = 0;
      const result = await runReceptionGemini(sourceId, { model, key, async request(url, options) {
        calls++;
        assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent');
        assert.equal(options.redirect, 'error');
        assert.equal(options.headers['x-goog-api-key'], key);
        const body = JSON.parse(options.body);
        assert.equal(Object.hasOwn(body, 'tools'), false);
        assert.equal(options.body.includes(key), false);
        assert.equal(body.generationConfig.maxOutputTokens, 512);
        const document = JSON.parse(body.contents[0].parts[0].text);
        assert.equal(document.sourceId, sourceId);
        return Response.json({ modelVersion: model,
          candidates: [candidate(JSON.stringify({ ...draft, sourceId, actionRefs: document.actions.map(item => item.ref) }))],
          usageMetadata: { promptTokenCount: 44, candidatesTokenCount: 26, totalTokenCount: 70 }
        });
      } });
      assert.equal(calls, 1);
      assert.equal(result.status, 'pending_review');
      assert.equal(result.modelVersion, model);
      assert.equal(result.draft.sourceId, sourceId);
      assert.deepEqual(result.usage, { input: 44, output: 26, thinking: null, total: 70 });
    }
  }
});

test('拒絕任意文書、模型、缺少憑證與事前取消', async () => {
  let calls = 0;
  const request = () => { calls++; };
  assert.equal((await runReceptionGemini('私人文件', { key, request })).code, 'input');
  assert.equal((await runReceptionGemini('S01', { model: 'unapproved', key, request })).code, 'configuration');
  assert.equal((await runReceptionGemini('S01', { request })).code, 'configuration');
  assert.equal((await runReceptionGemini('S01', { key, request, signal: AbortSignal.abort() })).code, 'cancelled');
  assert.equal(calls, 0);
});

test('固定錯誤分類、不重試與不回傳供應商的原始錯誤內容', async () => {
  for (const [status, code] of [[401, 'credential'], [403, 'credential'], [429, 'quota'], [503, 'service'], [400, 'request']]) {
    let calls = 0;
    const result = await runReceptionGemini('S01', { key, request() {
      calls++;
      return new Response(key, { status });
    } });
    assert.equal(calls, 1);
    assert.equal(result.code, code);
    assert.equal(result.httpStatus, status);
    assert.equal(result.model, receptionModel);
    assert.equal(JSON.stringify(result).includes(key), false);
  }
  const result = await runReceptionGemini('S01', { key, request() { throw new Error(key); } });
  assert.equal(result.code, 'network');
  assert.equal(JSON.stringify(result).includes(key), false);
});

test('拒絕無效 JSON、未知工具、錯誤來源與杜撰的待辦引用', async () => {
  const invalid = [
    candidate('invalid json'),
    candidate(JSON.stringify({ ...draft, sourceId: 'S02' })),
    candidate(JSON.stringify({ ...draft, actionRefs: [2] })),
    candidate(JSON.stringify({ ...draft, summary: key })),
    candidate(JSON.stringify({ ...draft, other: 'extra' })),
    candidate('', { content: { parts: [{ functionCall: { name: 'unknown' } }] } })
  ];
  for (const reply of invalid) {
    const result = await runReceptionGemini('S01', { key,
      request: () => Response.json({ candidates: [reply] }) });
    assert.equal(result.code, 'format');
    assert.equal(Object.hasOwn(result, 'draft'), false);
  }
  const blocked = await runReceptionGemini('S01', { key,
    request: () => Response.json({ candidates: [candidate('', { finishReason: 'MAX_TOKENS' })] }) });
  assert.equal(blocked.code, 'blocked');
});

test('逾時與取消中止本機等待，途中收到的內容無法成為預覽', async () => {
  for (const code of ['timeout', 'cancelled']) {
    const stop = new AbortController();
    const signals = code === 'timeout' ? { deadline: stop.signal } : { signal: stop.signal };
    const result = await runReceptionGemini('S01', { key, ...signals, request(_url, options) {
      stop.abort();
      assert.equal(options.signal.aborted, true);
      return Response.json({ candidates: [candidate(JSON.stringify(draft))] });
    } });
    assert.equal(result.code, code);
    assert.equal(Object.hasOwn(result, 'draft'), false);
  }
});
