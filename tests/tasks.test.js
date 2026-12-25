import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { localDate } from '../src/config.js';
import { createStorage } from '../src/storage.js';
import { createDashboard } from '../src/tasks.js';

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), '任務 測試 '));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let now = new Date(2026, 10, 29, 9);
  const clock = () => now;
  const open = () => createDashboard(createStorage(directory, clock), clock);
  const app = open();
  return { app, open, clock, set: (...args) => { now = new Date(...args); },
    run: (action, details) => app.change({ action, date: localDate(now), ...details }) };
}

test('週期範本、手動套用、暫停與既有實例 XP 相互獨立', async t => {
  const { app, run, set, open } = await fixture(t);
  let state = await run('recurring.create', { content: { name: '週一值勤', importance: 'high' }, includeToday: false,
    schedule: { frequency: 'weekly', days: [1] } });
  const id = state.recurringTasks[0].id;
  assert.equal(state.tasks.length, 0);
  set(2026, 10, 30, 9);
  state = await app.today();
  assert.equal(state.tasks.length, 1);
  const instance = state.tasks[0];
  await run('recurring.edit', { id, content: { name: '月末值勤', importance: 'low' }, schedule: { frequency: 'monthly', day: 31 } });
  state = await run('task.check', { id: instance.id, completed: true });
  assert.equal(state.growth.totalXp, 20);
  set(2026, 11, 1, 9);
  assert.equal((await app.today()).tasks.length, 0);
  await run('recurring.disable', { id });
  set(2026, 11, 31, 9);
  assert.equal((await app.today()).tasks.length, 0);
  await run('recurring.enable', { id });
  await Promise.all([run('recurring.apply.today', { id }), run('recurring.apply.today', { id })]);
  state = await open().today();
  assert.equal(state.tasks.length, 1);
  assert.equal(state.tasks[0].importance, 'low');
  await run('task.delete', { id: state.tasks[0].id, confirmCompleted: false });
  assert.equal((await run('recurring.apply.today', { id })).tasks.length, 0);
  set(2027, 1, 28, 9);
  assert.equal((await app.today()).tasks.length, 0);
});

test('跨日歷史維護、移日、重複建立、過期快照與重新開啟', async t => {
  const { app, open, run } = await fixture(t);
  const id = randomUUID();
  const taskDate = '2026-11-28';
  const content = { name: '歷史合成紀錄', importance: 'high' };
  await Promise.all([run('task.plan.create', { taskDate, content, requestId: id }),
    run('task.plan.create', { taskDate, content, requestId: id })]);
  const history = await app.history(taskDate);
  assert.equal(history.tasks.length, 1);
  assert.equal((await app.pendingTasks()).entries[0].canMove, true);
  await run('task.plan.move', { id, taskDate, newDate: '2026-11-30' });
  await assert.rejects(run('task.plan.move', { id, taskDate, newDate: '2026-11-29' }), { status: 409 });
  await run('task.plan.move', { id, taskDate: '2026-11-30', newDate: taskDate });
  const snapshot = JSON.stringify((await app.history(taskDate)).tasks[0]);
  await run('task.plan.edit', { id, taskDate, content: { ...content, name: '歷史已修改' }, expected: snapshot });
  await assert.rejects(run('task.plan.delete', { id, taskDate, expected: snapshot, confirmCompleted: false }), { status: 409 });
  await Promise.all([run('task.plan.check', { id, taskDate, completed: true }), run('task.plan.check', { id, taskDate, completed: true })]);
  assert.equal((await app.today()).growth.totalXp, 20);
  assert.equal((await app.pendingTasks()).entries.length, 0);
  await assert.rejects(run('task.plan.move', { id, taskDate, newDate: '2026-11-30' }));
  const edited = (await open().history(taskDate)).tasks[0];
  assert.equal(edited.name, '歷史已修改');
  assert.equal(edited.earnedXp, 20);
  await run('task.plan.delete', { id, taskDate, expected: JSON.stringify(edited), confirmCompleted: true });
  assert.equal((await open().history(taskDate)).tasks.length, 0);
  assert.equal((await open().today()).growth.totalXp, 0);
});

test('其他分頁調整數量目標後拒絕舊待處理列的完成操作', async t => {
  const { app, run } = await fixture(t);
  const taskDate = '2026-11-28';
  const content = { name: '閱讀', type: 'quantity', target: 100, unit: '頁' };
  await run('task.plan.create', { taskDate, content });
  const { id, type, current, target, unit } = (await app.pendingTasks()).entries[0];
  await run('task.plan.edit', { id, taskDate, content: { ...content, target: 200 } });
  await assert.rejects(run('task.plan.progress', { id, taskDate, current: 100,
    expectedStatus: { type, completed: false, current, target, unit } }), { status: 409 });
  assert.equal((await app.history(taskDate)).tasks[0].current, 0);
  assert.equal((await app.today()).growth.totalXp, 0);
});

test('新增、編輯、勾選、取消與刪除，優先推薦與 XP 使用有效紀錄', async t => {
  const { app, run } = await fixture(t);
  assert.equal((await app.today()).reviews[0].rate, null);
  let state = await run('task.create', { content: { name: '寫作' } });
  const first = state.tasks[0].id;
  state = await run('task.create', { content: { name: '準備', importance: 'high' } });
  const second = state.tasks[0].id;
  assert.equal(state.priorityId, second);
  state = await run('priority.set', { id: first });
  assert.equal(state.priorityId, first);
  state = await run('task.check', { id: first, completed: true });
  assert.equal(state.priorityId, second);
  assert.equal(state.tasks.at(-1).id, first);
  assert.equal(state.reviews[0].rate, 0.5);
  assert.equal(state.growth.totalXp, 10);
  state = await run('task.check', { id: first, completed: true });
  assert.equal(state.growth.totalXp, 10);
  state = await run('task.edit', { id: first, content: { name: '編輯後', importance: 'low' } });
  assert.equal(state.tasks.at(-1).name, '編輯後');
  assert.equal(state.growth.totalXp, 10);
  await assert.rejects(run('task.delete', { id: first, confirmCompleted: false }), { status: 409 });
  state = await run('task.check', { id: first, completed: false });
  assert.equal(state.growth.totalXp, 0);
  state = await run('task.check', { id: first, completed: true });
  assert.equal(state.growth.totalXp, 5);
  state = await run('task.delete', { id: first, confirmCompleted: true });
  assert.equal(state.growth.totalXp, 0);
  assert.equal(state.tasks.length, 1);
});

test('數量型達標、回退與累積等級', async t => {
  const { run } = await fixture(t);
  let state;
  let id;
  for (let index = 0; index < 5; index++) {
    state = await run('task.create', { content: { name: '閱讀 ' + index, importance: 'high', type: 'quantity', target: 10, unit: '頁' } });
    id = state.tasks[0].id;
    state = await run('task.progress', { id, current: 12 });
  }
  assert.deepEqual(state.growth, { totalXp: 100, level: 2, levelXp: 0, levelGoal: 100 });
  state = await run('task.progress', { id, current: 8 });
  assert.equal(state.tasks[0].completed, false);
  assert.equal(state.growth.totalXp, 80);
  assert.equal(state.growth.level, 1);
  await assert.rejects(run('task.progress', { id, current: -1 }));
});

test('固定任務延後生成、刪除不重建、編輯不覆寫、停用與跳日', async t => {
  const { run, set, app, open } = await fixture(t);
  let state = await run('recurring.create', { content: { name: '每日閱讀' }, includeToday: false });
  const id = state.recurringTasks[0].id;
  assert.equal(state.tasks.length, 0);
  assert.equal((await open().today()).tasks.length, 0);
  set(2026, 10, 30, 0, 1);
  state = await app.today();
  assert.equal(state.tasks.length, 1);
  assert.equal((await app.today()).tasks.length, 1);
  await run('recurring.edit', { id, content: { name: '調整後' } });
  assert.equal((await app.today()).tasks[0].name, '每日閱讀');
  await run('task.delete', { id: state.tasks[0].id, confirmCompleted: false });
  assert.equal((await open().today()).tasks.length, 0);
  set(2026, 11, 3, 9);
  state = await app.today();
  assert.equal(state.tasks[0].name, '調整後');
  assert.equal((await app.history('2026-12-01')).tasks.length, 0);
  await run('recurring.disable', { id });
  set(2026, 11, 4, 9);
  assert.equal((await app.today()).tasks.length, 0);
  assert.equal((await app.history('2026-12-03')).tasks.length, 1);
});

test('跨午夜拒絕舊畫面，延續重設數量並防止同來源重複', async t => {
  const { run, set, app, clock } = await fixture(t);
  let state = await run('task.create', { content: { name: '練習', type: 'quantity', target: 8, unit: '題' } });
  const source = state.tasks[0].id;
  await run('task.progress', { id: source, current: 4 });
  await run('recurring.create', { content: { name: '每日任務' }, includeToday: true });
  const oldDate = localDate(clock());
  set(2026, 10, 30, 0, 0);
  await assert.rejects(app.change({ action: 'task.progress', date: oldDate, id: source, current: 10 }), { status: 409 });
  await assert.rejects(run('task.progress', { id: source, current: 10 }), { status: 404 });
  state = await app.today();
  assert.deepEqual(state.carryable.map(task => task.id), [source]);
  state = await run('task.continue', { id: source });
  const copied = state.tasks.find(task => task.continuedFrom === source);
  const fixed = state.tasks.find(task => task.recurringId);
  assert.equal(copied.current, 0);
  assert.equal(copied.target, 8);
  assert.equal((await app.history(oldDate)).tasks.find(task => task.id === source).current, 4);
  await run('task.delete', { id: copied.id, confirmCompleted: false });
  await assert.rejects(run('task.continue', { id: source }), { status: 409 });
  state = await run('task.delete', { id: fixed.id, confirmCompleted: false });
  assert.deepEqual(state.carryable, []);
});

test('每日回顧以有效的最早完成時間為準，評分可選填及清除', async t => {
  const { run, set, clock } = await fixture(t);
  let state = await run('task.create', { content: { name: '甲' } });
  const first = state.tasks[0].id;
  state = await run('task.create', { content: { name: '乙' } });
  const second = state.tasks[1].id;
  await run('task.check', { id: first, completed: true });
  set(2026, 10, 29, 10);
  state = await run('task.check', { id: second, completed: true });
  assert.notEqual(state.reviews[0].firstCompletion, clock().toISOString());
  state = await run('task.check', { id: first, completed: false });
  assert.equal(state.reviews[0].firstCompletion, clock().toISOString());
  state = await run('review.save', { ratings: { effort: 4 } });
  assert.deepEqual(state.reviews[0].ratings, { effort: 4 });
  assert.equal(state.reviews[1].rate, null);
  assert.deepEqual(state.reviews[1].ratings, {});
  await assert.rejects(run('review.save', { ratings: { effort: 6 } }));
  state = await run('review.save', { ratings: {} });
  assert.deepEqual(state.reviews[0].ratings, {});
});
