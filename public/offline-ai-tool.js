import { tools } from './ai-catalog.js';

const get = name => document.getElementById('offline-tool-' + name);
const dashboard = '/?view=ai-dashboard';
const endpoint = '/api/ai-dashboard/handoff-demo';
const id = new URLSearchParams(location.search).get('task') ?? '';
const fail = get('fail');
const run = get('run');

async function read(path, options) {
  const response = await fetch(path, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || '離線工具暫時無法讀取。');
  return body;
}

function showError(error) {
  get('error').textContent = error?.message || '離線工具暫時無法讀取。';
  get('error').hidden = !error;
}

function render(task) {
  const heading = get('task');
  heading.textContent = tools[task.tool].name + ' · ' + task.name;
  heading.hidden = false;
  const back = get('return');
  back.textContent = '返回原待辦';
  back.href = dashboard + '&handoff=' + encodeURIComponent(task.id);
  get('result').hidden = task.status !== 'done';
  get('actions').hidden = task.status === 'done';
  get('status').textContent = {
    ready: '已收到合成待辦，等待執行。',
    failed: '離線工具未回應。可以重新執行，或返回原待辦查看失敗提示。',
    done: '合成任務已完成，可以返回原待辦查閱結果。'
  }[task.status];
  run.textContent = task.status === 'failed' ? '重試合成任務' : '執行合成任務';
}

async function execute(outcome) {
  if (run.disabled) return;
  run.disabled = fail.disabled = true;
  showError(null);
  try {
    render(await read(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'handoff.demo.run', id, outcome })
    }));
    if (outcome === 'done') get('return').focus();
  } catch (error) {
    showError(error);
  } finally {
    run.disabled = fail.disabled = false;
  }
}

fail.addEventListener('click', () => void execute('failed'));
run.addEventListener('click', () => void execute('done'));
try {
  render(await read(endpoint + '?' + new URLSearchParams({ task: id })));
} catch (error) {
  get('status').textContent = '';
  showError(error);
}
