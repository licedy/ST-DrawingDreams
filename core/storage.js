/**
 * 「绘梦」图库与缓存存储层（100% 兼容原版 st-chatu8）
 * - IndexedDB：直连 chatu8_gallery（v6，store: tupianhuancun，keyPath: "id"，索引键 id: "tupianshuju"）
 * - 严禁破坏原库中的 vocabularies / groups / subgroups / tags 等其他 store 或老缓存记录
 * - 酒馆服务端：兼容读取 extension_settings['st-chatu8']?.jiuguanStorage 与绘梦自身 serverStorage，
 *   使用 /api/images/upload 与 /api/images/delete 接口
 */

import { md5 } from './md5.js';
import { getStContext } from './stBridge.js';
import { getConfig, saveConfig, LEGACY_EXTENSION_ID } from './config.js';
import { uint8ToBase64, base64ToUint8 } from './zip.js';

export const IDB_NAME = 'chatu8_gallery';
export const IDB_VERSION = 6;
export const IDB_STORE = 'tupianhuancun';
export const IDB_METADATA_KEY = 'tupianshuju';

let dbInstance = null;
let dbOpenPromise = null;

// 内存级元数据缓存与 ObjectURL 零拷贝缓存（避免每次扫描/翻页重复 JSON.parse 与 MB 级 Base64 编码）
let idbMetadataCache = null;
let idbMetadataLoadPromise = null;
let idbMetadataSaveTimer = null;
let idbMetadataDirty = false;
let flushListenersBound = false;

const OBJECT_URL_CACHE_MAX = 240;
const objectUrlCache = new Map(); // lookupId -> blobUrl
const inflightUrlReads = new Map(); // lookupId -> Promise<string|null>

function canUseBlobUrl() {
  return typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof Blob !== 'undefined';
}

function getCachedBlobUrl(key) {
  if (!key || !objectUrlCache.has(key)) return null;
  const val = objectUrlCache.get(key);
  // LRU 刷新位置
  objectUrlCache.delete(key);
  objectUrlCache.set(key, val);
  return val;
}

function putCachedBlobUrl(key, url) {
  if (!key || !url) return;
  if (objectUrlCache.has(key)) {
    objectUrlCache.delete(key);
  }
  objectUrlCache.set(key, url);
  while (objectUrlCache.size > OBJECT_URL_CACHE_MAX) {
    const oldestKey = objectUrlCache.keys().next().value;
    const oldestUrl = objectUrlCache.get(oldestKey);
    objectUrlCache.delete(oldestKey);
    if (oldestUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try {
        URL.revokeObjectURL(oldestUrl);
      } catch {
        // 忽略回收异常
      }
    }
  }
}

function revokeCachedBlobUrl(key) {
  if (!key || !objectUrlCache.has(key)) return;
  const oldUrl = objectUrlCache.get(key);
  objectUrlCache.delete(key);
  if (oldUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    try {
      URL.revokeObjectURL(oldUrl);
    } catch {
      // 忽略回收异常
    }
  }
}

function ensureFlushListeners() {
  if (flushListenersBound || typeof window === 'undefined') return;
  flushListenersBound = true;
  const flushNow = () => {
    if (!idbMetadataDirty || !idbMetadataCache) return;
    if (idbMetadataSaveTimer) {
      clearTimeout(idbMetadataSaveTimer);
      idbMetadataSaveTimer = null;
    }
    idbMetadataDirty = false;
    idbPut({ id: IDB_METADATA_KEY, shuju: JSON.stringify(idbMetadataCache) }).catch(() => {});
  };
  window.addEventListener('pagehide', flushNow);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushNow();
    });
  }
}

export function invalidateIdbMetadataCache() {
  idbMetadataCache = null;
  idbMetadataLoadPromise = null;
}

function generateUUID() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function normalizeTagForKey(rawTag) {
  if (!rawTag || typeof rawTag !== 'string') return '';
  const ctx = getStContext();
  const substituted = ctx.substituteParams(rawTag);
  return substituted
    .trim()
    .replaceAll('\r', '')
    .replaceAll('\n', '')
    .replaceAll('《', '<')
    .replaceAll('》', '>')
    .replace(/，/g, ',')
    .replace(/；/g, ';')
    .replace(/：/g, ':');
}

export function computeTagMd5(tag) {
  return md5(String(tag ?? ''));
}

export function detectMimeFromBuffer(buffer) {
  if (!buffer) return 'image/png';
  const b = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 3 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif';
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45) return 'image/webp';
  return 'image/png';
}

function formatToMime(format) {
  if (!format || typeof format !== 'string') return 'image/png';
  const f = format.toLowerCase();
  if (f.includes('jpeg') || f.includes('jpg')) return 'image/jpeg';
  if (f.includes('webp')) return 'image/webp';
  if (f.includes('gif')) return 'image/gif';
  if (f.startsWith('image/')) return f;
  return 'image/png';
}

/**
 * 安全打开原版 chatu8_gallery IndexedDB
 * - 绝不删除或修改任何旧 store
 * - 若用户浏览器中的数据库版本高于 6，自动回退无版本号打开，绝不触发 VersionError
 */
export async function openGalleryDB() {
  if (dbInstance) return dbInstance;
  if (dbOpenPromise) return dbOpenPromise;

  if (typeof indexedDB === 'undefined') {
    throw new Error('当前环境不支持 IndexedDB 浏览器缓存');
  }

  const openWithVersion = (version) =>
    new Promise((resolve, reject) => {
      const req = version !== undefined ? indexedDB.open(IDB_NAME, version) : indexedDB.open(IDB_NAME);
      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        // 仅在缺少时创建 store，严禁触碰原库已有数据或其他 store
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'id' });
        }
        // 保持与原版 v6 一致的基础 store 结构（仅在全新建库时补齐，避免原版后续打开时缺 store）
        if (!db.objectStoreNames.contains('vocabularies')) {
          db.createObjectStore('vocabularies', { keyPath: 'fileName' });
        }
        if (!db.objectStoreNames.contains('groups')) {
          const s = db.createObjectStore('groups', { keyPath: 'id_index' });
          s.createIndex('fileName', 'fileName', { unique: false });
        }
        if (!db.objectStoreNames.contains('subgroups')) {
          const s = db.createObjectStore('subgroups', { keyPath: 'id_index' });
          s.createIndex('fileName', 'fileName', { unique: false });
        }
        if (!db.objectStoreNames.contains('tags')) {
          const s = db.createObjectStore('tags', { autoIncrement: true });
          s.createIndex('fileName', 'fileName', { unique: false });
          s.createIndex('hot', 'hot', { unique: false });
        }
      };
      req.onsuccess = (event) => {
        const db = event.target.result;
        db.onversionchange = () => {
          db.close();
          dbInstance = null;
        };
        resolve(db);
      };
      req.onerror = (event) => reject(event.target.error || new Error('打开图库数据库失败'));
    });

  dbOpenPromise = (async () => {
    try {
      dbInstance = await openWithVersion(IDB_VERSION);
      return dbInstance;
    } catch (err) {
      if (err && err.name === 'VersionError') {
        dbInstance = await openWithVersion(undefined);
        return dbInstance;
      }
      throw err;
    } finally {
      dbOpenPromise = null;
    }
  })();

  return dbOpenPromise;
}

async function idbGet(id) {
  const db = await openGalleryDB();
  if (!db.objectStoreNames.contains(IDB_STORE)) return null;
  return new Promise((resolve, reject) => {
    const tx = db.transaction([IDB_STORE], 'readonly');
    const req = tx.objectStore(IDB_STORE).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(record) {
  const db = await openGalleryDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([IDB_STORE], 'readwrite');
    const req = tx.objectStore(IDB_STORE).put(record);
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error || req.error);
    tx.onabort = () => reject(tx.error || new Error('写入缓存事务被中止'));
  });
}

async function idbDelete(id) {
  const db = await openGalleryDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([IDB_STORE], 'readwrite');
    tx.objectStore(IDB_STORE).delete(id);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

export async function getIdbMetadata(forceReload = false) {
  if (idbMetadataCache && !forceReload) {
    return idbMetadataCache;
  }
  if (idbMetadataLoadPromise && !forceReload) {
    return idbMetadataLoadPromise;
  }

  idbMetadataLoadPromise = (async () => {
    try {
      const rec = await idbGet(IDB_METADATA_KEY);
      if (rec && typeof rec.shuju === 'string') {
        const parsed = JSON.parse(rec.shuju);
        idbMetadataCache = parsed && typeof parsed === 'object' ? parsed : {};
        return idbMetadataCache;
      }
      idbMetadataCache = {};
      return idbMetadataCache;
    } catch (err) {
      console.warn('[绘梦] 读取 IndexedDB 元数据失败:', err);
      return idbMetadataCache || {};
    } finally {
      idbMetadataLoadPromise = null;
    }
  })();

  return idbMetadataLoadPromise;
}

export async function setIdbMetadata(metadata) {
  idbMetadataCache = metadata && typeof metadata === 'object' ? metadata : {};
  idbMetadataDirty = false;
  if (idbMetadataSaveTimer) {
    clearTimeout(idbMetadataSaveTimer);
    idbMetadataSaveTimer = null;
  }
  await idbPut({ id: IDB_METADATA_KEY, shuju: JSON.stringify(idbMetadataCache) });
}

function scheduleIdbMetadataSave(metadata, delayMs = 600) {
  idbMetadataCache = metadata && typeof metadata === 'object' ? metadata : {};
  idbMetadataDirty = true;
  ensureFlushListeners();
  if (idbMetadataSaveTimer) clearTimeout(idbMetadataSaveTimer);
  idbMetadataSaveTimer = setTimeout(() => {
    idbMetadataSaveTimer = null;
    if (!idbMetadataDirty || !idbMetadataCache) return;
    idbMetadataDirty = false;
    idbPut({ id: IDB_METADATA_KEY, shuju: JSON.stringify(idbMetadataCache) }).catch((err) => {
      console.warn('[绘梦] 后台保存图库索引失败:', err);
    });
  }, delayMs);
}

const LEGACY_STEGO_FOLDER = 'chatu8List';
const LEGACY_STEGO_FILENAME = '图片缓存列表';

let legacyStegoCache = null;
let legacyStegoLoaded = false;
let legacyStegoPromise = null;

function decodeLegacyStegoPayload(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    // 继续尝试伪装 PNG base64 解码（与原版 ImageSteganography.decode 一致）
  }
  try {
    let b64 = trimmed;
    if (b64.startsWith('data:')) {
      const idx = b64.indexOf(',');
      if (idx !== -1) b64 = b64.slice(idx + 1);
    }
    const bytes = base64ToUint8(b64);
    const jsonStr = new TextDecoder('utf-8').decode(bytes);
    const parsed = JSON.parse(jsonStr);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * 兼容加载旧版 st-chatu8 保存在酒馆服务端的隐写索引（user/images/chatu8List/图片缓存列表.png）
 * 仅只读拉取并缓存于内存，解决停用旧版插件后历史服务端缓存图不显示、不在图库中的问题
 */
export async function loadLegacyStegoStorage(forceReload = false) {
  if (legacyStegoLoaded && !forceReload) return legacyStegoCache || {};
  if (legacyStegoPromise && !forceReload) return legacyStegoPromise;

  legacyStegoPromise = (async () => {
    try {
      if (typeof fetch !== 'function') {
        legacyStegoLoaded = true;
        return legacyStegoCache || {};
      }
      const ctx = getStContext();
      const url = `/user/images/${encodeURIComponent(LEGACY_STEGO_FOLDER)}/${encodeURIComponent(LEGACY_STEGO_FILENAME)}.png`;
      const resp = await fetch(url, {
        method: 'GET',
        headers: ctx.getRequestHeaders(),
      });
      if (resp.ok) {
        const text = await resp.text();
        const decoded = decodeLegacyStegoPayload(text);
        if (decoded) {
          legacyStegoCache = decoded;
        }
      }
    } catch {
      // 非酒馆环境或未启用旧版酒馆存图时静默跳过
    } finally {
      legacyStegoLoaded = true;
      legacyStegoPromise = null;
    }
    return legacyStegoCache || {};
  })();

  return legacyStegoPromise;
}

function getLegacyServerStorage() {
  const ctx = getStContext();
  const fromSettings = ctx.extensionSettings?.[LEGACY_EXTENSION_ID]?.jiuguanStorage;
  const s1 = fromSettings && typeof fromSettings === 'object' ? fromSettings : null;
  const s2 = legacyStegoCache && typeof legacyStegoCache === 'object' ? legacyStegoCache : null;
  if (!s1 && !s2) return {};
  if (!s2) return s1;
  if (!s1) return s2;
  // 合并两份旧版索引（同名 MD5 合并图片列表，避免丢旧图）
  const merged = { ...s2 };
  for (const [md5Key, group] of Object.entries(s1)) {
    if (!merged[md5Key]) {
      merged[md5Key] = group;
    } else if (group && Array.isArray(group.images)) {
      const existing = Array.isArray(merged[md5Key].images) ? merged[md5Key].images : [];
      const seen = new Set(existing.map((x) => x?.uuid || x?.path));
      const extra = group.images.filter((x) => x && !seen.has(x.uuid || x.path));
      merged[md5Key] = {
        ...merged[md5Key],
        ...group,
        images: [...existing, ...extra],
      };
    }
  }
  return merged;
}

function getHuimengServerStorage() {
  const cfg = getConfig();
  if (!cfg.storage.serverStorage || typeof cfg.storage.serverStorage !== 'object') {
    cfg.storage.serverStorage = {};
  }
  return cfg.storage.serverStorage;
}

/**
 * 将任意图像 DataURL 转为高画质 JPEG（兼容导出，默认提高到 0.98 避免发糊）
 */
export async function convertDataUrlToJpeg(dataUrl, quality = 0.98) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => reject(new Error('图片转 JPEG 失败'));
    img.src = dataUrl;
  });
}

/**
 * 画质优先的轻度无感压缩：
 * - 优先使用高码率 WebP（quality 0.98），无传统 JPEG 4:2:0 色度抽样发糊与紫边，
 *   在肉眼几乎看不出画质损失的前提下将原图适度压缩至约 40%~60% 体积；
 * - 若浏览器不支持 WebP 编码则回退超高画质 JPEG（0.98）；
 * - 若压缩后体积反而未明显减小，直接保留原图无损 PNG。
 */
export async function compressImageHighQuality(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        if (!w || !h) return resolve({ dataUrl, format: 'png' });
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);

        // 优先高码率 WebP（保留透明通道与锐利线条，几乎无肉眼可见画质损失）
        const webpUrl = canvas.toDataURL('image/webp', 0.98);
        if (webpUrl && webpUrl.startsWith('data:image/webp')) {
          if (webpUrl.length < dataUrl.length * 0.94) {
            return resolve({ dataUrl: webpUrl, format: 'webp' });
          }
          return resolve({ dataUrl, format: 'png' });
        }

        // 不支持 WebP 编码时的兜底：超高画质 JPEG 0.98
        ctx.fillStyle = '#ffffff';
        ctx.globalCompositeOperation = 'destination-over';
        ctx.fillRect(0, 0, w, h);
        const jpegUrl = canvas.toDataURL('image/jpeg', 0.98);
        if (jpegUrl && jpegUrl.startsWith('data:image/jpeg') && jpegUrl.length < dataUrl.length * 0.94) {
          return resolve({ dataUrl: jpegUrl, format: 'jpeg' });
        }
        return resolve({ dataUrl, format: 'png' });
      } catch (err) {
        reject(err);
      }
    };
    img.onerror = () => reject(new Error('高画质压缩加载图片失败'));
    img.src = dataUrl;
  });
}

async function createThumbnailBytes(dataUrl, maxDim = 280) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      let w = img.naturalWidth || img.width;
      let h = img.naturalHeight || img.height;
      if (w > maxDim || h > maxDim) {
        if (w >= h) {
          h = Math.max(1, Math.round((h * maxDim) / w));
          w = maxDim;
        } else {
          w = Math.max(1, Math.round((w * maxDim) / h));
          h = maxDim;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      canvas.toBlob(
        async (blob) => {
          if (!blob) return reject(new Error('生成缩略图失败'));
          resolve(new Uint8Array(await blob.arrayBuffer()));
        },
        'image/jpeg',
        0.82
      );
    };
    img.onerror = () => reject(new Error('生成缩略图加载图片失败'));
    img.src = dataUrl;
  });
}

/**
 * 合并读取同一 MD5 下的所有缓存图（浏览器 IndexedDB + 绘梦酒馆索引 + 原版 st-chatu8 jiuguanStorage）
 */
export async function getMergedImagesByMd5(md5Key) {
  const images = [];
  const seen = new Set();

  const pushUnique = (item) => {
    const dedup = item.uuid || item.path || `${item.source}_${item.date}`;
    if (seen.has(dedup)) return;
    seen.add(dedup);
    images.push(item);
  };

  let preferredIndex = 0;

  // 1) 原版酒馆服务端索引（只读兼容）
  const legacyServer = getLegacyServerStorage()[md5Key];
  if (legacyServer && Array.isArray(legacyServer.images)) {
    preferredIndex = legacyServer.index || 0;
    for (const img of legacyServer.images) {
      if (img.isVideo) continue;
      pushUnique({ ...img, source: 'legacy-server', date: img.date || 0 });
    }
  }

  // 2) 绘梦酒馆服务端索引
  const hmServer = getHuimengServerStorage()[md5Key];
  if (hmServer && Array.isArray(hmServer.images)) {
    preferredIndex = hmServer.index ?? preferredIndex;
    for (const img of hmServer.images) {
      if (img.isVideo) continue;
      pushUnique({ ...img, source: 'server', date: img.date || 0 });
    }
  }

  // 3) 浏览器 IndexedDB (chatu8_gallery -> tupianhuancun)
  const metadata = await getIdbMetadata();
  const dbEntry = metadata[md5Key];
  if (dbEntry && Array.isArray(dbEntry.images)) {
    if (images.length === 0 || getConfig().storage.target === 'browser') {
      preferredIndex = dbEntry.index ?? preferredIndex;
    }
    for (const img of dbEntry.images) {
      if (img.isVideo) continue;
      pushUnique({ ...img, source: 'db', date: img.date || 0 });
    }
  }

  images.sort((a, b) => (a.date || 0) - (b.date || 0));

  if (!Number.isInteger(preferredIndex) || preferredIndex < 0) preferredIndex = 0;
  if (preferredIndex >= images.length) preferredIndex = Math.max(0, images.length - 1);

  return {
    md5: md5Key,
    images,
    currentIndex: preferredIndex,
    rawTag: hmServer?.rawTag || dbEntry?.rawTag || dbEntry?.change || legacyServer?.change || '',
  };
}

export async function resolveImageDataUrl(imageEntry, preferThumbnail = false) {
  if (!imageEntry) return null;

  if (imageEntry.source === 'server' || imageEntry.source === 'legacy-server') {
    const targetPath = preferThumbnail && imageEntry.thumbnail_path ? imageEntry.thumbnail_path : imageEntry.path;
    if (!targetPath) return null;
    return targetPath;
  }

  // IndexedDB 读取：优先命中零拷贝 Blob ObjectURL 内存缓存（0ms）
  const lookupId = preferThumbnail && imageEntry.thumbnail_uuid ? imageEntry.thumbnail_uuid : imageEntry.uuid;
  if (!lookupId) return null;

  const useBlob = canUseBlobUrl();
  if (useBlob) {
    const cachedUrl = getCachedBlobUrl(lookupId);
    if (cachedUrl) return cachedUrl;
    if (preferThumbnail && imageEntry.uuid && lookupId !== imageEntry.uuid) {
      const fullCached = getCachedBlobUrl(imageEntry.uuid);
      if (fullCached) return fullCached;
    }
  }

  const inflightKey = `${lookupId}:${useBlob ? 'b' : 'd'}`;
  if (inflightUrlReads.has(inflightKey)) {
    return inflightUrlReads.get(inflightKey);
  }

  const readPromise = (async () => {
    try {
      let rec = await idbGet(lookupId);
      let resolvedId = lookupId;
      if (!rec && preferThumbnail && imageEntry.uuid && imageEntry.uuid !== lookupId) {
        rec = await idbGet(imageEntry.uuid);
        resolvedId = imageEntry.uuid;
      }
      if (!rec || !rec.data) return null;

      const bytes = rec.data instanceof Uint8Array ? rec.data : new Uint8Array(rec.data);
      const mime =
        preferThumbnail && rec.id === imageEntry.thumbnail_uuid
          ? 'image/jpeg'
          : imageEntry.format
            ? formatToMime(imageEntry.format)
            : detectMimeFromBuffer(bytes);

      if (useBlob) {
        const blobUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
        putCachedBlobUrl(resolvedId, blobUrl);
        return blobUrl;
      }
      return `data:${mime};base64,${uint8ToBase64(bytes)}`;
    } finally {
      inflightUrlReads.delete(inflightKey);
    }
  })();

  inflightUrlReads.set(inflightKey, readPromise);
  return readPromise;
}

/**
 * 静默预热相邻页图片到 Blob ObjectURL 缓存（用于多图零延迟翻页）
 */
export function prewarmImageEntry(imageEntry) {
  if (!imageEntry) return;
  if (imageEntry.source === 'server' || imageEntry.source === 'legacy-server') return;
  const lookupId = imageEntry.uuid;
  if (!lookupId || (canUseBlobUrl() && objectUrlCache.has(lookupId))) return;
  resolveImageDataUrl(imageEntry, false).catch(() => {});
}

/**
 * 后台异步持久化某槽位当前页码（防抖写入，绝不阻塞翻页交互）
 */
export function persistActiveImageIndex(rawTagOrMd5, clampedIndex) {
  const md5Key =
    rawTagOrMd5.length === 32 && /^[a-f0-9]{32}$/.test(rawTagOrMd5)
      ? rawTagOrMd5
      : computeTagMd5(rawTagOrMd5);

  if (idbMetadataCache && idbMetadataCache[md5Key]) {
    idbMetadataCache[md5Key].index = clampedIndex;
    scheduleIdbMetadataSave(idbMetadataCache);
  } else {
    getIdbMetadata()
      .then((metadata) => {
        if (metadata[md5Key]) {
          metadata[md5Key].index = clampedIndex;
          scheduleIdbMetadataSave(metadata);
        }
      })
      .catch(() => {});
  }

  const hmServer = getHuimengServerStorage();
  if (hmServer[md5Key]) {
    hmServer[md5Key].index = clampedIndex;
    saveConfig('storage-index');
  }
}

/**
 * 按原始 tag（或其 md5）查询当前显示的图片与历史版本信息
 */
export async function getCachedImageByTag(rawTag) {
  const md5Key = rawTag.length === 32 && /^[a-f0-9]{32}$/.test(rawTag) ? rawTag : computeTagMd5(rawTag);
  const merged = await getMergedImagesByMd5(md5Key);
  if (merged.images.length === 0) return null;

  const current = merged.images[merged.currentIndex];
  const src = await resolveImageDataUrl(current, false);
  if (!src) return null;

  return {
    md5: md5Key,
    src,
    entry: current,
    index: merged.currentIndex,
    total: merged.images.length,
    images: merged.images,
  };
}

export async function setActiveImageIndex(rawTagOrMd5, nextIndex, { deferPersist = true } = {}) {
  const md5Key = rawTagOrMd5.length === 32 && /^[a-f0-9]{32}$/.test(rawTagOrMd5)
    ? rawTagOrMd5
    : computeTagMd5(rawTagOrMd5);
  const merged = await getMergedImagesByMd5(md5Key);
  if (merged.images.length === 0) return null;
  const clamped = ((nextIndex % merged.images.length) + merged.images.length) % merged.images.length;

  const current = merged.images[clamped];
  const src = await resolveImageDataUrl(current, false);

  if (deferPersist) {
    persistActiveImageIndex(md5Key, clamped);
  } else {
    const metadata = await getIdbMetadata();
    if (metadata[md5Key]) {
      metadata[md5Key].index = clamped;
      await setIdbMetadata(metadata);
    }
    const hmServer = getHuimengServerStorage();
    if (hmServer[md5Key]) {
      hmServer[md5Key].index = clamped;
      saveConfig('storage-index');
    }
  }

  return {
    md5: md5Key,
    src,
    entry: current,
    index: clamped,
    total: merged.images.length,
    images: merged.images,
  };
}

/**
 * 保存新图片到浏览器 IndexedDB 或酒馆服务端（/api/images/upload）
 */
export async function saveImageToCache(rawTag, dataUrl, { genParams = null } = {}) {
  const cfg = getConfig();
  const md5Key = computeTagMd5(rawTag);
  const now = Date.now();
  const uuid = generateUUID();
  const thumbnailUUID = generateUUID();

  let finalDataUrl = dataUrl;
  let format = 'png';
  if (cfg.storage.convertToJpeg) {
    try {
      const compressed = await compressImageHighQuality(dataUrl);
      if (compressed?.dataUrl) {
        finalDataUrl = compressed.dataUrl;
        format = compressed.format || 'webp';
      }
    } catch (e) {
      console.warn('[绘梦] 高画质轻度压缩失败，回退保存原 PNG:', e);
    }
  } else if (finalDataUrl.startsWith('data:image/jpeg')) {
    format = 'jpeg';
  } else if (finalDataUrl.startsWith('data:image/webp')) {
    format = 'webp';
  }

  const base64Body = finalDataUrl.includes(',') ? finalDataUrl.split(',')[1] : finalDataUrl;
  const imageBytes = base64ToUint8(base64Body);

  let thumbBytes = null;
  try {
    thumbBytes = await createThumbnailBytes(finalDataUrl, 280);
  } catch (e) {
    console.warn('[绘梦] 生成缩略图失败:', e);
  }

  const ctxForChar = getStContext();
  const curCharName = ctxForChar.currentCharacterName ? ctxForChar.currentCharacterName() : '';
  const enrichedGenParams = {
    ...(genParams || {}),
    rawTag,
    characterName: genParams?.characterName || curCharName || '',
  };

  // 模式 A：存到酒馆服务端
  if (cfg.storage.target === 'server') {
    const ctx = getStContext();
    const uploadBody = {
      image: base64Body,
      format,
      filename: `huimeng_${md5Key.slice(0, 8)}_${now}`,
    };
    const charName = ctx.currentCharacterName();
    if (charName) uploadBody.ch_name = charName;

    const resp = await fetch('/api/images/upload', {
      method: 'POST',
      headers: ctx.getRequestHeaders(),
      body: JSON.stringify(uploadBody),
    });
    if (!resp.ok) {
      throw new Error(`上传图片到酒馆失败（HTTP ${resp.status}），可切回「存到浏览器」`);
    }
    const resJson = await resp.json();
    const imagePath = resJson.path;

    let thumbnailPath = null;
    if (thumbBytes) {
      try {
        const thumbResp = await fetch('/api/images/upload', {
          method: 'POST',
          headers: ctx.getRequestHeaders(),
          body: JSON.stringify({
            image: uint8ToBase64(thumbBytes),
            format: 'jpeg',
            ...(charName ? { ch_name: charName } : {}),
            filename: `thumb_huimeng_${md5Key.slice(0, 8)}_${now}`,
          }),
        });
        if (thumbResp.ok) {
          thumbnailPath = (await thumbResp.json()).path;
        }
      } catch {
        // 缩略图上传失败不影响原图保存
      }
    }

    const hmServer = getHuimengServerStorage();
    const entryObj = {
      uuid,
      path: imagePath,
      thumbnail_uuid: thumbnailUUID,
      thumbnail_path: thumbnailPath,
      date: now,
      isVideo: false,
      format,
      size: imageBytes.byteLength,
      thumbnail_size: thumbBytes ? thumbBytes.byteLength : 0,
      genParams: enrichedGenParams,
    };

    if (!hmServer[md5Key]) {
      hmServer[md5Key] = { images: [entryObj], index: 0, change: '', rawTag };
    } else {
      hmServer[md5Key].images.push(entryObj);
      hmServer[md5Key].rawTag = hmServer[md5Key].rawTag || rawTag;
    }

    const merged = await getMergedImagesByMd5(md5Key);
    const newIndex = Math.max(0, merged.images.length - 1);
    hmServer[md5Key].index = newIndex;
    saveConfig('storage-save', true);

    return {
      md5: md5Key,
      src: imagePath,
      entry: { ...entryObj, source: 'server' },
      index: newIndex,
      total: merged.images.length,
    };
  }

  // 模式 B：存到浏览器 IndexedDB (chatu8_gallery -> tupianhuancun)
  await idbPut({ id: uuid, data: imageBytes.buffer });
  if (thumbBytes) {
    await idbPut({ id: thumbnailUUID, data: thumbBytes.buffer });
  }

  let displaySrc = finalDataUrl;
  if (canUseBlobUrl()) {
    const mime = formatToMime(format);
    const fullBlobUrl = URL.createObjectURL(new Blob([imageBytes], { type: mime }));
    putCachedBlobUrl(uuid, fullBlobUrl);
    displaySrc = fullBlobUrl;
    if (thumbBytes) {
      const thumbBlobUrl = URL.createObjectURL(new Blob([thumbBytes], { type: 'image/jpeg' }));
      putCachedBlobUrl(thumbnailUUID, thumbBlobUrl);
    }
  }

  const metadata = await getIdbMetadata();
  const entryObj = {
    uuid,
    thumbnail_uuid: thumbBytes ? thumbnailUUID : undefined,
    date: now,
    isVideo: false,
    format,
    originalUrl: '',
    size: imageBytes.byteLength,
    thumbnail_size: thumbBytes ? thumbBytes.byteLength : 0,
    genParams: enrichedGenParams,
  };

  if (!metadata[md5Key]) {
    metadata[md5Key] = {
      images: [entryObj],
      index: 0,
      change: '',
      video: '',
      activeMode: '',
      rawTag,
    };
  } else {
    if (!Array.isArray(metadata[md5Key].images)) metadata[md5Key].images = [];
    metadata[md5Key].images.push(entryObj);
    if (!metadata[md5Key].rawTag) metadata[md5Key].rawTag = rawTag;
  }

  // 直接用更新后的内存元数据计算最终 index，单次写入 IndexedDB（避免双重 JSON.stringify）
  const merged = await getMergedImagesByMd5(md5Key);
  const newIndex = Math.max(0, merged.images.length - 1);
  metadata[md5Key].index = newIndex;
  await setIdbMetadata(metadata);

  return {
    md5: md5Key,
    src: displaySrc,
    entry: { ...entryObj, source: 'db' },
    index: newIndex,
    total: merged.images.length,
    images: merged.images,
  };
}

/**
 * 列出所有缓存图片（用于图库画廊与空间统计，按时间倒序）
 */
export async function listAllCachedImages() {
  const items = [];
  const seen = new Set();

  const collect = (bucket, source) => {
    if (!bucket || typeof bucket !== 'object') return;
    for (const [md5Key, group] of Object.entries(bucket)) {
      if (!group || !Array.isArray(group.images)) continue;
      const groupPrompt = group.rawTag || group.change || '';
      for (const img of group.images) {
        if (img.isVideo) continue;
        const key = `${source}_${img.uuid || img.path || img.date}`;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({
          ...img,
          md5: md5Key,
          source,
          rawTag: img.genParams?.rawTag || groupPrompt || '',
          date: img.date || 0,
          size: Number(img.size) || 0,
          thumbnail_size: Number(img.thumbnail_size) || 0,
        });
      }
    }
  };

  const metadata = await getIdbMetadata();
  collect(metadata, 'db');
  collect(getHuimengServerStorage(), 'server');
  collect(getLegacyServerStorage(), 'legacy-server');

  items.sort((a, b) => (b.date || 0) - (a.date || 0));
  return items;
}

export async function getStorageStats() {
  const items = await listAllCachedImages();
  let totalBytes = 0;
  let dbCount = 0;
  let serverCount = 0;
  let legacyServerCount = 0;

  for (const item of items) {
    totalBytes += (item.size || 0) + (item.thumbnail_size || 0);
    if (item.source === 'db') dbCount++;
    else if (item.source === 'server') serverCount++;
    else legacyServerCount++;
  }

  return {
    totalCount: items.length,
    dbCount,
    serverCount,
    legacyServerCount,
    totalBytes,
  };
}

/**
 * 删除单张缓存图片
 */
export async function deleteCachedImage(item) {
  if (!item || !item.md5) return false;

  if (item.source === 'db') {
    const metadata = await getIdbMetadata();
    const group = metadata[item.md5];
    if (group && Array.isArray(group.images)) {
      const idx = group.images.findIndex((x) => x.uuid === item.uuid);
      if (idx !== -1) {
        const [removed] = group.images.splice(idx, 1);
        if (removed.uuid) {
          revokeCachedBlobUrl(removed.uuid);
          await idbDelete(removed.uuid);
        }
        if (removed.thumbnail_uuid) {
          revokeCachedBlobUrl(removed.thumbnail_uuid);
          await idbDelete(removed.thumbnail_uuid);
        }
        if (group.images.length === 0) {
          delete metadata[item.md5];
        } else if (group.index >= group.images.length) {
          group.index = group.images.length - 1;
        }
        await setIdbMetadata(metadata);
        return true;
      }
    }
    return false;
  }

  if (item.source === 'server') {
    const ctx = getStContext();
    const hmServer = getHuimengServerStorage();
    const group = hmServer[item.md5];
    if (group && Array.isArray(group.images)) {
      const idx = group.images.findIndex((x) => x.uuid === item.uuid);
      if (idx !== -1) {
        const [removed] = group.images.splice(idx, 1);
        for (const p of [removed.path, removed.thumbnail_path].filter(Boolean)) {
          try {
            await fetch('/api/images/delete', {
              method: 'POST',
              headers: ctx.getRequestHeaders(),
              body: JSON.stringify({ path: p }),
            });
          } catch {
            // 忽略服务端文件已不存在的情况
          }
        }
        if (group.images.length === 0) {
          delete hmServer[item.md5];
        } else if (group.index >= group.images.length) {
          group.index = group.images.length - 1;
        }
        saveConfig('storage-delete', true);
        return true;
      }
    }
    return false;
  }

  // legacy-server 来自旧版只读命名空间，不允许破坏旧版数据
  throw new Error('这张图来自旧版 st-chatu8 酒馆索引，为保护旧版数据仅支持预览，请回旧版插件清理');
}

/**
 * 按天数清理缓存（days=0 表示清理全部绘梦/浏览器图片缓存，不动旧版服务端索引）
 */
export async function pruneCacheOlderThanDays(days) {
  const cutoff = days <= 0 ? Infinity : Date.now() - days * 24 * 60 * 60 * 1000;
  let removedCount = 0;

  // 1) 清理 IndexedDB
  const metadata = await getIdbMetadata();
  let dbDirty = false;
  for (const md5Key of Object.keys(metadata)) {
    const group = metadata[md5Key];
    if (!group || !Array.isArray(group.images)) continue;
    const kept = [];
    for (const img of group.images) {
      if (!img.isVideo && (img.date || 0) < cutoff) {
        if (img.uuid) {
          revokeCachedBlobUrl(img.uuid);
          await idbDelete(img.uuid);
        }
        if (img.thumbnail_uuid) {
          revokeCachedBlobUrl(img.thumbnail_uuid);
          await idbDelete(img.thumbnail_uuid);
        }
        removedCount++;
        dbDirty = true;
      } else {
        kept.push(img);
      }
    }
    if (kept.length === 0) {
      delete metadata[md5Key];
    } else {
      group.images = kept;
      if (group.index >= kept.length) group.index = kept.length - 1;
    }
  }
  if (dbDirty) {
    await setIdbMetadata(metadata);
  }

  // 2) 清理绘梦自身酒馆索引
  const hmServer = getHuimengServerStorage();
  const ctx = getStContext();
  let serverDirty = false;
  for (const md5Key of Object.keys(hmServer)) {
    const group = hmServer[md5Key];
    if (!group || !Array.isArray(group.images)) continue;
    const kept = [];
    for (const img of group.images) {
      if (!img.isVideo && (img.date || 0) < cutoff) {
        for (const p of [img.path, img.thumbnail_path].filter(Boolean)) {
          try {
            await fetch('/api/images/delete', {
              method: 'POST',
              headers: ctx.getRequestHeaders(),
              body: JSON.stringify({ path: p }),
            });
          } catch {
            // 忽略网络错误
          }
        }
        removedCount++;
        serverDirty = true;
      } else {
        kept.push(img);
      }
    }
    if (kept.length === 0) {
      delete hmServer[md5Key];
    } else {
      group.images = kept;
      if (group.index >= kept.length) group.index = kept.length - 1;
    }
  }
  if (serverDirty) {
    saveConfig('storage-prune', true);
  }

  return removedCount;
}

/**
 * 收集当前打开聊天中所有被引用的图片 MD5（扫描 DOM 槽位 + SillyTavern context.chat 原文与 extra.images）
 */
export function getCurrentChatMd5Set() {
  const md5Set = new Set();
  if (typeof document !== 'undefined') {
    document.querySelectorAll('.hm-slot-wrap[data-hm-md5]').forEach((el) => {
      if (el.dataset.hmMd5) md5Set.add(el.dataset.hmMd5);
    });
  }

  try {
    const ctx = getStContext();
    const cfg = getConfig();
    const startTag = cfg.general?.startTag || 'image###';
    const endTag = cfg.general?.endTag || '###';
    const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = startTag && endTag ? new RegExp(`${esc(startTag)}([\\s\\S]*?)${esc(endTag)}`, 'g') : null;
    const chatArr = Array.isArray(ctx.chat) ? ctx.chat : [];

    for (const msg of chatArr) {
      if (!msg || typeof msg !== 'object') continue;
      const texts = [];
      if (typeof msg.mes === 'string') texts.push(msg.mes);
      if (Array.isArray(msg.swipes)) {
        msg.swipes.forEach((s) => {
          if (typeof s === 'string') texts.push(s);
        });
      }
      if (regex) {
        for (const t of texts) {
          if (!t.includes(startTag)) continue;
          regex.lastIndex = 0;
          let m;
          while ((m = regex.exec(t)) !== null) {
            const norm = normalizeTagForKey(m[1]);
            if (norm) md5Set.add(computeTagMd5(norm));
          }
        }
      }
      if (msg.extra && msg.extra.images && typeof msg.extra.images === 'object') {
        for (const list of Object.values(msg.extra.images)) {
          if (!Array.isArray(list)) continue;
          for (const item of list) {
            const raw = typeof item === 'string' ? item : item?.tag;
            if (raw) {
              const norm = normalizeTagForKey(raw);
              if (norm) md5Set.add(computeTagMd5(norm));
            }
          }
        }
      }
    }
  } catch {
    // 忽略读取异常
  }

  return md5Set;
}

/**
 * 筛选属于当前角色的图片（当前聊天引用 MD5 / genParams.characterName / 服务端路径含角色名）
 */
export function filterItemsByCurrentCharacter(items) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const ctx = getStContext();
  const charName = (ctx.currentCharacterName ? ctx.currentCharacterName() : '').trim();
  const chatMd5s = getCurrentChatMd5Set();
  const lowerChar = charName.toLowerCase();
  const encodedChar = charName ? encodeURIComponent(charName).toLowerCase() : '';

  return items.filter((item) => {
    if (!item) return false;
    if (item.md5 && chatMd5s.has(item.md5)) return true;
    if (lowerChar) {
      const savedChar = String(item.genParams?.characterName || '').trim().toLowerCase();
      if (savedChar && savedChar === lowerChar) return true;
      const pathLower = String(item.path || '').toLowerCase();
      if (
        pathLower &&
        (pathLower.includes(`/${lowerChar}/`) || (encodedChar && pathLower.includes(`/${encodedChar}/`)))
      ) {
        return true;
      }
    }
    return false;
  });
}

/**
 * 根据图片 src URL 反查图库缓存条目（用于让聊天里已直接渲染的旧 <img> 也能关联参数与重绘）
 */
export async function findCachedEntryBySrc(src) {
  if (!src || typeof src !== 'string' || src.startsWith('data:') || src.startsWith('blob:')) return null;
  let targetPath = src;
  try {
    targetPath = decodeURIComponent(new URL(src, window.location.origin).pathname);
  } catch {
    targetPath = src;
  }
  const normalizedTarget = targetPath.replace(/^\/+/, '');
  const items = await listAllCachedImages();
  for (const item of items) {
    const p = String(item.path || '').replace(/^\/+/, '');
    if (!p) continue;
    let decodedP = p;
    try {
      decodedP = decodeURIComponent(p);
    } catch {
      // 保持原样
    }
    if (p === normalizedTarget || decodedP === normalizedTarget || normalizedTarget.endsWith(decodedP)) {
      return item;
    }
  }
  return null;
}

/**
 * 批量删除选中的缓存图片（自动跳过只读旧版服务端索引条目）
 */
export async function deleteCachedImagesBatch(items) {
  let deletedCount = 0;
  let skippedLegacyCount = 0;
  for (const item of items || []) {
    if (!item) continue;
    if (item.source === 'legacy-server') {
      skippedLegacyCount++;
      continue;
    }
    try {
      const ok = await deleteCachedImage(item);
      if (ok) deletedCount++;
    } catch {
      skippedLegacyCount++;
    }
  }
  return { deletedCount, skippedLegacyCount };
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
