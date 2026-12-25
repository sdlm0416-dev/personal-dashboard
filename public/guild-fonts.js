const catalogKey = 'personal-dashboard:guild-fonts:v1';
const maxEntries = 100;
const maxFileBytes = 24 * 1024 * 1024;
const validName = name => typeof name === 'string' && name.trim() === name
  && name.length > 0 && name.length <= 80 && !/[\u0000-\u001f\u007f]/.test(name);
const fileId = /^file:[a-f0-9]{64}$/;

export function validFontId(id) {
  return typeof id === 'string'
    && (id === 'system' || fileId.test(id) || (id.startsWith('local:') && id.length <= 90 && validName(id.slice(6))));
}

export function readFontList(entries) {
  if (!Array.isArray(entries) || entries.length > maxEntries) throw new Error('字型清單格式有誤或超過 100 項。');
  const result = new Map();
  for (const entry of entries) {
    if (!entry || !validName(entry.name)) throw new Error('字型名稱格式有誤。');
    const valid = entry.kind === 'local' ? entry.id === 'local:' + entry.name.toLowerCase()
      : entry.kind === 'file' && typeof entry.id === 'string' && fileId.test(entry.id);
    if (!valid || result.has(entry.id)) throw new Error('字型識別碼格式有誤或重複。');
    result.set(entry.id, { id: entry.id, name: entry.name, kind: entry.kind });
  }
  return result;
}

let database;
function openFiles() {
  return database ??= new Promise((resolve, reject) => {
    const open = indexedDB.open('personal-dashboard:guild-font-files', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('files');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      open.result.onversionchange = () => {
        open.result.close();
        database = undefined;
      };
      resolve(open.result);
    };
  }).catch(error => {
    database = undefined;
    throw error;
  });
}

async function fileStore(mode, action) {
  const db = await openFiles();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('files', mode);
    const request = action(tx.objectStore('files'));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
  });
}

const alias = id => 'PD-Guild-' + id.slice(5);
function writeCatalog(entries) {
  localStorage.setItem(catalogKey, JSON.stringify([...entries.values()]));
}

export function setupGuildFonts(changed) {
  let catalog;
  try {
    catalog = readFontList(JSON.parse(localStorage.getItem(catalogKey)) ?? []);
  } catch {
    catalog = new Map();
  }
  const faces = new Map();
  let queue = Promise.resolve();
  function enqueue(work) {
    const next = queue.then(work);
    queue = next.catch(() => {});
    return next;
  }
  void enqueue(async () => {
    for (const entry of catalog.values()) {
      if (entry.kind !== 'file') continue;
      try {
        const file = await fileStore('readonly', store => store.get(entry.id));
        if (!file) continue;
        const face = await new FontFace(alias(entry.id), await file.arrayBuffer()).load();
        if (!catalog.has(entry.id) || faces.has(entry.id)) continue;
        document.fonts.add(face);
        faces.set(entry.id, face);
        changed();
      } catch {
        // The catalog entry still resolves to the default font.
      }
    }
  });

  function remember(entry) {
    const next = new Map(catalog).set(entry.id, entry);
    if (next.size > maxEntries) throw new Error('字型清單最多可保存 100 項。');
    writeCatalog(next);
    catalog = next;
  }

  return {
    entries: () => [...catalog.values()],
    has: id => catalog.has(id),
    available: id => catalog.get(id)?.kind === 'local' || faces.has(id),
    family(id) {
      const entry = catalog.get(id);
      if (entry?.kind === 'local') return JSON.stringify(entry.name);
      if (faces.has(id)) return JSON.stringify(alias(id));
      return '';
    },
    addLocal(name) {
      if (!validName(name)) throw new Error('請輸入 1 至 80 字元的本機字型名稱。');
      remember({ id: 'local:' + name.toLowerCase(), kind: 'local', name });
      changed();
    },
    addFile(file) {
      return enqueue(async () => {
        const ext = file.name.split('.').pop().toLowerCase();
        if (!['ttf', 'otf', 'woff', 'woff2'].includes(ext) || !file.size || file.size > maxFileBytes) {
          throw new Error('請選擇 24 MB 以內的 TTF、OTF、WOFF 或 WOFF2 字型。');
        }
        const bytes = await file.arrayBuffer();
        const header = String.fromCharCode(...new Uint8Array(bytes, 0, Math.min(4, bytes.byteLength)));
        if (!['\0\x01\0\0', 'true', 'typ1', 'OTTO', 'wOFF', 'wOF2'].includes(header)) {
          throw new Error('無法辨識字型檔格式。');
        }
        const hash = await crypto.subtle.digest('SHA-256', bytes);
        const id = 'file:' + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
        const name = file.name.slice(0, -(ext.length + 1)).trim().slice(0, 80).trim();
        if (!validName(name)) throw new Error('無法從檔名取得有效的字型名稱。');
        if (!catalog.has(id) && catalog.size >= maxEntries) throw new Error('字型清單最多可保存 100 項。');
        let face;
        try {
          face = await new FontFace(alias(id), bytes).load();
        } catch {
          throw new Error('瀏覽器無法載入這個字型檔。');
        }
        await fileStore('readwrite', store => store.put(file, id));
        remember(catalog.get(id) ?? { id, name, kind: 'file' });
        if (faces.has(id)) document.fonts.delete(faces.get(id));
        document.fonts.add(face);
        faces.set(id, face);
        changed();
      });
    },
    remove(id) {
      return enqueue(async () => {
        if (!catalog.has(id)) return;
        const next = new Map(catalog);
        next.delete(id);
        writeCatalog(next);
        const entry = catalog.get(id);
        catalog = next;
        if (faces.has(id)) document.fonts.delete(faces.get(id));
        faces.delete(id);
        changed();
        if (entry.kind === 'file') await fileStore('readwrite', store => store.delete(id));
      });
    },
    merge(entries) {
      const next = new Map([...entries, ...catalog]);
      if (next.size > maxEntries) throw new Error('合併後的字型清單超過 100 項。');
      if (next.size === catalog.size) return () => {};
      const previous = catalog;
      writeCatalog(next);
      catalog = next;
      return () => {
        writeCatalog(previous);
        catalog = previous;
      };
    }
  };
}
