import { mountChat } from './church-chat.js';

const get = id => document.getElementById(id);
const login = get('login');
const message = get('message');
let credential = '';
let preview;
let previewGeneration = 0;
let sessionGeneration = 0;
let sessionUntil = 0;
let sessionTimer;
let memoryRevision;
let editing;
const editForm = get('memory-edit');
const chat = mountChat(api, announce, text => {
  const form = get('memory-candidate');
  form.elements.content.value = text;
  form.elements.key.focus();
});

function announce(text, focus = false) {
  message.textContent = text;
  message.hidden = !text;
  if (focus) message.focus();
}

function clearPreview() {
  previewGeneration++;
  preview = undefined;
  get('plan').hidden = true;
  get('entries').replaceChildren();
}

function lock() {
  sessionGeneration++;
  clearTimeout(sessionTimer);
  sessionUntil = 0;
  credential = '';
  memoryRevision = undefined;
  editing = undefined;
  editForm.hidden = true;
  chat.clear();
  clearPreview();
  get('records').replaceChildren();
  for (const form of document.forms) form.reset();
  get('workspace').hidden = true;
  login.hidden = false;
}

function checkSessionTime() {
  if (sessionUntil && Date.now() >= sessionUntil) {
    lock();
    announce('私密工作階段已結束，請重新登入。', true);
  }
}

async function api(action, payload = {}) {
  const generation = sessionGeneration;
  const headers = { 'Content-Type': 'application/json' };
  if (credential) headers.Authorization = `Bearer ${credential}`;
  const response = await fetch(`/api/private/${action}`, {
    method: 'POST', headers, body: JSON.stringify(payload), cache: 'no-store', credentials: 'omit', redirect: 'error'
  });
  const result = await response.json();
  if (generation !== sessionGeneration) throw new Error('工作階段已變更。');
  const until = Number(response.headers.get('X-Church-Session-Until'));
  if (until > sessionUntil) {
    sessionUntil = until;
    clearTimeout(sessionTimer);
    sessionTimer = setTimeout(checkSessionTime, Math.max(0, until - Date.now()));
  }
  if (!response.ok) {
    if (result.sessionEnded) lock();
    throw new Error(result.error);
  }
  return result;
}

function run(button, work) {
  if (button.disabled) return;
  button.disabled = true;
  announce('');
  Promise.resolve().then(work).catch(error => announce(error instanceof TypeError ? '無法連線或讀取資料，請重試。' : error.message, true))
    .finally(() => { button.disabled = false; });
}

function wireForm(id, work) {
  get(id).addEventListener('submit', event => {
    event.preventDefault();
    const form = event.currentTarget;
    run(event.submitter ?? form.querySelector('button'), () => work(form));
  });
}

async function readJsonFile(file, limit) {
  if (!file || file.size > limit) throw new Error('請選擇容量符合的 JSON 檔案。');
  try {
    return JSON.parse(await file.text());
  } catch {
    throw new Error('無法解析所選 JSON 檔案。');
  }
}

const item = text => Object.assign(document.createElement('li'), { textContent: text });

async function refresh() {
  const { revision, records } = await api('records');
  memoryRevision = revision;
  const list = get('records');
  list.replaceChildren();
  if (!records.length) list.append(item('目前沒有種子。'));
  for (const { seed, decision, amendedContent } of records) {
    const labels = { unreviewed: '待審閱', approved: '已批准', disabled: '已停用', withdrawn: '已撤回' };
    const row = item(`${seed.key} · ${seed.type} · ${seed.recorded_on} · ${seed.status} · ${labels[decision]}`);
    row.append(Object.assign(document.createElement('p'), { textContent: amendedContent ?? seed.content }));
    row.append(Object.assign(document.createElement('p'), { textContent: `來源 ${seed.source}` }));
    for (const [next, label] of [['approved', '批准檢索'], ['disabled', '停用'], ['withdrawn', '撤回']]) {
      if (decision === 'withdrawn' || next === decision || (next === 'approved' && seed.status !== 'active')) continue;
      const button = Object.assign(document.createElement('button'), { type: 'button', textContent: label });
      button.addEventListener('click', () => run(button, async () => {
        if (next === 'withdrawn' && !window.confirm('撤回後，重新匯入同一種子也不會重新啟用。確定撤回？')) return;
        await api('review', { id: seed.id, decision: next, revision });
        await refresh();
        announce('已儲存審閱結果。', true);
      }));
      row.append(button);
    }
    if (decision !== 'withdrawn') {
      const edit = Object.assign(document.createElement('button'), { type: 'button', textContent: '修訂' });
      edit.addEventListener('click', () => {
        editing = { id: seed.id, revision };
        editForm.elements.content.value = amendedContent ?? seed.content;
        editForm.hidden = false;
        editForm.elements.content.focus();
      });
      row.append(edit);
    }
    list.append(row);
  }
}

wireForm('login', async form => {
  const passphrase = form.elements.passphrase.value;
  form.reset();
  ({ credential } = await api('login', { passphrase }));
  login.hidden = true;
  get('workspace').hidden = false;
  await Promise.all([refresh(), chat.refresh()]);
  get('logout').focus();
});

get('logout').addEventListener('click', event => run(event.currentTarget, async () => {
  try {
    await api('logout');
  } finally {
    lock();
    login.elements.passphrase.focus();
  }
}));
get('refresh').addEventListener('click', event => run(event.currentTarget, refresh));
wireForm('memory-candidate', async form => {
  const { key, type, content } = form.elements;
  await api('memory', { action: 'candidate', revision: memoryRevision, key: key.value, type: type.value, content: content.value });
  form.reset();
  await refresh();
  announce('候選記憶已加入，批准後才能檢索。', true);
});
function closeEditor() {
  editing = undefined;
  editForm.reset();
  editForm.hidden = true;
}
get('memory-cancel').addEventListener('click', () => {
  closeEditor();
  get('refresh').focus();
});
wireForm('memory-edit', async form => {
  if (!editing) return;
  await api('memory', { action: 'revise', ...editing, content: form.elements.content.value });
  closeEditor();
  await refresh();
  announce('修訂已儲存，須重新批准才會用於檢索。', true);
});
get('preview').elements.package.addEventListener('change', clearPreview);

wireForm('preview', async form => {
  clearPreview();
  const generation = previewGeneration;
  const packageData = await readJsonFile(form.elements.package.files[0], 2 * 1024 * 1024);
  if (generation !== previewGeneration) return;
  const { plan, entries, blocked } = await api('preview', packageData);
  if (generation !== previewGeneration) return;
  const labels = { add: '可新增', unchanged: '與已知資料相同', 'id-conflict': '識別碼衝突', 'key-conflict': '語意鍵衝突', withdrawn: '識別碼或語意鍵已撤回' };
  get('entries').replaceChildren(...entries.map(entry => item(`${entry.key} · ${entry.id} · ${labels[entry.action]}`)));
  get('plan').hidden = false;
  get('commit').hidden = blocked;
  if (!blocked) preview = { plan, package: packageData };
  announce(blocked ? '預檢發現衝突，請修正種子檔後再預檢。' : '預檢完成。確認後才會寫入種子。', true);
});

get('commit').addEventListener('click', event => run(event.currentTarget, async () => {
  if (!preview) return;
  const { added } = await api('import', preview);
  clearPreview();
  get('preview').reset();
  await refresh();
  announce(`已完成匯入，新增 ${added} 筆。`, true);
}));

function download(backup, name) {
  const link = document.createElement('a');
  link.download = name;
  link.href = URL.createObjectURL(new Blob([JSON.stringify(backup)], { type: 'application/json' }));
  try {
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
}

for (const [action, filename, complete] of [
  ['backup', 'church-private-backup.json', '已提供加密備份下載。'],
  ['memory-backup', 'church-memory-export.json', '已提供加密記憶匯出檔。這份檔案不含對話。']
]) {
  wireForm(action, async form => {
    const passphrase = form.elements.passphrase.value;
    form.reset();
    download(await api(action, { passphrase }), filename);
    announce(complete, true);
  });
}

wireForm('restore', async form => {
  const { passphrase, backupPassphrase, backup } = form.elements;
  const current = passphrase.value;
  const source = backupPassphrase.value;
  passphrase.value = '';
  backupPassphrase.value = '';
  const replacement = await readJsonFile(backup.files[0], 3 * 1024 * 1024 - 2048);
  await api('restore', { passphrase: current, backupPassphrase: source, backup: replacement });
  lock();
  announce('私密備份已還原，請重新登入。', true);
});

window.addEventListener('pagehide', () => {
  lock();
  announce('');
});
document.addEventListener('visibilitychange', checkSessionTime);
