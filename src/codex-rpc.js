import { execFile, spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const runFile = promisify(execFile);
const allowed = new Set(['account/read', 'account/usage/read', 'account/rateLimits/read', 'thread/read', 'thread/turns/list']);

export class CodexQueryError extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

async function findCodex() {
  if (process.platform !== 'win32') return 'codex';
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  try {
    const { stdout } = await runFile(powershell, ['-NoProfile', '-NonInteractive', '-Command',
      '[Console]::OutputEncoding = [Text.Encoding]::UTF8; (Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1).InstallLocation'],
    { windowsHide: true, timeout: 5000 });
    if (stdout.trim()) return join(stdout.trim(), 'app', 'resources', 'codex.exe');
  } catch {
    // Standalone installations can provide a native Codex executable on PATH.
  }
  return 'codex.exe';
}

export async function withCodex(query) {
  const child = spawn(await findCodex(), ['app-server', '--listen', 'stdio://'], {
    stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true
  });
  const pending = new Map();
  let nextId = 0;
  let disconnected = false;
  const lines = createInterface({ input: child.stdout });
  function finish(reason) {
    disconnected = true;
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(new CodexQueryError(reason));
    }
    pending.clear();
  }
  child.on('error', error => finish(error.code === 'ENOENT' ? 'unavailable' : 'connection'));
  child.on('exit', () => finish('connection'));
  child.stdin.on('error', () => finish('connection'));
  lines.on('error', () => finish('connection'));
  lines.on('line', line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (!message || message.method || !pending.has(message.id)) return;
    const { resolve, reject, timer } = pending.get(message.id);
    pending.delete(message.id);
    clearTimeout(timer);
    if (message.error) {
      const { code, message: detail } = message.error;
      let reason = 'request';
      if (code === -32601) reason = 'unsupported';
      else if (/\b(401|403|unauthorized|forbidden|permission denied|not authenticated)\b/i.test(detail ?? '')) reason = 'access';
      else if (/\bthread not loaded\b/i.test(detail ?? '')) reason = 'threadUnavailable';
      else if (/\b(not found|no rollout found|unknown thread|does not exist)\b/i.test(detail ?? '')) reason = 'missing';
      else if (/\b(timeout|timed out|connect|network|dns|502|503|504)\b/i.test(detail ?? '')) reason = 'connection';
      reject(new CodexQueryError(reason));
    } else {
      resolve(message.result);
    }
  });
  function call(method, params) {
    if (disconnected) return Promise.reject(new CodexQueryError('connection'));
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { finish('timeout'); child.kill(); }, 12000);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ method, id, params }) + '\n');
    });
  }
  try {
    await call('initialize', { clientInfo: { name: 'personal_dashboard', version: '0.3.0-rc.1' } });
    child.stdin.write('{"method":"initialized"}\n');
    return await query((method, params) => {
      if (!allowed.has(method)) throw new CodexQueryError('unsupported');
      return call(method, params);
    });
  } finally {
    child.kill();
    lines.close();
  }
}
