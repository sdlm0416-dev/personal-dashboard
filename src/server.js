import { territoryPath, territoryFrame } from './territory-frame.js';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { APP_ID, CHURCH_PORT, HOST, localDate, MAX_DATA_BYTES, PORT } from './config.js';
import { createStorage } from './storage.js';
import { createDashboard } from './tasks.js';
import { InputError, isDate, isRecordId } from './validation.js';
import { changeAiDashboard, emptyAiDashboard, offlineHandoffView } from './ai-dashboard.js';
import { createCodexSync } from './codex-sync.js';
import { MAX_INDEX_REQUEST_BYTES } from '../public/chatgpt-export.js';
import { artFiles } from '../public/guild-art-index.js';
import { artworkRoot } from '../public/guild-art.js';
import { scenes } from '../public/guild-scenes.js';
import { createGuild, restoreGuild } from './guild.js';
import { receptionCases, runReceptionGemini } from './reception-gemini.js';
import { meetingChoices, meetingExample, meetingPreference } from './reception-meeting.js';
import { createWarehouse } from './warehouse.js';
import { createExpedition } from './expedition.js';
import { createLibrary } from './library.js';
import { createResources } from './resources.js';
import { createResearch } from './research.js';
import { createProduction } from './production.js';
import { createSchedules } from './schedules.js';
import { createService as createGoService } from '../mini-apps/katago-go/src/server.js';
import { FileStore as GoFileStore } from '../mini-apps/katago-go/src/store.js';

const root = fileURLToPath(new URL('../', import.meta.url));
export const defaultDataDirectory = resolve(root, 'data');
const goAssetRoot = resolve(root, 'mini-apps/katago-go/public');
const goAssetPrefix = '/mini-apps/katago-go/';
const tarotFile = 'tarot_free_table.html';
const tarotPath = '/mini-apps/tarot/' + tarotFile;
const goAssets = new Set([
  'app.js', 'styles.css', 'modules/core.js', 'modules/sgf.js', 'modules/board.js',
  'vendor/besogo/besogo-module.js'
]);

export function dataDirectoryId(directory) {
  return createHash('sha256').update(resolve(directory)).digest('hex');
}

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/styles.css', ['styles.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/guild-territory.js', ['guild-territory.js', 'text/javascript']],
  ['/guild-scenes.js', ['guild-scenes.js', 'text/javascript']],
  ['/guild-layout.js', ['guild-layout.js', 'text/javascript']],
  ['/guild-fonts.js', ['guild-fonts.js', 'text/javascript']],
  ['/guild-layout-images.js', ['guild-layout-images.js', 'text/javascript']],
  ['/guild-scenes.css', ['guild-scenes.css', 'text/css']],
  ['/guild-art.css', ['guild-art.css', 'text/css']],
  ['/guild-objects.css', ['guild-objects.css', 'text/css']],
  ['/guild-art.js', ['guild-art.js', 'text/javascript']],
  ['/guild-art-index.js', ['guild-art-index.js', 'text/javascript']],
  ['/guild-work.js', ['guild-work.js', 'text/javascript']],
  ['/pending.js', ['pending.js', 'text/javascript']],
  ['/schedules.js', ['schedules.js', 'text/javascript']],
  ['/global-search.js', ['global-search.js', 'text/javascript']],
  ['/planner.js', ['planner.js', 'text/javascript']],
  ['/task-actions.js', ['task-actions.js', 'text/javascript']],
  ['/ai-dashboard.js', ['ai-dashboard.js', 'text/javascript']],
  ['/offline-ai-tool', ['offline-ai-tool.html', 'text/html']],
  ['/offline-ai-tool.js', ['offline-ai-tool.js', 'text/javascript']],
  ['/ai-catalog.js', ['ai-catalog.js', 'text/javascript']],
  ['/chatgpt-export.js', ['chatgpt-export.js', 'text/javascript']],
  ['/conversation-index.js', ['conversation-index.js', 'text/javascript']],
  ['/ai-dashboard.css', ['ai-dashboard.css', 'text/css']],
  ['/guild.js', ['guild.js', 'text/javascript']],
  ['/reception-meeting.js', ['reception-meeting.js', 'text/javascript']],
  ['/reception-adk.js', ['reception-adk.js', 'text/javascript']],
  ['/agent-cockpit.js', ['agent-cockpit.js', 'text/javascript']],
  ['/agent-registry.js', ['agent-registry.js', 'text/javascript']],
  ['/chat-agents.js', ['chat-agents.js', 'text/javascript']],
  ['/guild-catalog.js', ['guild-catalog.js', 'text/javascript']],
  ['/guild.css', ['guild.css', 'text/css']],
  ['/warehouse.js', ['warehouse.js', 'text/javascript']],
  ['/resources.js', ['resources.js', 'text/javascript']],
  ['/research.js', ['research.js', 'text/javascript']],
  ['/research-fields.js', ['research-fields.js', 'text/javascript']],
  ['/research-transfer.js', ['research-transfer.js', 'text/javascript']],
  ['/research-handoffs.js', ['research-handoffs.js', 'text/javascript']],
  ['/production.js', ['production.js', 'text/javascript']],
  ['/game-dna-picker.js', ['game-dna-picker.js', 'text/javascript']],
  ['/production-record.js', ['production-record.js', 'text/javascript']],
  ['/production-verification.js', ['production-verification.js', 'text/javascript']],
  ['/production-versions.js', ['production-versions.js', 'text/javascript']],
  ['/version-transfer.js', ['version-transfer.js', 'text/javascript']],
  ['/production-commissions.js', ['production-commissions.js', 'text/javascript']],
  ['/expedition.js', ['expedition.js', 'text/javascript']],
  ['/expedition.css', ['expedition.css', 'text/css']],
  ['/expedition.html', ['expedition.html', 'text/html']],
  ['/expedition/preview.css', ['expedition/preview.css', 'text/css']],
  ['/expedition/preview.js', ['expedition/preview.js', 'text/javascript']],
  ['/expedition/battle.css', ['expedition/battle.css', 'text/css']],
  ['/expedition/battle.js', ['expedition/battle.js', 'text/javascript']],
  ['/expedition/spriteConfig.json', ['expedition/spriteConfig.json', 'application/json']],
  ['/expedition/rest-assets.json', ['expedition/rest-assets.json', 'application/json']],
  ['/expedition/rest-scene.webp', ['expedition/rest-scene.webp', 'image/webp']],
  ['/expedition/rest-character.png', ['expedition/rest-character.png', 'image/png']],
  ['/expedition/rogues.png', ['expedition/rogues.png', 'image/png']],
  ['/expedition/monsters.png', ['expedition/monsters.png', 'image/png']],
  ['/expedition/scenery.webp', ['expedition/scenery.webp', 'image/webp']],
  ['/library.js', ['library.js', 'text/javascript']],
  ['/forge-background.jpg', ['forge-background.jpg', 'image/jpeg']],
  ['/forge-parchment.png', ['forge-parchment.png', 'image/png']]
]);
for (const name of ['hall', 'office', 'mine', 'forge', 'library', 'warehouse', 'church', 'expedition', 'portraits']) {
  const file = 'scene-art/' + name + '.jpg';
  assets.set('/' + file, [file, 'image/jpeg']);
}
for (const scene of Object.keys(scenes)) {
  const file = 'scene-art/v1.2/' + scene + '.png';
  assets.set('/' + file, [file, 'image/png']);
}
for (const { file } of Object.values(artFiles)) {
  const url = artworkRoot + file;
  assets.set(url, [url.slice(1), file.endsWith('.webp') ? 'image/webp' : 'image/png']);
}
const security = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin'
};
const tarotPolicy = [
  "default-src 'none'",
  "script-src 'sha256-Rb9b0GpKolWIiAUKiia9RKhteXdZbC525p8hUPF/cJw='",
  "style-src 'unsafe-inline'",
  'img-src data:',
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
  'sandbox allow-scripts allow-same-origin'
].join('; ');

function send(response, status, body, type = 'application/json', headers = {}) {
  response.writeHead(status, { ...security, 'Content-Type': type.startsWith('image/') ? type : type + '; charset=utf-8', ...headers });
  response.end(type === 'application/json' && !Buffer.isBuffer(body) ? JSON.stringify(body) : body);
}

export async function readJson(request, limit) {
  if (!/^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/i.test(request.headers['content-type'] ?? '')) {
    throw new InputError('請使用 UTF-8 JSON。', 415);
  }
  if (Number(request.headers['content-length']) > limit) throw new InputError('請求內容過大。', 413);
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw new InputError('請求內容過大。', 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new InputError('無法讀取 JSON 格式。');
  }
}

// Check only the public login page. Never forward credentials or private responses.
export async function churchAvailable(port = CHURCH_PORT) {
  try {
    const page = await fetch(`http://127.0.0.1:${port}/`, { redirect: 'error', signal: AbortSignal.timeout(1500) });
    await page.body?.cancel();
    return page.ok && page.headers.get('x-dashboard-app') === 'personal-dashboard-church';
  } catch {
    return false;
  }
}

export function dashboardServer({
  dataDir = defaultDataDirectory, clock = () => new Date(), codexConnect, simulateCommission, receptionTimeoutMs,
  geminiKey = process.env.GEMINI_API_KEY, geminiRequest, getAdkTasks = () => undefined, configureAdkKnowledge
} = {}) {
  const instance = dataDirectoryId(dataDir);
  const storage = createStorage(dataDir, clock);
  const app = createDashboard(storage, clock);
  const codex = createCodexSync({ dataDir, clock, connect: codexConnect });
  const runGemini = geminiKey?.trim() ? (sourceId, model, signal) =>
    runReceptionGemini(sourceId, { model, key: geminiKey, request: geminiRequest, signal }) : undefined;
  const guild = createGuild(storage, simulateCommission, receptionTimeoutMs, runGemini);
  const warehouse = createWarehouse(storage);
  const resources = createResources(storage);
  const research = createResearch(storage);
  const production = createProduction(storage);
  const expedition = createExpedition(storage);
  const go = createGoService({ store: new GoFileStore(resolve(dataDir, 'katago-go/library.json')) });
  const library = createLibrary(storage);
  configureAdkKnowledge?.(library.knowledge);
  const schedules = createSchedules(storage, clock);
  const server = createServer(async (request, response) => {
    try {
      const host = HOST + ':' + server.address().port;
      const origin = 'http://' + host;
      if (request.headers.host !== host) throw new InputError('主機名稱不符。', 403);
      if (request.headers.origin !== undefined && request.headers.origin !== origin) throw new InputError('請求來源不符。', 403);
      const fetchSite = request.headers['sec-fetch-site'];
      if ((fetchSite === 'cross-site' || fetchSite === 'same-site') && request.url.startsWith('/api/')) {
        throw new InputError('請求來源不符。', 403);
      }
      const rawPath = request.url.split('?')[0];
      if (rawPath.startsWith('/api/katago-go/')) {
        if (['POST', 'PUT'].includes(request.method) && request.headers.origin !== origin) {
          throw new InputError('寫入必須來自工作台頁面。', 403);
        }
        if (await go.handler(request, response)) return;
      }
      const adkTasks = rawPath.startsWith('/api/guild/reception-adk') || rawPath === '/api/schedules/agent' ? getAdkTasks() : undefined;
      const adkParams = adkTasks ? new URL(request.url, origin).searchParams : undefined;
      const adkRole = adkParams?.get('role') ?? 'reception';
      const focusId = adkParams?.get('run');
      const deskThreads = adkTasks?.threadsFor?.(adkRole) ?? (adkRole === 'reception' ? adkTasks?.threads : undefined);
      if (request.method === 'GET') {
        if (rawPath === territoryPath) {
          const { policy, body } = await territoryFrame();
          return send(response, 200, body, 'text/html', { 'Content-Security-Policy': policy });
        }
        if (rawPath === tarotPath) {
          return send(response, 200, await readFile(resolve(root, 'mini-apps/tarot/public', tarotFile)), 'text/html',
            { 'Content-Security-Policy': tarotPolicy });
        }
        if (rawPath.startsWith(goAssetPrefix)) {
          const file = rawPath.slice(goAssetPrefix.length);
          if (goAssets.has(file)) {
            return send(response, 200, await readFile(resolve(goAssetRoot, file)),
              file.endsWith('.css') ? 'text/css' : 'text/javascript');
          }
        }
        if (assets.has(rawPath)) {
          const [file, type] = assets.get(rawPath);
          const headers = rawPath === '/' ? {
            'Content-Security-Policy': security['Content-Security-Policy'] + '; frame-src ' + origin + tarotPath + ' ' + origin + territoryPath
          } : undefined;
          return send(response, 200, await readFile(resolve(root, 'public', file)), type, headers);
        }
        if (rawPath === '/api/health') return send(response, 200, { app: APP_ID, instance }, 'application/json', { 'X-Dashboard-App': APP_ID });
        if (rawPath === '/api/day') return send(response, 200, { date: localDate(clock()) });
        if (rawPath === '/api/church/status') return send(response, 200, { available: await churchAvailable() });
        if (rawPath === '/api/today') return send(response, 200, await app.today());
        if (rawPath === '/api/pending/tasks') return send(response, 200, await app.pendingTasks());
        if (rawPath === '/api/scene-summary') return send(response, 200, await app.sceneSummary());
        if (rawPath === '/api/schedules') return send(response, 200, await schedules.view());
        if (rawPath === '/api/schedules/check') return send(response, 200, await schedules.check());
        if (rawPath === '/api/schedules/agent') {
          return send(response, 200, adkTasks ? { enabled: true, ...adkTasks.listSchedules() } : { enabled: false });
        }
        if (rawPath === '/api/ai-dashboard') return send(response, 200, (await storage.read()).aiDashboard ?? emptyAiDashboard());
        if (rawPath === '/api/ai-dashboard/handoff-demo') {
          const task = new URL(request.url, origin).searchParams.get('task');
          return send(response, 200, offlineHandoffView((await storage.read()).aiDashboard, task));
        }
        if (rawPath === '/api/guild') return send(response, 200, await guild.view());
        if (rawPath === '/api/guild/reception-cases') return send(response, 200, { cases: receptionCases });
        if (rawPath === '/api/guild/reception-adk') {
          if (adkTasks?.unsupportedRoom?.(adkRole, adkParams.get('chat') === '1')) return send(response, 200, { enabled: false });
          return send(response, 200, adkTasks ? {
            enabled: true, ...adkTasks.snapshot(adkRole, isRecordId(focusId) ? focusId : '', Number(adkParams.get('page')), true)
          } : { enabled: false });
        }
        if (deskThreads && rawPath === '/api/guild/reception-adk/threads') {
          return send(response, 200, { threads: deskThreads.list(request.headers['x-desk-browser'], adkParams.get('search') ?? '') });
        }
        if (deskThreads && rawPath === '/api/guild/reception-adk/threads/history') {
          return send(response, 200, deskThreads.history(adkParams.get('thread'), request.headers['x-desk-browser'],
            request.headers['x-desk-access'], adkParams.get('before')));
        }
        if (adkTasks?.files && deskThreads && rawPath.startsWith('/api/guild/reception-adk/artifacts/')) {
          const id = rawPath.split('/').at(-1);
          const { type, data } = adkTasks.files.download(id, adkParams.get('thread'), request.headers['x-desk-access'], adkParams.has('preview'), adkRole);
          return send(response, 200, data, type, { 'Content-Type': type, 'Content-Disposition': 'attachment' });
        }
        if (adkTasks?.files && deskThreads && rawPath === '/api/guild/reception-adk/attachments') {
          deskThreads.checkThread?.(adkParams.get('thread'));
          return send(response, 200, adkTasks.files.extract(adkParams.get('id'), adkParams.get('thread'), request.headers['x-desk-access']), 'text/plain');
        }
        if (rawPath === '/api/guild/reception-adk/image' && adkTasks && deskThreads && isRecordId(focusId)) {
          const image = adkTasks.image(focusId, adkRole, adkParams.get('thread'), request.headers['x-desk-access']);
          if (!image) throw new InputError('找不到圖片。', 404);
          return send(response, 200, image.data, image.mimeType);
        }
        if (rawPath === '/api/guild/reception-adk/events' && adkTasks) {
          return adkTasks.stream(response, adkRole, isRecordId(focusId) ? focusId : '');
        }
        if (rawPath === '/api/guild/reception-adk/cockpit') {
          return send(response, 200, adkTasks ? { enabled: true, ...adkTasks.overview(adkRole) } : { enabled: false });
        }
        if (rawPath === '/api/guild/reception-adk/knowledge' && adkTasks && adkRole === 'reception') {
          return send(response, 200, await library.knowledge(new URL(request.url, origin).searchParams.get('id')));
        }
        if (rawPath === '/api/guild/reception-meeting') {
          const id = new URL(request.url, origin).searchParams.get('id');
          const pendingLast = await guild.meetingPendingLast();
          return send(response, 200, id === null
            ? { choices: meetingChoices, pendingLast, preference: meetingPreference }
            : meetingExample(id, pendingLast));
        }
        if (rawPath === '/api/mine/research') {
          const includeSources = new URL(request.url, origin).searchParams.get('sources') === '1';
          return send(response, 200, await research.list(includeSources));
        }
        if (rawPath === '/api/mine/research/item') {
          const id = new URL(request.url, origin).searchParams.get('id');
          return send(response, 200, await research.detail(id));
        }
        if (rawPath === '/api/forge/research-handoffs') {
          const researchId = new URL(request.url, origin).searchParams.get('researchId');
          return send(response, 200, await research.handoffs(researchId));
        }
        if (rawPath === '/api/forge/production') {
          const researchId = new URL(request.url, origin).searchParams.get('researchId');
          return send(response, 200, await production.view(researchId));
        }
        if (rawPath === '/api/forge/production/game-dna') return send(response, 200, await production.candidates());
        if (rawPath === '/api/forge/production/commissions') {
          const researchId = new URL(request.url, origin).searchParams.get('researchId');
          return send(response, 200, await guild.viewProduction(researchId));
        }
        if (rawPath === '/api/warehouse') return send(response, 200, await warehouse.view());
        if (rawPath === '/api/warehouse/resources') return send(response, 200, await resources.list());
        if (rawPath === '/api/warehouse/resources/types') return send(response, 200, await resources.types());
        if (rawPath === '/api/warehouse/resources/item') {
          const id = new URL(request.url, origin).searchParams.get('id');
          return send(response, 200, await resources.detail(id));
        }
        if (rawPath === '/api/expedition') return send(response, 200, await expedition.view());
        if (rawPath === '/api/library') return send(response, 200, await library.list());
        if (rawPath === '/api/library/item') {
          const id = new URL(request.url, origin).searchParams.get('id');
          return send(response, 200, await library.detail(id));
        }
        if (rawPath === '/api/planner' || rawPath === '/api/planner/item') {
          const query = new URL(request.url, origin).searchParams;
          const result = rawPath === '/api/planner'
            ? await app.plannerMonth(query.get('month'))
            : await app.plannerItem(query.get('kind'), query.get('id'));
          return send(response, 200, result);
        }
        if (rawPath === '/api/history') {
          const date = new URLSearchParams(request.url.split('?').slice(1).join('?')).get('date');
          return send(response, 200, await app.history(date ?? undefined));
        }
        if (rawPath === '/api/backup') {
          return send(response, 200, await expedition.backup(), 'application/json',
            { 'Content-Disposition': 'attachment; filename="personal-dashboard-' + localDate(clock()) + '.json"' });
        }
      }
      if (request.method === 'POST') {
        if (request.headers.origin !== origin) throw new InputError('寫入必須來自工作台頁面。', 403);
        if (rawPath === '/api/actions') return send(response, 200, await app.change(await readJson(request, 16 * 1024)));
        if (rawPath === '/api/schedules') return send(response, 200, await schedules.change(await readJson(request, 16 * 1024)));
        if (rawPath === '/api/schedules/check') return send(response, 200, await schedules.record(await readJson(request, MAX_DATA_BYTES)));
        if (rawPath === '/api/schedules/agent') {
          if (!adkTasks) throw new InputError('本機 Agent 服務尚未啟用。', 409);
          const input = await readJson(request, 4096);
          return send(response, 200, { enabled: true, ...adkTasks.changeSchedule(input, await guild.meetingPendingLast()) });
        }
        if (rawPath === '/api/guild') return send(response, 200, await guild.change(await readJson(request, 16 * 1024)));
        if (rawPath === '/api/guild/reception-adk/threads' && deskThreads) {
          return send(response, 200, deskThreads.change(await readJson(request, 4096), request.headers['x-desk-browser']));
        }
        if (rawPath === '/api/guild/reception-adk/attachments' && adkTasks?.files && deskThreads) {
          const thread = adkParams.get('thread');
          deskThreads.checkThread?.(thread);
          if (adkParams.has('discard')) {
            adkTasks.files.extract(adkParams.get('discard'), thread, request.headers['x-desk-access'], true);
            return send(response, 200, { removed: true });
          }
          if ((await guild.view()).roles[adkRole]?.acceptingCommissions === false ||
              !adkTasks.snapshot(adkRole).controls.accepting) throw new InputError('櫃檯已停收委託。', 409);
          return send(response, 200, await adkTasks.files.upload(request, thread));
        }
        if (rawPath === '/api/guild/reception-adk' && adkTasks) {
          const input = await readJson(request, 24 * 1024);
          if (input?.action === 'desk.preview' || input?.action === 'desk.confirm' || input?.action === 'desk.chat') {
            if ((await guild.view()).roles[adkRole]?.acceptingCommissions === false) throw new InputError('此角色已停收委託。', 409);
          }
          return send(response, 200, adkTasks.change(input, await guild.meetingPendingLast(), adkRole));
        }
        if (rawPath === '/api/guild/reception-adk/cockpit') {
          if (!adkTasks) throw new InputError('本機 Agent 服務尚未啟用。', 409);
          return send(response, 200, { enabled: true, ...adkTasks.saveAgentSettings(adkRole, await readJson(request, 8192)) });
        }
        if (rawPath === '/api/guild/reception-adk/registry') {
          if (!adkTasks) throw new InputError('本機 Agent 服務尚未啟用。', 409);
          return send(response, 200, { enabled: true, ...adkTasks.changeRegistry(await readJson(request, 8192), adkRole) });
        }
        if (rawPath === '/api/guild/reception-adk/budget') {
          if (!adkTasks) throw new InputError('本機 Agent 服務尚未啟用。', 409);
          return send(response, 200, adkTasks.saveBudget(await readJson(request, 1024)));
        }
        if (rawPath === '/api/mine/research') {
          return send(response, 200, await research.change(await readJson(request, 256 * 1024)));
        }
        if (rawPath === '/api/forge/research-handoffs') {
          return send(response, 200, await research.handoff(await readJson(request, 16 * 1024)));
        }
        if (rawPath === '/api/forge/production') {
          return send(response, 200, await production.change(await readJson(request, 32 * 1024)));
        }
        if (rawPath === '/api/forge/production/specification') {
          return send(response, 200, await production.saveSpecification(await readJson(request, 96 * 1024)));
        }
        if (rawPath === '/api/forge/production/outcome') {
          return send(response, 200, await production.saveOutcome(await readJson(request, 64 * 1024)));
        }
        if (rawPath === '/api/forge/production/verification') {
          return send(response, 200, await production.appendVerification(await readJson(request, 32 * 1024)));
        }
        if (rawPath === '/api/forge/production/versions') {
          return send(response, 200, await production.appendVersion(await readJson(request, 32 * 1024)));
        }
        if (rawPath === '/api/forge/production/commissions') {
          return send(response, 200, await guild.createProductionCommission(await readJson(request, 16 * 1024)));
        }
        if (rawPath === '/api/warehouse') return send(response, 200, await warehouse.change(await readJson(request, 16 * 1024)));
        if (rawPath === '/api/warehouse/resources') {
          return send(response, 200, await resources.change(await readJson(request, 256 * 1024)));
        }
        if (rawPath === '/api/expedition') return send(response, 200, await expedition.change(await readJson(request, 16 * 1024)));
        if (rawPath === '/api/library') return send(response, 200, await library.change(await readJson(request, 256 * 1024)));
        if (rawPath === '/api/ai-dashboard/handoff-demo') {
          const input = await readJson(request, 4096);
          if (input?.action !== 'handoff.demo.run') throw new InputError('找不到此離線交接操作。');
          return send(response, 200, await changeAiDashboard(storage, input));
        }
        if (rawPath === '/api/ai-dashboard') {
          return send(response, 200, await changeAiDashboard(storage, await readJson(request, 16 * 1024)));
        }
        if (rawPath === '/api/ai-dashboard/conversations/import') {
          const input = await readJson(request, MAX_INDEX_REQUEST_BYTES);
          if (input?.action !== 'conversation.import') throw new InputError('此端點只接受對話索引匯入。');
          return send(response, 200, await changeAiDashboard(storage, input));
        }
        if (rawPath === '/api/ai-dashboard/sync') {
          const before = (await storage.read()).aiDashboard;
          await codex.poll(before);
          return send(response, 200, codex.view((await storage.read()).aiDashboard));
        }
        if (rawPath === '/api/restore') {
          const date = request.headers['x-dashboard-date'];
          if (!isDate(date)) throw new InputError('請提供畫面日期。');
          const data = await readJson(request, MAX_DATA_BYTES);
          const backup = await storage.restore(data, now => {
            if (date !== localDate(now)) throw new InputError('日期已切換，請在更新後的工作台重新操作。', 409);
          }, {
            prepare: (replacement, now) => restoreGuild(replacement.guild, now),
            onRestored: () => guild.pause(data.guild)
          });
          return send(response, 200, { backup });
        }
      }
      throw new InputError('找不到此頁面或操作。', 404);
    } catch (error) {
      if (!(error instanceof InputError)) console.error('處理請求失敗', error);
      if (!response.writableEnded && !response.destroyed) {
        const status = error instanceof InputError ? error.status : 500;
        send(response, status, { error: error instanceof InputError ? error.message : '無法處理請求，請檢查本機資料與服務。' },
          'application/json', status === 413 ? { Connection: 'close' } : {});
      }
    }
  });
  server.on('listening', () => void guild.recover().catch(error => {
    if (!(error instanceof InputError)) console.error('公會中斷復原失敗', error);
  }));
  server.on('close', guild.pause);
  server.on('close', go.close);
  server.on('close', () => getAdkTasks()?.close());
  return server;
}

export function listen(server, port = PORT) {
  return new Promise((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, () => {
      server.off('error', reject);
      resolvePromise(server);
    });
  });
}

async function startServer() {
  try {
    const { agentDashboard } = await import('./agent-dashboard.js');
    await listen(await agentDashboard({ dataDir: defaultDataDirectory }));
    console.log('Personal Dashboard  http://' + HOST + ':' + PORT);
  } catch (error) {
    console.error(error.code === 'EADDRINUSE' ? '連接埠 ' + PORT + ' 已使用。請檢查是否已啟動工作台，或由其他程式占用。' : error.message);
    process.exitCode = 1;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) void startServer();
