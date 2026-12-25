import { filterEntries } from './library.js';
import { filterResources } from './resources.js';
import { filterResearch } from './research.js';

const filterNames = (entries, { query }) => {
  const normalized = query.normalize('NFKC').toLowerCase();
  return entries.filter(entry => entry.name.normalize('NFKC').toLowerCase().includes(normalized));
};

export function setupGlobalSearch({ byId, request, element, button, library, resources, research, route }) {
  const form = byId('global-search-form');
  const input = byId('global-search-query');
  const prompt = byId('global-search-prompt');
  const results = byId('global-search-results');
  const sources = [
    { place: '圖書館', path: '/api/library', filter: filterEntries, field: 'title', open: library.openDetail },
    { place: '倉庫', path: '/api/warehouse/resources', filter: filterResources, field: 'name', open: resources.openDetail },
    { place: '礦山', path: '/api/mine/research', filter: filterResearch, field: 'name', open: research.openSource },
    { place: '鐵匠鋪', path: '/api/forge/production', filter: filterNames, field: 'name', key: 'researchId',
      open: id => route('/?' + new URLSearchParams({ view: 'forge', tab: 'production', item: id })) },
    { place: '排程', path: '/api/schedules', filter: filterNames, field: 'name',
      open: id => route('/?' + new URLSearchParams({ view: 'schedules', 'pending-item': id })) }
  ];
  let activeController;

  async function load(source, query, signal) {
    const panel = element('section', undefined, 'panel');
    const header = element('div', undefined, 'section-heading');
    const heading = element('h2', source.place);
    heading.id = 'search-results' + source.path.replaceAll('/', '-');
    panel.setAttribute('aria-labelledby', heading.id);
    header.append(heading);
    const status = element('p', '讀取' + source.place + '中…', 'empty');
    status.setAttribute('role', 'status');
    const error = element('p', undefined, 'error');
    error.setAttribute('role', 'alert');
    error.hidden = true;
    const list = element('ul', undefined, 'items');
    panel.append(header, status, error, list);
    results.append(panel);

    try {
      const entries = await request(source.path, { signal });
      if (signal.aborted) return;
      const matches = source.filter(entries, { query });
      const rows = document.createDocumentFragment();
      for (const entry of matches) {
        const row = element('li', undefined, 'item');
        const name = entry[source.field];
        const control = button(name, () => source.open(entry[source.key ?? 'id'], control, '返回搜尋結果'), 'quiet library-title');
        control.setAttribute('aria-label', source.place + '：' + name);
        row.append(control);
        rows.append(row);
      }
      list.append(rows);
      status.textContent = matches.length ? '找到 ' + matches.length + ' 筆' : '沒有符合的項目。';
    } catch {
      if (signal.aborted) return;
      status.hidden = true;
      error.hidden = false;
      error.textContent = '無法讀取' + source.place + '。請重新搜尋。';
    }
  }

  function clear() {
    activeController?.abort();
    results.hidden = true;
    results.replaceChildren();
    prompt.hidden = true;
  }

  function search() {
    clear();
    const query = input.value.trim();
    if (!query) {
      prompt.textContent = '請輸入搜尋關鍵字。';
      prompt.hidden = false;
      input.focus();
      return;
    }
    activeController = new AbortController();
    results.hidden = false;
    return Promise.all(sources.map(source => load(source, query, activeController.signal)));
  }

  input.addEventListener('input', clear);
  form.addEventListener('submit', event => {
    event.preventDefault();
    void search();
  });
  return { search, focus: () => input.focus() };
}
