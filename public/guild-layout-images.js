const storeName = 'object-images';
const supported = new Set(['image/png', 'image/jpeg', 'image/webp']);
const maxBytes = 8 * 1024 * 1024;
const canvasSize = 384;
let database;

function openDatabase() {
  return database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('personal-dashboard:guild-layout-images', 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(storeName, { keyPath: ['scene', 'id'] });
      store.createIndex('scene', 'scene');
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => {
        request.result.close();
        database = undefined;
      };
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  }).catch(error => {
    database = undefined;
    throw error;
  });
}

async function transaction(mode, action) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const request = action(tx.objectStore(storeName));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
  });
}

export async function prepareLayoutImage(file, { background = false, iconSize = canvasSize } = {}) {
  const sizeLimit = background ? 16 * 1024 * 1024 : maxBytes;
  if (!supported.has(file.type) || !file.size || file.size > sizeLimit) {
    throw new Error(`請選擇 ${sizeLimit / (1024 * 1024)} MB 以下的 PNG、JPEG 或 WebP 圖片。`);
  }
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const bytes = String.fromCharCode(...header);
  if (!(bytes.startsWith('\x89PNG\r\n\x1a\n') || bytes.startsWith('\xff\xd8\xff')
    || (bytes.startsWith('RIFF') && bytes.slice(8) === 'WEBP'))) {
    throw new Error('圖片格式與支援的格式不符。');
  }
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error('無法讀取這張圖片，請選擇其他圖片。');
  });
  try {
    if (Math.max(bitmap.width, bitmap.height) > 8192) {
      throw new Error('圖片寬度及高度須在 8192 像素以內。');
    }
    const canvas = document.createElement('canvas');
    const longestEdge = Math.max(bitmap.width, bitmap.height);
    const ratio = background ? Math.min(1, 1920 / longestEdge) : iconSize / longestEdge;
    const width = bitmap.width * ratio;
    const height = bitmap.height * ratio;
    canvas.width = background ? Math.max(1, Math.round(width)) : iconSize;
    canvas.height = background ? Math.max(1, Math.round(height)) : iconSize;
    canvas.getContext('2d').drawImage(bitmap, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
    return await new Promise((resolve, reject) => {
      canvas.toBlob(image => image ? resolve(image) : reject(new Error('無法轉換這張圖片。')), 'image/png');
    });
  } finally {
    bitmap.close();
  }
}

export function readLayoutImages(scene) {
  return transaction('readonly', store => store.index('scene').getAll(scene));
}

export function saveLayoutImage(scene, id, image, name) {
  return transaction('readwrite', store => store.put({ scene, id, image, name }));
}

export function removeLayoutImage(scene, id) {
  return transaction('readwrite', store => store.delete([scene, id]));
}
