import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readdir, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createAdkTaskService } from '../src/adk-task-service.js';
import { forgePrototypeVersion, runForgePrototype } from '../src/forge-prototype.js';
import { dashboardServer, listen } from '../src/server.js';

test('取消隔離原型會清除暫存並停止測試流程', async () => {
  const before = (await readdir(tmpdir())).filter(name => name.startsWith('guild-forge-'));
  const controller = new AbortController();
  const events = [];
  await assert.rejects(runForgePrototype(text => {
    events.push(text);
    controller.abort();
  }, controller.signal), { name: 'AbortError' });
  assert.equal(events.length, 1);
  assert.deepEqual((await readdir(tmpdir())).filter(name => name.startsWith('guild-forge-')), before);
});

test('已審查的礦山交接經鐵匠修補及實測後可保留，正式備份不受影響', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'dashboard-forge-e2e-'));
  const clock = () => new Date('2026-12-12T01:00:00Z');
  const profiles = { mine: { title: '合成研究' }, forge: { title: '合成鐵匠草稿' } };
  const proto = { version: forgePrototypeVersion, run: runForgePrototype };
  let tasks;
  let server;

  async function startServer() {
    tasks = createAdkTaskService(dataDir, async (_emit, _signal, mode, input) => {
      assert.equal(mode, 'offline');
      return input.roleId === 'mine' ? '合成提案：驗證耐力閃避邊界。' : '合成草稿：正好 3 點時可閃避。';
    }, clock, undefined, { profiles, prototype: proto });
    server = await listen(dashboardServer({ dataDir, clock, geminiKey: '', getAdkTasks: () => tasks }), 0);
  }

  const closeServer = async () => {
    tasks?.close();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  };
  t.after(async () => {
    await closeServer();
    await rm(join(dataDir, 'reception-adk.sqlite'), { force: true });
    assert.deepEqual(await readdir(dataDir), []);
    await rmdir(dataDir);
  });

  await startServer();
  async function request(path, input, status = 200) {
    const origin = 'http://127.0.0.1:' + server.address().port;
    const response = await fetch(origin + path, input ? {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(input)
    } : undefined);
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    return body;
  }
  const role = (id, input, status) => request('/api/guild/reception-adk?role=' + id, input, status);
  async function waitForResult(roleId, id) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const { runs } = await role(roleId);
      const job = runs.find(run => run.id === id);
      if (job && !['ready', 'queued', 'running'].includes(job.status)) return job;
      await delay(50);
    }
    assert.fail('未收到任務結果');
  }
  const backup = await request('/api/backup');
  const { runs: [mine] } = await role('mine', { action: 'schedule', dueAt: null });
  await role('mine', { action: 'start', id: mine.id });
  const mineResult = await waitForResult('mine', mine.id);
  await role('mine', { action: 'review', id: mine.id, expectedDigest: mineResult.reviewDigest });
  await role('mine', { action: 'handoff', id: mine.id });
  const { runs: [forge] } = await role('forge');
  await role('forge', { action: 'start', id: forge.id });
  const forgeDraft = await waitForResult('forge', forge.id);
  const prepare = { action: 'prototype.prepare', id: forge.id, expectedDigest: 'unconfirmed' };
  await role('forge', prepare, 409);
  const approved = await role('forge', { action: 'review', id: forge.id, expectedDigest: forgeDraft.reviewDigest });
  prepare.expectedDigest = approved.runs[0].prototypeDigest;
  await role('mine', prepare, 400);
  await role('forge', { ...prepare, command: 'node', path: 'stamina.mjs' }, 400);
  const { runs: [prototype] } = await role('forge', prepare);
  assert.equal(prototype.status, 'ready');
  assert.equal(prototype.prototypeId, forge.id);
  await role('forge', prepare, 409);
  await role('forge', { action: 'start', id: prototype.id });
  const result = await waitForResult('forge', prototype.id);
  assert.equal(result.status, 'done', result.result);
  assert.match(result.result, /修改前：3 通過、1 失敗/);
  assert.match(result.result, /修改後：4 通過、0 失敗/);
  assert.match(result.result, /\+ return stamina >= 3/);
  assert.equal(result.model, null);
  await role('forge', { action: 'review', id: prototype.id, expectedDigest: result.reviewDigest });
  assert.deepEqual(await request('/api/backup'), backup);
  await closeServer();
  await startServer();
  const retained = (await role('forge')).runs.find(job => job.id === prototype.id);
  assert.equal(retained.reviewedAt, clock().toISOString());
  assert.equal(retained.result, result.result);
  assert.equal(retained.prototypeId, forge.id);
  assert.equal((await role('mine')).runs[0].id, mine.id);
});
