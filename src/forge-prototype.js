import { execFile } from 'node:child_process';
import { lstat, mkdtemp, open, realpath, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
export const forgePrototypeVersion = 'stamina-boundary-v1';
const implementation = comparison => `export function dodge(stamina) {
  return stamina ${comparison} 3 ? stamina - 3 : null;
}
`;
const checks = `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { dodge } from './stamina.mjs';

test('full stamina costs three points', () => assert.equal(dodge(10), 7));
test('exactly three points leaves zero', () => assert.equal(dodge(3), 0));
test('two points cannot pay the cost', () => assert.equal(dodge(2), null));
test('the runner has only temporary project read access', () => {
  const denied = { code: 'ERR_ACCESS_DENIED' };
  assert.throws(() => readFileSync('../forge-outside-probe'), denied);
  assert.throws(() => writeFileSync('forge-write-probe', ''), denied);
  assert.equal(process.permission.has('child'), false);
  assert.equal(process.permission.has('net'), false);
});
`;

async function runChecks(directory, tests, signal) {
  signal.throwIfAborted();
  let stdout;
  let exit = 0;
  const execution = execute(process.execPath, [
    '--permission', '--allow-fs-read=' + directory, '--test-reporter=tap', tests
  ], {
    cwd: directory, env: {}, windowsHide: true, signal, timeout: 10_000, maxBuffer: 32_768
  });
  const child = execution.child;
  const closed = child.pid && new Promise(resolve => child.once('close', resolve));
  try {
    ({ stdout } = await execution);
  } catch (error) {
    if (signal.aborted || error.code !== 1) throw error;
    stdout = error.stdout;
    exit = 1;
  } finally {
    await closed;
  }
  const count = name => Number(stdout.match(new RegExp('^# ' + name + ' (\\d+)$', 'm'))?.[1]);
  return { exit, total: count('tests'), passed: count('pass'), failed: count('fail') };
}

export async function runForgePrototype(emit, signal) {
  signal.throwIfAborted();
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'guild-forge-'));
  const source = join(directory, 'stamina.mjs');
  const tests = join(directory, 'stamina.test.mjs');
  const created = new Set();
  const identity = await lstat(directory, { bigint: true });
  async function createFile(path, contents) {
    const file = await open(path, 'wx');
    created.add(path);
    try {
      await file.writeFile(contents);
    } finally {
      await file.close();
    }
  }
  async function requireWorkspace() {
    const current = await lstat(directory, { bigint: true });
    if (!current.isDirectory() || current.dev !== identity.dev || current.ino !== identity.ino ||
      await realpath(directory) !== directory) {
      throw Object.assign(new Error('Fixture directory changed'), { code: 'prototype' });
    }
    for (const path of created) {
      if (await realpath(path) !== path) throw Object.assign(new Error('Fixture path changed'), { code: 'prototype' });
    }
  }
  let failure;
  try {
    await createFile(source, implementation('>'));
    await createFile(tests, checks);
    emit('已建立隔離原型，正在驗證修改前的耐力邊界。\n');
    await requireWorkspace();
    const before = await runChecks(directory, tests, signal);
    if (before.exit !== 1 || before.total !== 4 || before.passed !== 3 || before.failed !== 1) {
      throw Object.assign(new Error('Unexpected baseline result'), { code: 'prototype' });
    }
    signal.throwIfAborted();
    await requireWorkspace();
    await unlink(source);
    created.delete(source);
    await createFile(source, implementation('>='));
    emit('已修正正好 3 點時的閃避條件，正在重跑同一組測試。\n');
    await requireWorkspace();
    const after = await runChecks(directory, tests, signal);
    if (after.exit !== 0 || after.total !== 4 || after.passed !== 4 || after.failed !== 0) {
      throw Object.assign(new Error('Unexpected corrected result'), { code: 'prototype' });
    }
    return { text: '耐力閃避 · 原型驗證\n\n修改前：3 通過、1 失敗。\n修改後：4 通過、0 失敗。\n' +
      '驗證情境：10 點扣至 7 點、3 點扣至 0 點、2 點拒絕閃避、程序權限限制。\n\nstamina.mjs\n' +
      '- ' + implementation('>').split('\n')[1].trim() + '\n+ ' + implementation('>=').split('\n')[1].trim() };
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try {
      // Check the directory independently of its contents. unlink never follows a file link.
      const current = await lstat(directory, { bigint: true });
      if (current.dev !== identity.dev || current.ino !== identity.ino || await realpath(directory) !== directory) {
        throw new Error('Fixture cleanup refused');
      }
      const removed = await Promise.allSettled([...created].map(path => unlink(path)));
      const blocked = removed.find(result => result.status === 'rejected' && result.reason?.code !== 'ENOENT');
      await rmdir(directory);
      if (blocked) throw blocked.reason;
    } catch (error) {
      if (!failure) throw error;
    }
  }
}
