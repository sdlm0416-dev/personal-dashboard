import { createAdkTaskService } from '../src/adk-task-service.js';
import { chatModels } from '../src/reception-chat.js';
import { scenes } from '../public/guild-scenes.js';
import { chatAgents } from '../public/chat-agents.js';
import { geminiMeeting } from '../adk/reception-runner.mjs';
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
const root = await mkdtemp(join(temp, 'agent-browser-'));
const profile = join(root, 'edge');
let calls = 0;
const mock = createAdkTaskService(join(root, 'fixture'), async (emit, signal, provider, { desk }) => {
  calls++;
  if (calls === 8) assert.ok(desk.excerpt?.includes('隔離驗收'));
  const reply = '隔離驗收 · ' + chatAgents[desk.agentId ?? 'reception'].title;
  emit(reply);
  return { text: reply };
}, () => new Date(), geminiMeeting, { desk: true, chatModels: chatModels({ groq: 'fixture-only' }) });
const server = await listen(dashboardServer({
  dataDir: join(root, 'fixture'), getAdkTasks: () => mock, geminiKey: '',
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

  const failures = [];
  ws.addEventListener('message', event => {
    const data = JSON.parse(event.data);
    if (data.method === 'Runtime.exceptionThrown') failures.push(data.params.exceptionDetails.exception?.description);
  });
  await call('Runtime.enable');
  for (const [id, agent] of Object.entries(chatAgents)) {
    const room = Object.entries(scenes).find(([, scene]) => scene.entries.some(entry => entry.character === agent.character));
    assert.ok(room, id + ' character');
    const character = room[1].entries.find(entry => entry.character === agent.character);
    await call('Page.navigate', { url: origin + '/?scene=' + room[0] });
    const selector = '.scene-person[aria-label="' + character.label + '"]';
    await waitFor('document.querySelector(' + JSON.stringify(selector) + ')?.getClientRects().length');
    await evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
    await waitFor('document.querySelector("#scene-dialog-actions a")?.textContent.includes("對話")');
    const choice = await evaluate('document.querySelector("#scene-dialog-actions a").href');
    if (id !== 'reception') assert.equal(new URL(choice).searchParams.get('tab'), id);
    await evaluate('document.querySelector("#scene-dialog-actions a").click()');
    await waitFor('document.querySelector("#guild-chat")?.getAttribute("aria-label")===' + JSON.stringify(agent.title + '對話') +
      ' && !document.querySelector("#guild-chat-model").disabled && document.querySelector("#guild-chat-model").options.length > 1');
    const initial = mock.snapshot(id).desk.skillLibrary;
    assert.ok(initial.items.length > 18);
    assert.equal(await evaluate('document.querySelectorAll("#guild-chat-skills input").length'), initial.items.length);
    assert.equal(await evaluate('document.querySelector("#guild-chat-replies").textContent'), '');
    const picks = [initial.items[Object.keys(chatAgents).indexOf(id)].id, initial.items.at(-1).id];
    await evaluate('document.getElementById("guild-chat-skill-panel").open=true');
    await evaluate('for (const el of document.querySelectorAll("#guild-chat-skills input")) if (el.checked!==' +
      JSON.stringify(picks) + '.includes(el.value)) el.click()');
    await waitFor('!document.querySelector("#guild-chat-skill-save").disabled');
    await evaluate('document.querySelector("#guild-chat-skill-save").click()');
    await waitFor('document.querySelector("#guild-chat-skill-status").textContent.includes("已儲存")');
    assert.deepEqual(mock.snapshot(id).desk.skillLibrary.selected, picks);
    await evaluate('document.querySelector("#guild-chat-input").value="合成測試，請勿搜尋";document.querySelector("#guild-chat-input").dispatchEvent(new Event("input"));document.querySelector("#guild-chat-form").requestSubmit()');
    const answer = 'document.querySelector("#guild-chat-replies")?.textContent.includes(' + JSON.stringify('隔離驗收 · ' + agent.title) + ')';
    await waitFor(answer);
    await evaluate('window.__oldAgentDocument = true');
    await call('Page.reload');
    await waitFor('!window.__oldAgentDocument');
    await waitFor(answer);
    assert.deepEqual(await evaluate('[...document.querySelectorAll("#guild-chat-skills input:checked")].map(node=>node.value)'), picks);
    console.log('PASS', id, agent.title);
  }
  assert.equal(calls, 7);
  await evaluate('document.querySelector("#guild-chat-reference").click()');
  await waitFor('document.querySelector("#guild-chat-output").options.length > 1');
  await evaluate('const pick = document.querySelector("#guild-chat-output");pick.selectedIndex=1;pick.dispatchEvent(new Event("change"))');
  await waitFor('document.querySelector("#guild-chat-reference-text").textContent.includes("隔離驗收")');
  await evaluate('window.confirm=()=>false;document.querySelector("#guild-chat-input").value="整理本輪內容";document.querySelector("#guild-chat-input").dispatchEvent(new Event("input"));document.querySelector("#guild-chat-form").requestSubmit()');
  await waitFor('!document.querySelector("#guild-chat-send").disabled');
  assert.equal(calls,7);
  await evaluate('window.confirm=()=>true;document.querySelector("#guild-chat-form").requestSubmit()');
  await waitFor('document.querySelectorAll("#guild-chat-replies article").length===2 && document.querySelector("#guild-chat-artifact").hidden');
  assert.equal(calls,8);
  console.log('PASS scoped artifact preview, cancel and confirm');
  const custom = mock.changeRegistry({ action:'skill.add', name:'合成指引', description:'先列出三項重點。', source:'本機來源' },'reception').skills.find(skill=>!skill.builtIn);
  mock.changeRegistry({action:'skill.review',id:custom.id,version:1,status:'approved'},'reception');
  await waitFor('document.querySelector("#guild-chat-skills input[value=' + JSON.stringify(custom.id).replaceAll('"','\\"') + ']") && !document.querySelector("#guild-chat-skills").disabled');
  await evaluate('document.querySelector("#guild-chat-skill-panel").open=true;document.querySelectorAll("#guild-chat-skills input")[document.querySelectorAll("#guild-chat-skills input").length-1].click();document.querySelector("#guild-chat-skill-save").click()');
  await waitFor('document.querySelector("#guild-chat-skill-status").textContent.includes("已儲存")');
  const send = 'document.querySelector("#guild-chat-input").value="本次測試";document.querySelector("#guild-chat-input").dispatchEvent(new Event("input"));document.querySelector("#guild-chat-form").requestSubmit()';
  await evaluate(send);
  await waitFor('!document.querySelector("#guild-chat-skill-consent").hidden');
  const preview = await evaluate('document.querySelector("#guild-chat-skill-preview").textContent');
  assert.ok(preview.includes(custom.name) && preview.includes(custom.description) && preview.includes('v1'));
  assert.ok(!preview.includes(custom.source));
  await evaluate('document.querySelector("#guild-chat-skill-deny").click()');
  await waitFor('document.querySelector("#guild-chat-skill-consent").hidden && !document.querySelector("#guild-chat-send").disabled');
  assert.equal(calls, 8);
  await evaluate(send);
  await waitFor('!document.querySelector("#guild-chat-skill-consent").hidden');
  await evaluate('document.querySelector("#guild-chat-skill-allow").click()');
  await waitFor('document.querySelectorAll("#guild-chat-replies article").length===3');
  assert.equal(calls,9);
  console.log('PASS custom Skill preview, cancel, new consent and send');
  assert.deepEqual(failures, []);
  assert.equal((await fetch(origin + '/chat-agents.js')).status, 200);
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
  assert.ok((await realpath(root)).startsWith(temp + sep + 'agent-browser-'));
  await rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(error => console.error('Isolated Edge profile cleanup:', error.message));
}
