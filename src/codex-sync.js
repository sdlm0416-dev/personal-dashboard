import { createHmac, randomBytes } from 'node:crypto';
import { mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import { isDate } from './validation.js';
import { atomicWrite } from './storage.js';
import { CodexQueryError, withCodex } from './codex-rpc.js';

const minute = 60_000;
const maxAccounts = 6;
const maxSignals = 500;
const maxCacheBytes = 12 * 1024 * 1024;
const keyFor = task => [task.threadId.toLowerCase(), task.turnId].join('/');
const emptyHistory = () => ({ usage: null, rates: [], signals: {} });
const reasonOf = error => error instanceof CodexQueryError ? error.reason : 'connection';
const numeric = (value, maximum) => Number.isSafeInteger(value) && value >= 0 && value <= maximum ? value : null;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const alphabeticKey = value => typeof value === 'string' && /^[a-z0-9_.-]{1,64}$/i.test(value);

function usageRows(result) {
  if (!object(result)) throw new CodexQueryError('request');
  if (!Array.isArray(result.dailyUsageBuckets)) return null;
  return result.dailyUsageBuckets.filter(row => isDate(row?.startDate))
    .map(row => ({ date: row.startDate, tokens: numeric(row.tokens, Number.MAX_SAFE_INTEGER) }));
}

function mergeUsage(previous, current) {
  return [...new Map([...previous, ...(current ?? [])].map(row => [row.date, row])).values()]
    .sort((left, right) => right.date.localeCompare(left.date)).slice(0, 366);
}

function rateRows(result) {
  if (!object(result)) throw new CodexQueryError('request');
  const buckets = new Map(Object.entries(result.rateLimitsByLimitId ?? {})
    .filter(([id, bucket]) => alphabeticKey(id) && object(bucket)));
  if (object(result.rateLimits)) {
    const id = alphabeticKey(result.rateLimits.limitId) ? result.rateLimits.limitId : 'codex';
    if (!buckets.has(id)) buckets.set(id, result.rateLimits);
  }
  return [...buckets].sort(([a], [b]) => Number(b === 'codex') - Number(a === 'codex')).slice(0, 8)
    .flatMap(([bucket, entry]) => ['primary', 'secondary'].filter(slot => object(entry[slot])).map(slot => ({
      bucket, slot, minutes: numeric(entry[slot].windowDurationMins, 10_000_000),
      percent: numeric(entry[slot].usedPercent, 100), resetsAt: numeric(entry[slot].resetsAt, 253_402_300_799)
    })));
}

function accountKey(result, salt) {
  const account = result?.account;
  if (!account) throw new CodexQueryError('signedOut');
  if (account.type !== 'chatgpt') throw new CodexQueryError('authType');
  const userId = result.userId || (typeof account.email === 'string' ? account.email.trim().toLowerCase() : null);
  if (!userId) throw new CodexQueryError('accountUnknown');
  const workspace = result.workspaceRouting?.chatgptAccountId ?? account.workspaceName ?? null;
  const identity = JSON.stringify([userId, workspace]);
  return createHmac('sha256', salt).update(identity).digest('hex');
}

async function readSignal(call, task) {
  const threadId = task.threadId.toLowerCase();
  const { thread } = await call('thread/read', { threadId, includeTurns: false });
  if (!thread) throw new CodexQueryError('missing');
  const runtime = thread.status?.type;
  if (!task.turnId && runtime === 'active') {
    return { status: thread.status.activeFlags?.includes('waitingOnApproval') ? 'approval' : 'running', issue: null };
  }
  if (!task.turnId && runtime === 'systemError') return { status: 'failed', issue: null };
  let cursor;
  let turn;
  const seen = new Set();
  do {
    const result = await call('thread/turns/list', { threadId, cursor, itemsView: 'notLoaded', limit: task.turnId ? 100 : 1 });
    if (!Array.isArray(result?.data)) throw new CodexQueryError('unsupported');
    turn = task.turnId ? result.data.find(entry => entry?.id === task.turnId) : result.data[0];
    cursor = result.nextCursor;
    if (!task.turnId || turn || !cursor) break;
    if (seen.has(cursor) || seen.size === 9) throw new CodexQueryError('historyLimit');
    seen.add(cursor);
  } while (cursor);
  const issue = runtime === 'notLoaded' ? 'notLoaded' : null;
  switch (turn?.status) {
    case 'completed': return { status: 'completed', issue };
    case 'failed':
    case 'interrupted': return { status: 'failed', issue };
    case 'inProgress':
      if (runtime === 'active') {
        // Active flags describe the thread, so confirm this is its current turn.
        const latest = await call('thread/turns/list', { threadId, itemsView: 'notLoaded', limit: 1 });
        if (latest?.data?.[0]?.id === turn.id) {
          return { status: thread.status.activeFlags?.includes('waitingOnApproval') ? 'approval' : 'running', issue: null };
        }
      }
      break;
  }
  return { status: null, issue: task.turnId && !turn ? 'missingTurn' : issue ?? 'noSignal' };
}

export function createCodexSync({ dataDir, clock, connect = withCodex }) {
  const path = join(dataDir, 'codex-display-cache.json');
  const fresh = () => ({ salt: randomBytes(32).toString('hex'), accounts: {} });
  let cache;
  let cacheIssue = false;
  let account = null;
  let accountIssue = null;
  let usageIssue = null;
  let ratesIssue = null;
  let signalIssues = new Map();
  let metricsAttempt = -Infinity;
  let signalsAttempt = -Infinity;
  let previousKeys = '';
  let pending;

  async function loadCache() {
    try {
      const file = await open(path, 'r');
      try {
        if ((await file.stat()).size > maxCacheBytes) throw new Error();
        const data = JSON.parse(await file.readFile('utf8'));
        if (!/^[0-9a-f]{64}$/.test(data?.salt) || !object(data.accounts) ||
            !Object.entries(data.accounts).every(([key, history]) => /^[0-9a-f]{64}$/.test(key) && validHistory(history)) ||
            Object.keys(data.accounts).length > maxAccounts) throw new Error();
        cache = data;
      } finally {
        await file.close();
      }
    } catch (error) {
      cacheIssue = error.code !== 'ENOENT';
      cache = fresh();
    }
  }

  async function persist() {
    try {
      await mkdir(dataDir, { recursive: true });
      const content = JSON.stringify(cache);
      if (Buffer.byteLength(content) > maxCacheBytes) throw new Error();
      await atomicWrite(path, content);
      cacheIssue = false;
    } catch {
      cacheIssue = true;
    }
  }

  function view(tasks) {
    const history = cache?.accounts[account] ?? emptyHistory();
    const disconnected = accountIssue === 'signedOut' || accountIssue === 'authType' ||
      accountIssue === 'accountUnknown' || accountIssue === 'accountChanged';
    return {
      accountIssue, usageIssue, ratesIssue, cacheIssue,
      usage: disconnected ? null : history.usage,
      rates: disconnected ? [] : history.rates,
      lastUsageAt: history.usage?.at ?? null,
      lastRatesAt: history.rates[0]?.at ?? null,
      signals: Object.fromEntries(tasks.map(task => {
        const key = keyFor(task);
        const last = history.signals[key];
        return [task.id, {
          status: disconnected ? null : last?.status ?? null, at: last?.at ?? null,
          issue: accountIssue ?? signalIssues.get(key) ?? last?.issue ?? null
        }];
      }))
    };
  }

  async function update(tasks) {
    if (!cache) await loadCache();
    const now = clock();
    const keys = [...new Set(tasks.map(keyFor))].sort().join(',');
    const checkSignals = now - signalsAttempt >= minute || keys !== previousKeys;
    const checkMetrics = now - metricsAttempt >= 5 * minute;
    if (!checkMetrics && !checkSignals) return;
    if (checkSignals) {
      signalsAttempt = now.getTime();
      previousKeys = keys;
    }
    if (checkMetrics) metricsAttempt = now.getTime();
    let nextAccount;
    try {
      const result = await connect(async call => {
        nextAccount = accountKey(await call('account/read', { refreshToken: false }), cache.salt);
        const changed = nextAccount !== account;
        const metrics = checkMetrics || changed;
        const signals = checkSignals || changed;
        if (metrics) metricsAttempt = now.getTime();
        const unique = [...new Map(tasks.map(task => [keyFor(task), task])).entries()];
        const results = await Promise.allSettled([
          metrics ? call('account/usage/read').then(usageRows) : null,
          metrics ? call('account/rateLimits/read').then(rateRows) : null,
          signals ? readSignals(call, unique) : null
        ]);
        if (accountKey(await call('account/read', { refreshToken: false }), cache.salt) !== nextAccount) {
          throw new CodexQueryError('accountChanged');
        }
        return { changed, metrics, signals, results };
      });
      accountIssue = null;
      account = nextAccount;
      if (result.changed) {
        usageIssue = ratesIssue = null;
        signalIssues = new Map();
      }
      const [usage, rates, signals] = result.results;
      const history = cache.accounts[account] ?? emptyHistory();
      const at = clock().toISOString();
      let dirty = false;
      if (result.metrics) {
        usageIssue = usage.status === 'rejected' ? reasonOf(usage.reason) : null;
        ratesIssue = rates.status === 'rejected' ? reasonOf(rates.reason) : null;
        if (!usageIssue) {
          history.usage = { at, available: usage.value !== null, rows: mergeUsage(history.usage?.rows ?? [], usage.value) };
          dirty = true;
        }
        if (!ratesIssue) {
          history.rates = [{ at, rows: rates.value }, ...history.rates].slice(0, 500);
          dirty = true;
        }
      }
      if (result.signals) {
        signalIssues = new Map();
        for (const [key, signal] of signals.value) {
          if (signal.failure || !signal.status) signalIssues.set(key, signal.failure ?? signal.issue);
          else {
            delete history.signals[key];
            history.signals[key] = { ...signal, at };
            dirty = true;
          }
        }
        history.signals = Object.fromEntries(Object.entries(history.signals).slice(-maxSignals));
      }
      if (dirty) {
        delete cache.accounts[account];
        cache.accounts[account] = history;
        cache.accounts = Object.fromEntries(Object.entries(cache.accounts).slice(-maxAccounts));
        await persist();
      }
    } catch (error) {
      accountIssue = reasonOf(error);
      if (account && nextAccount && nextAccount !== account) accountIssue = 'accountChanged';
      if (['signedOut', 'authType', 'accountUnknown', 'accountChanged'].includes(accountIssue)) metricsAttempt = -Infinity;
    }
  }

  return {
    async poll(dashboard) {
      if (!dashboard?.syncEnabled) return null;
      const tasks = dashboard.tasks.filter(task => task.threadId);
      if (!pending) pending = update(tasks).finally(() => { pending = null; });
      await pending;
      return view(tasks);
    },
    view(dashboard) {
      return dashboard?.syncEnabled ? view(dashboard.tasks.filter(task => task.threadId)) : null;
    }
  };
}

async function readSignals(call, entries) {
  const result = [];
  for (let start = 0; start < entries.length; start += 8) {
    const group = await Promise.all(entries.slice(start, start + 8).map(async ([key, task]) => {
      try { return [key, await readSignal(call, task)]; }
      catch (error) { return [key, { failure: reasonOf(error) }]; }
    }));
    result.push(...group);
  }
  return result;
}

const timeStamp = value => typeof value === 'string' && value.length === 24 && Number.isFinite(Date.parse(value));
const knownNumber = (value, max) => value === null || numeric(value, max) !== null;
function validHistory(history) {
  if (!object(history) || !object(history.signals) || !Array.isArray(history.rates) || history.rates.length > 500) return false;
  const { signals, rates, usage } = history;
  if (Object.keys(signals).length > maxSignals || !Object.values(signals).every(signal =>
    timeStamp(signal?.at) && ['running', 'approval', 'completed', 'failed'].includes(signal.status) &&
    [null, 'notLoaded'].includes(signal.issue))) return false;
  if (!rates.every(item => timeStamp(item?.at) && Array.isArray(item.rows) && item.rows.length <= 16 &&
    item.rows.every(row => alphabeticKey(row?.bucket) && ['primary', 'secondary'].includes(row.slot) &&
      knownNumber(row.minutes, 10_000_000) && knownNumber(row.percent, 100) && knownNumber(row.resetsAt, 253_402_300_799)))) return false;
  return usage === null || (timeStamp(usage?.at) && typeof usage.available === 'boolean' && Array.isArray(usage.rows) && usage.rows.length <= 366 &&
    usage.rows.every(row => isDate(row?.date) && knownNumber(row.tokens, Number.MAX_SAFE_INTEGER)));
}
