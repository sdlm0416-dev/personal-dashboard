import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

// Keep credentials out of process.env and child processes. Explicit empty values disable a platform.
export function modelKeys(env = process.env, path = new URL('../.env', import.meta.url)) {
  let fallback = {};
  try { fallback = parseEnv(readFileSync(path, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') console.warn('無法讀取 .env，僅使用系統環境變數。');
  }
  const read = key => (env[key] ?? fallback[key] ?? '').trim();
  return { gemini: read('GEMINI_API_KEY'), groq: read('GROQ_API_KEY'),
    openrouter: read('OPENROUTER_API_KEY'), nvidia: read('NVIDIA_API_KEY') };
}
