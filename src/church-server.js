import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, readFile, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BACKUP_LIMIT, openChurchData, PASSPHRASE_POLICY, PRIVATE_LIMIT, validPassphrase } from './church-data.js';
import { defaultDataDirectory, listen, readJson } from './server.js';
import { fields, InputError, requireValid } from './validation.js';
import { CHURCH_PORT, localDate } from './config.js';
import { createConversationActions } from './church-conversations.js';
import { respondAsZhiyuan, selectRelevantMemory } from './church-dialogue.js';

export { CHURCH_PORT };
const idleLimit = 15 * 60 * 1000;
const sessionLimit = 8 * 60 * 60 * 1000;
const planLimit = 5 * 60 * 1000;
const root = fileURLToPath(new URL('../', import.meta.url));
const assets = new Map([
  ['/', ['church.html', 'text/html']],
  ['/church-private.js', ['church-private.js', 'text/javascript']],
  ['/church-chat.js', ['church-chat.js', 'text/javascript']],
  ['/church-private.css', ['church-private.css', 'text/css']]
]);
const limits = new Map([
  ['login', 2048], ['logout', 256], ['records', 256], ['retrieve', 256], ['review', 2048],
  ['preview', PRIVATE_LIMIT], ['import', PRIVATE_LIMIT + 1024], ['backup', 2048], ['restore', BACKUP_LIMIT],
  ['chat', 32 * 1024], ['memory', 64 * 1024], ['memory-backup', 2048]
]);
const token = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
class SessionError extends InputError {
  constructor() {
    super('私密工作階段已結束，請重新登入。', 401);
  }
}

function send(response, status, body, type = 'application/json') {
  response.writeHead(status, {
    'Cache-Control': 'no-store', 'Content-Type': `${type}; charset=utf-8`,
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    'Cross-Origin-Resource-Policy': 'same-origin', 'Cross-Origin-Opener-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer'
  });
  response.end(type === 'application/json' ? JSON.stringify(body) : body);
}

export async function startChurch({ directory, passphrase, port = CHURCH_PORT, clock = Date.now, write,
  respond = respondAsZhiyuan, selectMemory = selectRelevantMemory } = {}) {
  const sessions = new Map();
  let attempts = [];
  let checking = false;
  let data;
  let chat;

  async function prove(passphrase) {
    if (checking) throw new InputError('登入驗證進行中，請稍後再試。', 429);
    attempts = attempts.filter(time => clock() - time < 30_000);
    if (attempts.length >= 5) throw new InputError('驗證次數過多，請稍後再試。', 429);
    checking = true;
    try {
      if (!validPassphrase(passphrase) || !await data.verify(passphrase)) {
        attempts.push(clock());
        throw new InputError('密語不符。', 401);
      }
      attempts = [];
    } finally {
      checking = false;
    }
  }

  function prune(now) {
    for (const [key, session] of sessions) {
      if (now >= session.expires || now >= session.idle) sessions.delete(key);
    }
  }

  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (request, response) => {
    try {
      const host = `127.0.0.1:${server.address().port}`;
      const origin = `http://${host}`;
      if (request.headers.host !== host) throw new InputError('請求主機不符。', 403);
      if (request.method === 'GET' && assets.has(request.url)) {
        if (request.url === '/' && data) response.setHeader('X-Dashboard-App', 'personal-dashboard-church');
        const [file, type] = assets.get(request.url);
        return send(response, 200, await readFile(new URL(`../public/${file}`, import.meta.url)), type);
      }
      const action = request.url.startsWith('/api/private/') ? request.url.slice('/api/private/'.length) : '';
      if (request.method !== 'POST' || !limits.has(action)) throw new InputError('找不到此操作。', 404);
      const fetchSite = request.headers['sec-fetch-site'];
      if (request.headers.origin !== origin || (fetchSite && fetchSite !== 'same-origin')) {
        throw new InputError('請求來源不符。', 403);
      }
      if (!data) throw new InputError('私密服務正在啟動。', 503);
      if (action === 'login') {
        const input = await readJson(request, limits.get(action));
        fields(input, ['passphrase']);
        await prove(input.passphrase);
        const now = clock();
        prune(now);
        if (sessions.size >= 16) sessions.delete(sessions.keys().next().value);
        const credential = token();
        sessions.set(digest(credential), { expires: now + sessionLimit, idle: now + idleLimit, plan: null, chats: new Map() });
        response.setHeader('X-Church-Session-Until', now + idleLimit);
        return send(response, 200, { credential });
      }

      const authorization = request.headers.authorization ?? '';
      if (!/^Bearer [A-Za-z0-9_-]{43}$/.test(authorization)) throw new SessionError();
      const sessionId = digest(authorization.slice(7));
      const guard = () => {
        prune(clock());
        const session = sessions.get(sessionId);
        if (!session) throw new SessionError();
        // This dedicated single-owner service grants private operations only after verifying its passphrase.
        return session;
      };
      const session = guard();
      const input = await readJson(request, limits.get(action));
      guard();
      session.idle = clock() + idleLimit;
      response.setHeader('X-Church-Session-Until', Math.min(session.expires, session.idle));
      let result;
      switch (action) {
        case 'logout':
          fields(input, []);
          sessions.delete(sessionId);
          result = { signedOut: true };
          break;
        case 'records':
          fields(input, []);
          result = await data.read(guard);
          break;
        case 'retrieve':
          fields(input, []);
          result = await data.retrieve(guard);
          break;
        case 'review':
          result = await data.review(input, guard);
          break;
        case 'chat':
          result = await chat(input, guard);
          break;
        case 'memory':
          if (input?.action === 'candidate') {
            fields(input, ['action', 'revision', 'key', 'type', 'content']);
            input.date = localDate(new Date(clock()));
          }
          result = await data.changeMemory(input, guard);
          break;
        case 'preview': {
          session.plan = null;
          const plan = await data.preview(input, guard);
          session.plan = { ...plan, id: token(), expires: clock() + planLimit };
          result = { plan: session.plan.id, entries: plan.entries, blocked: plan.blocked };
          break;
        }
        case 'import': {
          fields(input, ['plan', 'package']);
          const plan = session.plan;
          const checkPlan = () => {
            guard();
            if (!plan || plan.id !== input.plan || plan !== session.plan || clock() >= plan.expires) {
              throw new InputError('預檢已失效，請重新預檢。', 409);
            }
          };
          result = await data.commit(input.package, plan, checkPlan);
          if (session.plan === plan) session.plan = null;
          break;
        }
        case 'backup':
          fields(input, ['passphrase']);
          await prove(input.passphrase);
          result = await data.export(guard);
          break;
        case 'memory-backup':
          fields(input, ['passphrase']);
          await prove(input.passphrase);
          result = await data.exportMemory(guard);
          break;
        case 'restore':
          fields(input, ['passphrase', 'backup', 'backupPassphrase']);
          requireValid(validPassphrase(input.backupPassphrase), `請提供匯出備份時的密語。${PASSPHRASE_POLICY}`);
          await prove(input.passphrase);
          result = await data.restore(input.backup, input.backupPassphrase, guard);
          sessions.clear();
          break;
      }
      return send(response, 200, result);
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof SessionError) return send(response, 401, { error: error.message, sessionEnded: true });
      if (error instanceof InputError) return send(response, error.status, { error: error.message });
      return send(response, 500, { error: '私密操作未能完成。請確認服務與儲存狀態後重試。' });
    }
  });
  await listen(server, port);
  try {
    data = await openChurchData(directory, passphrase, write);
    chat = createConversationActions(data, clock, respond, selectMemory);
    const expiry = setInterval(() => prune(clock()), 60_000).unref();
    server.once('close', () => { clearInterval(expiry); sessions.clear(); });
    return server;
  } catch (error) {
    server.close();
    throw error;
  }
}

function within(parent, target) {
  const path = relative(parent, target);
  return path === '' || (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

async function cliDirectory(args) {
  const synthetic = args[0] === '--synthetic' && args.length === 2 && /^[a-z0-9][a-z0-9-]{0,39}$/.test(args[1]);
  if (args.length && !synthetic) throw new Error('Invalid startup arguments');
  const base = synthetic ? tmpdir() : process.env.LOCALAPPDATA;
  if (!base || !isAbsolute(base)) throw new Error('Private base directory unavailable');
  const realBase = await realpath(base);
  const realRepo = await realpath(root);
  const directory = join(realBase, synthetic ? `personal-dashboard-church-synthetic-${args[1]}` : 'PersonalDashboardChurch');
  if (within(realRepo, directory) || within(defaultDataDirectory, directory)) throw new Error('Private directory overlaps dashboard');
  await mkdir(directory, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
  if (relative(directory, await realpath(directory)) !== '') throw new Error('Private directory cannot be redirected');
  return directory;
}

async function promptPassphrase() {
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw new Error('Interactive terminal required');
  const silent = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const prompt = createInterface({ input: process.stdin, output: silent, terminal: true, historySize: 0 });
  const cancelled = new AbortController();
  prompt.on('SIGINT', () => cancelled.abort());
  process.stderr.write(`${PASSPHRASE_POLICY}\n輸入教會私密密語（輸入時不顯示，首次啟動會建立資料檔）`);
  try {
    return await prompt.question('', { signal: cancelled.signal });
  } finally {
    prompt.close();
    process.stderr.write('\n');
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const open = process.argv.length === 3 && process.argv[2] === '--open';
    const directory = await cliDirectory(open ? [] : process.argv.slice(2));
    const passphrase = await promptPassphrase();
    if (validPassphrase(passphrase)) {
      await startChurch({ directory, passphrase });
      console.log(`教會私密服務已啟動 http://127.0.0.1:${CHURCH_PORT}/`);
      if (open) {
        const browser = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', `http://127.0.0.1:${CHURCH_PORT}/`],
          { stdio: 'ignore', windowsHide: true });
        browser.on('error', () => console.error('請從工作台的教會入口開啟茶館。'));
      }
    } else {
      console.error(PASSPHRASE_POLICY);
      process.exitCode = 1;
    }
  } catch {
    console.error('無法啟動教會私密服務。請確認終端機、啟動參數、密語、私密資料檔及連接埠。');
    process.exitCode = 1;
  }
}
