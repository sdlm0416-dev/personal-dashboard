import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { dashboardServer, listen } from '../src/server.js';
import { localDate, MAX_DATA_BYTES } from '../src/config.js';

const guildPath = '/api/guild';
const aiPath = '/api/ai-dashboard';
const result = { kind: 'candidate', text: '模擬候選機制' };

async function fixture(t, simulateCommission, receptionTimeoutMs, { geminiKey = '', geminiRequest } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'guild-test-'));
  const clock = () => new Date(2026, 11, 2, 12);
  let server;
  let origin;
  let syncCalls = 0;
  async function open() {
    server = await listen(dashboardServer({ dataDir: directory, clock, simulateCommission, receptionTimeoutMs,
      geminiKey, geminiRequest,
      codexConnect() { syncCalls++; throw new Error('測試不應連線'); }
    }), 0);
    origin = 'http://127.0.0.1:' + server.address().port;
  }
  async function close() {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  }
  await open();
  t.after(async () => {
    await close();
    await rm(directory, { recursive: true, force: true });
  });
  async function json(response) {
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    return body;
  }
  const get = path => fetch(origin + path).then(json);
  const post = (path, body, headers = {}) => fetch(origin + path, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body)
  });
  const restore = data => post('/api/restore', data, { 'X-Dashboard-Date': localDate(clock()) });
  const backup = () => get('/api/backup');
  const create = (objective, fields = {}) => post(guildPath, {
    action: 'commission.create', roleId: 'mine', objective, projectId: '', constraints: '',
    deliverables: '', acceptanceCriteria: '', inputRefs: [], ...fields
  });
  const previewReception = (objective, fields = {}) => create(objective,
    { action: 'commission.preview', roleId: 'reception', ...fields });
  const confirmReception = previewId => post(guildPath, { action: 'commission.confirm', previewId });
  async function submitReception(objective) {
    const preview = await previewReception(objective);
    if (!preview.ok) return preview;
    return confirmReception((await json(preview)).previewId);
  }
  async function until(predicate) {
    for (let attempt = 0; attempt < 150; attempt++) {
      const view = await get(guildPath);
      if (predicate(view)) return view;
      await delay(10);
    }
    assert.fail('模擬狀態在期限內未更新');
  }
  return {
    directory, clock, open, close, get, post, restore, backup, create, previewReception, confirmReception,
    submitReception, json, until, syncCalls: () => syncCalls
  };
}

test('失敗本機模擬委託僅可重試一次並保留原紀錄', async t => {
  let attempts = 0;
  const f = await fixture(t, () => {
    if (++attempts === 1) throw Error('合成失敗');
    return result;
  });
  const { id } = await f.json(await f.create('重試驗收'));
  await f.until(view => view.commissions.some(job => job.id === id && job.status === 'failed'));
  const retry = () => f.post(guildPath, { action: 'commission.retry', id }).then(f.json);
  const [first, second] = await Promise.all([retry(), retry()]);
  assert.equal(first.id, second.id);
  const view = await f.until(view => view.commissions.some(job => job.id === first.id && job.status === 'done'));
  assert.equal(attempts, 2);
  assert.equal(view.commissions.length, 2);
  assert.equal(view.commissions[0].status, 'failed');
  assert.equal(view.commissions[1].retryOf, id);
  assert.equal((await f.post(guildPath, { action: 'commission.retry', id: first.id })).status, 400);
  await f.close();
  await f.open();
  assert.equal((await f.get(guildPath)).commissions[1].retryOf, id);
});

test('刪除專案只解除待辦、對話及委託的歸屬，過期專案名稱不得刪除', async t => {
  const f = await fixture(t, () => result);
  const save = async body => f.json(await f.post(aiPath, body));
  const { projectId } = await save({ action: 'project.save', id: '', name: '北境' });
  await save({ action: 'task.save', name: '清點物資', id: '', project: projectId,
    tool: 'chatgpt', link: '', threadId: '', turnId: '' });
  await save({ action: 'conversation.import', project: projectId, entries: [{ title: '討論', date: null, link: '' }] });
  await f.json(await f.create('合成測試', { projectId }));
  await f.until(guild => guild.commissions[0]?.status === 'done');
  const remove = { action: 'project.delete', id: projectId, expectedName: '北境' };
  await save({ action: 'project.save', id: projectId, name: '北境巡查' });
  assert.equal((await f.post(aiPath, remove)).status, 409);
  const { dashboard } = await save({ ...remove, expectedName: '北境巡查' });
  assert.deepEqual(dashboard.projects, []);
  assert.equal(dashboard.tasks[0].project, '');
  assert.equal(dashboard.conversations[0].project, '');
  assert.equal((await f.backup()).guild.commissions[0].projectId, '');
});

test('網頁櫃檯僅在確認後送合成文書，並沿用離線佇列及人工審查', async t => {
  const requests = [];
  const summary = { kind: 'summary', text: '合成摘要' };
  const f = await fixture(t, () => summary, undefined, {
    geminiKey: 'synthetic-key',
    geminiRequest(url, options) {
      assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent');
      assert.equal(options.headers['x-goog-api-key'], 'synthetic-key');
      requests.push(options.body);
      return Response.json({ modelVersion: 'gemini-3.1-flash-lite', candidates: [{
        finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({
          sourceId: 'S01', summary: '展板核對', category: '會議', actionRefs: [1]
        }) }] }
      }] });
    }
  });
  await f.post(guildPath, { action: 'role.save', roleId: 'reception',
    settings: { guidance: '不得傳送的本機資料', skillIds: [] } }).then(f.json);
  const before = await f.backup();
  const preview = input => f.post(guildPath, { action: 'commission.previewGemini', ...input });
  assert.equal((await preview({ sourceId: '任意文書' })).status, 400);
  assert.equal((await preview({ sourceId: 'S01', objective: '任意內容' })).status, 400);
  assert.equal((await f.create('直接排隊', { roleId: 'reception', geminiSource: 'S01' })).status, 400);
  const draft = await preview({ sourceId: 'S01' }).then(f.json);
  assert.match(draft.gemini.document, /核對展板/);
  assert.equal(Object.hasOwn(draft, 'roleSettings'), false);
  assert.deepEqual(requests, []);
  assert.deepEqual(await f.backup(), before);
  await Promise.all([f.confirmReception(draft.previewId).then(f.json), f.confirmReception(draft.previewId).then(f.json)]);
  const { commissions: [job] } = await f.until(view => view.commissions[0]?.status === 'done');
  assert.equal(requests.length, 1);
  assert.match(requests[0], /核對展板/);
  assert.doesNotMatch(requests[0], /synthetic-key|不得傳送的本機資料/);
  assert.equal(job.geminiModel, 'gemini-3.1-flash-lite');
  assert.deepEqual(job.geminiResult.actions, ['12 月 12 日核對展板']);
  assert.equal(Object.hasOwn(job, 'reviewedAt'), false);
  const review = { action: 'commission.review', id: job.id, expectedText: job.result.text };
  assert.equal((await f.post(guildPath, review)).status, 409);
  await f.post(guildPath, { ...review, expectedDetails: JSON.stringify(job.geminiResult) }).then(f.json);
  await f.submitReception('離線委託').then(f.json);
  const { commissions } = await f.until(view => view.commissions[1]?.status === 'done');
  assert.ok(commissions[0].reviewedAt);
  assert.deepEqual(commissions[1].result, summary);
  assert.equal(requests.length, 1);
  const after = await f.backup();
  assert.deepEqual({ ...after, guild: before.guild, meta: before.meta }, before);

  const queued = after.guild.commissions.pop();
  Object.assign(queued, { id: randomUUID(), status: 'queued', result: null,
    geminiSource: 'S01', geminiModel: job.geminiModel, geminiDigest: '0'.repeat(64), log: [queued.log[0]] });
  after.guild.commissions.push(queued);
  await f.restore(after).then(f.json);
  const restored = await f.get(guildPath);
  assert.equal(restored.commissions[1].log.at(-1).event, 'restore-cancelled');
  await f.post(guildPath, { action: 'resume' }).then(f.json);
  assert.equal(requests.length, 1);

  // Reopen a queued record as if the built-in cloud request changed between versions.
  await f.close();
  after.guild.commissions[0].geminiSource = 'S99';
  await writeFile(join(f.directory, 'dashboard.json'), JSON.stringify(after));
  await f.open();
  assert.equal((await f.post(guildPath, { action: 'resume', localOnly: true })).status, 409);
  assert.equal((await f.get(guildPath)).commissions[1].status, 'queued');
  assert.equal(requests.length, 1);
  await f.post(guildPath, { action: 'resume' }).then(f.json);
  const stale = await f.until(view => view.commissions[1].status === 'failed');
  assert.match(stale.commissions[1].error, /請重新預覽並確認/);
  assert.deepEqual(stale.commissions[0].geminiResult, job.geminiResult);
  assert.equal(requests.length, 1);
});

test('櫃檯委託可在排隊或執行中取消，遲到成果不會寫入或啟動已取消的工作', async t => {
  const held = Promise.withResolvers();
  const started = [];
  let runningSignal;
  const summary = { kind: 'summary', text: '合成摘要' };
  const f = await fixture(t, (job, signal) => {
    started.push(job.objective);
    if (job.objective === '執行中取消') {
      runningSignal = signal;
      return held.promise;
    }
    return job.roleId === 'mine' ? result : summary;
  });
  const cancel = (id, headers) => f.post(guildPath, { action: 'commission.cancel', id }, headers);
  const original = await f.backup();
  const first = await f.submitReception('執行中取消').then(f.json);
  await f.until(() => Boolean(runningSignal));
  const second = await f.submitReception('排隊時取消').then(f.json);
  const next = await f.submitReception('下一筆').then(f.json);
  const mine = await f.create('礦山保留').then(f.json);
  assert.equal((await cancel(mine.id)).status, 404);
  assert.equal((await cancel(first.id, { Origin: 'http://example.test' })).status, 403);
  assert.deepEqual(await cancel(second.id).then(f.json), second);
  assert.equal(runningSignal.aborted, false);
  assert.deepEqual(await cancel(first.id).then(f.json), first);
  assert.equal(runningSignal.aborted, true);
  assert.deepEqual(await cancel(first.id).then(f.json), first);
  const pending = await f.get(guildPath);
  assert.deepEqual(pending.commissions.map(job => job.status), ['cancelled', 'cancelled', 'queued', 'queued']);
  assert.deepEqual(pending.commissions[0].log.map(entry => entry.event), ['queued', 'running', 'cancelled']);
  assert.deepEqual(pending.commissions[1].log.map(entry => entry.event), ['queued', 'cancelled']);
  assert.deepEqual(started, ['執行中取消']);
  held.resolve({ ...summary, text: '遲到的合成摘要' });
  const completed = await f.until(view => view.commissions.at(-1)?.status === 'done');
  assert.deepEqual(completed.commissions.slice(0, 2), pending.commissions.slice(0, 2));
  assert.deepEqual(completed.commissions.slice(0, 2).map(job => job.result), [null, null]);
  assert.deepEqual(started, ['執行中取消', '下一筆', '礦山保留']);
  assert.equal((await cancel(next.id)).status, 409);
  const saved = await f.backup();
  assert.deepEqual(saved.tasks, original.tasks);
  assert.deepEqual(saved.aiDashboard, original.aiDashboard);
  assert.equal((await f.restore(saved)).status, 200);
  assert.deepEqual(await f.backup(), saved);
  assert.equal(f.syncCalls(), 0);
});

test('櫃檯委託逾時即留下獨立紀錄，等待替身停止後繼續佇列', async t => {
  const held = Promise.withResolvers();
  const started = [];
  let runningSignal;
  const summary = { kind: 'summary', text: '合成摘要' };
  const f = await fixture(t, (job, signal) => {
    started.push(job.objective);
    if (job.objective === '逾時替身') {
      runningSignal = signal;
      return held.promise;
    }
    return summary;
  }, 100);
  await f.submitReception('逾時替身').then(f.json);
  const timedOut = await f.until(view => view.commissions[0]?.status === 'timed-out');
  assert.equal(runningSignal.aborted, true);
  assert.equal(timedOut.commissions[0].result, null);
  assert.deepEqual(timedOut.commissions[0].log.map(entry => entry.event), ['queued', 'running', 'timed-out']);
  await f.submitReception('逾時後下一筆').then(f.json);
  assert.deepEqual((await f.get(guildPath)).commissions.map(job => job.status), ['timed-out', 'queued']);
  assert.deepEqual(started, ['逾時替身']);
  held.resolve(summary);
  const completed = await f.until(view => view.commissions[1]?.status === 'done');
  assert.deepEqual(completed.commissions[0], timedOut.commissions[0]);
  assert.deepEqual(completed.commissions[1].result, summary);
  const saved = await f.backup();
  await f.close();
  await f.open();
  assert.equal((await f.restore(saved)).status, 200);
  assert.deepEqual(await f.backup(), saved);
  assert.equal(f.syncCalls(), 0);
});

test('櫃檯成果等待人工確認，重送只記錄一次且不改動正式資料', async t => {
  const summary = { kind: 'summary', text: '合成文書：摘要結果' };
  const f = await fixture(t, job => {
    if (job.objective === '格式錯誤') return { ...summary, text: '' };
    if (job.objective === '替身故障') throw new Error('不可寫入歷史的測試例外內容');
    return job.roleId === 'reception' ? summary : result;
  });
  const review = (id, expectedText, headers) =>
    f.post(guildPath, { action: 'commission.review', id, expectedText }, headers);
  const before = await f.backup();
  const { id } = await f.submitReception('人工審查').then(f.json);
  const invalid = await f.submitReception('格式錯誤').then(f.json);
  await f.submitReception('替身故障').then(f.json);
  const mine = await f.create('礦工候選').then(f.json);
  const view = await f.until(state => state.commissions.at(-1)?.status === 'done');
  const [completed, malformed, failed] = view.commissions;
  assert.deepEqual(completed.result, summary);
  assert.equal(Object.hasOwn(completed, 'reviewedAt'), false);
  assert.deepEqual(completed.log.map(entry => entry.event), ['queued', 'running', 'done']);
  assert.ok(completed.log.every(entry => entry.at === f.clock().toISOString()));
  assert.equal(malformed.error, '本機模擬未產生符合格式的摘要。');
  assert.equal(failed.error, '本機模擬執行失敗。');
  assert.ok([malformed, failed].every(job => job.log.at(-1).event === 'failed' && job.result === null));

  const main = join(f.directory, 'dashboard.json');
  const beforePreview = await readFile(main);
  await f.get(guildPath);
  assert.equal((await review(id, '過期的預覽')).status, 409);
  assert.equal((await review(invalid.id, summary.text)).status, 409);
  assert.equal((await review(mine.id, result.text)).status, 404);
  assert.equal((await review(id, summary.text, { Origin: 'http://example.test' })).status, 403);
  assert.deepEqual(await readFile(main), beforePreview);
  const responses = await Promise.all([review(id, summary.text).then(f.json), review(id, summary.text).then(f.json)]);
  assert.deepEqual(responses, Array(2).fill({ id, reviewedAt: f.clock().toISOString() }));
  const saved = await f.backup();
  assert.deepEqual(saved.guild.commissions[0], { ...completed, reviewedAt: responses[0].reviewedAt });
  const { guild, meta, ...businessData } = saved;
  const { meta: previousMeta, ...previousBusinessData } = before;
  assert.deepEqual(businessData, previousBusinessData);
  const tampered = structuredClone(saved);
  tampered.guild.commissions[1].reviewedAt = responses[0].reviewedAt;
  assert.equal((await f.restore(tampered)).status, 400);
  assert.equal((await f.restore(saved)).status, 200);
  await f.close();
  await f.open();
  assert.deepEqual(await f.backup(), saved);
  assert.equal(f.syncCalls(), 0);
});

test('舊資料、公會角色設定、礦山參照、專案 UUID 與 AI 同步隔離', async t => {
  const f = await fixture(t, job => job.roleId === 'mine' ? result : { kind: 'specification', text: '模擬設計規格' });
  const old = await f.backup();
  assert.equal(Object.hasOwn(old, 'guild'), false);
  assert.equal((await f.restore(old)).status, 200);
  assert.deepEqual(await f.get(guildPath), { roles: {}, commissions: [], paused: false });
  assert.equal(Object.hasOwn(await f.backup(), 'guild'), false);
  const aiChange = (data, path = aiPath) => f.post(path, data).then(f.json);
  const { projectId } = await aiChange({ action: 'project.save', id: '', name: '候選專案' });
  const { dashboard } = await aiChange({
    action: 'task.save', id: '', name: 'AI 待辦', project: projectId, tool: 'codex', link: '', threadId: '', turnId: ''
  });
  await aiChange({ action: 'task.status', id: dashboard.tasks[0].id, status: 'done' });
  await aiChange({ action: 'conversation.import', project: projectId, entries: [
    { title: '測試索引', date: null, link: '' }
  ] }, aiPath + '/conversations/import');
  await aiChange({ action: 'sync.enable', enabled: true });
  await aiChange({ action: 'project.save', id: projectId, name: '改名的候選專案' });
  await f.json(await f.post('/api/actions', {
    action: 'task.create', date: localDate(f.clock()), content: { name: '每日測試任務' }
  }));
  const existing = await f.backup();
  const settings = { guidance: '依規格挑出優先機制', skillIds: ['research', 'summary'] };
  await f.json(await f.post(guildPath, { action: 'role.save', roleId: 'mine', settings }));
  assert.deepEqual((await f.get(guildPath)).roles.mine, settings);
  const { id } = await f.json(await f.create('探索候選', { projectId }));
  await f.until(view => view.commissions[0]?.status === 'done');
  assert.equal((await f.create('不正確的參照', { roleId: 'forge', inputRefs: [randomUUID()] })).status, 400);
  await f.json(await f.create('擬定規格', { roleId: 'forge', projectId, inputRefs: [id] }));
  await f.until(view => view.commissions[1]?.status === 'done');
  const saved = await f.backup();
  assert.deepEqual(saved.tasks, existing.tasks);
  assert.deepEqual(saved.aiDashboard, existing.aiDashboard);
  assert.equal(saved.aiDashboard.tasks[0].project, projectId);
  assert.equal(saved.aiDashboard.conversations[0].project, projectId);
  assert.deepEqual(saved.guild.commissions[1].inputRefs, [id]);
  await f.close();
  await f.open();
  assert.deepEqual((await f.get(guildPath)).roles.mine, settings);
  assert.equal((await f.restore(old)).status, 200);
  assert.equal((await f.restore(saved)).status, 200);
  assert.deepEqual(await f.backup(), saved);
  assert.equal(f.syncCalls(), 0);
});

test('櫃檯接收設定與委託快照隨備份往返，停用只影響新委託', async t => {
  const { promise, resolve } = Promise.withResolvers();
  const f = await fixture(t, job => job.roleId === 'reception' ? promise : result);
  const reception = { roleId: 'reception' };
  const firstSettings = { guidance: '合成指引：保留期限原文', skillIds: ['documents', 'summary'] };
  const editedSettings = { guidance: '合成指引：另列待確認事項', skillIds: ['summary', 'classification'] };
  const save = (settings, extra) => f.post(guildPath, { action: 'role.save', ...reception, settings, ...extra });
  try {
    await f.json(await save(firstSettings));
    const legacy = await f.backup();
    assert.deepEqual(legacy.guild.roles.reception, firstSettings);
    const { id } = await f.json(await f.submitReception('合成櫃檯文書'));
    await f.until(guild => guild.commissions[0]?.status === 'running');
    const queued = await f.json(await f.submitReception('第二筆合成櫃檯文書'));
    await f.json(await save(editedSettings, { acceptingCommissions: false }));
    await f.json(await save(editedSettings));

    assert.equal((await f.submitReception('停用後的新委託')).status, 409);
    const disabled = await f.get(guildPath);
    assert.equal(disabled.roles.reception.acceptingCommissions, false);
    assert.deepEqual(disabled.commissions.map(job => job.status), ['running', 'queued']);
    assert.deepEqual(disabled.commissions.map(job => job.roleSettings), [firstSettings, firstSettings]);
    assert.equal((await save(editedSettings, { acceptingCommissions: 'false' })).status, 400);
    assert.equal((await f.post(guildPath, {
      action: 'role.save', roleId: 'mine', settings: editedSettings, acceptingCommissions: false
    })).status, 400);
    await f.json(await f.create('礦山維持可送出'));

    resolve({ kind: 'summary', text: '合成摘要範例' });
    await f.until(guild => guild.commissions.length === 3 && guild.commissions.every(job => job.status === 'done'));
    const backup = await f.backup();
    await f.close();
    await f.open();
    assert.equal((await f.get(guildPath)).roles.reception.acceptingCommissions, false);
    await f.json(await f.restore(legacy));
    const reopened = await f.json(await f.submitReception('舊備份可預覽並送出'));
    await f.until(guild => guild.commissions.find(job => job.id === reopened.id)?.status === 'done');
    await f.json(await f.restore(backup));
    const restored = await f.get(guildPath);
    assert.equal(restored.roles.reception.acceptingCommissions, false);
    assert.deepEqual(restored.commissions.find(job => job.id === id).roleSettings, firstSettings);
    assert.deepEqual(restored.commissions.find(job => job.id === queued.id).roleSettings, firstSettings);

    await f.json(await save(editedSettings, { acceptingCommissions: true }));
    const resumed = await f.json(await f.submitReception('重新開啟後的委託'));
    await f.until(guild => guild.commissions.find(job => job.id === resumed.id)?.status === 'done');
    const current = await f.get(guildPath);
    assert.deepEqual(current.roles.reception, editedSettings);
    assert.deepEqual(current.commissions.find(job => job.id === resumed.id).roleSettings, editedSettings);
    assert.equal(f.syncCalls(), 0);
  } finally {
    resolve({ kind: 'summary', text: '合成摘要範例' });
  }
});

test('櫃檯在確認前不排隊，過時預覽遭拒，重送已確認預覽只保留一筆', async t => {
  let executions = 0;
  const f = await fixture(t, () => {
    executions++;
    return { kind: 'summary', text: '合成摘要' };
  });
  const preview = async (objective, fields) => f.json(await f.previewReception(objective, fields));
  const saveSettings = (guidance, acceptingCommissions = true) => f.post(guildPath, {
    action: 'role.save', roleId: 'reception', settings: { guidance, skillIds: ['summary'] }, acceptingCommissions
  }).then(f.json);
  await saveSettings('合成指引一');
  const before = await readFile(join(f.directory, 'dashboard.json'));
  const discarded = await preview('尚未確認的合成委託');
  assert.equal(discarded.form.objective, '尚未確認的合成委託');
  assert.deepEqual(discarded.roleSettings, { guidance: '合成指引一', skillIds: ['summary'] });
  assert.equal((await f.create('直接提交', { roleId: 'reception' })).status, 409);
  assert.equal((await f.previewReception('錯誤角色', { roleId: 'mine' })).status, 400);
  assert.equal((await f.confirmReception(randomUUID())).status, 409);
  assert.deepEqual(await readFile(join(f.directory, 'dashboard.json')), before);
  assert.equal(executions, 0);

  await saveSettings('合成指引二');
  assert.equal((await f.confirmReception(discarded.previewId)).status, 409);
  const project = (id, name) => f.post(aiPath, { action: 'project.save', id, name }).then(f.json);
  const { projectId } = await project('', '合成專案');
  const changedProject = await preview('核對專案名稱', { projectId });
  await project(projectId, '合成專案改名');
  assert.equal((await f.confirmReception(changedProject.previewId)).status, 409);
  const paused = await preview('核對停收');
  await saveSettings('合成指引二', false);
  assert.equal((await f.confirmReception(paused.previewId)).status, 409);
  await saveSettings('合成指引二');

  const old = await preview('還原前的預覽');
  assert.equal((await f.restore(await f.backup())).status, 200);
  assert.equal((await f.confirmReception(old.previewId)).status, 409);
  const draft = await preview('確認排隊的合成委託', { projectId });
  assert.equal(draft.projectName, '合成專案改名');
  const responses = await Promise.all([f.confirmReception(draft.previewId), f.confirmReception(draft.previewId)]);
  assert.deepEqual(await Promise.all(responses.map(f.json)), [{ id: draft.previewId }, { id: draft.previewId }]);
  await f.until(guild => guild.commissions[0]?.status === 'done');
  await f.close();
  await f.open();
  assert.deepEqual(await f.json(await f.confirmReception(draft.previewId)), { id: draft.previewId });
  assert.equal((await f.get(guildPath)).commissions.length, 1);
  assert.equal(executions, 1);
  assert.equal(f.syncCalls(), 0);
});

test('製作項目委託預覽只送出一次，保存輸入並沿用模擬中斷與備份', async t => {
  const starts = [];
  const f = await fixture(t, (job, signal) => {
    const pending = Promise.withResolvers();
    starts.push({ job, resolve: pending.resolve });
    signal.addEventListener('abort', () => pending.reject(signal.reason), { once: true });
    return pending.promise;
  });
  const production = '/api/forge/production';
  const commissions = production + '/commissions';
  const mine = '/api/mine/research';
  const post = (path, body) => f.post(path, body).then(f.json);
  async function research(name, category = '') {
    const draft = { name, summary: '合成研究成果', category };
    const entry = await post(mine, { ...draft, action: 'create' });
    return post(mine, { ...draft, action: 'update', status: 'organized', id: entry.id, expectedRevision: entry.revision });
  }
  const source = await research('合成研究');
  const reference = await research('合成 Game DNA', 'Game DNA');
  await post('/api/forge/research-handoffs', { researchId: source.id, expectedRevision: source.revision });
  const create = { action: 'create', researchId: source.id, name: '合成作品', description: '製作說明\n下一行' };
  const item = await post(production, create);
  const edit = { ...create, action: 'update', status: 'in-progress', gameDnaResearchId: reference.id };
  const linked = await post(production, { ...edit, expectedRevision: item.revision });
  const spec = { name: '正式規格', rules: '現有規則\n第二行', goal: '', verification: '驗證項目' };
  const ready = await post(production + '/specification', { ...spec, researchId: source.id, expectedRevision: linked.revision });
  const url = commissions + '?researchId=' + source.id;
  const itemUrl = production + '?researchId=' + source.id;
  assert.deepEqual(await f.get(url), { commissions: [], paused: false });
  assert.equal(Object.hasOwn(await f.backup(), 'guild'), false);
  const preview = { researchId: source.id, expectedRevision: ready.revision, previewId: randomUUID() };
  assert.equal((await f.post(commissions, { ...preview, expectedRevision: linked.revision })).status, 409);
  assert.equal((await f.post(commissions, { ...preview, name: '不得覆寫輸入' })).status, 400);
  assert.deepEqual(await f.get(url), { commissions: [], paused: false });

  const ids = await Promise.all([preview, preview, preview].map(input => post(commissions, input)));
  assert.deepEqual(ids, Array.from({ length: 3 }, () => ({ id: preview.previewId })));
  await f.until(view => view.commissions[0]?.status === 'running');
  const snapshot = starts[0].job.productionInput;
  assert.deepEqual(snapshot, {
    researchId: source.id, revision: ready.revision, name: ready.name, description: ready.description,
    specification: spec, gameDnaName: reference.name
  });
  assert.deepEqual(await f.get(itemUrl), ready);

  const changed = await post(production, { ...edit, expectedRevision: ready.revision, name: '改名後的作品' });
  assert.deepEqual(await post(commissions, preview), { id: preview.previewId });
  assert.equal((await f.post(commissions, { ...preview, expectedRevision: changed.revision })).status, 409);
  starts[0].resolve({ kind: 'specification', text: '模擬規格草案\n合成範本' });
  await f.until(view => view.commissions[0]?.status === 'done');
  assert.deepEqual((await f.get(url)).commissions[0].productionInput, snapshot);
  assert.deepEqual(await f.get(itemUrl), changed);

  const fresh = { ...preview, previewId: randomUUID(), expectedRevision: changed.revision };
  await post(commissions, fresh);
  await f.until(view => view.commissions[1]?.status === 'running');
  await f.close();
  await f.open();
  await f.until(view => view.commissions[1]?.status === 'failed');
  const after = await f.get(url);
  assert.equal(after.commissions[1].productionInput.researchId, source.id);
  assert.equal(after.commissions[1].log.at(-1).event, 'interrupted');
  assert.equal(after.commissions[0].result.text, '模擬規格草案\n合成範本');
  const backup = await f.backup();
  const corrupt = structuredClone(backup);
  corrupt.guild.commissions[0].productionInput.specification.rules = '';
  assert.equal((await f.restore(corrupt)).status, 400);
  assert.equal((await f.restore(backup)).status, 200);
  assert.deepEqual(await f.backup(), backup);
  assert.deepEqual(await f.get(itemUrl), changed);
  assert.equal(f.syncCalls(), 0);
});

test('並行送出逐筆執行，模擬失敗與啟動中斷保留歷史，排隊可繼續', async t => {
  const starts = [];
  let settle;
  const f = await fixture(t, job => {
    starts.push(job.id);
    settle = Promise.withResolvers();
    return settle.promise;
  });
  await Promise.all(['甲', '乙', '丙', '丁'].map(objective => f.create(objective).then(f.json)));
  const sent = await f.until(view => view.commissions.some(job => job.status === 'running'));
  const ids = sent.commissions.map(job => job.id);
  assert.deepEqual(sent.commissions.map(job => job.status), ['running', 'queued', 'queued', 'queued']);
  assert.deepEqual(starts, ids.slice(0, 1));
  settle.resolve(result);
  await f.until(view => view.commissions[1].status === 'running');
  assert.deepEqual(starts, ids.slice(0, 2));
  settle.reject(new Error('模擬故障'));
  await f.until(view => view.commissions[2].status === 'running');
  assert.deepEqual(starts, ids.slice(0, 3));
  const stopped = await f.backup();
  await f.close();
  settle.resolve(result);
  await f.open();
  const recovered = await f.get(guildPath);
  assert.deepEqual(recovered.commissions.map(job => job.status), ['done', 'failed', 'failed', 'queued']);
  assert.equal(recovered.paused, true);
  assert.deepEqual(recovered.commissions[1].log.map(entry => entry.event), ['queued', 'running', 'failed']);
  assert.equal(recovered.commissions[2].log.at(-1).event, 'interrupted');
  assert.equal(recovered.commissions[2].id, stopped.guild.commissions[2].id);
  assert.equal(recovered.commissions[2].result, null);
  await f.json(await f.post(guildPath, { action: 'resume' }));
  await f.until(view => view.commissions[3].status === 'running');
  assert.deepEqual(starts, ids);
  settle.resolve(result);
  await f.until(view => view.commissions[3].status === 'done');
});

test('櫃檯重啟保留排隊與歷史，只有手動繼續會依序執行尚未開始的委託', async t => {
  const held = Promise.withResolvers();
  const started = [];
  const summary = { kind: 'summary', text: '合成摘要' };
  const f = await fixture(t, job => {
    started.push(job.id);
    return job.objective === '合成文書：服務中斷' ? held.promise : summary;
  });
  const { id: interruptedId } = await f.submitReception('合成文書：服務中斷').then(f.json);
  const { id: queuedId } = await f.submitReception('合成文書：原先排隊').then(f.json);
  const before = await f.until(() => started.length === 1);
  assert.deepEqual(before.commissions.map(job => job.status), ['running', 'queued']);
  await f.close();
  held.resolve({ ...summary, text: '中斷後的遲到結果' });
  await f.open();
  const recovered = await f.get(guildPath);
  const [interrupted, queued] = recovered.commissions;
  assert.equal(recovered.paused, true);
  assert.equal(interrupted.id, interruptedId);
  assert.equal(interrupted.result, null);
  assert.deepEqual(interrupted.log.map(entry => entry.event), ['queued', 'running', 'interrupted']);
  assert.deepEqual(queued, before.commissions[1]);

  const { id: addedId } = await f.submitReception('合成文書：重啟後新收件').then(f.json);
  const resume = () => f.post(guildPath, { action: 'resume' }).then(f.json);
  const pending = await f.get(guildPath);
  assert.equal(pending.paused, true);
  assert.deepEqual(pending.commissions.map(job => job.status), ['failed', 'queued', 'queued']);
  assert.deepEqual(started, [interruptedId]);
  await f.close();
  await f.open();
  assert.deepEqual(await f.get(guildPath), pending);
  assert.deepEqual(started, [interruptedId]);

  await Promise.all([resume(), resume()]);
  const done = await f.until(view => view.commissions.at(-1).status === 'done');
  assert.equal(done.paused, false);
  assert.deepEqual(done.commissions[0], interrupted);
  assert.deepEqual(done.commissions.slice(1).map(job => job.result), [summary, summary]);
  assert.deepEqual(started, [interruptedId, queuedId, addedId]);
  assert.equal(f.syncCalls(), 0);
});

test('執行中還原先逐位元備份，舊執行結果無法寫入同 ID 的還原佇列', async t => {
  const started = [];
  const f = await fixture(t, job => {
    const pending = Promise.withResolvers();
    started.push({ id: job.id, ...pending });
    return pending.promise;
  });
  const { id } = await f.json(await f.create('原執行'));
  await f.json(await f.create('等待中'));
  await f.until(view => view.commissions[0].status === 'running');
  const runningBackup = await f.backup();
  const main = join(f.directory, 'dashboard.json');
  const beforeRestore = await readFile(main);
  const { backup } = await f.json(await f.restore(runningBackup));
  assert.deepEqual(await readFile(join(f.directory, 'backups', backup)), beforeRestore);
  const paused = await f.get(guildPath);
  assert.equal(paused.paused, true);
  assert.deepEqual(paused.commissions.map(job => job.status), ['failed', 'queued']);
  assert.equal(paused.commissions[0].log.at(-1).event, 'interrupted');

  const queuedBackup = structuredClone(runningBackup);
  queuedBackup.guild.commissions[0].status = 'queued';
  queuedBackup.guild.commissions[0].log.pop();
  await f.json(await f.restore(queuedBackup));
  await f.json(await f.post(guildPath, { action: 'resume' }));
  assert.equal(started.length, 1);
  started[0].resolve({ ...result, text: '舊執行結果' });
  await f.until(() => started.length === 2);
  assert.equal(started[1].id, id);
  const restarted = await f.get(guildPath);
  assert.equal(restarted.commissions[0].status, 'running');
  assert.equal(restarted.commissions[0].result, null);
  started[1].resolve(result);
  await f.until(() => started.length === 3);
  started[2].resolve(result);
  const done = await f.until(view => view.commissions.every(job => job.status === 'done'));
  assert.deepEqual(done.commissions.map(job => job.result.text), [result.text, result.text]);
});

test('備份近 5 MiB 時保留執行空間，拒絕無效或超限資料並保留原檔', async t => {
  const pending = Promise.withResolvers();
  const escapedResult = { ...result, text: 'a' + '\x00'.repeat(159) };
  const f = await fixture(t, () => pending.promise);
  await f.json(await f.create('容量測試'));
  await f.until(view => view.commissions[0].status === 'running');
  const data = await f.backup();
  const [job] = data.guild.commissions;
  job.status = 'queued';
  job.log.pop();
  const instant = f.clock().toISOString();
  const date = localDate(f.clock());
  data.tasks = Array.from({ length: 2500 }, () => ({
    id: randomUUID(), date, name: '測試', notes: '', importance: 'normal', type: 'check', completed: false,
    createdAt: instant, completedAt: null, earnedXp: 0, recurringId: null, continuedFrom: null
  }));
  const available = MAX_DATA_BYTES - Buffer.byteLength(JSON.stringify(data)) - 1280;
  const each = Math.floor(available / data.tasks.length);
  const remainder = available % data.tasks.length;
  data.tasks.forEach((task, i) => { task.notes = 'x'.repeat(each + Number(i < remainder)); });
  await f.json(await f.restore(data));
  const main = join(f.directory, 'dashboard.json');
  const exact = await readFile(main);
  const backupsPath = join(f.directory, 'backups');
  const backups = await readdir(backupsPath);
  assert.equal(exact.length, MAX_DATA_BYTES - 1280);
  assert.equal((await f.create('新增時應保留執行空間')).status, 413);
  assert.equal((await f.create('x'.repeat(501))).status, 400);
  assert.equal((await f.create(' ', { roleId: 'unknown' })).status, 400);
  assert.equal((await f.post(guildPath, {
    action: 'role.save', roleId: 'mine', settings: { guidance: '', skillIds: ['research', 'research'] }
  })).status, 400);
  data.guild.commissions.push({ ...job });
  assert.equal((await f.restore(data)).status, 400);
  data.guild.commissions.pop();
  data.tasks[0].notes += 'x';
  assert.equal((await f.restore(data)).status, 413);
  assert.deepEqual(await readFile(main), exact);
  assert.deepEqual(await readdir(backupsPath), backups);
  pending.resolve(escapedResult);
  await f.json(await f.post(guildPath, { action: 'resume' }));
  const completed = await f.until(view => view.commissions[0].status === 'done');
  assert.equal(completed.commissions[0].result.text, escapedResult.text);
  assert.ok((await readFile(main)).length <= MAX_DATA_BYTES);
});
