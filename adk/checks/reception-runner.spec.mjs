import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { followUpQuestion, geminiMeeting, guildAdkProfiles, meeting, runReceptionAdk } from '../reception-runner.mjs';
import { createAdkTaskService } from '../../src/adk-task-service.js';

test('Gemini 串流只接受完整成果並保留安全的失敗分類', async t => {
  const signal = new AbortController().signal;
  const summary = '決議\n保持原尺寸。\n待辦\n核對展板。\n待確認事項\n負責人。';
  const generate = () => runReceptionAdk(() => {}, signal, { mode: 'gemini', geminiKey: 'test-only' });
  function mockCompletion(finishReason) {
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      assert.equal(new URL(url).origin, 'https://generativelanguage.googleapis.com');
      assert.ok(options.signal instanceof AbortSignal);
      const payload = { candidates: [{ content: { role: 'model', parts: [{ text: summary }] }, finishReason }],
        usageMetadata: { totalTokenCount: 25 } };
      return new Response('data: ' + JSON.stringify(payload) + '\n\n', {
        headers: { 'Content-Type': 'text/event-stream' }
      });
    });
  }

  mockCompletion('STOP');
  assert.deepEqual(await generate(), { text: summary.replace(/\n(?=待)/g, '\n\n'), totalTokens: 25 });
  t.mock.restoreAll();
  mockCompletion('MAX_TOKENS');
  await assert.rejects(generate, { code: 'format' });
  t.mock.restoreAll();
  mockCompletion(undefined);
  await assert.rejects(generate, { code: 'format' });
  t.mock.restoreAll();
  t.mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 429 }));
  await assert.rejects(generate, { code: 'quota' });
});

test('會長、礦工與鐵匠各用一個合成案例核對模型切換、設定快照與舊紀錄', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'guild-role-settings-'));
  const cases = [
    { role: 'guild-master', model: 'gemini-3.1-flash-lite', skill: 'project-management', phrase: '專案管理', prompt: '先呈現兩週里程碑。' },
    { role: 'mine', model: 'gemini-3.8-flash', skill: 'mechanics', phrase: '機制分析', prompt: '明確標記未試玩的假設。' },
    { role: 'forge', model: 'gemini-3.5-flash-lite', skill: 'testing', phrase: '測試', prompt: '列明正好 3 點的邊界。' }
  ];
  const requests = new Map();
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const endpoint = new URL(url);
    const { contents, systemInstruction, generationConfig } = JSON.parse(options.body);
    const source = contents[0].parts[0].text;
    const example = cases.find(({ role }) => source === guildAdkProfiles[role].document);
    assert.ok(example, '只送出本角色的內建合成資料');
    assert.equal(endpoint.origin, 'https://generativelanguage.googleapis.com');
    assert.equal(endpoint.pathname.split('/').at(-1), example.model + ':streamGenerateContent');
    assert.equal(generationConfig.maxOutputTokens, 512);
    const instructions = systemInstruction.parts.map(part => part.text).join('\n');
    for (const phrase of ['正式、禮貌', example.prompt, 'Skill · ' + example.phrase, guildAdkProfiles[example.role].instruction]) {
      assert.ok(instructions.includes(phrase), phrase);
    }
    for (const other of cases.filter(entry => entry !== example)) assert.ok(!instructions.includes(other.prompt));
    requests.set(example.role, instructions);
    return new Response('data: ' + JSON.stringify({
      candidates: [{ content: { role: 'model', parts: [{ text: guildAdkProfiles[example.role].offline }] }, finishReason: 'STOP' }]
    }) + '\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const launch = () => createAdkTaskService(directory, (emit, signal, mode, context) =>
    runReceptionAdk(emit, signal, { ...context, mode, geminiKey: 'test-only' }), () => new Date(), geminiMeeting,
  { profiles: guildAdkProfiles });
  let service = launch();
  const change = (role, input) => service.change(input, true, role);
  const find = (role, id) => service.snapshot(role).runs.find(job => job.id === id);
  async function launchJob(role, options) {
    const job = change(role, { action: 'schedule', dueAt: null, ...options }).runs[0];
    change(role, { action: 'start', id: job.id });
    for (let i = 0; i < 100; i++) {
      const saved = find(role, job.id);
      if (saved.status === 'done') return saved;
      assert.ok(['queued', 'running'].includes(saved.status), saved.result);
      await delay(50);
    }
    assert.fail('任務未完成：' + role);
  }
  const results = [];
  try {
    for (const { role, model, skill, prompt } of cases) {
      const old = await launchJob(role);
      change(role, { action: 'review', id: old.id, expectedDigest: old.reviewDigest });
      const legacyDigest = service.snapshot(role).gemini.digest;
      const settings = { ...service.overview(role).settings, mode: 'gemini', model, tone: 'formal', prompt, skillIds: [skill] };
      assert.notEqual(settings.model, guildAdkProfiles[role].model);
      assert.throws(() => service.saveAgentSettings(role, { ...settings, skillIds: ['summary'] }), /設定不符/);
      service.saveAgentSettings(role, settings);
      const preview = service.snapshot(role).gemini;
      assert.match(preview.instructions, new RegExp(prompt));
      const draft = { action: 'schedule', dueAt: null, mode: 'gemini', confirmGemini: true };
      assert.throws(() => change(role, { ...draft, expectedDigest: legacyDigest }), /變更/);
      assert.throws(() => change(role, { ...draft, expectedDigest: service.snapshot().gemini.digest }), /變更/);
      assert.throws(() => change(role, { ...draft, expectedDigest: preview.digest, confirmGemini: false }), /先確認/);
      const current = await launchJob(role, { mode: 'gemini', confirmGemini: true, expectedDigest: preview.digest, settingsVersion: 1 });
      assert.equal(current.model, model);
      assert.equal(current.agentSettings.tone, 'formal');
      assert.deepEqual(current.agentSettings.skillIds, [skill]);
      assert.ok(requests.has(role));
      results.push({ role, old, current });
    }
    assert.equal(requests.size, 3);
    service.close();
    service = launch();
    assert.equal(service.overview().settings.version, 0);
    for (const { role, old, current } of results) {
      const legacy = find(role, old.id);
      assert.equal(legacy.result, old.result);
      assert.ok(legacy.reviewedAt);
      assert.equal(legacy.agentSettings, null);
      assert.deepEqual(find(role, current.id).agentSettings, service.overview(role).settings);
    }
  } finally {
    service.close();
    await rm(join(directory, 'reception-adk.sqlite'), { force: true });
    await rmdir(directory);
  }
});

test('自訂合成角色與共用 Skill 全生命週期，封存與移除保留舊任務', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'guild-custom-agent-'));
  const calls = [];
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('不允許外部連線'); });
  const launch = () => createAdkTaskService(directory, (emit, signal, mode, context) => {
    calls.push({ mode, ...context });
    return runReceptionAdk(emit, signal, { mode, ...context });
  }, () => new Date(), geminiMeeting, { profiles: guildAdkProfiles, followUpQuestion });
  let service = launch();
  const createTask = { action: 'schedule', dueAt: null };
  try {
    const role = service.changeRegistry({
      action: 'agent.add', name: '合成展板助理', duties: '核對展板里程碑', templateId: 'guild-master'
    }, 'reception').roleId;
    const selected = () => service.overview(role).roles.find(agent => agent.id === role);
    const manage = (action, extra) => service.changeRegistry({ action, id: role, version: selected().version, ...extra }, role);
    const change = body => service.change(body, true, role);
    const title = '合成展板助理 v2';
    manage('agent.edit', { name: title, duties: '核對展板授權與里程碑', templateId: 'guild-master' });
    assert.equal(selected().name, title);
    assert.throws(() => change({ ...createTask, mode: 'gemini', confirmGemini: true }), /只使用離線/);
    assert.throws(() => change({ ...createTask, dueAt: new Date(Date.now() + 60_000).toISOString() }), /手動啟動/);
    assert.throws(() => change({ action: 'role.set', accepting: true }), /駕駛艙/);

    const name = '合成里程碑核對';
    const description = '標出合成展板規格的第一週確認項目。';
    const source = '合成展板規格初稿';
    const catalog = service.changeRegistry({ action: 'skill.add', name, description, source }, role);
    const skill = catalog.skills.find(entry => entry.name === name);
    const skillAction = action => service.changeRegistry({ action, id: skill.id }, role);
    assert.ok(skill.enabled);
    assert.equal(skill.reviewStatus, 'pending');
    service.changeRegistry({ action: 'skill.review', id: skill.id, version: 1, status: 'approved' }, role);
    const settings = { ...service.overview(role).settings, tone: 'formal', skillIds: [skill.id] };
    service.saveAgentSettings(role, settings);
    service.saveAgentSettings('reception', { ...service.overview().settings, skillIds: [skill.id, 'summary'] });
    assert.doesNotMatch(service.snapshot().gemini.instructions, /合成里程碑核對/);
    const summaryPreview = service.snapshot().gemini.digest;
    service.changeRegistry({ action: 'skill.disable', id: 'summary' }, role);
    assert.notEqual(service.snapshot().gemini.digest, summaryPreview);
    assert.throws(() => service.change({ ...createTask, mode: 'gemini', confirmGemini: true, expectedDigest: summaryPreview }), /變更/);
    assert.deepEqual(new Set(service.overview(role).skills.find(entry => entry.id === skill.id).usedBy), new Set(['櫃檯小姐', title]));
    skillAction('skill.disable');
    const omitted = change(createTask).runs[0];
    assert.deepEqual(omitted.agentSettings.skillIds, []);
    change({ action: 'cancel', id: omitted.id });
    skillAction('skill.enable');
    const task = change(createTask).runs[0];
    assert.deepEqual(task.agentSettings.skillDefinitions[skill.id], [name, description]);
    change({ action: 'start', id: task.id });
    const find = id => service.snapshot(role).runs.find(job => job.id === id);
    for (let i = 0; i < 100 && ['queued', 'running'].includes(find(task.id).status); i++) await delay(50);
    const result = find(task.id);
    assert.equal(result.status, 'done', result.result);
    assert.match(result.result, /依合成資料/);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].agentSettings.skillDefinitions[skill.id], [name, description]);
    assert.deepEqual(result.agentSettings.skillRevisions[skill.id], { version: 1, source, reviewStatus: 'approved' });
    assert.equal(fetch.mock.callCount(), 0);
    manage('agent.disable');
    assert.throws(() => manage('agent.archive'), /審查/);
    change({ action: 'review', id: task.id, expectedDigest: result.reviewDigest });
    assert.throws(() => change(createTask), /停收/);
    manage('agent.enable');
    const versionTwo = { action: 'skill.edit', id: skill.id, version: 1, name,
      description: '改列第二週驗收項目。', source: '合成展板規格二稿' };
    const updated = service.changeRegistry(versionTwo, role).skills.find(entry => entry.id === skill.id);
    assert.equal(updated.version, 2);
    assert.equal(updated.reviewStatus, 'pending');
    assert.throws(() => service.changeRegistry(versionTwo, role), /已更新/);
    assert.throws(() => service.changeRegistry({ action: 'skill.review', id: skill.id, version: 1, status: 'approved' }, role), /已更新/);
    const newer = change(createTask).runs[0];
    change({ action: 'start', id: newer.id });
    for (let i = 0; i < 100 && ['queued', 'running'].includes(find(newer.id).status); i++) await delay(50);
    const newerResult = find(newer.id);
    assert.equal(newerResult.status, 'done', newerResult.result);
    assert.deepEqual(calls[1].agentSettings.skillDefinitions[skill.id], [name, versionTwo.description]);
    assert.deepEqual(calls[1].agentSettings.skillRevisions[skill.id], {
      version: 2, source: versionTwo.source, reviewStatus: 'pending'
    });
    change({ action: 'review', id: newer.id, expectedDigest: newerResult.reviewDigest });
    const outstanding = change(createTask).runs[0];
    manage('agent.disable');
    assert.throws(() => change({ action: 'start', id: outstanding.id }), /停用/);
    assert.throws(() => manage('agent.archive'), /未結束/);
    change({ action: 'cancel', id: outstanding.id });
    manage('agent.archive');
    assert.throws(() => change(createTask), /封存/);
    assert.throws(() => manage('agent.enable'), /封存/);
    assert.ok(!skillAction('skill.remove').skills.some(entry => entry.id === skill.id));
    service.close();
    service = launch();
    assert.equal(selected().status, 'archived');
    const history = find(task.id);
    assert.equal(history.result, result.result);
    assert.ok(history.reviewedAt);
    assert.equal(history.agentSettings.identity.name, title);
    assert.deepEqual(history.agentSettings.skillDefinitions[skill.id], [name, description]);
    assert.deepEqual(history.agentSettings.skillRevisions[skill.id], { version: 1, source, reviewStatus: 'approved' });
    assert.equal(find(newer.id).agentSettings.skillRevisions[skill.id].version, 2);
  } finally {
    service.close();
    await rm(join(directory, 'reception-adk.sqlite'), { force: true });
    await rmdir(directory);
  }
});

test('同一份合成例會可切換模型，送出版本化語氣、指令及 Skills，重啟後保留舊成果', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'guild-cockpit-'));
  const requests = [];
  const summary = '決議\n依會議決議，請保留原展板尺寸。\n待辦\n12 月 12 日核對展板。\n待確認事項\n負責人尚待指派。';
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url: new URL(url), body: JSON.parse(options.body) });
    return new Response('data: ' + JSON.stringify({
      candidates: [{ content: { role: 'model', parts: [{ text: summary }] }, finishReason: 'STOP' }]
    }) + '\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const launch = () => createAdkTaskService(directory, (emit, signal, mode, context) =>
    runReceptionAdk(emit, signal, { ...context, mode, geminiKey: 'test-only' }), () => new Date(), geminiMeeting,
  { profiles: guildAdkProfiles, followUpQuestion });
  let service = launch();
  const schedule = (options = {}) => service.change({ action: 'schedule', dueAt: null, ...options }).runs[0];
  const find = id => service.snapshot().runs.find(job => job.id === id);
  async function completed(id) {
    await delay(10);
    for (let i = 0; i < 100 && find(id).status === 'running'; i++) await delay(50);
    const job = find(id);
    assert.equal(job.status, 'done');
    return job;
  }
  try {
    const legacy = schedule();
    service.change({ action: 'start', id: legacy.id });
    const old = await completed(legacy.id);
    service.change({ action: 'review', id: old.id, expectedDigest: old.reviewDigest });
    assert.match(old.result, /保留原展板尺寸/);
    assert.equal(old.model, 'offline-fixture');
    assert.equal(old.agentSettings, null);
    assert.deepEqual(requests, []);
    const before = service.snapshot().gemini.digest;
    const settings = { ...service.overview().settings, mode: 'gemini', model: 'gemini-3.8-flash', tone: 'formal',
      prompt: '待辦以原文日期開頭。', skillIds: ['summary'] };
    assert.throws(() => service.saveAgentSettings('reception', { ...settings, model: 'arbitrary' }), /設定不符/);
    service.saveAgentSettings('reception', settings);
    assert.throws(() => service.saveAgentSettings('reception', settings), /其他頁面/);
    const preview = service.snapshot().gemini;
    assert.match(preview.instructions, /待辦以原文日期開頭/);
    assert.throws(() => schedule({ mode: 'gemini', confirmGemini: true, expectedDigest: before }), /已變更/);
    assert.throws(() => schedule({ mode: 'gemini', expectedDigest: preview.digest }), /先確認/);
    const ready = schedule({ mode: 'gemini', confirmGemini: true, expectedDigest: preview.digest, settingsVersion: 1 });
    service.saveAgentSettings('reception', { ...settings, version: 1, model: 'gemini-3.1-flash-lite', tone: 'concise', prompt: '', skillIds: [] });
    service.change({ action: 'start', id: ready.id });
    const result = await completed(ready.id);
    assert.equal(requests.length, 1);
    assert.match(requests[0].url.pathname, /models\/gemini-3\.8-flash:streamGenerateContent/);
    const { contents, systemInstruction, generationConfig } = requests[0].body;
    assert.equal(generationConfig.maxOutputTokens, 512);
    assert.ok(contents[0].parts[0].text.startsWith(meeting));
    const instruction = systemInstruction.parts.map(part => part.text).join('\n');
    for (const phrase of ['正式、禮貌', settings.prompt, '摘要：提取重點', '不補寫缺漏的事實']) {
      assert.ok(instruction.includes(phrase), phrase);
    }
    assert.equal(result.model, 'gemini-3.8-flash');
    assert.equal(result.requestCount, 1);
    assert.equal(result.agentSettings.version, 1);
    assert.match(result.result, /依會議決議，請保留原展板尺寸/);
    service.close();
    service = launch();
    assert.equal(service.overview().roles.length, 4);
    assert.equal(service.overview().roles.find(role => role.id === 'reception').pendingReview, 1);
    assert.equal(service.overview().settings.version, 2);
    assert.equal(find(legacy.id).result, old.result);
    assert.ok(find(legacy.id).reviewedAt);
    assert.equal(find(result.id).agentSettings.prompt, settings.prompt);
    assert.equal(find(result.id).followUpSettingsDigest, preview.digest);
  } finally {
    service.close();
    await rm(directory, { recursive: true, force: true });
  }
});
