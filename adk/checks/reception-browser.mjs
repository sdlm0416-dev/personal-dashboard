// Windows-only browser regression. Bundle only the composer in a temporary local test page.
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const read = name => readFile(new URL('../../public/' + name, import.meta.url), 'utf8');
const composer = (await read('index.html')).match(/<section id="guild-chat"[\s\S]*?id="guild-chat-more"[^>]*>[^<]*<\/button>\s*<\/section>/)[0];
const run = async () => {
  const setupDesk = window.setupDesk;
  const get = id => document.getElementById('guild-' + id);
  const check = (condition, message) => { if (!condition) throw Error(message); };
  get('chat').hidden = false;
  const input = get('chat-input'), send = get('chat-send'), picker = get('chat-model');
  const calls = [];
  const state = { controls: { accepting: true }, runs: [], desk: { models: [{ id: 'fixture', label: '假模型', provider: 'gemini' }] } };
  sessionStorage.setItem('guild.reception.thread', crypto.randomUUID());
  const desk = setupDesk(get, async (_, body) => {
    calls.push(body);
    if (body.attachmentIds && !body.consentId) return { needsFileConsent: true, label: '假模型', range: '前 2 字', excerpt: '合成', consentId: crypto.randomUUID() };
    return { id: 'run-1' };
  });
  const thread = sessionStorage.getItem('guild.reception.thread');
  desk.update({ ...state, desk: { models: [] } });
  check(picker.value === 'local-only', 'no keys');
  desk.update(state);
  const key = options => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true, ...options }));
  input.value = '合成測試';
  input.dispatchEvent(new Event('input'));
  check(key({ isComposing: true }) && key({ shiftKey: true }) && !calls.length, 'IME');
  key({});
  key({});
  await Promise.resolve();
  check(calls.length === 1 && picker.disabled && send.textContent === '停止', 'single task');
  const job = { id: 'run-1', source: { ...calls[0], thread, label: '假模型' }, status: 'running', result: '處理中' };
  desk.update({ ...state, runs: [job] });
  desk.update({ disconnected: true });
  desk.update({ ...state, runs: [job] });
  check(calls.length === 1 && get('chat-replies').children.length === 1, 'reconnect');
  desk.update({ ...state, runs: [{ ...job, status: 'failed', result: '429' }] });
  check(input.value === '合成測試' && !send.disabled && !picker.disabled, 'recovery');
  desk.update({ ...state, runs: [job] });
  check(!picker.disabled && get('chat-replies').textContent.includes('429'), 'late event');
  const transfer = new DataTransfer();
  transfer.items.add(new File(['合成'], '測試.txt', { type: 'text/plain' }));
  input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer }));
  check(get('chat-name').textContent.includes('測試.txt'), 'paste');
  get('chat-remove').click();
  get('chat-form').dispatchEvent(new DragEvent('drop', { dataTransfer: transfer }));
  check(get('chat-name').textContent.includes('測試.txt'), 'drop');
  globalThis.fetch = async () => Response.json({ id: crypto.randomUUID() });
  input.value = '摘要';
  key({});
  await new Promise(resolve => setTimeout(resolve, 50));
  check(!get('chat-consent').hidden && get('chat-excerpt').textContent === '合成', 'consent');
  get('chat-deny').click();
  await new Promise(resolve => setTimeout(resolve, 50));
  check(calls.length === 2 && input.value === '摘要' && !picker.disabled, 'deny');
  desk.update({ ...state, runs: [{ ...job, id: 'run-2', status: 'done', result: '## 文字\\n**測試** <img src=x>' }] });
  check(get('chat-replies').querySelector('strong') && !get('chat-replies').querySelector('img'), 'safe markdown');
  check(get('chat-form').scrollWidth <= get('chat-form').clientWidth + 1, 'overflow');
  input.value = '';
  get('chat-remove').click();
  localStorage.removeItem('guild.reception.current');
  const nextThread = crypto.randomUUID();
  const olderJob = { ...job, id: 'older', createdAt: '2026-01-01T00:00:00.000Z', status: 'done', result: '原有紀錄' };
  let threads = [];
  globalThis.fetch = async (path, options) => {
    if (path.includes('/history?')) return Response.json({ runs: path.includes(thread) ? [olderJob] : [], older: null });
    if (options.body) {
      const request = JSON.parse(options.body);
      if (request.action === 'adopt') threads.push({ id: thread, title: '原對話', archived: 0 });
      if (request.action === 'create') threads.unshift({ id: nextThread, title: '新對話', archived: 0 });
      if (request.action === 'archive') threads.find(t => t.id === request.id).archived = Number(request.archived);
      return Response.json({ id: request.id ?? nextThread, threads });
    }
    return Response.json({ threads });
  };
  desk.update({ ...state, runs: [], desk: { ...state.desk, threads: true } });
  const tick = () => new Promise(resolve => setTimeout(resolve, 75));
  await tick();
  check(!get('chat-manager').hidden && get('chat-replies').textContent.includes('原有紀錄'), 'old conversation restored');
  get('chat-new').click();
  await tick();
  check(get('chat-current').textContent === '新對話' && !get('chat-replies').children.length, 'new conversation isolated');
  get('chat-list-toggle').click();
  await tick();
  Array.from(get('chat-list').querySelectorAll('button')).find(b => b.textContent === '原對話').click();
  await tick();
  check(get('chat-replies').textContent.includes('原有紀錄'), 'switch conversation');
  get('chat-archive').click();
  await tick();
  check(input.readOnly && send.disabled && get('chat-archive').textContent.includes('解除'), 'archive readonly');
  get('chat-archive').click();
  await tick();
  check(!input.readOnly, 'restore archived conversation');
};
const roster = (await read('chat-agents.js')).replaceAll('export const ', 'const ');
const source = (await read('reception-adk.js')).split('export const skillReviewLabels')[0]
  .replace(/^import .*$/gm, '').replace(/^export \{.*$/gm, '').replace('export function setupDesk', 'function setupDesk');
const html = '<!doctype html><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src \\x27none\\x27; script-src \\x27unsafe-inline\\x27; style-src \\x27unsafe-inline\\x27">'.replaceAll('\\x27', "'") +
  '<style>*{box-sizing:border-box}' + await read('guild.css') + '</style><main id="guild-work">' + composer + '</main><script>' +
  roster + '\n' + source + '\n;(' + run.toString() + ')().then(()=>document.body.textContent="QA-PASS").catch(e=>document.body.textContent="QA-FAIL "+e.message)</script>';
const profile = await mkdtemp(join(tmpdir(), 'desk-edge-'));
try {
  const testFile = join(profile, 'composer.html');
  await writeFile(testFile, html);
  for (const width of [375, 1280]) {
    const { stdout } = await promisify(execFile)('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      ['--headless', '--no-first-run', '--disable-gpu', '--disable-component-update', '--disable-extensions', '--disable-sync', '--disable-background-networking',
        '--user-data-dir=' + profile, '--window-size=' + width + ',800', '--virtual-time-budget=2500',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--dump-dom', pathToFileURL(testFile).href],
      { timeout: 20000, windowsHide: true, env: { SystemRoot: process.env.SystemRoot, TEMP: tmpdir(), TMP: tmpdir(), PATH: process.env.PATH } });
    assert.equal(stdout.match(/<body>(QA-[^<]+)<\/body>/)?.[1], 'QA-PASS');
    console.log(width, 'A02 PASS');
  }
} finally {
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
