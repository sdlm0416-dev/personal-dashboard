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
const root = await mkdtemp(join(temp, 'expedition-browser-'));
const profile = join(root, 'edge');
let now = Date.parse('2026-12-23T04:00:00Z');
const server = await listen(dashboardServer({
  dataDir: join(root, 'fixture'), clock: () => new Date(now), geminiKey: '',
  codexConnect() { throw Error('offline'); }
}), 0);
const origin = 'http://127.0.0.1:' + server.address().port;
let browser, ws;
try {
  browser = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
    '--headless', '--no-first-run', '--disable-gpu', '--disable-background-networking',
    '--disable-component-update', '--disable-extensions', '--disable-sync',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--user-data-dir=' + profile, '--remote-debugging-port=0', 'about:blank'
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let browserErrors = '';
  browser.stderr.on('data', chunk => { browserErrors = (browserErrors + chunk).slice(-3000); });
  let port;
  for (let i = 0; i < 120; i++) {
    try { port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0]); } catch {}
    if (port) break;
    if (browser.exitCode !== null && browser.exitCode !== 0) throw Error('Edge failed to start: ' + browser.exitCode + '\n' + browserErrors);
    await delay(100);
  }
  assert.ok(port, 'Edge debug port: ' + browserErrors);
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
  await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await call('Page.navigate', { url: origin + '/?view=expedition' });
  await waitFor('!document.querySelector("#expedition-content").hidden && document.querySelector("#expedition-goal").options.length > 0');
  await evaluate('document.querySelector("#expedition-minutes").value=1;document.querySelector("#expedition-start-form").requestSubmit()');
  await waitFor('document.querySelector("#expedition-state").textContent==="遠征中" && document.querySelector("#expedition-goals button").disabled');
  console.log('Started and target locked');
  now += 52_500;
  await call('Page.reload');
  await waitFor('document.querySelector(".expedition-map")?.dataset.stage==="boss" && !document.querySelector(".boss-hud").hidden');
  assert.equal(await evaluate('document.querySelector(".boss-hud").getAttribute("aria-valuenow")'), '50');
  console.log('Original boss HP verified');
  now += 7_500;
  await call('Page.reload');
  await waitFor('document.querySelector(".expedition-map")?.dataset.stage==="done" && document.querySelector("#expedition-reward").textContent.includes("10 XP")');
  assert.equal(await evaluate('document.querySelector("#expedition-countdown").textContent'), '00:00');
  assert.ok(await evaluate('!document.querySelector("#expedition-next").hidden && !document.querySelector("#expedition-rest").hidden'));
  assert.equal(await evaluate('document.querySelectorAll("#expedition-records li").length'), 1);
  console.log('Settlement reward verified');
  await evaluate('document.querySelector("#expedition-rest").click()');
  await waitFor('document.querySelector(".expedition-map")?.dataset.mode==="rest" && !document.querySelector("#expedition-rest-scene").hidden');
  now += 270_000;
  await call('Page.reload');
  await waitFor('document.querySelector(".expedition-map")?.dataset.mode==="rest" && !document.querySelector("#expedition-rest-scene").hidden');
  assert.ok(await evaluate('document.querySelector(".boss-hud").hidden && document.querySelector("#expedition-rest-background").hidden'));
  console.log('Rest mode verified');
  now += 30_000;
  await call('Page.reload');
  await waitFor('document.querySelector("#expedition-reward")?.textContent.includes("0 XP")');
  assert.ok(await evaluate('document.querySelector("#expedition-rest").hidden && !document.querySelector("#expedition-next").hidden'));
  await evaluate('window.confirm=()=>true;document.querySelectorAll("#expedition-records li button")[1].click()');
  await waitFor('document.querySelectorAll("#expedition-records li").length===1');
  await call('Page.reload');
  await waitFor('document.querySelectorAll("#expedition-records li").length===1');
  assert.equal((await (await fetch(origin + '/api/today')).json()).growth.totalXp, 0);
  console.log('PASS: boss half HP, completion, reward, reload, rest isolation, deletion and XP rollback');
} catch (error) {
  console.error(error);
  throw error;
} finally {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id: 999999, method: 'Browser.close' }));
  ws?.close();
  if (browser && browser.exitCode === null) {
    const exited = once(browser, 'exit');
    browser.kill();
    await exited.catch(() => {});
  }
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  assert.ok((await realpath(root)).startsWith(temp + sep + 'expedition-browser-'));
  await rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(error => console.error('Isolated Edge profile cleanup:', error.message));
}
