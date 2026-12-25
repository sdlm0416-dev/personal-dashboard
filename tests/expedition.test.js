import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dashboardServer, listen } from '../src/server.js';
import { localDate, MAX_DATA_BYTES } from '../src/config.js';

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'dashboard-expedition-'));
  let time = Date.parse('2026-12-02T01:00:00.000Z');
  const clock = () => new Date(time);
  const open = () => listen(dashboardServer({ dataDir, clock }), 0);
  const close = () => new Promise(resolve => server.close(resolve));
  let server = await open();
  t.after(async () => {
    await close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const origin = () => 'http://127.0.0.1:' + server.address().port;
  const get = async (path = '/api/expedition') => {
    const response = await fetch(origin() + path);
    assert.equal(response.status, 200);
    return response.json();
  };
  const post = async (input, status = 200, path = '/api/expedition') => {
    const response = await fetch(origin() + path, {
      method: 'POST',
      headers: { Origin: origin(), 'Content-Type': 'application/json', 'X-Dashboard-Date': localDate(clock()) },
      body: JSON.stringify(input)
    });
    const data = await response.json();
    if (Array.isArray(status)) {
      assert.ok(status.includes(response.status), JSON.stringify(data));
      return { status: response.status, data };
    }
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  };
  return {
    dataDir, clock, get, post, advance: ms => { time += ms; },
    control: (state, action, status) => post({ action, id: state.active.id, revision: state.active.revision }, status),
    start: (goal, minutes = 1, status) => post({ action: 'start', goalId: goal.id, minutes }, status),
    restart: async () => { await close(); server = await open(); }
  };
}

test('遠征初始化、目標管理、單趟限制、重啟恢復與並行結算只寫入一次', async t => {
  const { dataDir, clock, get, post, advance, start, restart, control } = await fixture(t);
  const { goals } = await get();
  assert.deepEqual(goals.map(goal => goal.name), ['學習', '娛樂', '休息']);
  assert.deepEqual(await readdir(dataDir), []);
  for (const invalid of [0, 1441, 1.5, '1', null]) await start(goals[0], invalid, 400);

  const startedAt = clock().toISOString();
  const starts = await Promise.all([start(goals[0], 1, [200, 409]), start(goals[0], 1, [200, 409])]);
  assert.deepEqual(starts.map(result => result.status).sort(), [200, 409]);
  const session = starts.find(result => result.status === 200).data.active;
  assert.equal(session.startedAt, startedAt);
  assert.equal(session.goalName, '學習');
  assert.equal(session.plannedMs, 60_000);
  await start(goals[1], 1, 409);
  await post({ action: 'goal.delete', id: goals[0].id }, 409);
  advance(12_345);
  await restart();
  const recovered = await get();
  assert.equal(recovered.active.id, session.id);
  assert.equal(recovered.active.goalName, '學習');
  assert.equal(recovered.active.focusedMs, 12_345);
  assert.deepEqual(recovered.records, []);

  advance(47_655);
  const finishedRecord = { id: session.id, goalName: '學習', startedAt, plannedMs: 60_000, focusedMs: 60_000, result: 'completed',
    mode: 'expedition', goalId: goals[0].id, earnedXp: 10 };
  const [stalePause, first, second, backup] = await Promise.all([
    control(recovered, 'pause', 409), get(), get(), get('/api/backup')
  ]);
  assert.match(stalePause.error, /狀態已變更/);
  for (const finished of [first, second, backup.expedition]) {
    assert.equal(finished.active, null);
    assert.equal(finished.completed, true);
    assert.deepEqual(finished.records, [finishedRecord]);
  }
  await restart();
  assert.deepEqual((await get()).records, [finishedRecord]);
  assert.equal((await get('/api/today')).growth.totalXp, 10);
  const planned = await post({ action: 'plan', id: session.id });
  assert.equal(planned.completed, false);
  assert.equal((await get()).completed, false);
  for (const goal of planned.goals) await post({ action: 'goal.delete', id: goal.id });
  assert.deepEqual((await get()).goals, []);
  await start(goals[0], 1, 409);
  const added = await post({ action: 'goal.create', name: '  閱讀  ' });
  assert.equal(added.goals[0].name, '閱讀');
  await post({ action: 'goal.create', name: '閱讀' }, 400);
  assert.deepEqual((await get()).records, [finishedRecord]);
});

test('遠征暫停和放棄確認均凍結計時，返回恢復原狀，儲存與不儲存只執行一次', async t => {
  const { get, advance, start, restart, control } = await fixture(t);
  const { goals } = await get();
  const running = await start(goals[1], 2);
  advance(17_250);
  const paused = await control(running, 'pause');
  assert.equal(paused.active.focusedMs, 17_250);
  advance(180_000);
  await restart();
  assert.deepEqual(await get(), paused);
  const pausedConfirmation = await control(paused, 'abandon');
  assert.equal(pausedConfirmation.active.status, 'confirmPaused');
  advance(90_000);
  const returnedPaused = await control(pausedConfirmation, 'return');
  assert.equal(returnedPaused.active.status, 'paused');
  assert.equal(returnedPaused.active.focusedMs, 17_250);
  const resumed = await control(returnedPaused, 'continue');
  advance(21_500);
  await control(running, 'pause', 409);
  const confirming = await control(resumed, 'abandon');
  assert.equal(confirming.active.status, 'confirmRunning');
  assert.equal(confirming.active.focusedMs, 38_750);
  advance(180_000);
  await restart();
  assert.deepEqual(await get(), confirming);
  const returnedRunning = await control(confirming, 'return');
  assert.equal(returnedRunning.active.status, 'running');
  advance(2500);
  const confirmingAgain = await control(returnedRunning, 'abandon');
  const saved = await control(confirmingAgain, 'save');
  await control(confirmingAgain, 'save', 409);
  assert.deepEqual(saved.records, [{
    id: running.active.id, startedAt: running.active.startedAt, goalName: '娛樂',
    plannedMs: 120_000, focusedMs: 41_250, result: 'abandoned', mode: 'expedition', goalId: goals[1].id, earnedXp: 0
  }]);
  assert.equal(saved.active, null);
  assert.equal(saved.completed, false);

  const other = await start(goals[2], 1);
  const discarded = await control(await control(other, 'abandon'), 'discard');
  assert.equal(discarded.active, null);
  assert.equal(discarded.completed, false);
  await restart();
  assert.deepEqual((await get()).records, saved.records);
});

test('遠征獎勵只結算一次、休息模式無 XP、刪除與重啟同步回滾', async t => {
  const { get, post, advance, start, restart, control } = await fixture(t);
  const { goals } = await get();
  const running = await start(goals[0]);
  assert.equal(running.active.mode, 'expedition');
  const paused = await control(running, 'pause');
  await post({ action: 'goal.delete', id: goals[0].id }, 409);
  const resumed = await control(paused, 'continue');
  advance(60_000);
  await Promise.all([get(), get(), get('/api/backup')]);
  assert.equal((await get('/api/today')).growth.totalXp, 10);
  assert.equal((await get()).records.length, 1);
  const rest = await post({ action: 'rest', id: resumed.active.id, minutes: 5 });
  assert.equal(rest.active.mode, 'rest');
  await post({ action: 'rest', id: resumed.active.id, minutes: 5 }, 409);
  await post({ action: 'goal.delete', id: goals[2].id }, 409);
  advance(300_000);
  await restart();
  const finished = await get();
  assert.equal(finished.records.at(-1).mode, 'rest');
  assert.equal(finished.records.at(-1).earnedXp, 0);
  assert.equal((await get('/api/today')).growth.totalXp, 10);
  const backup = await get('/api/backup');
  const invalid = structuredClone(backup);
  invalid.expedition.records.at(-1).earnedXp = 10;
  await post(invalid, 400, '/api/restore');
  await post({ action: 'record.delete', id: resumed.active.id });
  await post({ action: 'record.delete', id: resumed.active.id }, 409);
  await restart();
  assert.equal((await get('/api/today')).growth.totalXp, 0);
  assert.equal((await get()).records.length, 1);
});

test('遠征沿用舊備份，支援還原暫停狀態並拒絕損壞紀錄', async t => {
  const { get, post, advance, start, control } = await fixture(t);
  const legacy = await get('/api/backup');
  const { goals } = await get();
  const running = await start(goals[2]);
  advance(10_000);
  const paused = await control(running, 'pause');
  const backup = await get('/api/backup');
  const restore = (body, status) => post(body, status, '/api/restore');
  await restore(legacy);
  assert.equal((await get()).active, null);
  await restore(backup);
  advance(200_000);
  assert.deepEqual(await get(), paused);

  const invalid = structuredClone(backup);
  invalid.expedition.active.plannedMs = '60000';
  await restore(invalid, 400);
  invalid.expedition.active.plannedMs = 60_000;
  invalid.expedition.records = [{
    id: paused.active.id, goalName: paused.active.goalName, startedAt: paused.active.startedAt,
    plannedMs: 60_000, focusedMs: 60_000, result: 'completed'
  }];
  await restore(invalid, 400);
  assert.deepEqual(await get(), paused);
});

test('遠征在接近容量上限時仍可暫停、放棄確認、恢復及自動結算', async t => {
  const { dataDir, clock, get, post, advance, start, control } = await fixture(t);
  const { goals } = await get();
  const running = await start(goals[0], 2);
  const data = await get('/api/backup');
  data.tasks = Array.from({ length: 2500 }, () => ({
    id: randomUUID(), date: localDate(clock()), name: '容量測試', notes: '', importance: 'normal',
    type: 'check', completed: false, createdAt: clock().toISOString(), completedAt: null,
    earnedXp: 0, recurringId: null, continuedFrom: null
  }));
  const maxState = { ...data.expedition.active, focusedMs: 119_999, status: 'confirmRunning' };
  const reserved = Buffer.byteLength(JSON.stringify(maxState)) - Buffer.byteLength(JSON.stringify(data.expedition.active));
  const available = MAX_DATA_BYTES - reserved - Buffer.byteLength(JSON.stringify(data));
  const each = Math.floor(available / data.tasks.length);
  const remainder = available % data.tasks.length;
  data.tasks.forEach((task, index) => { task.notes = 'x'.repeat(each + Number(index < remainder)); });
  await post(data, 200, '/api/restore');
  const main = join(dataDir, 'dashboard.json');
  const full = await readFile(main);
  await post({ action: 'goal.create', name: '超過容量' }, 413);
  assert.deepEqual(await readFile(main), full);

  advance(10_000);
  const paused = await control(running, 'pause');
  const resumed = await control(paused, 'continue');
  advance(100_000);
  const confirming = await control(resumed, 'abandon');
  assert.equal(confirming.active.focusedMs, 110_000);
  assert.equal((await readFile(main)).length, MAX_DATA_BYTES);
  await control(confirming, 'return');
  advance(10_000);
  const finished = await get();
  assert.equal(finished.active, null);
  assert.equal(finished.records.length, 1);
  assert.equal(finished.records[0].result, 'completed');
  assert.ok((await readFile(main)).length < MAX_DATA_BYTES);
});
