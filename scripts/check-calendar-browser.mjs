// Isolated browser acceptance. No real dashboard data or external endpoints.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { dashboardServer, listen } from '../src/server.js';

const temp = await realpath(tmpdir());
const root = await mkdtemp(join(temp, 'calendar-browser-'));
const profile = join(root, 'edge');
const date = '2026-12-23';
const server = await listen(dashboardServer({
  dataDir: join(root, 'fixture'), clock: () => new Date(2026, 11, 23, 12), geminiKey: '',
  codexConnect() { throw Error('offline'); }
}), 0);
const origin = 'http://127.0.0.1:' + server.address().port;
let browser, ws;
try {
  const post = async (action, fields) => {
    const result = await fetch(origin + '/api/actions', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, date, ...fields }) });
    assert.equal(result.status, 200, await result.text());
  };
  for (const [name, start, end] of [
    ['較晚活動', '15:00', '16:00'], ['超長中文活動名稱用來驗證月曆格字體不會裁切或重疊', '09:00', '10:30']
  ]) await post('event.create', { content: { date, name, start, end, category: '合成', notes: '' } });
  await post('task.plan.create', { taskDate: date, content: { name: '全天合成任務' } });
  browser = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
    '--headless', '--no-first-run', '--disable-gpu', '--disable-background-networking',
    '--disable-component-update', '--disable-extensions', '--disable-sync',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--user-data-dir=' + profile, '--remote-debugging-port=0', 'about:blank'
  ], { windowsHide: true, stdio: 'ignore' });
  let port;
  for (let i = 0; i < 120; i++) {
    try { port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0]); } catch {}
    if (port) break;
    if (browser.exitCode !== null) throw Error('Edge failed to start.');
    await delay(100);
  }
  assert.ok(port, 'Edge debug port');
  const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  ws = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
  await once(ws, 'open');
  let sequence = 0;
  const pending = new Map();
  ws.addEventListener('message', event => {
    const result = JSON.parse(event.data);
    if (!pending.has(result.id)) return;
    const { resolve, reject } = pending.get(result.id);
    pending.delete(result.id);
    if (result.error) reject(Error(result.error.message));
    else resolve(result.result);
  });
  function call(method, params = {}) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }
  async function waitFor(expression) {
    for (let i = 0; i < 100; i++) {
      if (await evaluate('Boolean(' + expression + ')')) return;
      await delay(100);
    }
    throw Error('Timed out: ' + expression);
  }
  const size = (width, height) => call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await size(1440, 1000);
  await call('Page.navigate', { url: origin + '/?view=calendar' });
  await waitFor('document.querySelector("#day-entries")?.textContent.includes("全天合成任務")');
  const layouts = await (async () => {
    const results = [];
    for (const width of [1440, 1024, 390, 320]) {
      await size(width, width > 1000 ? 900 : 844);
      await delay(150);
      const layout = await evaluate(`(() => {
        const cells = [...document.querySelectorAll('#calendar-days > *')];
        const cell = document.querySelector('#day-2026-12-23');
        const visible = selector => [...cell.querySelectorAll(selector)].filter(e => getComputedStyle(e).display !== 'none');
        const bounds = cell.getBoundingClientRect();
        const preview = visible('.calendar-preview');
        const more = visible('.calendar-more');
        const panel = document.querySelector('#calendar .planner-panel').getBoundingClientRect();
        const agenda = document.querySelector('#calendar .planner-day').getBoundingClientRect();
        return { count: cells.length, gap: !!document.querySelector('.calendar-gap .calendar-number')?.textContent,
          selected: cell.getAttribute('aria-pressed'), today: cell.getAttribute('aria-current'),
          preview: preview.length, more: more.map(e => e.textContent),
          geometry: [...preview, ...more, cell.querySelector('.calendar-number')].map(e => {
            const r = e.getBoundingClientRect(), s = getComputedStyle(e);
            return { kind: e.className, height: r.height, width: r.width, lineHeight: s.lineHeight, fontSize: s.fontSize,
              fits: r.top >= bounds.top && r.bottom <= bounds.bottom + 1 && r.left >= bounds.left - 1 &&
              r.right <= bounds.right + 1 && parseFloat(s.lineHeight) >= parseFloat(s.fontSize) * 1.29 };
          }),
          ratio: panel.width / (panel.width + agenda.width), stacked: agenda.top >= panel.bottom - 1,
          panelWidth: panel.width, cellWidth: bounds.width, dialogWidth: document.querySelector('#guild-work').getBoundingClientRect().width,
          overflow: document.querySelector('#calendar').scrollWidth > document.querySelector('#calendar').clientWidth + 1 };
      })()`);
      assert.equal(layout.count, 42);
      assert.equal(layout.gap, true);
      assert.equal(layout.selected, 'true');
      assert.equal(layout.today, 'date');
      assert.ok([1, 2].includes(layout.preview), JSON.stringify(layout));
      assert.deepEqual(layout.more, ['+' + (3 - layout.preview) + ' 項']);
      assert.ok(layout.geometry.every(item => item.fits) && !layout.overflow, JSON.stringify({ width, ...layout }));
      if (width === 1440) assert.ok(!layout.stacked && layout.ratio > .61 && layout.ratio < .67);
      if (width <= 390) assert.ok(layout.stacked);
      results.push({ width, ...layout });
    }
    return results;
  })();
  await size(1440, 1000);
  assert.ok(await evaluate('document.querySelector(".agenda-list").textContent.includes("全天合成任務")'));
  assert.ok(await evaluate('[...document.querySelectorAll(".agenda-row.event .agenda-time")][0].textContent === "09:00 - 10:30"'));
  await evaluate('document.querySelector("#day-2026-12-22").click()');
  await waitFor('!document.querySelector("#day-empty").hidden');
  await evaluate('document.querySelector("#calendar .agenda-heading [data-event-add]").click()');
  await waitFor('document.querySelector("#event-editor").open');
  assert.equal(await evaluate('document.querySelector("#event-date").value'), '2026-12-22');
  await evaluate('document.querySelector("#event-name").value="新活動"; document.querySelector("#event-form").requestSubmit()');
  await waitFor('document.querySelector("#day-entries").textContent.includes("新活動")');
  await evaluate('document.querySelector("#day-entries .agenda-entry").click()');
  await waitFor('document.querySelector("#event-editor").open');
  await evaluate('document.querySelector("#event-name").value="已編輯活動";document.querySelector("#event-form").requestSubmit()');
  await waitFor('document.querySelector("#day-2026-12-22").textContent.includes("已編輯活動")');
  await evaluate('document.querySelector("#calendar [data-planned-task-add]").click()');
  await waitFor('document.querySelector("#editor").open');
  assert.equal(await evaluate('document.querySelector("#task-date").value'), '2026-12-22');
  await evaluate('document.querySelector("#name").value="跨日新任務";document.querySelector("#editor-form").requestSubmit()');
  await waitFor('document.querySelector("#day-entries").textContent.includes("跨日新任務")');
  await evaluate('document.querySelector("#day-entries .agenda-row.task .agenda-entry").click()');
  await waitFor('document.querySelector("#editor").open');
  await evaluate('document.querySelector("#name").value="已編輯跨日任務";document.querySelector("#editor-form").requestSubmit()');
  await waitFor('document.querySelector("#day-2026-12-22").textContent.includes("已編輯跨日任務")');
  await evaluate('document.querySelector("#day-entries [type=checkbox]").click()');
  await waitFor('document.querySelector("#day-entries .agenda-completed") && document.querySelector("#day-2026-12-22 .calendar-preview-completed")');
  await evaluate('window.confirm=()=>false;document.querySelector("#day-entries .agenda-row.task .planner-delete").click()');
  await delay(100);
  assert.ok(await evaluate('document.querySelector("#day-entries").textContent.includes("已編輯跨日任務")'));
  await evaluate('window.confirm=()=>true;document.querySelector("#day-entries .agenda-row.task .planner-delete").click()');
  await waitFor('!document.querySelector("#day-entries").textContent.includes("已編輯跨日任務")');
  await evaluate('document.querySelector("#day-entries .agenda-row.event .planner-delete").click()');
  await waitFor('!document.querySelector("#day-empty").hidden && !document.querySelector("#day-2026-12-22 .calendar-preview")');
  await post('task.plan.create', { taskDate: '2026-12-22', content: { name: '歷史維護驗收' } });
  await post('task.plan.create', { taskDate: '2026-12-24', content: { name: '待處理移日驗收' } });
  await post('recurring.create', { content: { name: '固定範本驗收' }, includeToday: true, schedule: { frequency: 'weekly', days: [3] } });
  await call('Page.navigate', { url: origin + '/?view=memo' });
  await waitFor('document.querySelector("#memo-entries")?.textContent.includes("歷史維護驗收")');
  assert.ok(await evaluate('document.querySelectorAll(".memo-date-group").length >= 3'));
  await evaluate('document.querySelector("#memo-filter").value="task";document.querySelector("#memo-filter").dispatchEvent(new Event("change"))');
  assert.equal(await evaluate('document.querySelectorAll(".memo-row.event").length'), 0);
  await evaluate('[...document.querySelectorAll(".memo-row")].find(r=>r.textContent.includes("歷史維護驗收")).querySelector(".memo-entry").click()');
  await waitFor('document.querySelector("#planner-detail").open');
  await evaluate('[...document.querySelectorAll("#planner-detail-actions a")].find(a=>a.textContent==="歷史紀錄").click()');
  await waitFor('document.querySelector("#history-list")?.textContent.includes("歷史維護驗收")');
  await evaluate('[...document.querySelectorAll("#history-list button")].find(b=>b.textContent==="編輯").click()');
  await waitFor('document.querySelector("#editor").open');
  await evaluate('document.querySelector("#name").value="歷史編輯已保存";document.querySelector("#editor-form").requestSubmit()');
  await waitFor('document.querySelector("#history-list").textContent.includes("歷史編輯已保存")');
  await call('Page.reload');
  await waitFor('document.querySelector("#history-list")?.textContent.includes("歷史編輯已保存")');
  await evaluate('window.confirm=()=>true;document.querySelector("#history-list [id^=history-delete-]").click()');
  await waitFor('!document.querySelector("#history-list").textContent.includes("歷史編輯已保存")');
  await call('Page.reload');
  await waitFor('document.querySelector("#history-date").value==="2026-12-22"');
  assert.ok(await evaluate('!document.querySelector("#history-list").textContent.includes("歷史編輯已保存")'));
  await call('Page.navigate', { url: origin + '/?view=pending' });
  await waitFor('document.querySelector("#pending-tasks-list")?.textContent.includes("待處理移日驗收")');
  await evaluate('[...document.querySelectorAll("#pending-tasks-list li")].find(r=>r.textContent.includes("待處理移日驗收")).querySelector("button").click()');
  await waitFor('[...document.querySelectorAll("#pending-tasks-list li")].some(r=>r.textContent.includes("待處理移日驗收") && r.textContent.includes("2026-12-23"))');
  await evaluate('[...document.querySelectorAll("#pending-tasks-list li")].find(r=>r.textContent.includes("固定範本驗收")).querySelector("a.button").click()');
  await waitFor('document.querySelector("#editor").open && document.querySelector("#name").value==="固定範本驗收"');
  assert.equal(await evaluate('document.querySelector("#recurring-frequency").value'), 'weekly');
  await call('Page.navigate', { url: origin + '/?view=today' });
  await waitFor('document.querySelector("#task-list")?.textContent.includes("待處理移日驗收")');
  assert.equal(await evaluate('document.querySelector("#today-settlement").open'), false);
  console.log(JSON.stringify({ layouts, interactions: 'PASS', historyMemoPendingTemplates: 'PASS' }));
} finally {
  ws?.close();
  if (browser && browser.exitCode === null) {
    const exited = once(browser, 'exit');
    browser.kill();
    await exited.catch(() => {});
  }
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  assert.ok((await realpath(root)).startsWith(temp + sep + 'calendar-browser-'));
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
