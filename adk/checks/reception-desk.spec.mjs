import test from 'node:test';
import assert from 'node:assert/strict';
import { runReceptionAdk } from '../reception-runner.mjs';
import { deskPreview, quotaMessage } from '../../src/reception-desk.js';

const url = 'https://example.org/';
test('HTTP 429 只保留結構化限額與重試時間，不回傳錯誤原文或自動重試', async t => {
  const desk = deskPreview({ action: 'desk.preview', tool: 'search', objective: '測試來源' });
  let violation, calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return Response.json({ error: { message: 'private-marker', details: [
      { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [violation] },
      { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '3.7s' }
    ] } }, { status: 429 });
  });
  for (const [quotaId, quotaValue, scope, pattern] of [
    ['RequestsPerMinutePerModel', '5', 'minute', /每分鐘.*4 秒/],
    ['RequestsPerDayPerModel', '20', 'day', /每日/],
    ['RequestsPerDayPerModel', '0', 'zero', /配額為 0/],
    ['private-marker', undefined, 'unknown', /無法判定/]
  ]) {
    violation = { quotaId, quotaValue };
    await assert.rejects(runReceptionAdk(() => assert.fail(), new AbortController().signal,
      { mode: 'gemini', geminiKey: 'test-only', desk }), error => {
      assert.equal(error.code, 'quota');
      assert.deepEqual(error.quota, { scope, seconds: 4 });
      assert.match(quotaMessage(error.quota), pattern);
      assert.doesNotMatch(JSON.stringify(error), /private-marker/);
      return true;
    });
  }
  assert.equal(calls, 4);
});

for (const tool of ['text', 'document', 'url', 'search', 'image', 'unverified', 'unexpectedUrl', 'quota']) {
  test('櫃檯 ADK · ' + tool, async t => {
    let calls = 0, request;
    const useUrl = tool === 'url' || tool === 'unexpectedUrl';
    const desk = deskPreview({ action: 'desk.preview', tool: useUrl ? 'url' : ['unverified', 'quota'].includes(tool) ? 'search' : tool,
      objective: '合成文書 123', ...(useUrl ? { url } : {}) });
    t.mock.method(globalThis, 'fetch', async (endpoint, options) => {
      calls++;
      assert.equal(new URL(endpoint).origin, 'https://generativelanguage.googleapis.com');
      request = JSON.parse(options.body);
      if (tool === 'quota') return new Response('', { status: 429 });
      if (tool === 'image') return Response.json({ candidates: [{ finishReason: 'STOP', content: { role: 'model',
        parts: [{ inlineData: { mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' } }] } }] });
      const meta = tool === 'search' ? { groundingMetadata: { groundingChunks: [{ web: { uri: url } }] } }
        : useUrl ? { urlContextMetadata: { urlMetadata: [{ retrievedUrl: url, urlRetrievalStatus: 'URL_RETRIEVAL_STATUS_SUCCESS' }] } } : {};
      if (tool === 'unexpectedUrl') meta.urlContextMetadata.urlMetadata.push({
        retrievedUrl: 'https://other.example.org/', urlRetrievalStatus: 'URL_RETRIEVAL_STATUS_SUCCESS'
      });
      const events = [{ content: { role: 'model', parts: [{ text: '隱藏', thought: true }, { text: '合成' }] } },
        { finishReason: 'STOP', content: { role: 'model', parts: [{ text: '報告' }] }, ...meta }];
      return new Response(events.map(candidate => 'data: ' + JSON.stringify({ candidates: [candidate] }) + '\n\n').join(''),
        { headers: { 'Content-Type': 'text/event-stream' } });
    });
    let partial = '';
    const result = runReceptionAdk(s => { partial += s; }, new AbortController().signal,
      { mode: 'gemini', geminiKey: 'test-only', desk });
    if (['quota', 'unverified', 'unexpectedUrl'].includes(tool)) {
      await assert.rejects(result, { code: tool === 'quota' ? 'quota' : 'grounding' });
    } else {
      const out = await result;
      assert.match(JSON.stringify(request.contents), /合成文書 123/);
      assert.doesNotMatch(JSON.stringify(request), /合成展板例會/);
      assert.match(JSON.stringify(request.systemInstruction), /櫃檯小姐/);
      assert.equal(request.systemInstruction.parts[0].text, desk.instructions);
      if (tool === 'image') assert.equal(out.image.mimeType, 'image/png');
      else assert.equal(out.text, '合成報告');
      if (['search', 'url'].includes(tool)) {
        assert.equal(out.links[0].href, url);
        assert.deepEqual(request.tools, tool === 'search' ? [{ googleSearch: {} }] : [{ urlContext: {} }]);
      } else assert.ok(!request.tools?.length);
      if (tool !== 'image') assert.equal(partial, '合成報告');
    }
    assert.equal(calls, 1);
  });
}
