import { checkDraftLengths } from './research-transfer.js';

const endpoint = '/api/warehouse/resources';
const builtins = { asset: '素材連結', prompt: '提示詞', template: '模板', module: '程式模組' };
const timeFormat = new Intl.DateTimeFormat('zh-TW', {
  dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Taipei'
});
const searchText = value => value.normalize('NFKC').toLowerCase();

export function filterResources(entries, { query = '', type = '', category = '' } = {}) {
  const name = searchText(query.trim());
  return entries.filter(entry => searchText(entry.name).includes(name)
    && (!type || entry.type === type) && (!category || entry.category === category));
}

export function setupResources({ byId, request, element, button, setError, onDelete }) {
  const find = name => byId('resource-' + name);
  const dialog = find('dialog');
  const heading = find('dialog-title');
  const close = find('close');
  const add = find('add');
  const list = find('list');
  const status = find('status');
  const query = find('query');
  const typeFilter = find('type-filter');
  const categoryFilter = find('category-filter');
  const clear = find('clear');
  const detail = find('detail');
  const dialogStatus = find('dialog-status');
  const dialogError = find('dialog-error');
  const form = find('form');
  const fields = find('fields');
  const type = find('type');
  const url = find('url');
  const content = find('content');
  let entries = [];
  let selected;
  let triggerId;
  let listRequest = 0;
  let detailRequest = 0;
  let saving = false;
  let transferPreview;
  let detailTrigger;

  let types = builtins;
  const post = input => request(endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input)
  });

  function renderTypes(custom) {
    types = { ...builtins, ...Object.fromEntries(custom.map(item => [item.id, item.name])) };
    for (const select of [type, typeFilter]) {
      const value = select.value;
      const options = Object.entries(types).map(([id, label]) => new Option(label, id));
      if (select === typeFilter) options.unshift(new Option('全部類型', ''));
      select.replaceChildren(...options);
      if (Object.hasOwn(types, value)) select.value = value;
      else if (select === type && value && dialog.open && !form.hidden) select.selectedIndex = -1;
    }
    const counts = new Map();
    for (const entry of entries) counts.set(entry.type, (counts.get(entry.type) ?? 0) + 1);
    find('types').replaceChildren(...custom.map(item => {
      const row = element('li', undefined, 'item');
      const count = counts.get(item.id) ?? 0;
      const remove = button('刪除', () => {
        if (count) {
          typeFilter.value = item.id;
          categoryFilter.value = query.value = '';
          renderList();
          setError('「' + item.name + '」仍有 ' + count + ' 筆資源使用。已列出這些資源，請先改選其他類型。', 'resource-error');
          return;
        }
        if (window.confirm('刪除資源類型「' + item.name + '」？')) void changeType({ action: 'type.delete', id: item.id });
      }, 'quiet danger');
      remove.setAttribute('aria-label', '刪除類型「' + item.name + '」');
      row.append(element('span', item.name + ' · ' + count + ' 筆', 'item-body'), remove);
      return row;
    }));
  }
  renderTypes([]);
  find('manage').addEventListener('click', () => {
    const manager = find('manager');
    manager.hidden = !manager.hidden;
    find('manage').setAttribute('aria-expanded', String(!manager.hidden));
    if (!manager.hidden) find('type-name').focus();
  });
  find('type-form').addEventListener('submit', event => {
    event.preventDefault();
    void changeType({ action: 'type.create', name: find('type-name').value });
  });

  async function changeType(input) {
    if (saving) return;
    saving = true;
    try {
      await post(input);
      if (input.action === 'type.create') {
        find('type-name').value = '';
        find('type-form').dispatchEvent(new Event('guild-draft-saved', { bubbles: true }));
      }
      await refresh();
      find('type-name').focus();
    } catch (error) {
      if (error.status === 409) await refresh();
      setError(error.message, 'resource-error');
    } finally {
      saving = false;
    }
  }

  async function removeResource(entry, inDialog = false) {
    if (saving || !window.confirm('刪除資源「' + entry.name + '」？原有引用連結將失效。')) return;
    saving = true;
    try {
      await post({ action: 'delete', id: entry.id, expectedUpdatedAt: entry.updatedAt });
      if (inDialog) dialog.close();
      onDelete();
      await refresh();
    } catch (error) {
      if (error.status === 409 || error.status === 404) await refresh();
      setError(error.message, inDialog ? 'resource-dialog-error' : 'resource-error');
    } finally {
      saving = false;
    }
  }
  find('delete').addEventListener('click', () => removeResource(selected, true));

  const entryButton = id => list.querySelector('[data-resource-id="' + id + '"]');

  function renderList() {
    const matches = filterResources(entries, { query: query.value, type: typeFilter.value, category: categoryFilter.value });
    const activeId = document.activeElement?.dataset.resourceId;
    clear.disabled = !(query.value || typeFilter.value || categoryFilter.value);
    const rows = document.createDocumentFragment();
    for (const entry of matches) {
      const row = element('li', undefined, 'item');
      const body = element('div', undefined, 'item-body');
      const name = button(entry.name, () => openDetail(entry.id), 'quiet library-title');
      name.dataset.resourceId = entry.id;
      body.append(name, element('p', types[entry.type] + ' · ' + (entry.category || '未分類'), 'muted item-note'));
      const remove = button('刪除', () => removeResource(entry), 'quiet danger');
      remove.setAttribute('aria-label', '刪除資源「' + entry.name + '」');
      row.append(body, remove);
      rows.append(row);
    }
    list.replaceChildren(rows);
    status.textContent = matches.length ? '找到 ' + matches.length + ' 筆資源。'
      : entries.length ? '找不到符合條件的資源。' : '目前沒有資源。按「新增資源」建立第一筆紀錄。';
    if (activeId) (entryButton(activeId) ?? query).focus();
  }

  async function refresh() {
    const generation = ++listRequest;
    setError('', 'resource-error');
    try {
      const [next, custom] = await Promise.all([request(endpoint), request(endpoint + '/types').catch(error => {
        if (error.status === 404) return null;
        throw error;
      })]);
      if (generation !== listRequest) return;
      entries = next;
      find('manage').disabled = custom === null;
      if (!custom) setError('請先重新啟動工作台服務，以使用資源類型及刪除功能。', 'resource-error');
      renderTypes(custom ?? []);
      const categories = [...new Set(entries.map(entry => entry.category).filter(Boolean))]
        .sort((a, b) => a.localeCompare(b, 'zh-TW'));
      const previous = categoryFilter.value;
      categoryFilter.replaceChildren(new Option('全部分類', ''), ...categories.map(value => new Option(value)));
      categoryFilter.value = categories.includes(previous) ? previous : '';
      find('categories').replaceChildren(...categories.map(value => new Option(value)));
      add.disabled = false;
      renderList();
    } catch (error) {
      if (generation !== listRequest) return;
      setError(error.message, 'resource-error');
      if (add.disabled) status.textContent = '請重新開啟資源索引再試。';
    }
  }

  function showDetail(entry, message = '') {
    selected = entry;
    heading.textContent = entry.name;
    dialogStatus.textContent = message;
    form.hidden = true;
    detail.hidden = false;
    find('reference').href = '/?' + new URLSearchParams({ view: 'warehouse', tab: 'resources', item: entry.id });
    const meta = find('meta');
    meta.replaceChildren();
    const addMeta = (label, value) => meta.append(element('dt', label), element('dd', value));
    addMeta('類型', types[entry.type]);
    addMeta('資源分類', entry.category || '未分類');
    meta.append(element('dt', '來源'), element('dd', entry.source || '未記錄', 'source-note'));
    addMeta('授權', entry.license || '未記錄');
    addMeta('來源版本', entry.sourceVersion || '未記錄');
    addMeta('建立時間', timeFormat.format(new Date(entry.createdAt)));
    addMeta('更新時間', timeFormat.format(new Date(entry.updatedAt)));
    addMeta('資源識別碼', entry.id);
    const isAsset = entry.type === 'asset';
    if (isAsset) {
      const link = element('a', entry.url);
      link.href = entry.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      const cell = element('dd');
      cell.append(link);
      meta.append(element('dt', '素材連結（另開分頁）'), cell);
    }
    find('preview-title').textContent = isAsset ? '描述' : '文字內容';
    find('preview').textContent = isAsset ? entry.description || '未記錄' : entry.content;
  }

  async function openDetail(id, trigger) {
    const generation = ++detailRequest;
    triggerId = id;
    detailTrigger = trigger;
    if (trigger) close.textContent = '返回搜尋結果';
    heading.textContent = '資源詳情';
    dialogStatus.textContent = '讀取資源中…';
    detail.hidden = form.hidden = true;
    setError('', 'resource-dialog-error');
    dialog.showModal();
    heading.focus();
    try {
      const entry = await request(endpoint + '/item?id=' + encodeURIComponent(id));
      if (!Object.hasOwn(types, entry.type)) {
        const custom = await request(endpoint + '/types');
        if (dialog.open && generation === detailRequest) renderTypes(custom);
      }
      if (dialog.open && generation === detailRequest) showDetail(entry);
    } catch (error) {
      if (!dialog.open || generation !== detailRequest) return;
      dialogStatus.textContent = '';
      setError(error.message, 'resource-dialog-error');
      if (error.status === 404) void refresh();
    }
  }

  function updateTypeFields() {
    const isAsset = type.value === 'asset';
    find('asset-fields').hidden = !isAsset;
    find('text-fields').hidden = isAsset;
    url.disabled = find('description').disabled = !isAsset;
    content.disabled = isAsset;
  }

  function showForm(entry, draft) {
    selected = entry;
    heading.textContent = draft ? '預覽倉庫' + types[draft.type] : entry ? '編輯資源' : '新增資源';
    dialogStatus.textContent = draft ? transferPreview.sourceLabel : '';
    setError('', 'resource-dialog-error');
    form.reset();
    for (const field of form.querySelectorAll('[aria-invalid], [aria-errormessage]')) {
      field.removeAttribute('aria-invalid');
      field.removeAttribute('aria-errormessage');
    }
    type.disabled = Boolean(draft);
    const values = draft ?? entry;
    if (values) {
      for (const field of form.querySelectorAll('[name]')) field.value = values[field.name];
    }
    updateTypeFields();
    detail.hidden = true;
    form.hidden = false;
    if (!dialog.open) dialog.showModal();
    if (draft) {
      if (checkDraftLengths(form, dialogError, setError)) heading.focus();
      return;
    }
    find('name').focus();
  }

  function fieldError(field, message) {
    field.setAttribute('aria-invalid', 'true');
    setError(message, 'resource-dialog-error');
    field.focus();
  }

  for (const field of [find('name'), url, content]) {
    field.addEventListener('input', () => field.removeAttribute('aria-invalid'));
  }
  type.addEventListener('change', () => {
    updateTypeFields();
    setError('', 'resource-dialog-error');
  });
  add.addEventListener('click', () => {
    triggerId = undefined;
    ++detailRequest;
    showForm();
  });
  find('edit').addEventListener('click', () => showForm(selected));
  function closeDialog() {
    if (saving) return;
    dialog.close();
    transferPreview?.trigger.focus();
  }
  close.addEventListener('click', closeDialog);
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !transferPreview) return;
    event.preventDefault();
    closeDialog();
  });
  dialog.addEventListener('cancel', event => {
    if (saving || transferPreview) event.preventDefault();
    if (transferPreview) closeDialog();
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    if (!transferPreview) (detailTrigger ?? (triggerId ? entryButton(triggerId) ?? query : add)).focus();
    transferPreview = undefined;
    detailTrigger = undefined;
    close.textContent = '關閉';
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || form.hidden || !dialog.open) return;
    if (type.disabled && !checkDraftLengths(form, dialogError, setError)) return;
    const required = [[find('name'), '名稱'], type.value === 'asset' ? [url, '素材連結'] : [content, '文字內容']];
    const missing = required.find(([field]) => !field.value.trim());
    if (missing) {
      fieldError(missing[0], '請填寫' + missing[1] + '。');
      return;
    }
    const input = Object.fromEntries(new FormData(form));
    if (type.disabled) input.type = type.value;
    const previous = selected;
    const action = previous
      ? { action: 'update', id: previous.id, expectedUpdatedAt: previous.updatedAt }
      : transferPreview?.action ?? { action: 'create' };
    saving = close.disabled = fields.disabled = true;
    setError('', 'resource-dialog-error');
    try {
      const saved = await post({ ...action, ...input });
      await refresh();
      showDetail(saved, previous?.updatedAt === saved.updatedAt ? '資源沒有變更。' : '已儲存資源。');
      if (transferPreview) close.textContent = transferPreview.returnLabel;
      heading.focus();
    } catch (error) {
      fields.disabled = false;
      if (error.status === 400 && input.type === 'asset' && error.message.startsWith('素材連結')) {
        fieldError(url, error.message);
      } else {
        setError(error.message, 'resource-dialog-error');
        find('dialog-error').focus();
      }
    } finally {
      saving = close.disabled = fields.disabled = false;
    }
  });
  query.addEventListener('input', renderList);
  typeFilter.addEventListener('change', renderList);
  categoryFilter.addEventListener('change', renderList);
  clear.addEventListener('click', () => {
    query.value = typeFilter.value = categoryFilter.value = '';
    renderList();
    query.focus();
  });
  function previewTransfer(draft, preview) {
    transferPreview = preview;
    close.textContent = '取消';
    showForm(undefined, draft);
  }
  return {
    refresh,
    openDetail,
    openTransfer(draft, researchName, trigger) {
      previewTransfer(draft, { trigger, sourceLabel: '來源研究「' + researchName + '」', returnLabel: '返回研究詳情' });
    },
    openVersionTransfer(draft, item, version, choice, trigger) {
      previewTransfer(draft, {
        trigger,
        sourceLabel: '來源作品「' + item.name + '」 · ' + version.name,
        returnLabel: '返回版本詳情',
        action: { action: 'version.transfer', transferId: crypto.randomUUID(),
          researchId: item.researchId, versionId: version.id, choice }
      });
    }
  };
}
