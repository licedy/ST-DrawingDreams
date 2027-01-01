/**
 * 「绘梦」（ST-DrawingDreams）图库与缓存存储层
 * - 浏览器主库：独立 IndexedDB `drawing_dreams_gallery`（store: tupianhuancun，keyPath: "id"，索引键 id: "tupianshuju"）
 * - 历史旧库兼容：仅当 `indexedDB.databases()` 检测到浏览器已存在 `chatu8_gallery` 时按需只读合并读取（标识 `legacy-db`），全新环境零 `chatu8` 数据库残留
 * - 酒馆服务端：主存储目录 `user/images/<角色名或drawing_dreams_gallery>/` + 外置清单 `user/images/drawing_dreams_data/gallery_index.png`，
 *   同时只读兼容旧版 `extension_settings['st-chatu8']?.jiuguanStorage` 与 `chatu8List/图片缓存列表.png`
 */

import { md5 } from './md5.js';
import { getStContext } from './stBridge.js';
import { getConfig, saveConfig, getStorageCompressionMode, LEGACY_EXTENSION_ID } from './config.js';
import { uint8ToBase64, base64ToUint8 } from './zip.js';
import {
  normalizeServerUrl,
  normalizeDeletePath,
  uploadServerFile,
  deleteServerFile,
  fetchServerBytes,
  loadServerManifest,
  saveServerManifest,
  peekServerManifest,
  isServerManifestLoaded,
} from './serverFiles.js';

export const IDB_NAME = 'drawing_dreams_gallery';
export const LEGACY_IDB_NAME = 'chatu8_gallery';
export const IDB_VERSION = 1;
export const LEGACY_IDB_VERSION = 6;
export const IDB_STORE = 'tupianhuancun';
export const IDB_METADATA_KEY = 'tupianshuju';
export const GALLERY_INDEX_MANIFEST = 'gallery_index';
export const GALLERY_PARAMS_MANIFEST = 'gallery_params';
export const DRAWING_DREAMS_GALLERY_FALLBACK_FOLDER = 'drawing_dreams_gallery';
export const DRAWING_DREAMS_AUDIT_FOLDER = 'drawing_dreams_audit';
export const LEGACY_HUIMENG_GALLERY_FALLBACK_FOLDER = 'huimeng_gallery';
// 保留旧常量名导出兼容别名，防止任何外部模块引用报错
export const HUIMENG_GALLERY_FALLBACK_FOLDER = DRAWING_DREAMS_GALLERY_FALLBACK_FOLDER;

/**
 * 判断图库条目是否属于「画风体检 / 诊断对比」专区（与正常聊天插图严格隔离）
 */
export function isAuditGalleryItem(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.genParams?.category === 'audit' || item.genParams?.isAuditTest === true) return true;
  if (String(item.rawTag || '').startsWith('audit_test::')) return true;
  if (String(item.genParams?.rawTag || '').startsWith('audit_test::')) return true;
  const p = String(item.path || '').toLowerCase();
  if (p && p.includes(`/${DRAWING_DREAMS_AUDIT_FOLDER}/`)) return true;
  return false;
}

let dbInstance = null;
let dbOpenPromise = null;
let primaryDbExistsCache = null;

let legacyDbInstance = null;
let legacyDbOpenPromise = null;
let legacyDbExistsCache = null;

// 内存级元数据缓存与 ObjectURL 零拷贝缓存（避免每次扫描/翻页重复 JSON.parse 与 MB 级 Base64 编码）
let idbMetadataCache = null;
let idbMetadataLoadPromise = null;
let idbMetadataSaveTimer = null;
let idbMetadataDirty = false;
let flushListenersBound = false;

let legacyIdbMetadataCache = null;
let legacyIdbMetadataLoadPromise = null;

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

let tagFingerprintMap = null;
let tagFingerprintLegacyFlag = null;

function isLegacyCompatEnabled() {
  return Boolean(getConfig()?.general?.legacyCompatScan);
}

function invalidateTagFingerprintIndex() {
  tagFingerprintMap = null;
  tagFingerprintLegacyFlag = null;
}

export function invalidateIdbMetadataCache() {
  idbMetadataCache = null;
  idbMetadataLoadPromise = null;
  legacyIdbMetadataCache = null;
  legacyIdbMetadataLoadPromise = null;
  if (!legacyDbInstance) {
    legacyDbExistsCache = null;
  }
  tagFingerprintMap = null;
  tagFingerprintLegacyFlag = null;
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
 * 打开绘梦主图库 IndexedDB（drawing_dreams_gallery）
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
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = (event) => {
        const db = event.target.result;
        primaryDbExistsCache = true;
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
  primaryDbExistsCache = true;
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

let idbDatabasesQueryPromise = null;

async function queryExistingIdbNames() {
  if (typeof indexedDB === 'undefined' || typeof indexedDB.databases !== 'function') return null;
  if (!idbDatabasesQueryPromise) {
    idbDatabasesQueryPromise = Promise.resolve()
      .then(() => indexedDB.databases())
      .then((list) => {
        if (!Array.isArray(list)) return null;
        const names = new Set();
        for (const item of list) {
          if (item && item.name) names.add(item.name);
        }
        primaryDbExistsCache = names.has(IDB_NAME);
        legacyDbExistsCache = names.has(LEGACY_IDB_NAME);
        return names;
      })
      .catch(() => null)
      .finally(() => {
        idbDatabasesQueryPromise = null;
      });
  }
  return idbDatabasesQueryPromise;
}

async function hasExistingGalleryIdb() {
  if (dbInstance || primaryDbExistsCache === true) return true;
  if (primaryDbExistsCache === false) return false;
  if (typeof indexedDB === 'undefined') return false;
  if (typeof indexedDB.databases === 'function') {
    const names = await queryExistingIdbNames();
    if (names) {
      return Boolean(primaryDbExistsCache);
    }
  }
  return true;
}

/**
 * 仅通过 indexedDB.databases() 检测浏览器中是否原本已存在历史旧库 chatu8_gallery
 * - 若不存在，绝不调用 indexedDB.open('chatu8_gallery')，保证全新环境零 chatu8 数据库残留
 */
export async function hasExistingLegacyGalleryIdb() {
  if (legacyDbInstance) return true;
  if (legacyDbExistsCache !== null) return legacyDbExistsCache;
  if (typeof indexedDB === 'undefined' || typeof indexedDB.databases !== 'function') {
    legacyDbExistsCache = false;
    return false;
  }
  const names = await queryExistingIdbNames();
  if (names) {
    return Boolean(legacyDbExistsCache);
  }
  legacyDbExistsCache = false;
  return false;
}

async function openLegacyGalleryDB() {
  if (legacyDbInstance) return legacyDbInstance;
  if (!(await hasExistingLegacyGalleryIdb())) return null;
  if (legacyDbOpenPromise) return legacyDbOpenPromise;

  legacyDbOpenPromise = new Promise((resolve) => {
    let abortedCreate = false;
    try {
      const req = indexedDB.open(LEGACY_IDB_NAME);
      req.onupgradeneeded = (event) => {
        // 双重保险：若底层实际上触发了新建空库（oldVersion === 0），立即中止事务防止残留 chatu8_gallery
        if (event.oldVersion === 0) {
          abortedCreate = true;
          legacyDbExistsCache = false;
          try {
            event.target.transaction.abort();
          } catch {
            // ignore
          }
        }
      };
      req.onsuccess = (event) => {
        const db = event.target.result;
        if (abortedCreate || !db.objectStoreNames.contains(IDB_STORE)) {
          try {
            db.close();
          } catch {
            // ignore
          }
          legacyDbExistsCache = false;
          resolve(null);
          return;
        }
        db.onversionchange = () => {
          db.close();
          legacyDbInstance = null;
        };
        legacyDbInstance = db;
        resolve(db);
      };
      req.onerror = () => {
        if (abortedCreate) legacyDbExistsCache = false;
        resolve(null);
      };
    } catch {
      resolve(null);
    }
  }).finally(() => {
    legacyDbOpenPromise = null;
  });

  return legacyDbOpenPromise;
}

async function legacyIdbGet(id) {
  if (!id) return null;
  const db = await openLegacyGalleryDB();
  if (!db || !db.objectStoreNames.contains(IDB_STORE)) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction([IDB_STORE], 'readonly');
      const req = tx.objectStore(IDB_STORE).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function legacyIdbPut(record) {
  const db = await openLegacyGalleryDB();
  if (!db || !db.objectStoreNames.contains(IDB_STORE)) return null;
  return new Promise((resolve, reject) => {
    const tx = db.transaction([IDB_STORE], 'readwrite');
    const req = tx.objectStore(IDB_STORE).put(record);
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error || req.error);
    tx.onabort = () => reject(tx.error || new Error('更新旧版图库索引被中止'));
  });
}

async function legacyIdbDelete(id) {
  if (!id) return false;
  const db = await openLegacyGalleryDB();
  if (!db || !db.objectStoreNames.contains(IDB_STORE)) return false;
  return new Promise((resolve, reject) => {
    const tx = db.transaction([IDB_STORE], 'readwrite');
    tx.objectStore(IDB_STORE).delete(id);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

export async function getLegacyIdbMetadata(forceReload = false) {
  if (legacyIdbMetadataCache && !forceReload) {
    return legacyIdbMetadataCache;
  }
  if (legacyIdbMetadataLoadPromise && !forceReload) {
    return legacyIdbMetadataLoadPromise;
  }

  legacyIdbMetadataLoadPromise = (async () => {
    try {
      if (!(await hasExistingLegacyGalleryIdb())) {
        legacyIdbMetadataCache = {};
        return legacyIdbMetadataCache;
      }
      const rec = await legacyIdbGet(IDB_METADATA_KEY);
      if (rec && typeof rec.shuju === 'string') {
        const parsed = JSON.parse(rec.shuju);
        legacyIdbMetadataCache = parsed && typeof parsed === 'object' ? parsed : {};
        return legacyIdbMetadataCache;
      }
      legacyIdbMetadataCache = {};
      return legacyIdbMetadataCache;
    } catch (err) {
      console.warn('[绘梦] 读取历史旧库 chatu8_gallery 元数据失败:', err);
      return legacyIdbMetadataCache || {};
    } finally {
      legacyIdbMetadataLoadPromise = null;
    }
  })();

  return legacyIdbMetadataLoadPromise;
}

async function setLegacyIdbMetadata(metadata) {
  legacyIdbMetadataCache = metadata && typeof metadata === 'object' ? metadata : {};
  invalidateTagFingerprintIndex();
  if (!(await hasExistingLegacyGalleryIdb())) return;
  await legacyIdbPut({ id: IDB_METADATA_KEY, shuju: JSON.stringify(legacyIdbMetadataCache) });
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
      if (!(await hasExistingGalleryIdb())) {
        idbMetadataCache = {};
        return idbMetadataCache;
      }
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
  invalidateTagFingerprintIndex();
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
    let settledDefinitively = false;
    try {
      if (typeof fetch !== 'function') {
        settledDefinitively = true;
        return legacyStegoCache || {};
      }
      const ctx = getStContext();
      const urls = [
        `/user/images/${encodeURIComponent(LEGACY_STEGO_FOLDER)}/${encodeURIComponent(LEGACY_STEGO_FILENAME)}.png`,
        `/user/images/${LEGACY_STEGO_FOLDER}/${LEGACY_STEGO_FILENAME}.png`,
      ];
      for (const url of urls) {
        const resp = await fetch(url, {
          method: 'GET',
          headers: ctx.getRequestHeaders(),
          cache: 'no-store',
        });
        if (resp.ok) {
          const text = await resp.text();
          const decoded = decodeLegacyStegoPayload(text);
          if (decoded) {
            legacyStegoCache = decoded;
            invalidateTagFingerprintIndex();
          }
          settledDefinitively = true;
          break;
        }
        if (resp.status === 404) {
          settledDefinitively = true;
        }
      }
    } catch {
      // 网络暂不可用或酒馆尚未就绪时不永久锁死，后续切聊/扫描可自动重试
    } finally {
      if (settledDefinitively) {
        legacyStegoLoaded = true;
      }
      legacyStegoPromise = null;
    }
    return legacyStegoCache || {};
  })();

  return legacyStegoPromise;
}

export function isLegacyStegoReady() {
  return legacyStegoLoaded;
}

let memoLegacyS1 = undefined;
let memoLegacyS2 = undefined;
let memoLegacyMerged = null;

function getLegacyServerStorage() {
  const ctx = getStContext();
  const fromSettings = ctx.extensionSettings?.[LEGACY_EXTENSION_ID]?.jiuguanStorage;
  const s1 = fromSettings && typeof fromSettings === 'object' ? fromSettings : null;
  const s2 = legacyStegoCache && typeof legacyStegoCache === 'object' ? legacyStegoCache : null;
  if (!s1 && !s2) return {};
  if (!s2) return s1;
  if (!s1) return s2;
  if (memoLegacyMerged && memoLegacyS1 === s1 && memoLegacyS2 === s2) {
    return memoLegacyMerged;
  }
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
  memoLegacyS1 = s1;
  memoLegacyS2 = s2;
  memoLegacyMerged = merged;
  return merged;
}

let galleryInitPromise = null;
let galleryParamsInitPromise = null;
let gallerySlimScheduled = false;

const SLIM_GEN_PARAMS_KEYS = new Set([
  'characterName',
  'category',
  'isAuditTest',
  'auditLabel',
  'styleName',
  'model',
  'editedTag',
]);

function getEntryParamKey(entry, md5Key = '') {
  if (!entry || typeof entry !== 'object') return '';
  if (entry.uuid) return String(entry.uuid);
  if (entry.path) return normalizeDeletePath(entry.path);
  if (md5Key && entry.date) return `${md5Key}_${entry.date}`;
  return '';
}

function buildSlimGenParamsStub(gp) {
  if (!gp || typeof gp !== 'object') return null;
  const stub = {};
  if (gp.characterName) stub.characterName = gp.characterName;
  if (gp.category) stub.category = gp.category;
  if (gp.isAuditTest === true) stub.isAuditTest = true;
  if (gp.auditLabel) stub.auditLabel = gp.auditLabel;
  if (gp.styleName) stub.styleName = gp.styleName;
  if (gp.model) stub.model = gp.model;
  if (gp.editedTag && gp.editedTag !== gp.rawTag) {
    stub.editedTag = gp.editedTag;
  }
  return Object.keys(stub).length > 0 ? stub : null;
}

function isHeavyInlineGenParams(gp) {
  if (!gp || typeof gp !== 'object') return false;
  for (const k of Object.keys(gp)) {
    if (!SLIM_GEN_PARAMS_KEYS.has(k)) return true;
  }
  return false;
}

export async function ensureGalleryParamsStore() {
  if (isServerManifestLoaded(GALLERY_PARAMS_MANIFEST)) {
    return peekServerManifest(GALLERY_PARAMS_MANIFEST, {});
  }
  if (galleryParamsInitPromise) return galleryParamsInitPromise;
  galleryParamsInitPromise = loadServerManifest(GALLERY_PARAMS_MANIFEST, {}).finally(() => {
    galleryParamsInitPromise = null;
  });
  return galleryParamsInitPromise;
}

function attachHydratedParamsFromMap(entry, paramsMap, md5Key = '') {
  if (!entry || typeof entry !== 'object' || !paramsMap || typeof paramsMap !== 'object') {
    return entry?.genParams || null;
  }
  const key = getEntryParamKey(entry, md5Key || entry.md5 || '');
  const ext = key ? paramsMap[key] : null;
  if (ext && typeof ext === 'object') {
    entry.genParams = entry.genParams ? { ...ext, ...entry.genParams, ...ext } : { ...ext };
  }
  return entry.genParams || null;
}

/**
 * 按需为单张图片条目水合完整生成参数（打开单张看图器 / 编辑 Tag / 局部重绘时调用，日常聊天零开销）
 */
export async function ensureEntryGenParams(entry, md5Key = '') {
  if (!entry || typeof entry !== 'object') return null;
  if (entry.source && entry.source !== 'server') {
    return entry.genParams || null;
  }
  if (!entry.hasExtParams && isHeavyInlineGenParams(entry.genParams)) {
    return entry.genParams;
  }
  if (isServerManifestLoaded(GALLERY_PARAMS_MANIFEST)) {
    return attachHydratedParamsFromMap(entry, peekServerManifest(GALLERY_PARAMS_MANIFEST, {}), md5Key);
  }
  const paramsMap = await ensureGalleryParamsStore();
  return attachHydratedParamsFromMap(entry, paramsMap, md5Key);
}

function hasUnmigratedHeavyServerParams(serverIndex) {
  if (!serverIndex || typeof serverIndex !== 'object') return false;
  for (const group of Object.values(serverIndex)) {
    if (!group || !Array.isArray(group.images)) continue;
    for (const img of group.images) {
      if (img && (!img.hasExtParams || isHeavyInlineGenParams(img.genParams)) && isHeavyInlineGenParams(img.genParams)) {
        return true;
      }
    }
  }
  return false;
}

function scheduleSlimGalleryIndexMigration() {
  if (gallerySlimScheduled) return;
  gallerySlimScheduled = true;
  const runner = async () => {
    try {
      const serverIndex = peekServerManifest(GALLERY_INDEX_MANIFEST, {});
      if (!hasUnmigratedHeavyServerParams(serverIndex)) return;
      const paramsMap = await ensureGalleryParamsStore();
      let paramsChanged = false;
      const pendingSlimTargets = [];

      for (const [md5Key, group] of Object.entries(serverIndex)) {
        if (!group || !Array.isArray(group.images)) continue;
        for (const img of group.images) {
          if (!img || !isHeavyInlineGenParams(img.genParams)) continue;
          const pKey = getEntryParamKey(img, md5Key);
          if (!pKey) continue;
          paramsMap[pKey] = { ...(paramsMap[pKey] || {}), ...img.genParams };
          paramsChanged = true;
          pendingSlimTargets.push(img);
        }
      }

      if (!paramsChanged || pendingSlimTargets.length === 0) return;

      // 先将完整参数安全落盘至 gallery_params.png，确认成功后再瘦身 gallery_index.png，杜绝中途关闭丢参数
      const savedParamsOk = await saveServerManifest(GALLERY_PARAMS_MANIFEST, paramsMap, { immediate: true });
      if (!savedParamsOk) return;

      for (const img of pendingSlimTargets) {
        img.genParams = buildSlimGenParamsStub(img.genParams);
        img.hasExtParams = true;
      }
      await saveServerManifest(GALLERY_INDEX_MANIFEST, serverIndex, { immediate: true });
    } catch {
      // 空闲期迁移异常静默忽略，内存与原索引仍完整保留
    } finally {
      gallerySlimScheduled = false;
    }
  };

  if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(() => {
      runner();
    }, { timeout: 6000 });
  } else {
    setTimeout(() => {
      runner();
    }, 3200);
  }
}

/**
 * 初始化外置图库轻量索引（user/images/drawing_dreams_data/gallery_index.png，自动搬家兼容旧 huimeng_data）
 * - 启动期仅加载轻量索引，重型生图参数独立存放于 gallery_params.png 按需懒加载
 * - 若检测到历史未拆分的臃肿内联 genParams，自动在浏览器空闲期无损拆分瘦身，不阻塞首屏启动
 */
export async function initServerGalleryStorage() {
  if (galleryInitPromise) return galleryInitPromise;
  galleryInitPromise = (async () => {
    const serverIndex = await loadServerManifest(GALLERY_INDEX_MANIFEST, {});
    const cfg = getConfig();
    const legacyInline = cfg?.storage?.serverStorage;
    if (legacyInline && typeof legacyInline === 'object' && Object.keys(legacyInline).length > 0) {
      let mergedAny = false;
      for (const [md5Key, group] of Object.entries(legacyInline)) {
        if (!group || !Array.isArray(group.images) || group.images.length === 0) continue;
        if (!serverIndex[md5Key]) {
          serverIndex[md5Key] = group;
          mergedAny = true;
        } else {
          const existing = Array.isArray(serverIndex[md5Key].images) ? serverIndex[md5Key].images : [];
          const seen = new Set(existing.map((x) => x?.uuid || x?.path));
          for (const img of group.images) {
            const k = img?.uuid || img?.path;
            if (img && k && !seen.has(k)) {
              existing.push(img);
              seen.add(k);
              mergedAny = true;
            }
          }
          serverIndex[md5Key].images = existing;
          if (!serverIndex[md5Key].rawTag && group.rawTag) {
            serverIndex[md5Key].rawTag = group.rawTag;
          }
        }
      }
      cfg.storage.serverStorage = {};
      saveConfig('slim-server-storage', true);
      if (mergedAny) {
        await saveServerManifest(GALLERY_INDEX_MANIFEST, serverIndex, { immediate: true });
      }
    }
    if (hasUnmigratedHeavyServerParams(serverIndex)) {
      scheduleSlimGalleryIndexMigration();
    }
    invalidateTagFingerprintIndex();
    return serverIndex;
  })().finally(() => {
    galleryInitPromise = null;
  });
  return galleryInitPromise;
}

async function ensureHuimengServerStorage() {
  if (!isServerManifestLoaded(GALLERY_INDEX_MANIFEST)) {
    return initServerGalleryStorage();
  }
  return peekServerManifest(GALLERY_INDEX_MANIFEST, {});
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

// =====================================================================
// 100% RGB 无损 PNG 精简压缩（纯二进制解析 + 最优行滤镜 + 原生 DEFLATE）
// - 不经过 Canvas 预乘 alpha，保证每一个像素的 RGB 数值 100% 比特级一致
// - 完整保留 NovelAI 原始元数据块（tEXt / iTXt / sRGB / gAMA / pHYs）
// - 若全图不透明（含 NovelAI 隐形水印仅改动 alpha 最低位 254/255），自动剥离冗余透明通道转为 24-bit RGB
// - 若存在真实半透明像素（alpha < 254），完整保留 32-bit RGBA 透明通道
// =====================================================================

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
let crc32TableCache = null;

function getCrc32Table() {
  if (crc32TableCache) return crc32TableCache;
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  crc32TableCache = table;
  return table;
}

function crc32PngChunk(typeBytes, dataBytes) {
  const table = getCrc32Table();
  let c = 0xffffffff;
  for (let i = 0; i < typeBytes.length; i++) {
    c = table[(c ^ typeBytes[i]) & 0xff] ^ (c >>> 8);
  }
  for (let i = 0; i < dataBytes.length; i++) {
    c = table[(c ^ dataBytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function readUint32BE(buf, off) {
  return ((buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]) >>> 0;
}

function writeUint32BE(buf, off, val) {
  buf[off] = (val >>> 24) & 0xff;
  buf[off + 1] = (val >>> 16) & 0xff;
  buf[off + 2] = (val >>> 8) & 0xff;
  buf[off + 3] = val & 0xff;
}

function makePngChunk(typeStr, dataBytes) {
  const typeBytes = new Uint8Array(4);
  for (let i = 0; i < 4; i++) typeBytes[i] = typeStr.charCodeAt(i);
  const out = new Uint8Array(12 + dataBytes.length);
  writeUint32BE(out, 0, dataBytes.length);
  out.set(typeBytes, 4);
  out.set(dataBytes, 8);
  writeUint32BE(out, 8 + dataBytes.length, crc32PngChunk(typeBytes, dataBytes));
  return out;
}

async function runZlibStream(inputBytes, mode) {
  const StreamCtor = mode === 'compress' ? globalThis.CompressionStream : globalThis.DecompressionStream;
  if (typeof StreamCtor !== 'function') {
    throw new Error('当前环境不支持原生 CompressionStream/DecompressionStream');
  }
  const stream = new StreamCtor('deflate');
  const writer = stream.writable.getWriter();
  const writePromise = writer.write(inputBytes).then(() => writer.close());
  const reader = stream.readable.getReader();
  const chunks = [];
  let totalLen = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value && value.byteLength) {
      chunks.push(value);
      totalLen += value.byteLength;
    }
  }
  await writePromise;
  const out = new Uint8Array(totalLen);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function unfilterPngScanlines(raw, width, height, bpp) {
  const stride = width * bpp;
  if (raw.length < height * (stride + 1)) {
    throw new Error('PNG 解压像素长度不匹配');
  }
  const pixels = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const inOff = y * (stride + 1);
    const outOff = y * stride;
    const fType = raw[inOff];
    for (let x = 0; x < stride; x++) {
      const val = raw[inOff + 1 + x];
      const a = x >= bpp ? pixels[outOff + x - bpp] : 0;
      const b = y > 0 ? pixels[outOff - stride + x] : 0;
      const c = x >= bpp && y > 0 ? pixels[outOff - stride + x - bpp] : 0;
      let recon;
      if (fType === 0) recon = val;
      else if (fType === 1) recon = (val + a) & 0xff;
      else if (fType === 2) recon = (val + b) & 0xff;
      else if (fType === 3) recon = (val + ((a + b) >> 1)) & 0xff;
      else if (fType === 4) recon = (val + paethPredictor(a, b, c)) & 0xff;
      else throw new Error(`未知 PNG 行滤镜类型: ${fType}`);
      pixels[outOff + x] = recon;
    }
  }
  return pixels;
}

function refilterPngScanlinesOptimal(pixels, width, height, bpp) {
  const stride = width * bpp;
  const out = new Uint8Array(height * (stride + 1));
  const candidates = [
    new Uint8Array(stride),
    new Uint8Array(stride),
    new Uint8Array(stride),
    new Uint8Array(stride),
    new Uint8Array(stride),
  ];

  for (let y = 0; y < height; y++) {
    const rowOff = y * stride;
    const prevOff = rowOff - stride;
    let s0 = 0;
    let s1 = 0;
    let s2 = 0;
    let s3 = 0;
    let s4 = 0;

    for (let x = 0; x < stride; x++) {
      const px = pixels[rowOff + x];
      const a = x >= bpp ? pixels[rowOff + x - bpp] : 0;
      const b = y > 0 ? pixels[prevOff + x] : 0;
      const c = x >= bpp && y > 0 ? pixels[prevOff + x - bpp] : 0;

      const v0 = px;
      const v1 = (px - a) & 0xff;
      const v2 = (px - b) & 0xff;
      const v3 = (px - ((a + b) >> 1)) & 0xff;
      const v4 = (px - paethPredictor(a, b, c)) & 0xff;

      candidates[0][x] = v0;
      candidates[1][x] = v1;
      candidates[2][x] = v2;
      candidates[3][x] = v3;
      candidates[4][x] = v4;

      s0 += v0 < 128 ? v0 : 256 - v0;
      s1 += v1 < 128 ? v1 : 256 - v1;
      s2 += v2 < 128 ? v2 : 256 - v2;
      s3 += v3 < 128 ? v3 : 256 - v3;
      s4 += v4 < 128 ? v4 : 256 - v4;
    }

    let bestType = 0;
    let bestScore = s0;
    if (s1 < bestScore) { bestScore = s1; bestType = 1; }
    if (s2 < bestScore) { bestScore = s2; bestType = 2; }
    if (s3 < bestScore) { bestScore = s3; bestType = 3; }
    if (s4 < bestScore) { bestScore = s4; bestType = 4; }

    const outOff = y * (stride + 1);
    out[outOff] = bestType;
    out.set(candidates[bestType], outOff + 1);
  }

  return out;
}

/**
 * 纯二进制 100% RGB 无损 PNG 精简压缩
 * @returns {Promise<{ bytes: Uint8Array, compressed: boolean, colorType: number }>}
 */
export async function compressPngBytesLossless(pngBytes) {
  if (!(pngBytes instanceof Uint8Array) || pngBytes.length < 33) {
    return { bytes: pngBytes, compressed: false, colorType: -1 };
  }
  for (let i = 0; i < 8; i++) {
    if (pngBytes[i] !== PNG_SIG[i]) {
      return { bytes: pngBytes, compressed: false, colorType: -1 };
    }
  }
  if (typeof globalThis.CompressionStream !== 'function' || typeof globalThis.DecompressionStream !== 'function') {
    return { bytes: pngBytes, compressed: false, colorType: -1 };
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatParts = [];
  let idatTotal = 0;
  const preservedChunks = [];
  const PRESERVE_TYPES = new Set(['sRGB', 'gAMA', 'cHRM', 'pHYs', 'tEXt', 'iTXt', 'zTXt']);

  let pos = 8;
  while (pos + 12 <= pngBytes.length) {
    const len = readUint32BE(pngBytes, pos);
    const type = String.fromCharCode(
      pngBytes[pos + 4],
      pngBytes[pos + 5],
      pngBytes[pos + 6],
      pngBytes[pos + 7]
    );
    const dataStart = pos + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > pngBytes.length) break;

    if (type === 'IHDR' && len === 13) {
      width = readUint32BE(pngBytes, dataStart);
      height = readUint32BE(pngBytes, dataStart + 4);
      bitDepth = pngBytes[dataStart + 8];
      colorType = pngBytes[dataStart + 9];
      interlace = pngBytes[dataStart + 12];
    } else if (type === 'IDAT') {
      idatParts.push(pngBytes.subarray(dataStart, dataEnd));
      idatTotal += len;
    } else if (PRESERVE_TYPES.has(type)) {
      preservedChunks.push(pngBytes.slice(pos, dataEnd + 4));
    } else if (type === 'IEND') {
      break;
    }
    pos = dataEnd + 4;
  }

  // 仅处理标准 8-bit 非隔行 RGB(2) / RGBA(6) PNG，其他格式原样保留
  if (!width || !height || bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6) || idatTotal === 0) {
    return { bytes: pngBytes, compressed: false, colorType };
  }

  const idatJoined = new Uint8Array(idatTotal);
  let off = 0;
  for (const part of idatParts) {
    idatJoined.set(part, off);
    off += part.byteLength;
  }

  const rawScanlines = await runZlibStream(idatJoined, 'decompress');
  const srcBpp = colorType === 6 ? 4 : 3;
  const srcPixels = unfilterPngScanlines(rawScanlines, width, height, srcBpp);

  let dstColorType = colorType;
  let dstBpp = srcBpp;
  let dstPixels = srcPixels;

  if (colorType === 6) {
    // 检查是否存在真实半透明像素；若全图 alpha >= 254（不透明或仅含 NAI 隐形水印 alpha LSB），剥离冗余透明通道转为 24-bit RGB
    let isOpaque = true;
    const totalPixels = width * height;
    for (let i = 0; i < totalPixels; i++) {
      if (srcPixels[i * 4 + 3] < 254) {
        isOpaque = false;
        break;
      }
    }
    if (isOpaque) {
      dstColorType = 2;
      dstBpp = 3;
      dstPixels = new Uint8Array(totalPixels * 3);
      for (let i = 0; i < totalPixels; i++) {
        dstPixels[i * 3] = srcPixels[i * 4];
        dstPixels[i * 3 + 1] = srcPixels[i * 4 + 1];
        dstPixels[i * 3 + 2] = srcPixels[i * 4 + 2];
      }
    }
  }

  const filtered = refilterPngScanlinesOptimal(dstPixels, width, height, dstBpp);
  const compressedIdat = await runZlibStream(filtered, 'compress');

  const ihdrData = new Uint8Array(13);
  writeUint32BE(ihdrData, 0, width);
  writeUint32BE(ihdrData, 4, height);
  ihdrData[8] = 8;
  ihdrData[9] = dstColorType;
  ihdrData[10] = 0;
  ihdrData[11] = 0;
  ihdrData[12] = 0;

  const ihdrChunk = makePngChunk('IHDR', ihdrData);
  const idatChunk = makePngChunk('IDAT', compressedIdat);
  const iendChunk = makePngChunk('IEND', new Uint8Array(0));

  let totalOutLen = PNG_SIG.length + ihdrChunk.length + idatChunk.length + iendChunk.length;
  for (const ch of preservedChunks) totalOutLen += ch.length;

  // 只有在确实比原图更小时才采用压缩结果
  if (totalOutLen >= pngBytes.length) {
    return { bytes: pngBytes, compressed: false, colorType };
  }

  const out = new Uint8Array(totalOutLen);
  let cursor = 0;
  out.set(PNG_SIG, cursor); cursor += PNG_SIG.length;
  out.set(ihdrChunk, cursor); cursor += ihdrChunk.length;
  for (const ch of preservedChunks) {
    out.set(ch, cursor);
    cursor += ch.length;
  }
  out.set(idatChunk, cursor); cursor += idatChunk.length;
  out.set(iendChunk, cursor);

  return { bytes: out, compressed: true, colorType: dstColorType };
}

export async function compressPngLossless(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png')) {
    return { dataUrl, format: 'png', compressed: false };
  }
  const base64Body = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
  const srcBytes = base64ToUint8(base64Body);
  const res = await compressPngBytesLossless(srcBytes);
  if (!res.compressed) {
    return { dataUrl, format: 'png', compressed: false };
  }
  return {
    dataUrl: `data:image/png;base64,${uint8ToBase64(res.bytes)}`,
    format: 'png',
    compressed: true,
  };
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
 * 合并读取同一 MD5 下的所有缓存图（drawing_dreams_gallery + 绘梦酒馆索引 + 按需只读兼容 chatu8_gallery / jiuguanStorage）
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
  let hasPrimaryIndex = false;
  const legacyEnabled = isLegacyCompatEnabled();

  // 1) 原版酒馆服务端索引（仅开启旧版兼容扫描时只读合并）
  const legacyServer = legacyEnabled ? getLegacyServerStorage()[md5Key] : null;
  if (legacyServer && Array.isArray(legacyServer.images)) {
    preferredIndex = legacyServer.index || 0;
    for (const img of legacyServer.images) {
      if (img.isVideo) continue;
      pushUnique({ ...img, source: 'legacy-server', date: img.date || 0 });
    }
  }

  const [hmServerMap, metadata, legacyMetadata] = await Promise.all([
    ensureHuimengServerStorage(),
    getIdbMetadata(),
    legacyEnabled ? getLegacyIdbMetadata() : Promise.resolve({}),
  ]);

  // 2) 历史旧库浏览器 IndexedDB (chatu8_gallery -> tupianhuancun，仅开启旧版兼容且已存在时只读合并)
  const legacyDbEntry = legacyEnabled ? legacyMetadata[md5Key] : null;
  if (legacyDbEntry && Array.isArray(legacyDbEntry.images)) {
    preferredIndex = legacyDbEntry.index ?? preferredIndex;
    for (const img of legacyDbEntry.images) {
      if (img.isVideo) continue;
      pushUnique({ ...img, source: 'legacy-db', date: img.date || 0 });
    }
  }

  // 3) 绘梦酒馆正常存储空间外置索引 (drawing_dreams_data/gallery_index.png)
  const hmServer = hmServerMap[md5Key];
  if (hmServer && Array.isArray(hmServer.images)) {
    if (Number.isInteger(hmServer.index)) {
      preferredIndex = hmServer.index;
      hasPrimaryIndex = true;
    }
    for (const img of hmServer.images) {
      if (img.isVideo) continue;
      pushUnique({ ...img, source: 'server', date: img.date || 0 });
    }
  }

  // 4) 绘梦主浏览器 IndexedDB (drawing_dreams_gallery -> tupianhuancun)
  const dbEntry = metadata[md5Key];
  if (dbEntry && Array.isArray(dbEntry.images)) {
    if (!hasPrimaryIndex && Number.isInteger(dbEntry.index)) {
      preferredIndex = dbEntry.index;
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
    rawTag:
      hmServer?.rawTag ||
      dbEntry?.rawTag ||
      dbEntry?.change ||
      legacyDbEntry?.rawTag ||
      legacyDbEntry?.change ||
      legacyServer?.change ||
      '',
  };
}

export function peekImageDataUrlSync(imageEntry, preferThumbnail = false) {
  if (!imageEntry) return null;
  if (typeof imageEntry._directSrc === 'string' && imageEntry._directSrc) {
    return imageEntry._directSrc;
  }
  if (imageEntry.source === 'server' || imageEntry.source === 'legacy-server') {
    const targetPath = preferThumbnail && imageEntry.thumbnail_path ? imageEntry.thumbnail_path : imageEntry.path;
    return targetPath ? normalizeServerUrl(targetPath) : null;
  }
  const lookupId = preferThumbnail && imageEntry.thumbnail_uuid ? imageEntry.thumbnail_uuid : imageEntry.uuid;
  if (!lookupId || !canUseBlobUrl()) return null;
  const cachedUrl = getCachedBlobUrl(lookupId);
  if (cachedUrl) return cachedUrl;
  if (preferThumbnail && imageEntry.uuid && lookupId !== imageEntry.uuid) {
    const fullCached = getCachedBlobUrl(imageEntry.uuid);
    if (fullCached) return fullCached;
  }
  return null;
}

export async function resolveImageDataUrl(imageEntry, preferThumbnail = false) {
  if (!imageEntry) return null;

  const syncHit = peekImageDataUrlSync(imageEntry, preferThumbnail);
  if (syncHit) return syncHit;

  const lookupId = preferThumbnail && imageEntry.thumbnail_uuid ? imageEntry.thumbnail_uuid : imageEntry.uuid;
  if (!lookupId) return null;

  const useBlob = canUseBlobUrl();

  const inflightKey = `${imageEntry.source || 'db'}:${lookupId}:${useBlob ? 'b' : 'd'}`;
  if (inflightUrlReads.has(inflightKey)) {
    return inflightUrlReads.get(inflightKey);
  }

  const readRecordById = async (targetId) => {
    if (imageEntry.source === 'legacy-db') {
      const legacyRec = await legacyIdbGet(targetId);
      if (legacyRec && legacyRec.data) return legacyRec;
      if (await hasExistingGalleryIdb()) {
        return idbGet(targetId);
      }
      return null;
    }
    const primaryRec = (await hasExistingGalleryIdb()) ? await idbGet(targetId) : null;
    if (primaryRec && primaryRec.data) return primaryRec;
    if (await hasExistingLegacyGalleryIdb()) {
      return legacyIdbGet(targetId);
    }
    return null;
  };

  const readPromise = (async () => {
    try {
      let rec = await readRecordById(lookupId);
      let resolvedId = lookupId;
      if (!rec && preferThumbnail && imageEntry.uuid && imageEntry.uuid !== lookupId) {
        rec = await readRecordById(imageEntry.uuid);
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
 * 后台异步持久化某槽位当前页码（防抖写入主库/服务端；旧库仅更新内存会话索引，保持只读不落盘）
 */
export function persistActiveImageIndex(rawTagOrMd5, clampedIndex) {
  const md5Key =
    rawTagOrMd5.length === 32 && /^[a-f0-9]{32}$/.test(rawTagOrMd5)
      ? rawTagOrMd5
      : computeTagMd5(rawTagOrMd5);

  if (legacyIdbMetadataCache && legacyIdbMetadataCache[md5Key]) {
    legacyIdbMetadataCache[md5Key].index = clampedIndex;
  }

  if (idbMetadataCache && idbMetadataCache[md5Key]) {
    idbMetadataCache[md5Key].index = clampedIndex;
    scheduleIdbMetadataSave(idbMetadataCache);
  }

  ensureHuimengServerStorage()
    .then((hmServer) => {
      if (hmServer[md5Key]) {
        hmServer[md5Key].index = clampedIndex;
        saveServerManifest(GALLERY_INDEX_MANIFEST, hmServer);
      }
    })
    .catch(() => {});
}

function buildCompactTagFingerprint(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .toLowerCase()
    .replace(/[\s\r\n*_~`]+/g, '')
    .replace(/，/g, ',')
    .replace(/；/g, ';')
    .replace(/：/g, ':')
    .replace(/《/g, '<')
    .replace(/》/g, '>')
    .replace(/^,+|,+$/g, '');
}

async function getTagFingerprintMap() {
  const legacyEnabled = isLegacyCompatEnabled();
  if (tagFingerprintMap && tagFingerprintLegacyFlag === legacyEnabled) return tagFingerprintMap;
  const map = new Map();
  const indexBucket = (bucket) => {
    if (!bucket || typeof bucket !== 'object') return;
    for (const [md5Key, group] of Object.entries(bucket)) {
      if (!group || !Array.isArray(group.images) || group.images.length === 0) continue;
      const candidates = [group.rawTag, group.change];
      for (const img of group.images) {
        if (img?.genParams?.rawTag) candidates.push(img.genParams.rawTag);
        if (img?.genParams?.editedTag) candidates.push(img.genParams.editedTag);
      }
      for (const cand of candidates) {
        if (!cand || typeof cand !== 'string') continue;
        const fp = buildCompactTagFingerprint(cand);
        if (fp.length >= 8 && !map.has(fp)) {
          map.set(fp, md5Key);
        }
      }
    }
  };
  const [metadata, legacyMetadata, hmServer] = await Promise.all([
    getIdbMetadata(),
    legacyEnabled ? getLegacyIdbMetadata() : Promise.resolve({}),
    ensureHuimengServerStorage(),
  ]);
  indexBucket(hmServer);
  indexBucket(metadata);
  if (legacyEnabled) {
    indexBucket(legacyMetadata);
    indexBucket(getLegacyServerStorage());
  }
  tagFingerprintMap = map;
  tagFingerprintLegacyFlag = legacyEnabled;
  return map;
}

/**
 * 兼容历史旧聊天的多候选缓存查找：
 * 1) 优先 O(1) 命中标准 normalizeTagForKey 的 MD5
 * 2) 若未命中，依次探测旧版保留换行/未去空格/未宏替换等历史 MD5 变体（全内存 O(1)）
 * 3) 最后通过忽略空白与 Markdown 符号的缓存指纹反查（解决历史聊天排版/空格/人设小幅变动导致老图不显示）
 */
export async function findCachedImageForTag(rawContent, normalizedTag = '') {
  const norm = normalizedTag || normalizeTagForKey(rawContent);
  if (!norm && !rawContent) return null;

  const primaryMd5 = norm ? computeTagMd5(norm) : '';
  if (primaryMd5) {
    const direct = await getCachedImageByTag(primaryMd5);
    if (direct) return direct;
  }

  const legacyEnabled = isLegacyCompatEnabled();

  // 2) 全内存检查常见旧版 MD5 变体（零额外 I/O）
  const [metadata, legacyMetadata, hmServer] = await Promise.all([
    getIdbMetadata(),
    legacyEnabled ? getLegacyIdbMetadata() : Promise.resolve({}),
    ensureHuimengServerStorage(),
  ]);
  const legacyServer = legacyEnabled ? getLegacyServerStorage() : {};
  const hasMd5Bucket = (k) =>
    Boolean(
      (hmServer[k]?.images && hmServer[k].images.length > 0) ||
      (metadata[k]?.images && metadata[k].images.length > 0) ||
      (legacyEnabled && legacyMetadata[k]?.images && legacyMetadata[k].images.length > 0) ||
      (legacyEnabled && legacyServer[k]?.images && legacyServer[k].images.length > 0)
    );

  const rawStr = typeof rawContent === 'string' ? rawContent : '';
  const variants = new Set();
  if (rawStr) {
    const trimmed = rawStr.trim();
    const rawNoNewline = trimmed
      .replaceAll('\r', '')
      .replaceAll('\n', '')
      .replaceAll('《', '<')
      .replaceAll('》', '>')
      .replace(/，/g, ',')
      .replace(/；/g, ';')
      .replace(/：/g, ':');
    variants.add(rawStr);
    variants.add(trimmed);
    variants.add(trimmed.replace(/\r\n/g, '\n'));
    variants.add(trimmed.replace(/[\r\n]+/g, ' '));
    variants.add(rawNoNewline);
    variants.add(rawNoNewline.replace(/\s+/g, ' '));
  }
  if (norm) {
    variants.add(norm.replace(/\s+/g, ' '));
    variants.add(norm.replace(/,\s+/g, ','));
    variants.add(norm.replace(/,+$/, ''));
  }

  for (const v of variants) {
    if (!v) continue;
    const k = computeTagMd5(v);
    if (k === primaryMd5) continue;
    if (hasMd5Bucket(k)) {
      const hit = await getCachedImageByTag(k);
      if (hit) return hit;
    }
  }

  // 3) 缓存元数据指纹反查（忽略空白/换行/尾逗号/Markdown 修饰符）
  const fpMap = await getTagFingerprintMap();
  if (fpMap.size > 0) {
    const fpCandidates = [buildCompactTagFingerprint(norm), buildCompactTagFingerprint(rawStr)];
    for (const fp of fpCandidates) {
      if (fp.length >= 8 && fpMap.has(fp)) {
        const hit = await getCachedImageByTag(fpMap.get(fp));
        if (hit) return hit;
      }
    }
  }

  return null;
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
    if (legacyIdbMetadataCache && legacyIdbMetadataCache[md5Key]) {
      legacyIdbMetadataCache[md5Key].index = clamped;
    }
    const metadata = await getIdbMetadata();
    if (metadata[md5Key]) {
      metadata[md5Key].index = clamped;
      await setIdbMetadata(metadata);
    }
    const hmServer = await ensureHuimengServerStorage();
    if (hmServer[md5Key]) {
      hmServer[md5Key].index = clamped;
      await saveServerManifest(GALLERY_INDEX_MANIFEST, hmServer, { immediate: true });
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
  const compressionMode = getStorageCompressionMode(cfg);
  if (compressionMode === 'lossless_png') {
    try {
      const compressed = await compressPngLossless(dataUrl);
      if (compressed?.dataUrl) {
        finalDataUrl = compressed.dataUrl;
        format = 'png';
      }
    } catch (e) {
      console.warn('[绘梦] 无损 PNG 精简压缩失败，回退保存原始 PNG:', e);
    }
  } else if (compressionMode === 'webp_hq') {
    try {
      const compressed = await compressImageHighQuality(dataUrl);
      if (compressed?.dataUrl) {
        finalDataUrl = compressed.dataUrl;
        format = compressed.format || 'webp';
      }
    } catch (e) {
      console.warn('[绘梦] 极高画质 WebP 压缩失败，回退保存原始 PNG:', e);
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
  const isAuditItem =
    genParams?.category === 'audit' ||
    genParams?.isAuditTest === true ||
    String(rawTag || '').startsWith('audit_test::');
  const curCharName = isAuditItem ? '' : ctxForChar.currentCharacterName ? ctxForChar.currentCharacterName() : '';
  const enrichedGenParams = {
    ...(genParams || {}),
    rawTag,
    ...(isAuditItem ? { category: 'audit', isAuditTest: true } : {}),
    characterName: isAuditItem ? '' : genParams?.characterName || curCharName || '',
  };

  // 若用户选择「存到酒馆服务端」：正常图写入 user/images/<角色名或drawing_dreams_gallery>/，诊断对比图独立写入 drawing_dreams_audit/
  if (cfg.storage.target === 'server') {
    try {
      const folder = isAuditItem
        ? DRAWING_DREAMS_AUDIT_FOLDER
        : curCharName || DRAWING_DREAMS_GALLERY_FALLBACK_FOLDER;
      const mainUp = await uploadServerFile({
        base64: base64Body,
        format,
        folder,
        filename: `drawing_dreams_${md5Key.slice(0, 8)}_${now}`,
      });
      const imagePath = mainUp.path;

      let thumbnailPath = null;
      if (thumbBytes) {
        try {
          const thumbUp = await uploadServerFile({
            base64: uint8ToBase64(thumbBytes),
            format: 'jpeg',
            folder,
            filename: `thumb_drawing_dreams_${md5Key.slice(0, 8)}_${now}`,
          });
          thumbnailPath = thumbUp.path;
        } catch {
          // 缩略图上传失败不影响原图保存
        }
      }

      const [hmServer, paramsMap] = await Promise.all([
        ensureHuimengServerStorage(),
        ensureGalleryParamsStore(),
      ]);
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
        genParams: buildSlimGenParamsStub(enrichedGenParams),
        hasExtParams: true,
      };
      const paramKey = getEntryParamKey(entryObj, md5Key);
      if (paramKey) {
        paramsMap[paramKey] = enrichedGenParams;
      }

      if (!hmServer[md5Key]) {
        hmServer[md5Key] = { images: [entryObj], index: 0, change: '', rawTag };
      } else {
        if (!Array.isArray(hmServer[md5Key].images)) hmServer[md5Key].images = [];
        hmServer[md5Key].images.push(entryObj);
        hmServer[md5Key].rawTag = hmServer[md5Key].rawTag || rawTag;
      }

      const merged = await getMergedImagesByMd5(md5Key);
      const newIndex = Math.max(0, merged.images.length - 1);
      hmServer[md5Key].index = newIndex;
      invalidateTagFingerprintIndex();
      await Promise.all([
        saveServerManifest(GALLERY_INDEX_MANIFEST, hmServer, { immediate: true }),
        paramKey ? saveServerManifest(GALLERY_PARAMS_MANIFEST, paramsMap) : Promise.resolve(true),
      ]);

      return {
        md5: md5Key,
        src: normalizeServerUrl(imagePath),
        entry: { ...entryObj, genParams: enrichedGenParams, source: 'server' },
        index: newIndex,
        total: merged.images.length,
        images: merged.images,
      };
    } catch (serverUploadErr) {
      const ctxCheck = getStContext();
      if (ctxCheck.isST) {
        throw serverUploadErr;
      }
    }
  }

  // 用户选择「存到浏览器」（或纯离线无后端预览环境回退）：存到主浏览器 IndexedDB drawing_dreams_gallery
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
 * - 默认水合外置 gallery_params.png 以支持按提示词全文搜索与图库大图参数展示；仅统计空间时可传 includeFullParams: false 跳过参数加载
 */
export async function listAllCachedImages({ includeFullParams = true } = {}) {
  const items = [];
  const seen = new Set();
  const legacyEnabled = isLegacyCompatEnabled();

  const [metadata, legacyMetadata, hmServer, paramsMap] = await Promise.all([
    getIdbMetadata(),
    legacyEnabled ? getLegacyIdbMetadata() : Promise.resolve({}),
    ensureHuimengServerStorage(),
    includeFullParams ? ensureGalleryParamsStore() : Promise.resolve(null),
  ]);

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
        let effectiveGenParams = img.genParams || null;
        if (source === 'server' && paramsMap) {
          const pKey = getEntryParamKey(img, md5Key);
          const extGp = pKey ? paramsMap[pKey] : null;
          if (extGp && typeof extGp === 'object') {
            effectiveGenParams = effectiveGenParams ? { ...effectiveGenParams, ...extGp } : { ...extGp };
          }
        }
        items.push({
          ...img,
          genParams: effectiveGenParams,
          md5: md5Key,
          source,
          rawTag: effectiveGenParams?.rawTag || groupPrompt || '',
          date: img.date || 0,
          size: Number(img.size) || 0,
          thumbnail_size: Number(img.thumbnail_size) || 0,
        });
      }
    }
  };

  collect(hmServer, 'server');
  collect(metadata, 'db');
  if (legacyEnabled) {
    collect(legacyMetadata, 'legacy-db');
    collect(getLegacyServerStorage(), 'legacy-server');
  }

  items.sort((a, b) => (b.date || 0) - (a.date || 0));
  return items;
}

export async function getStorageStats() {
  const items = await listAllCachedImages({ includeFullParams: false });
  let totalBytes = 0;
  let dbCount = 0;
  let primaryDbCount = 0;
  let legacyDbCount = 0;
  let dbBytes = 0;
  let serverCount = 0;
  let serverBytes = 0;
  let legacyServerCount = 0;

  for (const item of items) {
    const b = (item.size || 0) + (item.thumbnail_size || 0);
    totalBytes += b;
    if (item.source === 'db') {
      dbCount++;
      primaryDbCount++;
      dbBytes += b;
    } else if (item.source === 'legacy-db') {
      dbCount++;
      legacyDbCount++;
      dbBytes += b;
    } else if (item.source === 'server') {
      serverCount++;
      serverBytes += b;
    } else {
      legacyServerCount++;
      serverBytes += b;
    }
  }

  return {
    totalCount: items.length,
    dbCount,
    primaryDbCount,
    legacyDbCount,
    dbBytes,
    serverCount,
    serverBytes,
    legacyServerCount,
    totalBytes,
  };
}

async function fetchUrlBytesSafe(url) {
  if (!url) return null;
  return fetchServerBytes(url);
}

function matchGalleryImageEntry(x, item) {
  if (!x || !item) return false;
  if (item.uuid && x.uuid) return x.uuid === item.uuid;
  if (item.path && x.path) return normalizeDeletePath(x.path) === normalizeDeletePath(item.path);
  if (item.thumbnail_uuid && x.thumbnail_uuid) return x.thumbnail_uuid === item.thumbnail_uuid;
  if (item.date && x.date) return Number(x.date) === Number(item.date);
  return false;
}

/**
 * 删除单张缓存图片（可选捕获内存快照用于一键撤销恢复）
 */
export async function deleteCachedImageWithUndo(item, { captureUndo = true } = {}) {
  if (!item || !item.md5) return { deleted: false, undoRecord: null };

  if (item.source === 'db') {
    const metadata = await getIdbMetadata();
    const group = metadata[item.md5];
    if (group && Array.isArray(group.images)) {
      const idx = group.images.findIndex((x) => matchGalleryImageEntry(x, item));
      if (idx !== -1) {
        const removed = group.images[idx];
        let undoRecord = null;
        if (captureUndo) {
          const fullRec = removed.uuid ? await idbGet(removed.uuid).catch(() => null) : null;
          const thumbRec = removed.thumbnail_uuid ? await idbGet(removed.thumbnail_uuid).catch(() => null) : null;
          const fullBytes = fullRec?.data
            ? new Uint8Array(fullRec.data instanceof Uint8Array ? fullRec.data : new Uint8Array(fullRec.data))
            : null;
          const thumbBytes = thumbRec?.data
            ? new Uint8Array(thumbRec.data instanceof Uint8Array ? thumbRec.data : new Uint8Array(thumbRec.data))
            : null;
          if (fullBytes) {
            undoRecord = {
              source: 'db',
              md5: item.md5,
              rawTag: group.rawTag || group.change || removed.genParams?.rawTag || '',
              originalIndex: idx,
              prevGroupIndex: Number.isInteger(group.index) ? group.index : 0,
              entry: JSON.parse(JSON.stringify(removed)),
              fullBytes,
              thumbBytes,
            };
          }
        }

        group.images.splice(idx, 1);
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
        return { deleted: true, undoRecord };
      }
    }
    return { deleted: false, undoRecord: null };
  }

  if (item.source === 'legacy-db') {
    const legacyMetadata = await getLegacyIdbMetadata();
    const group = legacyMetadata[item.md5];
    if (group && Array.isArray(group.images)) {
      const idx = group.images.findIndex((x) => matchGalleryImageEntry(x, item));
      if (idx !== -1) {
        const removed = group.images[idx];
        let undoRecord = null;
        if (captureUndo) {
          const fullRec = removed.uuid ? await legacyIdbGet(removed.uuid).catch(() => null) : null;
          const thumbRec = removed.thumbnail_uuid ? await legacyIdbGet(removed.thumbnail_uuid).catch(() => null) : null;
          const fullBytes = fullRec?.data
            ? new Uint8Array(fullRec.data instanceof Uint8Array ? fullRec.data : new Uint8Array(fullRec.data))
            : null;
          const thumbBytes = thumbRec?.data
            ? new Uint8Array(thumbRec.data instanceof Uint8Array ? thumbRec.data : new Uint8Array(thumbRec.data))
            : null;
          if (fullBytes) {
            undoRecord = {
              source: 'legacy-db',
              md5: item.md5,
              rawTag: group.rawTag || group.change || removed.genParams?.rawTag || '',
              originalIndex: idx,
              prevGroupIndex: Number.isInteger(group.index) ? group.index : 0,
              entry: JSON.parse(JSON.stringify(removed)),
              fullBytes,
              thumbBytes,
            };
          }
        }

        group.images.splice(idx, 1);
        if (removed.uuid) {
          revokeCachedBlobUrl(removed.uuid);
          await legacyIdbDelete(removed.uuid);
        }
        if (removed.thumbnail_uuid) {
          revokeCachedBlobUrl(removed.thumbnail_uuid);
          await legacyIdbDelete(removed.thumbnail_uuid);
        }
        if (group.images.length === 0) {
          delete legacyMetadata[item.md5];
        } else if (group.index >= group.images.length) {
          group.index = group.images.length - 1;
        }
        await setLegacyIdbMetadata(legacyMetadata);
        return { deleted: true, undoRecord };
      }
    }
    return { deleted: false, undoRecord: null };
  }

  if (item.source === 'server') {
    const ctx = getStContext();
    const [hmServer, paramsMap] = await Promise.all([
      ensureHuimengServerStorage(),
      ensureGalleryParamsStore(),
    ]);
    const group = hmServer[item.md5];
    if (group && Array.isArray(group.images)) {
      const idx = group.images.findIndex((x) => matchGalleryImageEntry(x, item));
      if (idx !== -1) {
        const removed = group.images[idx];
        const paramKey = getEntryParamKey(removed, item.md5);
        const fullGenParams =
          paramKey && paramsMap[paramKey]
            ? { ...(removed.genParams || {}), ...paramsMap[paramKey] }
            : removed.genParams || null;
        let undoRecord = null;
        if (captureUndo) {
          const fullBytes = await fetchUrlBytesSafe(removed.path);
          const thumbBytes = await fetchUrlBytesSafe(removed.thumbnail_path);
          if (fullBytes) {
            const charName =
              fullGenParams?.characterName || (ctx.currentCharacterName ? ctx.currentCharacterName() : '');
            const snapshotEntry = JSON.parse(JSON.stringify(removed));
            if (fullGenParams) {
              snapshotEntry.genParams = JSON.parse(JSON.stringify(fullGenParams));
            }
            undoRecord = {
              source: 'server',
              md5: item.md5,
              rawTag: group.rawTag || group.change || fullGenParams?.rawTag || '',
              originalIndex: idx,
              prevGroupIndex: Number.isInteger(group.index) ? group.index : 0,
              entry: snapshotEntry,
              fullBytes,
              thumbBytes,
              charName,
            };
          }
        }

        group.images.splice(idx, 1);
        let paramsDirty = false;
        if (paramKey && Object.prototype.hasOwnProperty.call(paramsMap, paramKey)) {
          delete paramsMap[paramKey];
          paramsDirty = true;
        }
        for (const p of [removed.path, removed.thumbnail_path].filter(Boolean)) {
          await deleteServerFile(p);
        }
        if (group.images.length === 0) {
          delete hmServer[item.md5];
        } else if (group.index >= group.images.length) {
          group.index = group.images.length - 1;
        }
        invalidateTagFingerprintIndex();
        await Promise.all([
          saveServerManifest(GALLERY_INDEX_MANIFEST, hmServer, { immediate: true }),
          paramsDirty ? saveServerManifest(GALLERY_PARAMS_MANIFEST, paramsMap) : Promise.resolve(true),
        ]);
        return { deleted: true, undoRecord };
      }
    }
    return { deleted: false, undoRecord: null };
  }

  // legacy-server 来自旧版只读命名空间，不允许破坏旧版数据
  throw new Error('这张图来自旧版 st-chatu8 酒馆索引，为保护旧版数据仅支持预览，请回旧版插件清理');
}

/**
 * 删除单张缓存图片
 */
export async function deleteCachedImage(item) {
  const res = await deleteCachedImageWithUndo(item, { captureUndo: false });
  return res.deleted;
}

/**
 * 撤销恢复刚删除的缓存图片（支持浏览器 IndexedDB 与酒馆服务端）
 */
export async function restoreDeletedImages(undoRecords) {
  if (!Array.isArray(undoRecords) || undoRecords.length === 0) {
    return { restoredCount: 0, md5s: [], restoredEntries: [] };
  }

  const ordered = [...undoRecords].reverse();
  const dbRecords = ordered.filter((r) => r && (r.source === 'db' || r.source === 'legacy-db') && r.fullBytes && r.entry);
  const serverRecords = ordered.filter((r) => r && r.source === 'server' && r.fullBytes && r.entry);

  let restoredCount = 0;
  let serverRestoredCount = 0;
  let dbFallbackRestoredCount = 0;
  const md5Set = new Set();
  const restoredEntries = [];

  // 无论原记录是浏览器 db / legacy-db 还是 server，撤销恢复优先回写到酒馆正常存储空间；若离线则回退写入主库 drawing_dreams_gallery
  const allToRestore = [...dbRecords, ...serverRecords];
  if (allToRestore.length > 0) {
    const [hmServer, paramsMap] = await Promise.all([
      ensureHuimengServerStorage(),
      ensureGalleryParamsStore(),
    ]);
    let primaryMeta = null;
    let paramsDirty = false;
    for (const rec of allToRestore) {
      const entry = JSON.parse(JSON.stringify(rec.entry));
      const fullGp = entry.genParams ? JSON.parse(JSON.stringify(entry.genParams)) : null;
      const format = entry.format || 'png';
      const ts = entry.date || Date.now();
      const folder = isAuditGalleryItem(entry)
        ? DRAWING_DREAMS_AUDIT_FOLDER
        : rec.charName || fullGp?.characterName || DRAWING_DREAMS_GALLERY_FALLBACK_FOLDER;
      try {
        const up = await uploadServerFile({
          base64: uint8ToBase64(rec.fullBytes),
          format,
          folder,
          filename: `drawing_dreams_${rec.md5.slice(0, 8)}_${ts}_restored`,
        });
        entry.path = up.path;
        delete entry.originalUrl;

        if (rec.thumbBytes) {
          try {
            const thumbUp = await uploadServerFile({
              base64: uint8ToBase64(rec.thumbBytes),
              format: 'jpeg',
              folder,
              filename: `thumb_drawing_dreams_${rec.md5.slice(0, 8)}_${ts}_restored`,
            });
            entry.thumbnail_path = thumbUp.path;
          } catch {
            entry.thumbnail_path = null;
          }
        }

        const paramKey = getEntryParamKey(entry, rec.md5);
        if (fullGp && paramKey) {
          paramsMap[paramKey] = fullGp;
          paramsDirty = true;
          entry.genParams = buildSlimGenParamsStub(fullGp);
          entry.hasExtParams = true;
        }

        if (!hmServer[rec.md5]) {
          hmServer[rec.md5] = { images: [], index: 0, change: '', rawTag: rec.rawTag || '' };
        }
        const group = hmServer[rec.md5];
        if (!Array.isArray(group.images)) group.images = [];
        if (!group.images.some((x) => x.uuid === entry.uuid)) {
          const insertAt = Math.max(0, Math.min(Number(rec.originalIndex) || 0, group.images.length));
          group.images.splice(insertAt, 0, entry);
        }
        group.index = Math.max(0, Math.min(Number(rec.prevGroupIndex) || 0, group.images.length - 1));
        if (!group.rawTag && rec.rawTag) group.rawTag = rec.rawTag;
        restoredCount++;
        serverRestoredCount++;
        md5Set.add(rec.md5);
        restoredEntries.push({
          ...entry,
          genParams: fullGp || entry.genParams,
          md5: rec.md5,
          rawTag: rec.rawTag || group.rawTag || fullGp?.rawTag || '',
          source: 'server',
        });
      } catch {
        // 离线或无服务端上传环境时，回退恢复至主浏览器库 drawing_dreams_gallery
        try {
          const uuid = entry.uuid || generateUUID();
          entry.uuid = uuid;
          entry.genParams = fullGp || entry.genParams;
          delete entry.hasExtParams;
          delete entry.path;
          delete entry.thumbnail_path;
          await idbPut({
            id: uuid,
            data: rec.fullBytes.buffer.slice(rec.fullBytes.byteOffset, rec.fullBytes.byteOffset + rec.fullBytes.byteLength),
          });
          if (rec.thumbBytes && entry.thumbnail_uuid) {
            await idbPut({
              id: entry.thumbnail_uuid,
              data: rec.thumbBytes.buffer.slice(rec.thumbBytes.byteOffset, rec.thumbBytes.byteOffset + rec.thumbBytes.byteLength),
            });
          }
          if (!primaryMeta) primaryMeta = await getIdbMetadata();
          if (!primaryMeta[rec.md5]) {
            primaryMeta[rec.md5] = { images: [], index: 0, change: '', video: '', activeMode: '', rawTag: rec.rawTag || '' };
          }
          const g = primaryMeta[rec.md5];
          if (!Array.isArray(g.images)) g.images = [];
          if (!g.images.some((x) => x.uuid === entry.uuid)) {
            const insertAt = Math.max(0, Math.min(Number(rec.originalIndex) || 0, g.images.length));
            g.images.splice(insertAt, 0, entry);
          }
          g.index = Math.max(0, Math.min(Number(rec.prevGroupIndex) || 0, g.images.length - 1));
          if (!g.rawTag && rec.rawTag) g.rawTag = rec.rawTag;
          restoredCount++;
          dbFallbackRestoredCount++;
          md5Set.add(rec.md5);
          restoredEntries.push({
            ...entry,
            md5: rec.md5,
            rawTag: rec.rawTag || g.rawTag || entry.genParams?.rawTag || '',
            source: 'db',
          });
        } catch {
          // ignore single item failure
        }
      }
    }
    if (serverRestoredCount > 0) {
      invalidateTagFingerprintIndex();
      await Promise.all([
        saveServerManifest(GALLERY_INDEX_MANIFEST, hmServer, { immediate: true }),
        paramsDirty ? saveServerManifest(GALLERY_PARAMS_MANIFEST, paramsMap) : Promise.resolve(true),
      ]);
    }
    if (dbFallbackRestoredCount > 0 && primaryMeta) {
      await setIdbMetadata(primaryMeta);
    }
  }

  return { restoredCount, md5s: Array.from(md5Set), restoredEntries };
}

/**
 * 按天数清理缓存（days=0 表示清理全部绘梦主浏览器库与酒馆缓存图，不动旧版 st-chatu8 数据）
 */
export async function pruneCacheOlderThanDays(days) {
  const cutoff = days <= 0 ? Infinity : Date.now() - days * 24 * 60 * 60 * 1000;
  let removedCount = 0;

  // 1) 清理绘梦主浏览器 IndexedDB (drawing_dreams_gallery)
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

  // 2) 清理绘梦自身酒馆外置索引、外置参数清单及图片文件
  const [hmServer, paramsMap] = await Promise.all([
    ensureHuimengServerStorage(),
    ensureGalleryParamsStore(),
  ]);
  let serverDirty = false;
  let paramsDirty = false;
  for (const md5Key of Object.keys(hmServer)) {
    const group = hmServer[md5Key];
    if (!group || !Array.isArray(group.images)) continue;
    const kept = [];
    for (const img of group.images) {
      if (!img.isVideo && (img.date || 0) < cutoff) {
        const pKey = getEntryParamKey(img, md5Key);
        if (pKey && Object.prototype.hasOwnProperty.call(paramsMap, pKey)) {
          delete paramsMap[pKey];
          paramsDirty = true;
        }
        for (const p of [img.path, img.thumbnail_path].filter(Boolean)) {
          await deleteServerFile(p);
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
    invalidateTagFingerprintIndex();
    await Promise.all([
      saveServerManifest(GALLERY_INDEX_MANIFEST, hmServer, { immediate: true }),
      paramsDirty ? saveServerManifest(GALLERY_PARAMS_MANIFEST, paramsMap) : Promise.resolve(true),
    ]);
  }

  return removedCount;
}

/**
 * 一键将保存在浏览器缓存（drawing_dreams_gallery 及已存在的历史旧库 chatu8_gallery）中的插图完整迁移至酒馆正常存储空间（user/images/）
 * - 严格保留完全相同的 MD5 键、日期、提示词与版本顺序，旧聊天 100% 无缝继续显示
 * - 上传校验成功后按需清理对应浏览器 IndexedDB 二进制块，释放浏览器缓存占用（不动旧库 vocabularies/tags 等其他表）
 */
export async function migrateBrowserGalleryToServer({ onProgress = null, cleanBrowserCache = true } = {}) {
  const [metadata, legacyMetadata, hmServer, paramsMap] = await Promise.all([
    getIdbMetadata(true),
    getLegacyIdbMetadata(true),
    ensureHuimengServerStorage(),
    ensureGalleryParamsStore(),
  ]);
  const ctx = getStContext();
  const fallbackChar = (ctx.currentCharacterName ? ctx.currentCharacterName() : '') || DRAWING_DREAMS_GALLERY_FALLBACK_FOLDER;

  const jobs = [];
  for (const [md5Key, group] of Object.entries(metadata)) {
    if (!group || !Array.isArray(group.images) || group.images.length === 0) continue;
    for (const img of group.images) {
      if (!img || img.isVideo || !img.uuid) continue;
      jobs.push({ dbSource: 'db', md5Key, group, img });
    }
  }
  for (const [md5Key, group] of Object.entries(legacyMetadata)) {
    if (!group || !Array.isArray(group.images) || group.images.length === 0) continue;
    for (const img of group.images) {
      if (!img || img.isVideo || !img.uuid) continue;
      jobs.push({ dbSource: 'legacy-db', md5Key, group, img });
    }
  }

  if (jobs.length === 0) {
    return { migratedCount: 0, skippedCount: 0, freedBytes: 0 };
  }

  let migratedCount = 0;
  let skippedCount = 0;
  let freedBytes = 0;
  let primaryIdbChanged = false;
  let legacyIdbChanged = false;
  let serverChanged = false;
  let paramsChanged = false;
  const migratedPrimaryByMd5 = new Map();
  const migratedLegacyByMd5 = new Map();

  const markMigrated = (dbSource, md5Key, uuid) => {
    const targetMap = dbSource === 'legacy-db' ? migratedLegacyByMd5 : migratedPrimaryByMd5;
    if (!targetMap.has(md5Key)) targetMap.set(md5Key, new Set());
    targetMap.get(md5Key).add(uuid);
  };

  for (let i = 0; i < jobs.length; i++) {
    const { dbSource, md5Key, group, img } = jobs[i];
    if (typeof onProgress === 'function') {
      try {
        onProgress({ current: i + 1, total: jobs.length });
      } catch {
        // 忽略进度回调错误
      }
    }

    const alreadyInServer = hmServer[md5Key]?.images?.some((x) => x && x.uuid === img.uuid && x.path);
    if (alreadyInServer) {
      markMigrated(dbSource, md5Key, img.uuid);
      continue;
    }

    const readFn = dbSource === 'legacy-db' ? legacyIdbGet : idbGet;
    const fullRec = await readFn(img.uuid).catch(() => null);
    if (!fullRec || !fullRec.data) {
      skippedCount++;
      continue;
    }
    const fullBytes = fullRec.data instanceof Uint8Array ? fullRec.data : new Uint8Array(fullRec.data);
    const detectedMime = detectMimeFromBuffer(fullBytes);
    const format =
      img.format ||
      (detectedMime.includes('jpeg') ? 'jpeg' : detectedMime.includes('webp') ? 'webp' : 'png');
    const folder = isAuditGalleryItem(img)
      ? DRAWING_DREAMS_AUDIT_FOLDER
      : img.genParams?.characterName || fallbackChar;
    const ts = img.date || Date.now();

    try {
      const mainUp = await uploadServerFile({
        base64: uint8ToBase64(fullBytes),
        format,
        folder,
        filename: `drawing_dreams_${md5Key.slice(0, 8)}_${ts}_mig_${i}`,
      });

      let thumbnailPath = null;
      let thumbByteLen = 0;
      if (img.thumbnail_uuid) {
        const thumbRec = await readFn(img.thumbnail_uuid).catch(() => null);
        if (thumbRec?.data) {
          const thumbBytes = thumbRec.data instanceof Uint8Array ? thumbRec.data : new Uint8Array(thumbRec.data);
          thumbByteLen = thumbBytes.byteLength;
          try {
            const thumbUp = await uploadServerFile({
              base64: uint8ToBase64(thumbBytes),
              format: 'jpeg',
              folder,
              filename: `thumb_drawing_dreams_${md5Key.slice(0, 8)}_${ts}_mig_${i}`,
            });
            thumbnailPath = thumbUp.path;
          } catch {
            thumbnailPath = null;
          }
        }
      }

      const rawTag = group.rawTag || group.change || img.genParams?.rawTag || '';
      const fullGp = img.genParams || (rawTag ? { rawTag } : null);
      const serverEntry = {
        uuid: img.uuid,
        path: mainUp.path,
        thumbnail_uuid: img.thumbnail_uuid,
        thumbnail_path: thumbnailPath,
        date: img.date || ts,
        isVideo: false,
        format,
        size: fullBytes.byteLength,
        thumbnail_size: thumbByteLen,
        genParams: buildSlimGenParamsStub(fullGp),
        hasExtParams: Boolean(fullGp),
      };
      const paramKey = getEntryParamKey(serverEntry, md5Key);
      if (fullGp && paramKey) {
        paramsMap[paramKey] = fullGp;
        paramsChanged = true;
      }

      if (!hmServer[md5Key]) {
        hmServer[md5Key] = {
          images: [serverEntry],
          index: Number.isInteger(group.index) ? group.index : 0,
          change: group.change || '',
          rawTag,
        };
      } else {
        if (!Array.isArray(hmServer[md5Key].images)) hmServer[md5Key].images = [];
        hmServer[md5Key].images.push(serverEntry);
        hmServer[md5Key].images.sort((a, b) => (a.date || 0) - (b.date || 0));
        if (!hmServer[md5Key].rawTag && rawTag) hmServer[md5Key].rawTag = rawTag;
      }

      markMigrated(dbSource, md5Key, img.uuid);
      migratedCount++;
      freedBytes += fullBytes.byteLength + thumbByteLen;
      serverChanged = true;
    } catch {
      skippedCount++;
    }
  }

  if (serverChanged) {
    invalidateTagFingerprintIndex();
    await Promise.all([
      saveServerManifest(GALLERY_INDEX_MANIFEST, hmServer, { immediate: true }),
      paramsChanged ? saveServerManifest(GALLERY_PARAMS_MANIFEST, paramsMap, { immediate: true }) : Promise.resolve(true),
    ]);
  }

  if (cleanBrowserCache) {
    if (migratedPrimaryByMd5.size > 0) {
      for (const [md5Key, uuidSet] of migratedPrimaryByMd5.entries()) {
        const group = metadata[md5Key];
        if (!group || !Array.isArray(group.images)) continue;
        const kept = [];
        for (const img of group.images) {
          if (img && img.uuid && uuidSet.has(img.uuid)) {
            revokeCachedBlobUrl(img.uuid);
            await idbDelete(img.uuid).catch(() => {});
            if (img.thumbnail_uuid) {
              revokeCachedBlobUrl(img.thumbnail_uuid);
              await idbDelete(img.thumbnail_uuid).catch(() => {});
            }
            primaryIdbChanged = true;
          } else {
            kept.push(img);
          }
        }
        if (kept.length === 0) {
          delete metadata[md5Key];
        } else {
          group.images = kept;
          if (group.index >= kept.length) group.index = Math.max(0, kept.length - 1);
        }
      }
      if (primaryIdbChanged) {
        await setIdbMetadata(metadata);
      }
    }

    if (migratedLegacyByMd5.size > 0) {
      for (const [md5Key, uuidSet] of migratedLegacyByMd5.entries()) {
        const group = legacyMetadata[md5Key];
        if (!group || !Array.isArray(group.images)) continue;
        const kept = [];
        for (const img of group.images) {
          if (img && img.uuid && uuidSet.has(img.uuid)) {
            revokeCachedBlobUrl(img.uuid);
            await legacyIdbDelete(img.uuid).catch(() => {});
            if (img.thumbnail_uuid) {
              revokeCachedBlobUrl(img.thumbnail_uuid);
              await legacyIdbDelete(img.thumbnail_uuid).catch(() => {});
            }
            legacyIdbChanged = true;
          } else {
            kept.push(img);
          }
        }
        if (kept.length === 0) {
          delete legacyMetadata[md5Key];
        } else {
          group.images = kept;
          if (group.index >= kept.length) group.index = Math.max(0, kept.length - 1);
        }
      }
      if (legacyIdbChanged) {
        await setLegacyIdbMetadata(legacyMetadata);
      }
    }
  }

  return { migratedCount, skippedCount, freedBytes };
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
    if (!item || isAuditGalleryItem(item)) return false;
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

async function runBoundedConcurrency(list, limit, worker) {
  const arr = Array.isArray(list) ? list : [];
  if (arr.length === 0) return;
  const maxWorkers = Math.max(1, Math.min(limit || 6, arr.length));
  let cursor = 0;
  const runners = Array.from({ length: maxWorkers }, async () => {
    while (cursor < arr.length) {
      const i = cursor++;
      await worker(arr[i], i);
    }
  });
  await Promise.all(runners);
}

/**
 * 批量删除选中的缓存图片（单次读写索引清单 + 并发清理底层文件，毫秒级响应，支持可选撤销快照）
 */
export async function deleteCachedImagesBatch(items, { captureUndo = false } = {}) {
  let deletedCount = 0;
  let skippedLegacyCount = 0;
  const validItems = [];
  for (const item of items || []) {
    if (!item || !item.md5) continue;
    if (item.source === 'legacy-server') {
      skippedLegacyCount++;
      continue;
    }
    validItems.push(item);
  }
  if (validItems.length === 0) {
    return { deletedCount: 0, skippedLegacyCount, undoRecords: [] };
  }

  const needDb = validItems.some((it) => (it.source || 'db') === 'db');
  const needLegacyDb = validItems.some((it) => it.source === 'legacy-db');
  const needServer = validItems.some((it) => it.source === 'server');

  const [metadata, legacyMetadata, hmServer, paramsMap] = await Promise.all([
    needDb ? getIdbMetadata() : Promise.resolve(null),
    needLegacyDb ? getLegacyIdbMetadata() : Promise.resolve(null),
    needServer ? ensureHuimengServerStorage() : Promise.resolve(null),
    needServer ? ensureGalleryParamsStore() : Promise.resolve(null),
  ]);

  const ctx = needServer ? getStContext() : null;
  const defaultCharName = ctx?.currentCharacterName ? ctx.currentCharacterName() : '';

  let dbDirty = false;
  let legacyDbDirty = false;
  let serverDirty = false;
  let paramsDirty = false;

  const matchedTasks = [];
  const dbDeleteKeys = [];
  const legacyDbDeleteKeys = [];
  const serverDeletePaths = [];

  for (const item of validItems) {
    const src = item.source || 'db';
    const storeObj = src === 'db' ? metadata : src === 'legacy-db' ? legacyMetadata : src === 'server' ? hmServer : null;
    if (!storeObj) continue;
    const group = storeObj[item.md5];
    if (!group || !Array.isArray(group.images)) continue;
    const idx = group.images.findIndex((x) => matchGalleryImageEntry(x, item));
    if (idx === -1) continue;

    const prevGroupIndex = Number.isInteger(group.index) ? group.index : 0;
    const removed = group.images[idx];
    let fullGenParams = removed.genParams || null;
    if (src === 'server' && paramsMap) {
      const pKey = getEntryParamKey(removed, item.md5);
      if (pKey && paramsMap[pKey]) {
        fullGenParams = { ...(removed.genParams || {}), ...paramsMap[pKey] };
        delete paramsMap[pKey];
        paramsDirty = true;
      }
    }
    const rawTag = group.rawTag || group.change || fullGenParams?.rawTag || '';

    group.images.splice(idx, 1);
    if (group.images.length === 0) {
      delete storeObj[item.md5];
    } else if (group.index >= group.images.length) {
      group.index = group.images.length - 1;
    }

    deletedCount++;
    matchedTasks.push({
      source: src,
      md5: item.md5,
      rawTag,
      originalIndex: idx,
      prevGroupIndex,
      removed: fullGenParams ? { ...removed, genParams: fullGenParams } : removed,
      charName: fullGenParams?.characterName || defaultCharName,
    });

    if (src === 'db') {
      dbDirty = true;
      if (removed.uuid) dbDeleteKeys.push(removed.uuid);
      if (removed.thumbnail_uuid) dbDeleteKeys.push(removed.thumbnail_uuid);
    } else if (src === 'legacy-db') {
      legacyDbDirty = true;
      if (removed.uuid) legacyDbDeleteKeys.push(removed.uuid);
      if (removed.thumbnail_uuid) legacyDbDeleteKeys.push(removed.thumbnail_uuid);
    } else if (src === 'server') {
      serverDirty = true;
      if (removed.path) serverDeletePaths.push(removed.path);
      if (removed.thumbnail_path) serverDeletePaths.push(removed.thumbnail_path);
    }
  }

  const undoRecords = [];
  if (captureUndo && matchedTasks.length > 0) {
    const capturedByIndex = new Array(matchedTasks.length).fill(null);
    await runBoundedConcurrency(matchedTasks, 6, async (task, taskIdx) => {
      try {
        let fullBytes = null;
        let thumbBytes = null;
        if (task.source === 'db') {
          const fullRec = task.removed.uuid ? await idbGet(task.removed.uuid).catch(() => null) : null;
          const thumbRec = task.removed.thumbnail_uuid ? await idbGet(task.removed.thumbnail_uuid).catch(() => null) : null;
          fullBytes = fullRec?.data
            ? new Uint8Array(fullRec.data instanceof Uint8Array ? fullRec.data : new Uint8Array(fullRec.data))
            : null;
          thumbBytes = thumbRec?.data
            ? new Uint8Array(thumbRec.data instanceof Uint8Array ? thumbRec.data : new Uint8Array(thumbRec.data))
            : null;
        } else if (task.source === 'legacy-db') {
          const fullRec = task.removed.uuid ? await legacyIdbGet(task.removed.uuid).catch(() => null) : null;
          const thumbRec = task.removed.thumbnail_uuid ? await legacyIdbGet(task.removed.thumbnail_uuid).catch(() => null) : null;
          fullBytes = fullRec?.data
            ? new Uint8Array(fullRec.data instanceof Uint8Array ? fullRec.data : new Uint8Array(fullRec.data))
            : null;
          thumbBytes = thumbRec?.data
            ? new Uint8Array(thumbRec.data instanceof Uint8Array ? thumbRec.data : new Uint8Array(thumbRec.data))
            : null;
        } else if (task.source === 'server') {
          fullBytes = await fetchUrlBytesSafe(task.removed.path);
          thumbBytes = await fetchUrlBytesSafe(task.removed.thumbnail_path);
        }
        if (fullBytes) {
          capturedByIndex[taskIdx] = {
            source: task.source,
            md5: task.md5,
            rawTag: task.rawTag,
            originalIndex: task.originalIndex,
            prevGroupIndex: task.prevGroupIndex,
            entry: JSON.parse(JSON.stringify(task.removed)),
            fullBytes,
            thumbBytes,
            ...(task.source === 'server' ? { charName: task.charName } : {}),
          };
        }
      } catch {
        // 单张撤销快照读取失败不阻断批量删除
      }
    });
    for (const rec of capturedByIndex) {
      if (rec) undoRecords.push(rec);
    }
  }

  for (const key of dbDeleteKeys) revokeCachedBlobUrl(key);
  for (const key of legacyDbDeleteKeys) revokeCachedBlobUrl(key);

  if (serverDirty) {
    invalidateTagFingerprintIndex();
  }

  await Promise.all([
    dbDirty ? setIdbMetadata(metadata) : Promise.resolve(),
    legacyDbDirty ? setLegacyIdbMetadata(legacyMetadata) : Promise.resolve(),
    serverDirty ? saveServerManifest(GALLERY_INDEX_MANIFEST, hmServer, { immediate: true }) : Promise.resolve(),
    paramsDirty ? saveServerManifest(GALLERY_PARAMS_MANIFEST, paramsMap) : Promise.resolve(),
    runBoundedConcurrency(dbDeleteKeys, 6, (key) => idbDelete(key).catch(() => {})),
    runBoundedConcurrency(legacyDbDeleteKeys, 6, (key) => legacyIdbDelete(key).catch(() => {})),
    runBoundedConcurrency(serverDeletePaths, 6, (p) => deleteServerFile(p).catch(() => {})),
  ]);

  return { deletedCount, skippedLegacyCount, undoRecords };
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
