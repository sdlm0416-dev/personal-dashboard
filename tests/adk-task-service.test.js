import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { createAdkTaskService } from '../src/adk-task-service.js';
import { randomUUID } from 'node:crypto';

test('駕駛艙按台北日期彙總用量，預算涵蓋缺值、正常、超限與跨月', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-usage-'));
  const path = join(directory, 'reception-adk.sqlite');
  let now = '2026-12-08T15:59:59Z';
  const clock = () => new Date(now);
  const gemini = { model: 'model-a', digest: 'reception-test' };
  const context = { profiles: { mine: { model: 'model-b', digest: 'mine-test' } } };
  let reply = { text: '合成', totalTokens: 10 };
  const runner = async (_emit, _signal, mode, input) => {
    if (mode === 'gemini') input.onRequest();
    if (reply instanceof Error) throw reply;
    return reply;
  };
  let service = createAdkTaskService(directory, runner, clock, gemini, context);
  async function launch(role, mode, digest) {
    const { runs: [job] } = service.change({ action: 'schedule', dueAt: null, mode,
      ...(digest ? { confirmGemini: true, expectedDigest: digest } : {}) }, true, role);
    service.change({ action: 'start', id: job.id }, true, role);
    await delay(0);
    return job.id;
  }
  try {
    const legacy = await launch('reception', 'gemini', gemini.digest);
    now = '2026-12-08T16:00:00Z';
    reply = { text: '合成', totalTokens: 0 };
    await launch('mine', 'gemini', 'mine-test');
    now = '2026-12-14T23:00:00Z';
    reply = Object.assign(new Error('模擬限額'), { code: 'quota' });
    await launch('mine', 'gemini', 'mine-test');
    reply = { text: '離線', totalTokens: 123 };
    await launch('reception', 'offline');
    service.close();
    const sqlite = new DatabaseSync(path);
    sqlite.prepare('UPDATE runs SET requestCount = NULL WHERE id = ?').run(legacy);
    sqlite.close();
    service = createAdkTaskService(directory, runner, clock, gemini, context);
    const { usage: [week, month], geminiQuotaStatus } = service.overview();
    assert.equal(geminiQuotaStatus, 'unavailable');
    assert.deepEqual([week.from, week.through], ['2026-12-09', '2026-12-15']);
    assert.deepEqual({ ...week.rows[0] }, { roleId: 'mine', model: 'model-b', runs: 2,
      requests: 2, unknownRequests: 0, tokens: 0, unknownTokens: 1 });
    assert.equal(week.rows.length, 1);
    assert.deepEqual({ ...month.rows.find(row => row.roleId === 'reception') }, {
      roleId: 'reception', model: 'model-a', runs: 1, requests: null, unknownRequests: 1, tokens: 10, unknownTokens: 0
    });
    assert.equal(service.overview().budget.status, 'unset');
    assert.throws(() => service.saveBudget({ metric: 'tokens', limit: 1.5 }), /正整數/);
    assert.deepEqual(service.saveBudget({ metric: 'requests', limit: 5 }), {
      metric: 'requests', limit: 5, used: 2, missing: 1, remaining: null, status: 'incomplete',
      from: '2026-12-01', through: '2026-12-15'
    });
    now = '2026-12-31T16:00:00Z';
    const zero = service.overview().budget;
    assert.deepEqual([zero.from, zero.used, zero.remaining, zero.status], ['2027-01-01', 0, 5, 'within']);
    reply = { text: '合成', totalTokens: 7 };
    await launch('mine', 'gemini', 'mine-test');
    assert.equal(service.overview().budget.remaining, 4);
    assert.equal(service.saveBudget({ metric: 'requests', limit: 1 }).status, 'reached');
    const exceeded = service.saveBudget({ metric: 'tokens', limit: 6 });
    assert.deepEqual([exceeded.used, exceeded.remaining, exceeded.status], [7, 0, 'exceeded']);
    service.close();
    service = createAdkTaskService(directory, runner, clock, gemini, context);
    assert.deepEqual(service.overview().budget, exceeded);
    assert.equal(service.overview().geminiQuotaStatus, 'unavailable');
    await launch('mine', 'gemini', 'mine-test');
    assert.equal(service.overview().budget.used, 14);
    assert.equal(service.saveBudget({ metric: 'tokens', limit: null }).status, 'unset');
  } finally {
    service.close();
    await rm(path, { force: true });
    await rmdir(directory);
  }
});

test('四角色共用佇列，角色操作有隔離，已審查礦山成果只能交接一次', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'reception-adk-test-'));
  const clock = () => new Date('2026-12-12T00:00:00Z');
  const profiles = Object.fromEntries(['guild-master', 'mine', 'forge'].map(id => [id,
    { title: id, model: 'test-' + id, digest: id, document: '合成' }]));
  const calls = [];
  const service = createAdkTaskService(directory, async (_emit, _signal, mode, input) => {
    calls.push({ mode, ...input });
    return '合成結果';
  }, clock, { model: 'test-reception', digest: 'reception', document: '合成' }, { profiles });
  const change = (role, input) => service.change(input, true, role);
  try {
    const schedule = { action: 'schedule', dueAt: null, mode: 'gemini', confirmGemini: true };
    assert.throws(() => change('mine', { ...schedule, expectedDigest: 'forge' }), /內容已變更/);
    change('mine', { action: 'role.set', accepting: false, paused: false });
    assert.throws(() => change('mine', { ...schedule, expectedDigest: 'mine' }), /停收/);
    change('mine', { action: 'role.set', accepting: true, paused: true });
    assert.deepEqual(change('mine', { action: 'role.set', accepting: false }).controls, { accepting: false, paused: true });
    assert.deepEqual(change('mine', { action: 'role.set', accepting: true }).controls, { accepting: true, paused: true });
    const mine = change('mine', { ...schedule, expectedDigest: 'mine' }).runs[0];
    assert.throws(() => change('forge', { action: 'start', id: mine.id }), /找不到/);
    assert.throws(() => change('forge', { action: 'cancel', id: mine.id }), /找不到/);
    assert.equal(change('mine', { action: 'start', id: mine.id }).runs[0].status, 'queued');
    assert.throws(() => change('mine', { action: 'handoff', id: mine.id }), /尚未審查/);
    const master = change('guild-master', { ...schedule, expectedDigest: 'guild-master' }).runs[0];
    change('guild-master', { action: 'start', id: master.id });
    await delay(0);
    assert.equal(service.snapshot('guild-master').runs[0].status, 'done');
    assert.deepEqual(service.snapshot().runs, []);
    change('mine', { action: 'role.set', accepting: true, paused: false });
    await delay(0);
    const mineResult = service.snapshot('mine').runs[0];
    assert.equal(mineResult.model, 'test-mine');
    const review = { action: 'review', id: mine.id, expectedDigest: mineResult.reviewDigest };
    assert.throws(() => change('forge', review), /預覽不符/);
    change('mine', review);
    assert.equal(service.snapshot('mine').runs[0].canHandoff, true);
    change('mine', { action: 'handoff', id: mine.id });
    assert.throws(() => change('mine', { action: 'handoff', id: mine.id }), /已交接/);
    const forge = service.snapshot('forge').runs[0];
    assert.equal(forge.handoffId, mine.id);
    assert.equal(forge.mode, 'offline');
    change('forge', { action: 'start', id: forge.id });
    await delay(0);
    assert.deepEqual(calls.map(({ mode, roleId }) => [mode, roleId]),
      [['gemini', 'guild-master'], ['gemini', 'mine'], ['offline', 'forge']]);
    assert.equal(calls[2].handoff, '合成結果');
  } finally {
    service.close();
    await rm(join(directory, 'reception-adk.sqlite'), { force: true });
    await rmdir(directory);
  }
});

test('館藏引用須比對預覽版本，僅可在本機離線處理', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'reception-adk-test-'));
  const id = randomUUID();
  const source = { id, title: '合成條目', excerpt: '合成資料', version: 'first', digest: 'a'.repeat(64) };
  const calls = [];
  const service = createAdkTaskService(directory, async (_emit, _signal, mode, input) => {
    calls.push({ mode, input });
    return '整理結果';
  }, () => new Date('2026-12-12T00:00:00Z'), { model: 'test', digest: 'cloud' }, {
    readKnowledge: async () => source, followUpQuestion: '固定問題'
  });
  const draft = { action: 'schedule', dueAt: null, knowledgeId: id, expectedDigest: source.digest };
  try {
    assert.throws(() => service.change({ ...draft, mode: 'gemini', confirmGemini: true }), /離線館藏/);
    const stale = service.change(draft).runs[0];
    source.digest = 'b'.repeat(64);
    service.change({ action: 'start', id: stale.id });
    await delay(0);
    assert.equal(service.snapshot().runs[0].failureCode, 'knowledge');
    assert.equal(service.snapshot().runs[0].source, null);
    assert.deepEqual(calls, []);
    const ready = service.change({ ...draft, expectedDigest: source.digest }).runs[0];
    service.change({ action: 'start', id: ready.id });
    await delay(0);
    const saved = service.snapshot().runs[0];
    assert.equal(saved.source.version, 'first');
    assert.equal(saved.source.excerpt, source.excerpt);
    assert.deepEqual(calls.map(call => [call.mode, call.input.knowledge]), [['offline', source.excerpt]]);
    assert.throws(() => service.change({ action: 'follow-up', id: saved.id }), /找不到可追問/);
  } finally {
    service.close();
    await rm(join(directory, 'reception-adk.sqlite'), { force: true });
    await rmdir(directory);
  }
});

test('ADK 取消待執行或執行中的任務，忽略遲到的結果並保留取消紀錄', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'reception-adk-test-'));
  let time = Date.parse('2026-12-11T00:00:00Z');
  const clock = () => new Date(time);
  const finishFirst = Promise.withResolvers();
  const calls = [];
  let service;
  const find = id => service.snapshot().runs.find(job => job.id === id);
  const cancel = id => service.change({ action: 'cancel', id });
  const start = id => service.change({ action: 'start', id });
  const schedule = (dueAt = null) => service.change({ action: 'schedule', dueAt }).runs[0].id;
  try {
    service = createAdkTaskService(directory, async (emit, signal) => {
      calls.push(signal);
      if (calls.length === 1) {
        emit('尚未完成的回覆');
        await finishFirst.promise;
        emit('遲到的內容');
      }
      return '合成結果';
    }, clock);
    const ready = schedule();
    const scheduled = schedule(new Date(time + 60_000).toISOString());
    cancel(ready);
    cancel(scheduled);
    const running = schedule();
    start(running);
    assert.equal(find(running).result, '尚未完成的回覆');
    const queued = schedule();
    start(queued);
    assert.equal(find(queued).status, 'queued');
    cancel(queued);
    assert.equal(calls[0].aborted, false);
    const next = schedule();
    start(next);
    time += 60_000;
    cancel(running);
    assert.equal(calls[0].aborted, true);
    assert.equal(calls.length, 1);
    assert.throws(() => cancel(running), /找不到可取消/);
    assert.throws(() => start(scheduled), /找不到可啟動/);
    finishFirst.resolve();
    for (let attempt = 0; attempt < 40 && find(next).status !== 'done'; attempt++) await delay(50);
    assert.equal(find(next).result, '合成結果');
    assert.throws(() => cancel(next), /找不到可取消/);
    assert.equal(calls.length, 2);
    service.close();

    service = createAdkTaskService(directory, () => assert.fail('已取消的任務不可重跑'), clock);
    for (const id of [ready, scheduled, queued, running]) {
      assert.equal(find(id).status, 'cancelled');
      assert.equal(find(id).result, '');
      assert.ok(find(id).finishedAt);
      assert.equal(find(id).canFollow, false);
    }
  } finally {
    finishFirst.resolve();
    service?.close();
    await rm(join(directory, 'reception-adk.sqlite'), { force: true });
    await rmdir(directory);
  }
});

test('ADK 排程到期後執行，持久結果可重讀，服務中斷保留狀態', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'reception-adk-test-'));
  let time = Date.parse('2026-12-10T00:00:00Z');
  const clock = () => new Date(time);
  let service;
  async function until(status) {
    for (let attempt = 0; attempt < 40; attempt++) {
      const job = service.snapshot().runs[0];
      if (job?.status === status) return job;
      await delay(50);
    }
    assert.fail('未觀察到狀態 ' + status);
  }
  try {
    service = createAdkTaskService(directory, async emit => {
      emit('合成');
      return '合成結果';
    }, clock);
    const { runs: [scheduled] } = service.change({
      action: 'schedule', dueAt: new Date(time + 60_000).toISOString()
    });
    assert.equal(scheduled.status, 'scheduled');
    assert.throws(() => service.change({ action: 'schedule', dueAt: null, source: '私人文書' }));
    time += 60_000;
    assert.equal((await until('done')).result, '合成結果');
    service.close();

    service = createAdkTaskService(directory, async (_emit, signal) => delay(60_000, '', { signal }), clock);
    assert.equal(service.snapshot().runs[0].result, '合成結果');
    const { runs: [ready] } = service.change({ action: 'schedule', dueAt: null });
    service.change({ action: 'start', id: ready.id });
    assert.throws(() => service.change({ action: 'start', id: ready.id }));
    assert.equal((await until('running')).id, ready.id);
    const queued = service.change({ action: 'schedule', dueAt: null }).runs[0];
    service.change({ action: 'start', id: queued.id });
    assert.equal(service.snapshot().runs[0].status, 'queued');
    service.close();

    let resumed = 0;
    service = createAdkTaskService(directory, async () => {
      resumed++;
      return '手動續行成果';
    }, clock);
    assert.equal(service.snapshot().runs.find(job => job.id === ready.id).status, 'interrupted');
    assert.equal((await until('held')).id, queued.id);
    await delay(550);
    assert.equal(resumed, 0);
    service.change({ action: 'start', id: queued.id });
    assert.equal((await until('done')).result, '手動續行成果');
    assert.equal(resumed, 1);
  } finally {
    service?.close();
    await rm(join(directory, 'reception-adk.sqlite'), { force: true });
    await rmdir(directory);
  }
});

test('ADK 逾時立刻可查，驗證成果才能一次確認保存且重啟後保留', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'reception-adk-test-'));
  const settle = Promise.withResolvers();
  const clock = () => new Date('2026-12-12T00:00:00Z');
  const gemini = { model: 'gemini-test', document: '合成會議', digest: 'case' };
  let service;
  let attempts = 0;
  const run = async (emit, signal) => {
    attempts++;
    if (attempts === 1) {
      emit('未驗證片段');
      await settle.promise;
      assert.equal(signal.aborted, true);
      return '遲到的成果';
    }
    if (attempts === 2) return { text: '' };
    return { text: '已驗證的成果', totalTokens: 25 };
  };
  const runFor = (mode = 'offline') => {
    const extra = mode === 'gemini' ? { confirmGemini: true, expectedDigest: gemini.digest } : {};
    const job = service.change({ action: 'schedule', dueAt: null, mode, ...extra }).runs[0];
    service.change({ action: 'start', id: job.id });
    return job.id;
  };
  const until = async (id, status) => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const row = service.snapshot().runs.find(job => job.id === id);
      if (row?.status === status) return row;
      await delay(30);
    }
    assert.fail('未觀察到狀態 ' + status);
  };
  try {
    service = createAdkTaskService(directory, run, clock, gemini, undefined, 25);
    const late = runFor();
    const timedOut = await until(late, 'timed-out');
    assert.equal(timedOut.failureCode, 'timeout');
    assert.equal(timedOut.result, '執行逾時。');
    assert.equal(timedOut.reviewDigest, undefined);
    settle.resolve();
    const malformed = await until(runFor(), 'failed');
    assert.equal(malformed.failureCode, 'format');
    assert.equal(malformed.reviewDigest, undefined);
    const valid = await until(runFor('gemini'), 'done');
    assert.equal(valid.model, gemini.model);
    assert.equal(valid.usage, 25);
    assert.equal(valid.reviewedAt, null);
    const review = { action: 'review', id: valid.id, expectedDigest: valid.reviewDigest };
    assert.throws(() => service.change({ ...review, expectedDigest: 'old' }), /預覽不符/);
    service.change(review);
    assert.throws(() => service.change(review), /已審查/);
    service.close();
    service = createAdkTaskService(directory, run, clock, gemini);
    const saved = await until(valid.id, 'done');
    assert.equal(saved.reviewedAt, clock().toISOString());
    assert.equal(saved.result, valid.result);
    assert.equal(saved.reviewDigest, undefined);
    assert.equal((await until(late, 'timed-out')).result, timedOut.result);
  } finally {
    settle.resolve();
    service?.close();
    await rm(join(directory, 'reception-adk.sqlite'), { force: true });
    await rmdir(directory);
  }
});

test('ADK 舊任務維持離線，Gemini 須確認當前內容且不會在內容變更後送出', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'reception-adk-test-'));
  const database = join(directory, 'reception-adk.sqlite');
  const clock = () => new Date('2026-12-10T00:00:00Z');
  const gemini = { model: 'gemini-test', document: '合成會議', digest: 'version-one' };
  const launches = [];
  const run = async (_emit, _signal, mode) => {
    launches.push(mode);
    return '合成結果';
  };
  let service;
  try {
    const legacy = new DatabaseSync(database);
    legacy.exec(`CREATE TABLE runs (id TEXT PRIMARY KEY, status TEXT NOT NULL, dueAt TEXT, createdAt TEXT NOT NULL,
      startedAt TEXT, finishedAt TEXT, result TEXT NOT NULL DEFAULT '');
      INSERT INTO runs (id, status, createdAt, result) VALUES ('legacy', 'done', '2026-12-09T00:00:00.000Z', '舊結果');`);
    legacy.close();
    service = createAdkTaskService(directory, run, clock);
    assert.equal(service.snapshot().runs[0].mode, 'offline');
    assert.equal(service.snapshot().runs[0].result, '舊結果');
    const request = { action: 'schedule', dueAt: null, mode: 'gemini', confirmGemini: true, expectedDigest: gemini.digest };
    assert.throws(() => service.change(request), /金鑰/);
    service.close();

    service = createAdkTaskService(directory, run, clock, gemini);
    assert.throws(() => service.change({ ...request, confirmGemini: false }), /確認/);
    assert.throws(() => service.change({ ...request, expectedDigest: 'old' }), /變更/);
    const saved = service.change(request).runs[0];
    assert.equal(saved.mode, 'gemini');
    assert.equal(saved.status, 'ready');
    service.close();

    service = createAdkTaskService(directory, run, clock, { ...gemini, digest: 'version-two' });
    const blocked = service.change({ action: 'start', id: saved.id }).runs[0];
    assert.match(blocked.result, /重新安排/);
    assert.equal(blocked.status, 'failed');
    assert.deepEqual(launches, []);
  } finally {
    service?.close();
    await rm(database, { force: true });
    await rmdir(directory);
  }
});

test('既有櫃檯設定與逐筆快照移至角色管理，後續重啟不覆寫新版設定', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'reception-adk-migrate-'));
  const database = join(directory, 'reception-adk.sqlite');
  const clock = () => new Date('2026-12-10T00:00:00Z');
  const settings = { version: 2, mode: 'offline', model: 'gemini-3.1-flash-lite', tone: 'formal', prompt: '舊角色設定', skillIds: ['summary'] };
  const snapshot = { ...settings, version: 1, prompt: '舊任務快照' };
  let service;
  try {
    const legacy = new DatabaseSync(database);
    legacy.exec(`CREATE TABLE runs (id TEXT PRIMARY KEY, status TEXT NOT NULL, dueAt TEXT, createdAt TEXT NOT NULL,
      startedAt TEXT, finishedAt TEXT, result TEXT NOT NULL DEFAULT '', receptionSettings TEXT, reviewedAt TEXT);
      CREATE TABLE reception_settings (id INTEGER PRIMARY KEY, settings TEXT NOT NULL);`);
    legacy.prepare('INSERT INTO reception_settings VALUES (1, ?)').run(JSON.stringify(settings));
    legacy.prepare(`INSERT INTO runs (id, status, createdAt, result, receptionSettings, reviewedAt)
      VALUES ('legacy', 'done', ?, '舊成果', ?, ?)`).run(clock().toISOString(), JSON.stringify(snapshot), clock().toISOString());
    legacy.close();
    service = createAdkTaskService(directory, async () => '保留', clock);
    assert.deepEqual(service.overview().settings, settings);
    assert.deepEqual(service.snapshot().runs[0].agentSettings, snapshot);
    assert.equal(service.snapshot().runs[0].reviewedAt, clock().toISOString());
    const updated = service.saveAgentSettings('reception', { ...settings, prompt: '新版角色設定' }).settings;
    service.close();
    service = createAdkTaskService(directory, async () => '保留', clock);
    assert.deepEqual(service.overview().settings, updated);
    assert.equal(service.snapshot().runs[0].result, '舊成果');
    assert.deepEqual(service.snapshot().runs[0].agentSettings, snapshot);
  } finally {
    service?.close();
    await rm(database, { force: true });
    await rmdir(directory);
  }
});

test('追問只帶入一則已完成的摘要，沿用該對話排序並保留本機來源', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'reception-adk-test-'));
  const clock = () => new Date('2026-12-10T00:00:00Z');
  const gemini = { model: 'gemini-test', document: '合成會議', digest: 'current' };
  const source = { id: 'example', title: '合成來源', excerpt: '尚未指定負責人。' };
  const context = { reference: source, followUpQuestion: '哪些事項待確認？' };
  const calls = [];
  const run = async (_emit, _signal, mode, { onRequest, ...input }) => {
    onRequest();
    calls.push({ mode, ...input });
    return input.previous ? '追問結果' : '上則摘要';
  };
  let service;
  const nextTurn = () => delay(0);
  try {
    service = createAdkTaskService(directory, run, clock, gemini, context);
    const schedule = { action: 'schedule', dueAt: null, mode: 'gemini', confirmGemini: true, expectedDigest: gemini.digest };
    const { runs: [first] } = service.change(schedule, false);
    assert.throws(() => service.change({ action: 'follow-up', id: first.id }));
    service.change({ action: 'start', id: first.id });
    await nextTurn();
    assert.deepEqual(service.snapshot().runs[0].source, source);
    service.close();

    service = createAdkTaskService(directory, run, clock, { ...gemini, digest: 'changed' }, context);
    assert.equal(service.snapshot().runs[0].canFollow, false);
    assert.throws(() => service.change({
      action: 'follow-up', id: first.id, expectedDigest: 'changed', confirmGemini: true
    }), /變更/);
    service.close();

    service = createAdkTaskService(directory, run, clock, gemini, context);
    const follow = { action: 'follow-up', id: first.id, expectedDigest: gemini.digest, confirmGemini: true };
    assert.throws(() => service.change({ ...follow, confirmGemini: false }), /確認/);
    service.change(follow, true);
    assert.throws(() => service.change(follow), /已有追問/);
    await nextTurn();
    const { runs: [answer] } = service.snapshot();
    assert.equal(answer.parentId, first.id);
    assert.equal(answer.canFollow, false);
    assert.equal(answer.result, '追問結果');
    assert.deepEqual(answer.source, source);
    const { runs: [fresh] } = service.change(schedule, true);
    service.change({ action: 'start', id: fresh.id });
    await nextTurn();
    assert.deepEqual(calls, [
      { mode: 'gemini', previous: undefined, pendingLast: false },
      { mode: 'gemini', previous: '上則摘要', pendingLast: false },
      { mode: 'gemini', previous: undefined, pendingLast: true }
    ]);
  } finally {
    service?.close();
    await rm(join(directory, 'reception-adk.sqlite'), { force: true });
    await rmdir(directory);
  }
});
