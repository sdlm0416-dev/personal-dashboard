const get = id => document.getElementById(id);
const node = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
const composer = get('chat-send').elements.text;
const progress = get('chat-progress');
const memoryLabels = { none: '未使用跨對話記憶', used: '已參考審閱過的相關記憶', unavailable: '記憶暫時無法使用，已改用當前對話回覆' };

export function mountChat(api, announce, prepareMemory) {
  let selected;
  let chats = [];
  let drafts = new Map();
  let navigation = 0;
  let listRequest = 0;
  let session = 0;
  let changedChats = new Map();
  let focusAfterList = false;
  const date = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'medium', timeStyle: 'short' });
  const call = (action, input) => api('chat', { action, ...input });

  function renderList() {
    const list = get('chat-list');
    list.replaceChildren(...chats.map(chat => {
      const row = node('li', '');
      const button = node('button', `${chat.title}${chat.saved ? ' · 已保存' : ''}`);
      button.type = 'button';
      if (selected?.id === chat.id) button.setAttribute('aria-current', 'true');
      button.addEventListener('click', () => load(chat.id));
      row.append(button);
      return row;
    }));
  }

  function renderDraft() {
    const draft = selected && drafts.get(selected.id);
    composer.disabled = Boolean(draft?.pending);
    composer.value = draft?.text ?? '';
    get('chat-submit').disabled = composer.disabled;
    get('chat-submit').textContent = draft?.error ? '重試' : '送出';
    progress.textContent = draft?.pending ? '知遠正在回覆…' : draft?.error ?? '';
  }

  function renderChat() {
    get('chat-room').hidden = !selected;
    const list = get('chat-messages');
    list.replaceChildren();
    if (!selected) return;
    get('chat-rename').elements.title.value = selected.title;
    get('chat-save').textContent = selected.saved ? '停止保存' : '開啟保存';
    get('chat-saving').textContent = selected.saved ? '已保存，原文會進入私密備份。' : '本次登入有效，原文不會寫入備份。';
    for (const message of selected.messages) {
      const row = node('li', '');
      row.className = message.role;
      const time = node('time', date.format(new Date(message.at)));
      time.dateTime = message.at;
      row.append(node('strong', message.role === 'user' ? '你 ' : '知遠 '), time, node('p', message.text));
      if (message.memory) row.append(node('small', memoryLabels[message.memory]));
      if (message.role === 'user') {
        const button = node('button', '用此訊息建立候選記憶');
        button.type = 'button';
        button.addEventListener('click', () => prepareMemory(message.text));
        row.append(button);
      }
      list.append(row);
    }
    renderDraft();
  }

  async function refresh() {
    const current = session;
    const request = ++listRequest;
    const result = await call('list');
    if (session !== current || request !== listRequest) return;
    chats = result;
    renderList();
  }

  async function load(id) {
    const turn = ++navigation;
    const version = changedChats.get(id);
    try {
      const chat = await call('open', { id });
      if (turn !== navigation || version !== changedChats.get(id)) return;
      selected = chat;
      renderChat();
      renderList();
      composer.focus();
    } catch (error) {
      if (turn === navigation) announce(error.message, true);
    }
  }

  async function change(button, operation) {
    if (button.disabled) return;
    button.disabled = true;
    try { await operation(); } catch (error) { announce(error.message, true); }
    finally { button.disabled = false; }
  }

  get('chat-new').addEventListener('click', event => change(event.currentTarget, async () => {
    const turn = ++navigation;
    const chat = await call('create');
    if (turn === navigation) {
      selected = chat;
      renderChat();
      composer.focus();
    }
    await refresh();
  }));

  async function update(action, extra) {
    if (!selected) return;
    const { id, revision } = selected;
    const current = session;
    const result = await call(action, { id, revision, ...extra });
    if (current !== session) return;
    changedChats.set(id, (changedChats.get(id) ?? 0) + 1);
    if (action === 'delete') drafts.delete(id);
    if (selected?.id === id) {
      selected = action === 'delete' ? undefined : result;
      renderChat();
      focusAfterList = action === 'delete';
    }
    await refresh();
    if (focusAfterList) {
      focusAfterList = false;
      get('chat-new').focus();
    }
  }

  get('chat-rename').addEventListener('submit', event => {
    event.preventDefault();
    const form = event.currentTarget;
    void change(event.submitter ?? form.querySelector('button'), () => update('rename', { title: form.elements.title.value }));
  });
  get('chat-save').addEventListener('click', event => change(event.currentTarget, async () => {
    if (!selected) return;
    const enabled = !selected.saved;
    if (window.confirm(enabled ? '將這段對話的原文寫入私密儲存與日後的私密備份？' : '從私密儲存移除這段對話，並保留在本次登入？')) {
      await update('save', { enabled });
    }
  }));
  get('chat-delete').addEventListener('click', event => change(event.currentTarget, async () => {
    if (selected && window.confirm('刪除這段對話？已下載的舊備份仍保留其原有內容。')) await update('delete');
  }));

  composer.addEventListener('input', () => {
    if (!selected) return;
    drafts.set(selected.id, { text: composer.value });
    progress.textContent = '';
    get('chat-submit').textContent = '送出';
  });
  get('chat-send').addEventListener('submit', async event => {
    event.preventDefault();
    if (!selected || !composer.value.trim()) return;
    const { id, revision } = selected;
    const previous = drafts.get(id);
    if (previous?.pending) return;
    const draft = { text: composer.value, turn: previous?.turn ?? crypto.randomUUID(), pending: true };
    drafts.set(id, draft);
    const current = session;
    renderDraft();
    try {
      const result = await call('send', { id, revision, turn: draft.turn, text: draft.text });
      if (current !== session || drafts.get(id) !== draft) return;
      changedChats.set(id, (changedChats.get(id) ?? 0) + 1);
      drafts.delete(id);
      if (selected?.id === id) {
        selected = result;
        renderChat();
        composer.focus();
      }
      await refresh();
    } catch (error) {
      if (current !== session || drafts.get(id) !== draft) return;
      drafts.set(id, { ...draft, pending: false, error: error.message });
      if (selected?.id === id) {
        renderDraft();
        composer.focus();
      }
    }
  });

  return { refresh, clear() {
    selected = undefined;
    chats = [];
    drafts = new Map();
    changedChats = new Map();
    navigation++;
    session++;
    focusAfterList = false;
    composer.value = '';
    progress.textContent = '';
    renderChat();
    renderList();
  } };
}
