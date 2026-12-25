import assert from 'node:assert/strict';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createAdkTaskService } from '../src/adk-task-service.js';
import { dashboardServer, listen } from '../src/server.js';

test('離線排程到期執行、保存安全失敗原因、重啟查回並只重試一次', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'agent-schedule-test-'));
  let now = Date.parse('2026-12-12T00:00:00Z');
  const clock = () => new Date(now);
  const launches = [];
  const cloud = { model: 'test', document: '合成', digest: 'test' };
  let tasks;
  let server;
  async function open() {
    tasks = createAdkTaskService(dataDir, async (_emit, _signal, mode, input) => {
      launches.push({ mode, roleId: input.roleId ?? 'reception' });
      if (launches.length === 2) throw Object.assign(new Error('private failure diagnostic'), { code: 'format' });
      return '合成完成';
    }, clock, cloud, { profiles: { forge: { title: '合成原型規格' } } });
    server = await listen(dashboardServer({ dataDir, clock, getAdkTasks: () => tasks, geminiKey: '' }), 0);
  }
  async function close() {
    tasks?.close();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  }
  t.after(async () => {
    await close();
    await rm(join(dataDir, 'reception-adk.sqlite'), { force: true });
    await rmdir(dataDir);
  });
  await open();

  const path = '/api/schedules/agent';
  async function request(input, status = 200, endpoint = path) {
    const base = 'http://127.0.0.1:' + server.address().port;
    const response = await fetch(base + endpoint, input ? {
      method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(input)
    } : undefined);
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }
  async function until(id, status) {
    for (let attempt = 0; attempt < 50; attempt++) {
      const job = (await request()).runs.find(entry => entry.id === id);
      if (job?.status === status) return job;
      await delay(40);
    }
    assert.fail('未觀察到排程狀態 ' + status);
  }
  const create = (time, roleId = 'reception') => ({ action: 'create', roleId, date: '2026-12-12', time });
  await request(create('08:00'), 400);
  await request({ ...create('08:01'), mode: 'gemini' }, 400);
  const { runs: [good] } = await request(create('08:01'));
  const { runs: [bad] } = await request(create('08:02', 'forge'));
  const { runs: [missed] } = await request(create('08:03'));
  assert.equal(good.dueAt, '2026-12-12T00:01:00.000Z');
  assert.equal(good.status, 'scheduled');
  assert.deepEqual(launches, []);
  const legacyPath = '/api/guild/reception-adk';
  const cloudTask = (await request({ action: 'schedule', mode: 'gemini', confirmGemini: true,
    expectedDigest: cloud.digest, dueAt: '2026-12-12T00:04:00.000Z' }, 200, legacyPath)).runs[0];
  await request({ action: 'cancel', id: cloudTask.id }, 404);
  await request({ action: 'cancel', id: cloudTask.id }, 200, legacyPath);
  now += 60_000;
  const succeeded = await until(good.id, 'done');
  assert.equal(succeeded.scheduleTrigger, 'due');
  assert.equal(succeeded.startedAt, good.dueAt);
  assert.equal(succeeded.finishedAt, good.dueAt);
  now += 60_000;
  const failed = await until(bad.id, 'failed');
  assert.equal(failed.failureCode, 'format');
  assert.equal(failed.reason, '回覆格式不符，未保存成果。');
  assert.ok(failed.canRetry);
  assert.equal(JSON.stringify(failed).includes('private failure diagnostic'), false);
  await close();
  now += 60_000;
  await open();
  assert.deepEqual(await until(bad.id, 'failed'), failed);
  assert.deepEqual(await until(good.id, 'done'), succeeded);
  assert.ok((await until(missed.id, 'held')).canResume);
  assert.equal(launches.length, 2);
  const { runs: [retry] } = await request({ action: 'retry', id: bad.id });
  await request({ action: 'retry', id: bad.id }, 409);
  const retried = await until(retry.id, 'done');
  assert.equal(retried.scheduleTrigger, 'retry');
  assert.equal(retried.retryOf, bad.id);
  assert.equal(retried.dueAt, bad.dueAt);
  assert.equal((await until(bad.id, 'failed')).reason, failed.reason);
  await request({ action: 'resume', id: missed.id });
  assert.equal((await until(missed.id, 'done')).scheduleTrigger, 'manual');
  assert.deepEqual(launches, [
    { mode: 'offline', roleId: 'reception' }, { mode: 'offline', roleId: 'forge' },
    { mode: 'offline', roleId: 'forge' }, { mode: 'offline', roleId: 'reception' }
  ]);
});
