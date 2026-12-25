const uncategorized = '未分類';
const uncategorizedValue = 'uncategorized';
const ratings = Array.from({ length: 10 }, (_, index) => (index + 1) / 2);
const newestFirst = (a, b) => b.createdAt.localeCompare(a.createdAt);
const orders = {
  recent: newestFirst,
  oldest: (a, b) => newestFirst(b, a),
  highest: (a, b) => b.rating - a.rating || newestFirst(a, b),
  lowest: (a, b) => a.rating - b.rating || newestFirst(a, b)
};

export function visibleReviews(reviews, { category, rating, order }) {
  return reviews.filter(review => (category === '' || review.categoryId === category)
    && (rating === '' || review.rating === Number(rating))).reverse().sort(orders[order]);
}

export function setupWarehouse({ byId, request, element, button, setError }) {
  const find = name => byId('warehouse-' + name);
  const editor = find('editor');
  const manager = find('categories');
  const name = find('name');
  const category = find('category');
  const notes = find('notes');
  const categoryName = find('category-name');
  const ratingInput = find('rating-input');
  const categoryFilter = find('category-filter');
  const ratingFilter = find('rating-filter');
  const order = find('sort');
  const clear = find('clear');
  const dateFormat = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'medium' });
  let warehouse;
  let editing;
  let saving = false;
  let revision = 0;

  function options(select, entries) {
    const previous = select.value;
    select.replaceChildren(...entries.map(([value, label]) => new Option(label, value)));
    if (entries.some(([value]) => value === previous)) select.value = previous;
  }

  function star() {
    const item = element('span', undefined, 'warehouse-star');
    const icon = element('span', '★', 'warehouse-star-icon');
    icon.setAttribute('aria-hidden', 'true');
    item.append(icon);
    return item;
  }

  function fillStars(row, score) {
    Array.from(row.children).forEach((item, index) => {
      item.dataset.fill = score >= index + 1 ? 'full' : score > index ? 'half' : 'empty';
    });
  }

  function renderRating() {
    const selected = ratingInput.querySelector(':checked');
    fillStars(ratingInput, Number(selected?.value ?? 0));
    find('rating-value').textContent = (selected?.value ?? '—') + ' / 5';
    return selected;
  }

  for (let index = 0; index < 5; index++) {
    const item = star();
    for (const score of ratings.slice(index * 2, index * 2 + 2)) {
      const radio = element('input');
      radio.type = 'radio';
      radio.name = 'warehouse-stars';
      radio.value = String(score);
      radio.required = true;
      radio.setAttribute('aria-label', score + ' 星');
      const hit = element('label', undefined, 'warehouse-star-hit');
      hit.append(radio);
      item.append(hit);
    }
    ratingInput.append(item);
  }
  ratingInput.addEventListener('change', () => {
    for (const radio of ratingInput.querySelectorAll('[aria-invalid]')) radio.removeAttribute('aria-invalid');
    renderRating();
  });
  options(ratingFilter, [['', '全部星等'], ...ratings.map(score => [String(score), score + ' 星'])]);

  const filters = () => ({
    category: categoryFilter.value === uncategorizedValue ? null : categoryFilter.value,
    rating: ratingFilter.value,
    order: order.value
  });

  function renderList() {
    if (!warehouse) return;
    const names = new Map(warehouse.categories.map(entry => [entry.id, entry.name]));
    const visible = visibleReviews(warehouse.reviews, filters());
    clear.disabled = !categoryFilter.value && !ratingFilter.value;
    find('empty').textContent = visible.length ? '' : '沒有符合條件的評價';
    find('list').replaceChildren(...visible.map(review => {
      const item = element('li', undefined, 'item');
      const body = element('div', undefined, 'item-body');
      const details = element('div', undefined, 'warehouse-review-meta');
      const date = element('time', dateFormat.format(new Date(review.createdAt)));
      date.dateTime = review.createdAt;
      const stars = element('span', undefined, 'warehouse-stars');
      stars.setAttribute('aria-hidden', 'true');
      for (let index = 0; index < 5; index++) stars.append(star());
      fillStars(stars, review.rating);
      const score = element('span', review.rating + ' / 5', 'gold numeric');
      score.setAttribute('aria-label', review.rating + ' 星，滿分 5 星');
      details.append(element('span', names.get(review.categoryId) ?? uncategorized), date, stars, score);
      body.append(element('h3', review.name, 'item-name'), details);
      if (review.notes) body.append(element('p', review.notes, 'item-note'));
      const edit = button('編輯', () => openEditor(review));
      edit.dataset.reviewId = review.id;
      edit.setAttribute('aria-label', '編輯「' + review.name + '」');
      const actions = element('div', undefined, 'item-controls');
      const remove = button('刪除', async () => {
        if (!window.confirm('刪除「' + review.name + '」的評價？')) return;
        if (await write(null, { action: 'review.delete', id: review.id })) {
          find('feedback').textContent = '已刪除評價。';
          find('add').focus();
        }
      }, 'quiet danger');
      remove.setAttribute('aria-label', '刪除評價「' + review.name + '」');
      actions.append(edit, remove);
      item.append(body, actions);
      return item;
    }));
  }

  function renderReviewCategories() {
    const entries = [['', '請選擇分類']];
    if (editing?.categoryId === null) entries.push([uncategorizedValue, uncategorized]);
    for (const entry of warehouse.categories) entries.push([entry.id, entry.name]);
    options(category, entries);
  }

  function renderCategories() {
    const counts = new Map();
    for (const review of warehouse.reviews) {
      counts.set(review.categoryId, (counts.get(review.categoryId) ?? 0) + 1);
    }
    const entries = warehouse.categories.map(entry => [entry.id, entry.name]);
    renderReviewCategories();
    options(categoryFilter, [['', '全部分類'], [uncategorizedValue, uncategorized], ...entries]);
    find('category-list').replaceChildren(...warehouse.categories.map(entry => {
      const count = counts.get(entry.id) ?? 0;
      const item = element('li', undefined, 'item');
      const body = element('div', undefined, 'item-body');
      body.append(element('strong', entry.name, 'item-name'), element('p', count + ' 筆評價', 'muted'));
      const remove = button('刪除', async () => {
        if (count > 0 && !window.confirm('刪除「' + entry.name + '」後，' + count + ' 筆評價將移到「未分類」。確定刪除？')) return;
        find('categories-feedback').textContent = '';
        const result = await write('categories', { action: 'category.delete', id: entry.id, expectedCount: count });
        if (result) find('categories-feedback').textContent = '已刪除「' + entry.name + '」。';
        categoryName.focus();
      }, 'danger');
      remove.setAttribute('aria-label', '刪除「' + entry.name + '」');
      item.append(body, remove);
      return item;
    }));
    find('manage').disabled = false;
    find('add').disabled = false;
  }

  function apply(data) {
    warehouse = data;
    renderCategories();
    renderList();
  }

  async function refresh() {
    if (saving) return;
    const version = ++revision;
    setError('', 'warehouse-error');
    if (!warehouse) find('empty').textContent = '正在載入評價…';
    try {
      const data = await request('/api/warehouse');
      if (revision === version) apply(data);
    } catch (error) {
      if (revision !== version) return;
      if (!warehouse) find('empty').textContent = '';
      setError(error.message, 'warehouse-error');
    }
  }

  async function write(dialog, input) {
    if (saving) return;
    saving = true;
    revision++;
    const target = dialog ? 'warehouse-' + dialog + '-error' : 'warehouse-error';
    const fields = dialog && find(dialog === 'editor' ? 'review-fields' : 'category-fields');
    const close = dialog && find(dialog + '-close');
    if (dialog) fields.disabled = close.disabled = true;
    for (const remove of find('category-list').querySelectorAll('button')) remove.disabled = true;
    setError('', target);
    let result;
    let stale = false;
    try {
      result = await request('/api/warehouse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input)
      });
      apply(result.warehouse);
      setError('', 'warehouse-error');
    } catch (error) {
      setError(error.message, target);
      stale = error.status === 409;
    } finally {
      if (dialog) fields.disabled = close.disabled = false;
      for (const remove of find('category-list').querySelectorAll('button')) remove.disabled = false;
      saving = false;
    }
    if (stale) {
      await refresh();
      if (!dialog) setError('評價清單已更新，請重新確認。', 'warehouse-error');
    }
    return result;
  }

  for (const dialog of ['editor', 'categories']) {
    find(dialog + '-close').addEventListener('click', () => find(dialog).close());
    find(dialog).addEventListener('cancel', event => {
      if (saving) event.preventDefault();
    });
  }
  for (const field of [name, category]) {
    field.addEventListener('input', () => field.removeAttribute('aria-invalid'));
  }
  for (const select of [categoryFilter, ratingFilter, order]) {
    select.addEventListener('change', () => {
      find('feedback').textContent = '';
      renderList();
    });
  }
  clear.addEventListener('click', () => {
    categoryFilter.value = ratingFilter.value = '';
    find('feedback').textContent = '';
    renderList();
    categoryFilter.focus();
  });

  function openEditor(review) {
    editing = review;
    find('editor-title').textContent = review ? '編輯評價' : '新增評價';
    find('review-form').reset();
    renderReviewCategories();
    if (review) {
      name.value = review.name;
      category.value = review.categoryId ?? uncategorizedValue;
      notes.value = review.notes;
      ratingInput.querySelector('input[value="' + review.rating + '"]').checked = true;
    }
    for (const field of editor.querySelectorAll('[aria-invalid]')) field.removeAttribute('aria-invalid');
    renderRating();
    setError('', 'warehouse-editor-error');
    editor.showModal();
    name.focus();
  }
  find('add').addEventListener('click', () => openEditor());
  editor.addEventListener('close', () => {
    const editButton = editing && find('list').querySelector('button[data-review-id="' + editing.id + '"]');
    (editButton || (editing && !clear.disabled ? clear : find('add'))).focus();
  });
  function openCategories(fromEditor) {
    find('categories-title').textContent = fromEditor ? '新增分類' : '管理分類';
    find('category-list').hidden = fromEditor;
    find('category-form').reset();
    find('categories-feedback').textContent = '';
    setError('', 'warehouse-categories-error');
    manager.showModal();
    categoryName.focus();
  }
  find('manage').addEventListener('click', () => openCategories(false));
  find('editor-category').addEventListener('click', () => openCategories(true));

  find('category-form').addEventListener('submit', async event => {
    event.preventDefault();
    find('categories-feedback').textContent = '';
    const result = await write('categories', { action: 'category.create', name: categoryName.value });
    if (result && editor.open) {
      category.value = result.category.id;
      category.removeAttribute('aria-invalid');
      manager.close();
      category.focus();
      return;
    }
    if (result) {
      categoryName.value = '';
      find('categories-feedback').textContent = '已新增「' + result.category.name + '」。';
    }
    categoryName.focus();
  });

  find('review-form').addEventListener('submit', async event => {
    event.preventDefault();
    const selected = renderRating();
    const missing = [];
    if (!name.value.trim()) missing.push([name, '名稱']);
    if (!category.value) missing.push([category, '分類']);
    if (!selected) missing.push([ratingInput.querySelector('input'), '星等']);
    if (missing.length) {
      for (const [field] of missing) field.setAttribute('aria-invalid', 'true');
      setError('請補填' + missing.map(([, label]) => label).join('、') + '。', 'warehouse-editor-error');
      missing[0][0].focus();
      return;
    }
    const operation = editing ? { action: 'review.update', id: editing.id } : { action: 'review.create' };
    const result = await write('editor', {
      ...operation, name: name.value, categoryId: category.value === uncategorizedValue ? null : category.value,
      rating: Number(selected.value), notes: notes.value
    });
    if (!result) {
      editor.querySelector('button[type="submit"]').focus();
      return;
    }
    editor.close();
    const visible = visibleReviews([result.review], filters()).length > 0;
    const message = editing ? '已更新評價。' : '已儲存評價。';
    find('feedback').textContent = visible ? message : message + '這筆評價不符合目前的篩選條件，清除篩選即可查看。';
  });

  return { refresh };
}
