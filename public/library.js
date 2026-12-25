import { checkDraftLengths } from './research-transfer.js';
import { artUrl } from './guild-art.js';

const types = { note: '學習筆記', document: '技術文件' };
const labels = {
  title: '標題', type: '類型', content: '文字內容', category: '分類',
  tags: '標籤', source: '來源文字', url: '來源連結'
};
const timeFormat = new Intl.DateTimeFormat('zh-TW', {
  dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Taipei'
});
const sortedUnique = values => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-TW'));
const searchText = value => value.normalize('NFKC').toLowerCase();

export function readLibraryImport(name, text) {
  const extension = name.split('.').at(-1)?.toLowerCase();
  if (extension === 'md' || extension === 'txt') {
    if (!text.trim() || text.length > 20000) throw new Error('文字檔須含有內容，最多 20,000 字元。');
    return { title: name.replace(/\.[^.]+$/, '').trim().slice(0, 120) || '匯入條目',
      type: 'document', content: text, category: '', tags: [], source: name.slice(0, 500), url: '' };
  }
  if (extension !== 'json') throw new Error('請選擇 JSON、Markdown 或純文字檔。');
  const value = JSON.parse(text);
  const entry = value?.entry;
  if (value?.format !== 'guild-library-entry-v1' || !entry || !Object.hasOwn(types, entry.type) ||
    Object.keys(labels).some(key => key !== 'tags' && typeof entry[key] !== 'string') ||
    !Array.isArray(entry.tags) || entry.tags.length > 12 || entry.tags.some(tag => typeof tag !== 'string' || /[,，\r\n]/.test(tag))) {
    throw new Error('檔案不是有效的公會圖書館條目。');
  }
  return Object.fromEntries(Object.keys(labels).map(key => [key, entry[key]]));
}

function replaceItems(parent, items, toNode) {
  const fragment = document.createDocumentFragment();
  for (const item of items) fragment.append(toNode(item));
  parent.replaceChildren(fragment);
}

export function filterEntries(entries, { query = '', category = '', tag = '' } = {}) {
  const title = searchText(query.trim());
  return entries.filter(entry => searchText(entry.title).includes(title)
    && (!category || entry.category === category) && (!tag || entry.tags.includes(tag)));
}

export function setupLibrary({ byId, request, element, button, setError }) {
  const dialog = byId('library-dialog');
  const heading = byId('library-dialog-title');
  const add = byId('library-add');
  const importer = byId('library-import');
  const close = byId('library-close');
  const search = byId('library-query');
  const category = byId('library-category-filter');
  const tag = byId('library-tag-filter');
  const clear = byId('library-clear');
  const list = byId('library-list');
  const status = byId('library-status');
  const detail = byId('library-detail');
  const dialogStatus = byId('library-dialog-status');
  const dialogError = byId('library-dialog-error');
  const form = byId('library-form');
  const fieldset = byId('library-fields');
  const type = byId('library-type');
  const readTitle = byId('library-read-title');
  const readContent = byId('library-read-content');
  const readDetails = byId('library-read-details');
  const book = byId('library-book');
  const library = byId('library');
  const reader = byId('library-reader').querySelector('.library-scroll');
  const prev = byId('library-prev');
  const nextPage = byId('library-next');
  const toggle = byId('library-toggle');
  let matches = [];
  let entries = [];
  let selected;
  let triggerId;
  let detailRequest = 0;
  let listRequest = 0;
  let saving = false;
  let returnFocus;
  let detailTrigger;
  let readId;
  let readRequest = 0;
  const requestEntry = id => request('/api/library/item?id=' + encodeURIComponent(id));

  // The server registers artwork at startup. Keep older running instances usable.
  book.addEventListener('error', () => {
    book.hidden = true;
    byId('library-book-warning').hidden = false;
  });
  book.addEventListener('load', () => {
    book.hidden = false;
    byId('library-book-warning').hidden = true;
  });
  toggle.addEventListener('click', () => {
    const filters = byId('library-filters');
    filters.hidden = !filters.hidden;
    toggle.setAttribute('aria-expanded', String(!filters.hidden));
  });
  byId('library-shut').addEventListener('click', () => byId('guild-work-close').click());
  byId('library-back').addEventListener('click', () => {
    library.classList.remove('reading');
    (entryButton(readId) ?? search).focus();
  });
  byId('guild-work').addEventListener('close', () => {
    library.classList.remove('reading');
  });

  function updateNavigation() {
    const index = matches.findIndex(entry => entry.id === readId);
    list.querySelector('[aria-current]')?.removeAttribute('aria-current');
    entryButton(readId)?.setAttribute('aria-current', 'page');
    prev.hidden = nextPage.hidden = index < 0 || matches.length < 2;
    prev.disabled = index <= 0;
    nextPage.disabled = index < 0 || index === matches.length - 1;
  }

  function step(offset) {
    const index = matches.findIndex(entry => entry.id === readId);
    if (index >= 0 && matches[index + offset]) void readInBook(matches[index + offset].id);
  }
  prev.addEventListener('click', () => step(-1));
  nextPage.addEventListener('click', () => step(1));

  function renderReading(entry) {
    readId = entry.id;
    byId('library-read-kind').textContent = types[entry.type] + ' ・ ' + (entry.category || '未分類');
    readTitle.textContent = entry.title;
    readTitle.title = entry.title;
    readTitle.parentElement.scrollTop = 0;
    readContent.textContent = entry.content;
    readDetails.hidden = false;
    reader.scrollTop = 0;
    updateNavigation();
  }

  async function readInBook(id) {
    const generation = ++readRequest;
    library.classList.add('reading');
    readId = undefined;
    updateNavigation();
    readDetails.hidden = true;
    byId('library-read-kind').textContent = '公會藏書';
    readTitle.textContent = '館藏閱覽';
    readTitle.removeAttribute('title');
    readContent.textContent = '讀取條目中…';
    reader.scrollTop = 0;
    reader.focus({ preventScroll: true });
    try {
      const entry = await requestEntry(id);
      if (generation !== readRequest) return;
      renderReading(entry);
    } catch (error) {
      if (generation === readRequest) readContent.textContent = error.message;
    }
  }

  function updateOptions(select, values, blank) {
    const previous = select.value;
    replaceItems(select, values, value => new Option(value));
    select.prepend(new Option(blank, ''));
    select.value = '';
    if (values.includes(previous)) select.value = previous;
  }

  function renderList() {
    const query = search.value;
    const activeId = document.activeElement?.dataset.entryId;
    matches = filterEntries(entries, { query, category: category.value, tag: tag.value });
    toggle.textContent = category.value || tag.value ? '篩選中' : '篩選';
    clear.disabled = !(query || category.value || tag.value);
    replaceItems(list, matches, entry => {
      const row = element('li', undefined, 'item');
      const body = element('div', undefined, 'item-body');
      const title = button(entry.title, () => readInBook(entry.id), 'quiet library-title');
      title.dataset.entryId = entry.id;
      const summary = [types[entry.type], entry.category || '未分類', ...entry.tags].join(' · ');
      body.append(title, element('p', summary, 'muted item-note'));
      row.append(body);
      return row;
    });
    status.textContent = matches.length ? '找到 ' + matches.length + ' 筆條目。'
      : entries.length ? '找不到符合條件的條目。' : '目前沒有館藏。按「新增條目」保存第一筆學習筆記或技術文件。';
    updateNavigation();
    if (activeId) (entryButton(activeId) ?? search).focus();
  }

  function entryButton(id) {
    return list.querySelector('[data-entry-id="' + id + '"]');
  }

  async function refresh() {
    const generation = ++listRequest;
    if (!book.hasAttribute('src') || book.hidden) book.src = artUrl('dialog/library-book');
    setError('', 'library-error');
    try {
      const next = await request('/api/library');
      if (generation !== listRequest) return;
      entries = next;
      const categories = sortedUnique(entries.map(entry => entry.category));
      updateOptions(category, categories, '全部分類');
      updateOptions(tag, sortedUnique(entries.flatMap(entry => entry.tags)), '全部標籤');
      replaceItems(byId('library-categories'), categories, value => new Option(value));
      add.disabled = false;
      renderList();
    } catch (error) {
      if (generation !== listRequest) return;
      setError(error.message, 'library-error');
      if (add.disabled) status.textContent = '請按「重新整理」重試。';
    }
  }

  function showDetail(entry, message = '') {
    selected = entry;
    heading.textContent = entry.title;
    dialogStatus.textContent = message;
    form.hidden = true;
    detail.hidden = false;
    byId('library-reference').href = '/?' + new URLSearchParams({ view: 'library', item: entry.id });
    const meta = byId('library-meta');
    const addText = (label, value) => meta.append(element('dt', label), element('dd', value));
    meta.replaceChildren();
    addText('類型', types[entry.type]);
    addText('分類', entry.category || '未分類');
    addText('標籤', entry.tags.join('、') || '—');
    meta.append(element('dt', '來源文字'), element('dd', entry.source || '—', 'source-note'));
    if (entry.url) {
      const link = element('a', entry.url);
      link.href = entry.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      const cell = element('dd');
      cell.append(link);
      meta.append(element('dt', '來源連結（另開分頁）'), cell);
    }
    addText('建立時間', timeFormat.format(new Date(entry.createdAt)));
    addText('更新時間', timeFormat.format(new Date(entry.updatedAt)));
    addText('條目識別碼', entry.id);
    byId('library-content').textContent = entry.content;
    const revisions = byId('library-revisions');
    replaceItems(revisions, entry.revisions, revision => element('li',
      timeFormat.format(new Date(revision.at)) + '　修改 ' + revision.changed.map(key => labels[key]).join('、')));
    revisions.prepend(element('li', timeFormat.format(new Date(entry.createdAt)) + '　建立條目'));
    byId('library-history').open = false;
  }

  async function openDetail(id, trigger) {
    const generation = ++detailRequest;
    triggerId = id;
    detailTrigger = trigger;
    if (trigger) close.textContent = '返回搜尋結果';
    heading.textContent = '條目詳情';
    detail.hidden = true;
    form.hidden = true;
    setError('', 'library-dialog-error');
    dialogStatus.textContent = '讀取條目中…';
    dialog.showModal();
    heading.focus();
    try {
      const entry = await requestEntry(id);
      if (dialog.open && generation === detailRequest) showDetail(entry);
    } catch (error) {
      if (!dialog.open || generation !== detailRequest) return;
      dialogStatus.textContent = '';
      setError(error.message, 'library-dialog-error');
      if (error.status === 404) void refresh();
    }
  }

  function showForm(entry, draft, researchName) {
    selected = entry;
    heading.textContent = draft ? '預覽圖書館學習筆記' : entry ? '編輯條目' : '新增條目';
    detail.hidden = true;
    dialogStatus.textContent = draft ? '來源研究「' + researchName + '」' : '';
    setError('', 'library-dialog-error');
    form.reset();
    for (const field of form.querySelectorAll('[aria-errormessage]')) {
      field.removeAttribute('aria-invalid');
      field.removeAttribute('aria-errormessage');
    }
    type.disabled = Boolean(draft);
    const values = draft ?? entry;
    if (values) {
      for (const key of Object.keys(labels)) form.elements.namedItem(key).value = key === 'tags'
        ? values.tags.join(', ') : values[key];
    }
    form.hidden = false;
    if (!dialog.open) dialog.showModal();
    if (draft) {
      if (checkDraftLengths(form, dialogError, setError)) heading.focus();
      return;
    }
    form.elements.namedItem('title').focus();
  }

  add.addEventListener('click', () => {
    triggerId = undefined;
    showForm();
  });
  readDetails.addEventListener('click', () => {
    returnFocus = readDetails;
    void openDetail(readId);
  });
  importer.addEventListener('change', async () => {
    const file = importer.files[0];
    importer.value = '';
    if (!file) return;
    try {
      if (file.size > 256 * 1024) throw new Error('單一匯入檔案最多 256 KiB。');
      const draft = readLibraryImport(file.name, await file.text());
      if (!importer.getClientRects().length || dialog.open) return;
      returnFocus = importer;
      triggerId = undefined;
      showForm(undefined, draft, '');
      heading.textContent = '預覽匯入條目';
      dialogStatus.textContent = '來源檔案「' + file.name + '」。儲存後會建立新條目。';
      type.disabled = false;
    } catch (error) {
      setError(error.message, 'library-error');
    }
  });
  byId('library-export').addEventListener('click', () => {
    if (!selected) return;
    const entry = Object.fromEntries(Object.keys(labels).map(key => [key, selected[key]]));
    const url = URL.createObjectURL(new Blob([JSON.stringify({ format: 'guild-library-entry-v1', entry }, null, 2)],
      { type: 'application/json' }));
    const link = element('a');
    link.href = url;
    link.download = 'guild-library-' + selected.id + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  byId('library-edit').addEventListener('click', () => showForm(selected));
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => {
    if (saving) event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    (returnFocus ?? detailTrigger ?? (triggerId && entryButton(triggerId) || add)).focus();
    returnFocus = undefined;
    detailTrigger = undefined;
    close.textContent = '關閉';
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || form.hidden || !dialog.open) return;
    if (type.disabled && !checkDraftLengths(form, dialogError, setError)) return;
    const input = Object.fromEntries(new FormData(form));
    if (type.disabled) input.type = type.value;
    input.tags = input.tags.split(/[,，]/).map(value => value.trim()).filter(Boolean);
    const previous = selected;
    const action = previous
      ? { action: 'update', id: previous.id, expectedUpdatedAt: previous.updatedAt }
      : { action: 'create' };
    saving = close.disabled = fieldset.disabled = true;
    setError('', 'library-dialog-error');
    try {
      const saved = await request('/api/library', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...action, ...input })
      });
      await refresh();
      if (saved.id === readId) renderReading(saved);
      showDetail(saved, previous?.updatedAt === saved.updatedAt ? '條目沒有變更。' : '已儲存條目。');
      if (returnFocus) close.textContent = returnFocus === readDetails || returnFocus === importer
        ? '返回館藏' : '返回研究詳情';
      heading.focus();
    } catch (error) {
      setError(error.message, 'library-dialog-error');
      byId('library-dialog-error').focus();
    } finally {
      saving = close.disabled = fieldset.disabled = false;
    }
  });
  search.addEventListener('input', renderList);
  category.addEventListener('change', renderList);
  tag.addEventListener('change', renderList);
  clear.addEventListener('click', () => {
    search.value = category.value = tag.value = '';
    renderList();
    search.focus();
  });
  return {
    refresh,
    openDetail,
    openTransfer(draft, researchName, trigger) {
      returnFocus = trigger;
      close.textContent = '取消';
      showForm(undefined, draft, researchName);
    }
  };
}
