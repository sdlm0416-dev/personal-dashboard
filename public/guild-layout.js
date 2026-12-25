import { prepareLayoutImage, readLayoutImages, removeLayoutImage, saveLayoutImage } from './guild-layout-images.js';
import { readFontList, setupGuildFonts, validFontId } from './guild-fonts.js';

const version = 1;
const backgroundId = '$background';
const labelImageRoom = '$label-images';
const labelImageKey = /^label-[a-f0-9]{64}$/;
const importLimit = 128 * 1024;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const round = value => Math.round(value * 10) / 10;
const normalizeOpacity = value => Number.isFinite(value) ? Math.round(clamp(value, 0, 1) * 100) / 100 : 1;
export const defaultLabelWidth = 176;
const storageKey = room => 'personal-dashboard:guild-layout:' + room + ':v' + version;
const defaultStorageKey = room => 'personal-dashboard:guild-layout-default:' + room + ':v' + version;
const layoutEnvelope = (room, items, menuFont) => ({ version, scene: room, items, menuFont });
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validMenuFont = value => value === 'follow-label' || validFontId(value);

function layoutDraft(data, scene, defaults) {
  if (data?.version !== version || data.scene !== scene) return {};
  const draft = {};
  for (const [id, base] of Object.entries(defaults)) {
    const item = data.items?.[id];
    if (!item || ![item.x, item.y, item.scale, item.opacity].every(Number.isFinite)) continue;
    const scale = round(clamp(item.scale, .7, 1.4));
    // Convert the removed placement preset to an offset when reading an older draft.
    const legacyOffset = item.below === true
      ? Math.max(5, (base.areaBottom - base.y) * scale) - (base.labelY - base.y) * scale : 0;
    const labelOnly = base.object && item.labelOnly === true;
    draft[id] = {
      x: round(clamp(item.x, base.minX, 100 - base.minX)),
      y: round(clamp(item.y, base.minY, 100 - base.bottom)),
      scale,
      opacity: round(clamp(item.opacity, .5, 1)),
      labelVisible: labelOnly || item.labelVisible !== false || (base.object && item.objectVisible === false),
      objectVisible: base.object ? item.objectVisible !== false : undefined,
      labelOnly,
      labelOffset: round(clamp((Number.isFinite(item.labelOffset) ? item.labelOffset : 0) + legacyOffset, -20, 20)),
      labelDirection: item.labelDirection === 'vertical' ? 'vertical' : 'horizontal',
      labelWidth: Number.isFinite(item.labelWidth) ? Math.round(clamp(item.labelWidth, 44, 320)) : defaultLabelWidth,
      labelWrap: item.labelWrap !== false,
      layer: Number.isFinite(item.layer) ? Math.round(clamp(item.layer, -10, 10)) : 0,
      fontId: validFontId(item.fontId) ? item.fontId : 'system',
      labelImageId: typeof item.labelImageId === 'string' && labelImageKey.test(item.labelImageId) ? item.labelImageId : '',
      labelImageVisible: item.labelImageVisible !== false,
      labelTextOpacity: normalizeOpacity(item.labelTextOpacity),
      labelImageOpacity: normalizeOpacity(item.labelImageOpacity),
      label: typeof item.label === 'string' && item.label.trim() ? item.label.trim().slice(0, 48) : base.label
    };
  }
  return draft;
}

function dragPosition(start, offset, frame) {
  return {
    x: start.x + offset.x / frame.width * 100,
    y: start.y + offset.y / frame.height * 100
  };
}

function decodeImport(text, getImportRoom) {
  if (!text.trim()) throw new Error('請貼上排版 JSON 或選取 JSON 檔案。');
  if (text.length > importLimit || new TextEncoder().encode(text).byteLength > importLimit) {
    throw new Error('排版 JSON 大小不得超過 128 KB。');
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('無法讀取 JSON，請確認已完整複製匯出的內容。');
  }
  if (!isRecord(data) || data.version !== version) throw new Error('不支援這份排版 JSON 的版本。');
  const room = typeof data.scene === 'string' ? getImportRoom(data.scene) : undefined;
  if (!room) throw new Error('這份 JSON 未指定工作台支援的場景。');
  // Older library exports include a hotspot that is now a mentor dialogue action.
  if (data.scene === 'library' && isRecord(data.items)) delete data.items['tarot-table'];
  if (data.scene === 'hall' && isRecord(data.items)) delete data.items['library-shelf'];
  if (data.scene === 'office' && isRecord(data.items)) delete data.items['pending-board'];
  if (!isRecord(data.items) || !Object.keys(data.items).length) throw new Error('這份 JSON 沒有可匯入的排版項目。');
  for (const [id, item] of Object.entries(data.items)) {
    const base = Object.hasOwn(room.defaults, id) && room.defaults[id];
    if (!base) throw new Error('排版項目「' + id.slice(0, 48) + '」不屬於指定場景。');
    if (!isRecord(item)
      || ![item.x, item.y, item.scale, item.opacity].every(Number.isFinite)
      || ['labelOffset', 'labelWidth', 'layer', 'labelTextOpacity', 'labelImageOpacity'].some(field => Object.hasOwn(item, field) && !Number.isFinite(item[field]))
      || ['below', 'labelVisible', 'objectVisible', 'labelOnly', 'labelWrap', 'labelImageVisible'].some(field => Object.hasOwn(item, field) && typeof item[field] !== 'boolean')
      || (Object.hasOwn(item, 'labelImageId') && item.labelImageId !== '' && !(typeof item.labelImageId === 'string' && labelImageKey.test(item.labelImageId)))
      || (Object.hasOwn(item, 'labelDirection') && !['horizontal', 'vertical'].includes(item.labelDirection))
      || (Object.hasOwn(item, 'fontId') && !validFontId(item.fontId))
      || (Object.hasOwn(item, 'label') && typeof item.label !== 'string')) {
      throw new Error(base.description + '的排版欄位格式有誤。');
    }
  }
  if (data.menuFont !== undefined && !validMenuFont(data.menuFont)) throw new Error('功能選單字型格式有誤。');
  return { room: data.scene, title: room.title, defaults: room.defaults, items: layoutDraft(data, data.scene, room.defaults),
    menuFont: data.menuFont, fonts: readFontList(data.fonts === undefined ? [] : data.fonts) };
}

function readDraft(room, defaults) {
  const text = localStorage.getItem(storageKey(room));
  try {
    const data = JSON.parse(text);
    const menuFont = data?.scene === room && data.version === version && validMenuFont(data.menuFont) ? data.menuFont : 'system';
    return { items: layoutDraft(data, room, defaults), menuFont };
  } catch {
    return { items: {}, menuFont: 'system' };
  }
}

function readSavedDefault(room, defaults) {
  const raw = localStorage.getItem(defaultStorageKey(room));
  if (raw === null) return undefined;
  const saved = JSON.parse(raw);
  const items = layoutDraft(saved, room, defaults);
  if (!Object.keys(items).length || !validMenuFont(saved?.menuFont)) throw new Error('無法讀取自訂預設配置。');
  return layoutEnvelope(room, items, saved.menuFont);
}

export function setupSceneLayout({ byId, plane, list, toggle, repaint, repaintBackground, repaintMenus, getImportRoom, roomIds }) {
  const button = byId('scene-layout-toggle');
  const panel = byId('scene-layout');
  const stage = panel.parentElement;
  const selected = byId('scene-layout-item');
  const handles = byId('scene-layout-handles');
  const fallback = byId('scene-layout-json');
  const status = byId('scene-layout-status');
  const imageSettings = byId('scene-layout-image-settings');
  const imageUpload = byId('scene-layout-image-upload');
  const imageRestore = byId('scene-layout-image-restore');
  const backgroundUpload = byId('scene-layout-background-upload');
  const backgroundRestore = byId('scene-layout-background-restore');
  const importPane = byId('scene-layout-import');
  const importText = byId('scene-layout-import-text');
  const importFile = byId('scene-layout-import-file');
  const importApply = byId('scene-layout-import-apply');
  const importStatus = byId('scene-layout-import-status');
  const defaultStatus = byId('scene-layout-default-status');
  const fontSelect = byId('scene-layout-font');
  const fontScope = byId('scene-layout-font-scope');
  const menuFontSelect = byId('scene-layout-menu-font');
  const fontList = byId('scene-layout-font-list');
  const fontFile = byId('scene-layout-font-file');
  const fontName = byId('scene-layout-font-name');
  const fontDelete = byId('scene-layout-font-delete');
  const fontStatus = byId('scene-layout-font-status');
  const labelImageSelect = byId('scene-layout-label-image-select');
  const labelImageUpload = byId('scene-layout-label-image-upload');
  const labelImageDelete = byId('scene-layout-label-image-delete');
  const labelImageStatus = byId('scene-layout-label-image-status');
  const labelImages = new Map();
  let labelImagesBusy = true;
  let missingLabelImageOption;
  const inputs = [...panel.querySelectorAll('[data-layout-field]')];
  let scene;
  let defaults = {};
  let draft = {};
  let menuFont = 'system';
  let drag;
  let imageContext;
  let imageQueue = Promise.resolve();
  let importRead = 0;

  const envelope = items => layoutEnvelope(scene, items, menuFont);
  const get = id => draft[id] ?? defaults[id];
  const active = () => !panel.hidden;
  const announce = message => { status.textContent = message; };
  const fonts = setupGuildFonts(refreshFonts);

  function refreshFonts(notify = true) {
    const choice = fontList.value;
    const entries = fonts.entries();
    function options() {
      return entries.map(entry => new Option(entry.name + (fonts.available(entry.id) ? '' : '（需重新匯入字型檔）'), entry.id));
    }
    fontSelect.replaceChildren(new Option('系統預設', 'system'), ...options());
    menuFontSelect.replaceChildren(new Option('系統預設', 'system'), new Option('跟隨入口標籤', 'follow-label'), ...options());
    fontList.replaceChildren(new Option('選擇自訂字型', ''), ...options());
    fontList.value = fonts.has(choice) ? choice : '';
    fontDelete.disabled = !fontList.value;
    refreshFontValues();
    if (notify) {
      repaint();
      repaintMenus();
    }
  }

  function refreshFontValues() {
    fontSelect.value = effectiveFont(get(selected.value)?.fontId);
    menuFontSelect.value = menuFont === 'follow-label' ? menuFont : effectiveFont(menuFont);
  }

  function effectiveFont(id) {
    return fonts.has(id) ? id : 'system';
  }
  refreshFonts(false);

  function refreshLabelImageChoice() {
    const id = get(selected.value)?.labelImageId ?? '';
    if (missingLabelImageOption?.value !== id || labelImages.has(id)) {
      missingLabelImageOption?.remove();
      missingLabelImageOption = undefined;
    }
    if (id && !labelImages.has(id) && !missingLabelImageOption) {
      missingLabelImageOption = new Option('此瀏覽器尚未匯入所選圖片', id);
      labelImageSelect.add(missingLabelImageOption);
    }
    labelImageSelect.value = id;
    labelImageUpload.disabled = labelImagesBusy;
    labelImageDelete.disabled = labelImagesBusy || !labelImages.has(id);
  }

  function refreshLabelImages() {
    labelImageSelect.replaceChildren(new Option('原本標籤樣式', ''), ...Array.from(labelImages,
      ([id, { name }]) => new Option(name, id)));
    missingLabelImageOption = undefined;
    refreshLabelImageChoice();
  }

  void (async () => {
    try {
      for (const { id, image, name } of await readLayoutImages(labelImageRoom)) {
        const picture = await createImageBitmap(image).catch(() => undefined);
        if (picture) labelImages.set(id, { name: name || '自訂標籤圖片', picture });
      }
    } catch {
      labelImageStatus.textContent = '無法讀取瀏覽器中的標籤圖片。';
    } finally {
      labelImagesBusy = false;
      refreshLabelImages();
      repaint();
    }
  })();

  function queueImageJob(work) {
    const job = imageQueue.then(work);
    imageQueue = job.catch(() => {});
    return job;
  }

  function refreshImageControls() {
    const id = selected.value;
    imageSettings.hidden = !defaults[id]?.object;
    imageUpload.disabled = backgroundUpload.disabled = !imageContext || imageContext.busy;
    imageRestore.disabled = imageUpload.disabled || !imageContext?.pictures.has(id);
    backgroundRestore.disabled = backgroundUpload.disabled || !imageContext?.pictures.has(backgroundId);
  }

  function releaseImages() {
    for (const picture of imageContext?.pictures.values() ?? []) picture.close();
    imageContext = undefined;
  }

  function replacePicture(context, id, picture) {
    if (imageContext !== context) {
      picture?.close();
      return;
    }
    context.pictures.get(id)?.close();
    if (picture) context.pictures.set(id, picture);
    else context.pictures.delete(id);
    refreshImageControls();
    if (id === backgroundId) repaintBackground();
    else repaint();
  }

  function loadPictures(context, roomDefaults) {
    queueImageJob(async () => {
      if (imageContext !== context) return;
      const rows = await readLayoutImages(context.room);
      for (const { id, image } of rows) {
        if (imageContext !== context) return;
        if (id !== backgroundId && !roomDefaults[id]?.object) continue;
        const picture = await createImageBitmap(image).catch(() => undefined);
        if (picture) replacePicture(context, id, picture);
      }
    }).catch(() => {
      if (imageContext === context && active()) announce('目前無法讀取已儲存的場景背景或物件圖片。');
    });
  }

  function persist() {
    try {
      localStorage.setItem(storageKey(scene), JSON.stringify(envelope(draft)));
      announce('已儲存此瀏覽器的排版草稿。');
    } catch {
      announce('瀏覽器無法儲存草稿，請匯出 JSON。');
    }
  }

  function paint() {
    for (const target of handles.children) {
      const id = target.value;
      const item = get(id);
      target.style.setProperty('--x', item.x + '%');
      target.style.setProperty('--y', item.y + '%');
      target.setAttribute('aria-pressed', String(id === selected.value));
      target.setAttribute('aria-label', defaults[id].description);
    }
    for (const input of inputs) {
      const value = get(selected.value)[input.dataset.layoutField];
      if (input.type === 'checkbox') input.checked = value;
      else input.value = String(value);
    }
    refreshFontValues();
    refreshLabelImageChoice();
    refreshImageControls();
    repaint();
    repaintMenus();
  }

  function update(id, changes) {
    draft = layoutDraft(envelope({ ...draft, [id]: { ...get(id), ...changes } }), scene, defaults);
    paint();
  }

  function createHandle(id, base) {
    const target = document.createElement('button');
    target.type = 'button';
    target.value = id;
    target.className = 'scene-layout-handle';
    target.textContent = base.label;
    target.addEventListener('click', () => {
      selected.value = id;
      paint();
    });
    target.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0) return;
      target.setPointerCapture(event.pointerId);
      selected.value = id;
      drag = { id, target, pointer: event.pointerId, start: get(id), x: event.clientX, y: event.clientY };
      paint();
    });
    target.addEventListener('pointermove', event => {
      if (drag?.pointer !== event.pointerId || drag.target !== target) return;
      const frame = plane.getBoundingClientRect();
      if (!frame.width || !frame.height) return;
      drag.moved = true;
      update(id, dragPosition(drag.start, { x: event.clientX - drag.x, y: event.clientY - drag.y }, frame));
    });
    target.addEventListener('lostpointercapture', () => {
      if (drag?.target !== target) return;
      if (drag.moved) persist();
      drag = undefined;
    });
    return target;
  }

  function setActive(open) {
    if (!open && drag?.target.hasPointerCapture(drag.pointer)) {
      drag.target.releasePointerCapture(drag.pointer);
    }
    if (!open && drag?.moved) persist();
    drag = undefined;
    panel.hidden = handles.hidden = !open;
    list.inert = open;
    toggle.inert = open;
    button.setAttribute('aria-expanded', String(open));
    if (!open) fallback.hidden = true;
    if (open) {
      announce('');
      paint();
      selected.focus();
    }
  }
  button.addEventListener('click', () => setActive(!active()));
  function closeOnEscape(event) {
    if (event.key !== 'Escape' || !active()) return;
    event.preventDefault();
    event.stopPropagation();
    setActive(false);
    button.focus();
  }
  stage.addEventListener('keydown', closeOnEscape);
  button.addEventListener('keydown', closeOnEscape);
  selected.addEventListener('change', paint);
  labelImageSelect.addEventListener('change', () => {
    update(selected.value, { labelImageId: labelImageSelect.value });
    persist();
  });

  async function changeLabelImages(work) {
    if (labelImagesBusy) return;
    labelImagesBusy = true;
    refreshLabelImageChoice();
    try {
      labelImageStatus.textContent = await work();
    } catch (error) {
      labelImageStatus.textContent = error.message || '無法變更標籤圖片。';
    } finally {
      labelImagesBusy = false;
      refreshLabelImages();
      repaint();
    }
  }

  labelImageUpload.addEventListener('change', () => {
    const file = labelImageUpload.files[0];
    labelImageUpload.value = '';
    if (!file) return;
    const id = selected.value;
    const room = scene;
    void changeLabelImages(async () => {
      const image = await prepareLayoutImage(file, { iconSize: 128 });
      const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
      const key = 'label-' + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
      const name = file.name.slice(0, 100);
      const picture = await createImageBitmap(image);
      try {
        await saveLayoutImage(labelImageRoom, key, image, name);
      } catch {
        picture.close();
        throw new Error('瀏覽器無法儲存標籤圖片。');
      }
      labelImages.get(key)?.picture.close();
      labelImages.set(key, { name, picture });
      refreshLabelImages();
      if (scene === room && selected.value === id) {
        update(id, { labelImageId: key, labelImageVisible: true });
        persist();
      }
      return '已匯入標籤圖片。';
    });
  });

  labelImageDelete.addEventListener('click', () => {
    const key = labelImageSelect.value;
    if (!labelImages.has(key) || !window.confirm('刪除此標籤圖片？使用中的標籤將恢復原本樣式。')) return;
    void changeLabelImages(async () => {
      await removeLayoutImage(labelImageRoom, key);
      labelImages.get(key)?.picture.close();
      labelImages.delete(key);
      for (const room of roomIds) {
        const current = room === scene;
        const previous = current ? { items: draft, menuFont } : readDraft(room, getImportRoom(room).defaults);
        const matches = Object.values(previous.items).filter(item => item.labelImageId === key);
        if (!matches.length) continue;
        for (const item of matches) item.labelImageId = '';
        localStorage.setItem(storageKey(room), JSON.stringify(layoutEnvelope(room, previous.items, previous.menuFont)));
      }
      if (active()) paint();
      return '已刪除標籤圖片。';
    });
  });

  fontList.addEventListener('change', () => { fontDelete.disabled = !fontList.value; });
  fontSelect.addEventListener('change', () => {
    update(selected.value, { fontId: fontSelect.value });
    persist();
  });
  menuFontSelect.addEventListener('change', () => {
    menuFont = menuFontSelect.value;
    repaintMenus();
    persist();
  });
  byId('scene-layout-font-apply-all').addEventListener('click', () => {
    const fontId = fontSelect.value;
    const rooms = fontScope.value === 'all' ? roomIds : [scene];
    const written = [];
    let currentItems;
    try {
      for (const room of rooms) {
        const current = room === scene;
        const base = getImportRoom(room).defaults;
        const previous = current ? { items: draft, menuFont } : readDraft(room, base);
        const items = Object.fromEntries(Object.entries(base).map(([id, fallback]) => [
          id, { ...(previous.items[id] ?? fallback), fontId }
        ]));
        const snapshot = layoutEnvelope(room, items, previous.menuFont);
        const next = layoutDraft(snapshot, room, base);
        const key = storageKey(room);
        const original = localStorage.getItem(key);
        localStorage.setItem(key, JSON.stringify(layoutEnvelope(room, next, previous.menuFont)));
        written.push({ key, original });
        if (current) currentItems = next;
      }
    } catch {
      for (const { key, original } of written.reverse()) {
        try {
          if (original === null) localStorage.removeItem(key);
          else localStorage.setItem(key, original);
        } catch { /* The status also covers storage failures during restoration. */ }
      }
      announce('瀏覽器未能完成批次儲存，請重新整理後確認套用範圍。');
      return;
    }
    draft = currentItems;
    paint();
    announce(rooms.length === 1 ? '已套用至本場景全部標籤。' : '已套用至八個場景的全部標籤。');
  });

  byId('scene-layout-font-add').addEventListener('click', () => {
    try {
      fonts.addLocal(fontName.value.trim());
      fontName.value = '';
      fontStatus.textContent = '已加入本機字型名稱。';
    } catch (error) {
      fontStatus.textContent = error.message;
    }
  });
  fontFile.addEventListener('change', async () => {
    const file = fontFile.files[0];
    fontFile.value = '';
    if (!file) return;
    fontFile.disabled = true;
    fontStatus.textContent = '正在載入字型。';
    try {
      await fonts.addFile(file);
      fontStatus.textContent = '已匯入字型，可從字型選單選用。';
    } catch (error) {
      fontStatus.textContent = error.message || '無法儲存字型。';
    } finally {
      fontFile.disabled = false;
    }
  });

  function resetFontReferences(id) {
    for (const room of roomIds) {
      const current = room === scene;
      const previous = current ? { items: draft, menuFont } : readDraft(room, getImportRoom(room).defaults);
      const matches = Object.values(previous.items).filter(item => item.fontId === id);
      if (!matches.length && previous.menuFont !== id) continue;
      for (const item of matches) item.fontId = 'system';
      const nextMenu = previous.menuFont === id ? 'system' : previous.menuFont;
      if (current) menuFont = nextMenu;
      localStorage.setItem(storageKey(room), JSON.stringify(layoutEnvelope(room, previous.items, nextMenu)));
    }
    if (defaults[selected.value]) paint();
  }

  fontDelete.addEventListener('click', async () => {
    const id = fontList.value;
    if (!fonts.has(id) || !window.confirm('刪除此字型？使用中的標籤與功能選單會切換為系統預設。')) return;
    fontDelete.disabled = true;
    try {
      await fonts.remove(id);
      resetFontReferences(id);
      fontStatus.textContent = '已刪除字型。';
    } catch {
      if (!fonts.has(id)) {
        try { resetFontReferences(id); } catch { /* Display still falls back to the default font. */ }
      }
      fontStatus.textContent = fonts.has(id) ? '無法刪除字型。' : '已切換為預設字型，部分瀏覽器資料未能更新。';
    } finally {
      fontDelete.disabled = !fontList.value;
    }
  });
  for (const input of inputs) {
    input.addEventListener('change', () => {
      const field = input.dataset.layoutField;
      const value = input.type === 'number' ? input.valueAsNumber
        : input.type === 'checkbox' ? input.checked : input.value;
      const id = selected.value;
      const current = get(id);
      const changes = { [field]: typeof value === 'number' && !Number.isFinite(value) ? current[field] : value };
      if (defaults[id].object && field === 'labelVisible' && !value) {
        if (!current.objectVisible) changes.objectVisible = true;
        if (current.labelOnly) changes.labelOnly = false;
      }
      update(id, changes);
      persist();
    });
  }
  async function changePicture(id, work) {
    const context = imageContext;
    if (!context || context.busy || (id !== backgroundId && !defaults[id]?.object)) return;
    context.busy = true;
    refreshImageControls();
    try {
      const message = await queueImageJob(() => work(context));
      if (imageContext === context && active()) announce(message);
    } catch (error) {
      if (imageContext === context && active()) announce(error.message || '目前無法變更圖片。');
    } finally {
      context.busy = false;
      if (imageContext === context) refreshImageControls();
    }
  }

  function uploadPicture(input, id) {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    const background = id === backgroundId;
    void changePicture(id, async context => {
      const image = await prepareLayoutImage(file, { background });
      const picture = await createImageBitmap(image);
      try {
        await saveLayoutImage(context.room, id, image);
      } catch {
        picture.close();
        throw new Error('瀏覽器無法儲存圖片，原圖沒有變更。');
      }
      replacePicture(context, id, picture);
      return background ? '已儲存此房間的場景背景。'
        : '已儲存物件圖片。如畫面只顯示文字，可勾選「顯示物件圖片」。';
    });
  }

  function restorePicture(id) {
    void changePicture(id, async context => {
      await removeLayoutImage(context.room, id);
      replacePicture(context, id);
      return id === backgroundId ? '已恢復此房間的原背景。' : '已恢復此物件的預設圖片。';
    });
  }

  imageUpload.addEventListener('change', () => uploadPicture(imageUpload, selected.value));
  backgroundUpload.addEventListener('change', () => uploadPicture(backgroundUpload, backgroundId));
  imageRestore.addEventListener('click', () => restorePicture(selected.value));
  backgroundRestore.addEventListener('click', () => restorePicture(backgroundId));

  function previewImport() {
    importApply.disabled = true;
    try {
      const { title, items } = decodeImport(importText.value, getImportRoom);
      importStatus.textContent = '將匯入「' + title + '」的 ' + Object.keys(items).length + ' 個排版項目。';
      importApply.disabled = false;
    } catch (error) {
      importStatus.textContent = error.message;
    }
  }

  importText.addEventListener('input', () => {
    importRead++;
    previewImport();
  });
  importFile.addEventListener('change', async () => {
    const file = importFile.files[0];
    importFile.value = '';
    if (!file) return;
    const read = ++importRead;
    importApply.disabled = true;
    importText.value = '';
    if (file.size > importLimit) {
      importStatus.textContent = '排版 JSON 大小不得超過 128 KB。';
      return;
    }
    importStatus.textContent = '正在讀取 JSON。';
    try {
      const text = await file.text();
      if (read !== importRead) return;
      importText.value = text;
      previewImport();
    } catch {
      if (read === importRead) importStatus.textContent = '無法讀取這個 JSON 檔案。';
    }
  });

  importApply.addEventListener('click', () => {
    let imported;
    try {
      imported = decodeImport(importText.value, getImportRoom);
    } catch (error) {
      importStatus.textContent = error.message;
      importApply.disabled = true;
      return;
    }
    const currentRoom = imported.room === scene;
    let nextDraft;
    let nextMenu;
    let rollbackFonts;
    try {
      const previous = currentRoom ? { items: draft, menuFont } : readDraft(imported.room, imported.defaults);
      nextDraft = { ...previous.items, ...imported.items };
      nextMenu = imported.menuFont ?? previous.menuFont;
      rollbackFonts = fonts.merge(imported.fonts);
      localStorage.setItem(storageKey(imported.room), JSON.stringify(layoutEnvelope(imported.room, nextDraft, nextMenu)));
    } catch (error) {
      try { rollbackFonts?.(); } catch { refreshFonts(); }
      importStatus.textContent = error.message?.includes('字型清單') ? error.message : '瀏覽器無法儲存匯入的排版，現有排版仍可使用。';
      return;
    }
    if (currentRoom) {
      draft = nextDraft;
      menuFont = nextMenu;
      paint();
    }
    refreshFonts();
    importStatus.textContent = '已匯入「' + imported.title + '」的排版。'
      + (currentRoom ? '' : '切換至該場景即可查看。');
  });

  function currentSnapshot() {
    const items = Object.fromEntries(Object.keys(defaults).map(id => {
      const item = get(id);
      return [id, { ...item, fontId: effectiveFont(item.fontId) }];
    }));
    const configuredMenu = menuFont === 'follow-label' ? menuFont : effectiveFont(menuFont);
    return layoutEnvelope(scene, layoutDraft(envelope(items), scene, defaults), configuredMenu);
  }

  byId('scene-layout-save-default').addEventListener('click', () => {
    try {
      localStorage.setItem(defaultStorageKey(scene), JSON.stringify(currentSnapshot()));
      defaultStatus.textContent = '已儲存本場景預設。點「還原位置與顯示」即可套用。';
    } catch {
      defaultStatus.textContent = '瀏覽器無法儲存預設配置。';
    }
  });

  byId('scene-layout-reset').addEventListener('click', () => {
    let saved;
    try {
      saved = readSavedDefault(scene, defaults);
      if (saved) localStorage.setItem(storageKey(scene), JSON.stringify(saved));
    } catch {
      defaultStatus.textContent = '無法套用自訂預設，現有配置仍可使用。';
      return;
    }
    fallback.hidden = true;
    if (saved) {
      draft = saved.items;
      menuFont = saved.menuFont;
      paint();
      defaultStatus.textContent = '已套用本場景儲存的預設配置。';
      return;
    }
    const preferences = Object.fromEntries(Object.entries(draft)
      .filter(([, item]) => fonts.has(item.fontId) || item.labelImageId)
      .map(([id, item]) => [id, { ...defaults[id], fontId: item.fontId, labelImageId: item.labelImageId }]));
    draft = layoutDraft(envelope(preferences), scene, defaults);
    paint();
    persist();
  });
  byId('scene-layout-export').addEventListener('click', async () => {
    const exportScene = scene;
    const json = JSON.stringify({ ...currentSnapshot(), fonts: fonts.entries() }, null, 2);
    try {
      await navigator.clipboard.writeText(json);
      if (active() && scene === exportScene) announce('已複製場景排版 JSON。');
    } catch {
      if (!active() || scene !== exportScene) return;
      fallback.value = json;
      fallback.hidden = false;
      fallback.focus();
      fallback.select();
      announce('請手動複製選取的 JSON。');
    }
  });

  return {
    get,
    labelFont: id => fonts.family(get(id)?.fontId),
    labelPicture: id => labelImages.get(id)?.picture,
    menuFamily: id => fonts.family(menuFont === 'follow-label' ? get(id)?.fontId : menuFont),
    picture: id => imageContext?.pictures.get(id),
    background: () => imageContext?.pictures.get(backgroundId),
    configure(nextScene, title, nextDefaults = {}) {
      if (active()) setActive(false);
      releaseImages();
      scene = nextScene;
      defaults = nextDefaults;
      draft = {};
      menuFont = 'system';
      fontScope.value = 'scene';
      importRead++;
      importPane.open = false;
      importText.value = '';
      importStatus.textContent = '';
      defaultStatus.textContent = '';
      importApply.disabled = true;
      const entries = Object.entries(defaults);
      selected.replaceChildren(...entries.map(([id, base]) => new Option(base.description, id)));
      handles.replaceChildren(...entries.map(([id, base]) => createHandle(id, base)));
      if (!entries.length) return;
      imageContext = { room: scene, pictures: new Map(), busy: false };
      loadPictures(imageContext, defaults);
      byId('scene-layout-title').textContent = title + '排版';
      try {
        const saved = readDraft(scene, defaults);
        draft = saved.items;
        menuFont = saved.menuFont;
      } catch {
        // Export remains available if browser storage cannot be read.
      }
      try {
        defaultStatus.textContent = readSavedDefault(scene, defaults) ? '此場景已有自訂預設。' : '此場景尚未儲存自訂預設。';
      } catch {
        defaultStatus.textContent = '無法讀取自訂預設配置。';
      }
    },
    available(show) {
      button.hidden = !show;
      stage.toggleAttribute('data-layout-available', show);
      if (!show && active()) setActive(false);
    }
  };
}
