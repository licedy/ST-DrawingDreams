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

export async function getIdbMetadata() {
  try {
    const rec = await idbGet(IDB_METADATA_KEY);
    if (rec && typeof rec.shuju === 'string') {
      const parsed = JSON.parse(rec.shuju);
      return parsed && typeof parsed === 'object' ? parsed : {};
    }
  } catch (err) {
    console.warn('[绘梦] 读取 IndexedDB 元数据失败:', err);
  }
  return {};
}

export async function setIdbMetadata(metadata) {
  await idbPut({ id: IDB_METADATA_KEY, shuju: JSON.stringify(metadata) });
}

function getLegacyServerStorage() {
  const ctx = getStContext();
  const s = ctx.extensionSettings?.[LEGACY_EXTENSION_ID]?.jiuguanStorage;
  return s && typeof s === 'object' ? s : {};
}

function getHuimengServerStorage() {
  const cfg = getConfig();
  if (!cfg.storage.serverStorage || typeof cfg.storage.serverStorage !== 'object') {
    cfg.storage.serverStorage = {};
  }
  return cfg.storage.serverStorage;
}

/**
 * 将任意图像 DataURL 转为 JPEG（节省约 60%-75% 存储空间）
 */
export async function convertDataUrlToJpeg(dataUrl, quality = 0.92) {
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

  // IndexedDB 读取
  const lookupId = preferThumbnail && imageEntry.thumbnail_uuid ? imageEntry.thumbnail_uuid : imageEntry.uuid;
  let rec = lookupId ? await idbGet(lookupId) : null;
  if (!rec && preferThumbnail && imageEntry.uuid) {
    rec = await idbGet(imageEntry.uuid);
  }
  if (!rec || !rec.data) return null;

  const bytes = rec.data instanceof Uint8Array ? rec.data : new Uint8Array(rec.data);
  const mime = preferThumbnail && rec.id === imageEntry.thumbnail_uuid
    ? 'image/jpeg'
    : (imageEntry.format ? formatToMime(imageEntry.format) : detectMimeFromBuffer(bytes));
  return `data:${mime};base64,${uint8ToBase64(bytes)}`;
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

export async function setActiveImageIndex(rawTagOrMd5, nextIndex) {
  const md5Key = rawTagOrMd5.length === 32 && /^[a-f0-9]{32}$/.test(rawTagOrMd5)
    ? rawTagOrMd5
    : computeTagMd5(rawTagOrMd5);
  const merged = await getMergedImagesByMd5(md5Key);
  if (merged.images.length === 0) return null;
  const clamped = ((nextIndex % merged.images.length) + merged.images.length) % merged.images.length;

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

  const current = merged.images[clamped];
  const src = await resolveImageDataUrl(current, false);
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
      finalDataUrl = await convertDataUrlToJpeg(dataUrl, 0.92);
      format = 'jpeg';
    } catch (e) {
      console.warn('[绘梦] 转 JPEG 失败，回退保存原 PNG:', e);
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

  const enrichedGenParams = {
    ...(genParams || {}),
    rawTag,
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

  await setIdbMetadata(metadata);

  const merged = await getMergedImagesByMd5(md5Key);
  const newIndex = Math.max(0, merged.images.length - 1);
  metadata[md5Key].index = newIndex;
  await setIdbMetadata(metadata);

  return {
    md5: md5Key,
    src: finalDataUrl,
    entry: { ...entryObj, source: 'db' },
    index: newIndex,
    total: merged.images.length,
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
        if (removed.uuid) await idbDelete(removed.uuid);
        if (removed.thumbnail_uuid) await idbDelete(removed.thumbnail_uuid);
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
        if (img.uuid) await idbDelete(img.uuid);
        if (img.thumbnail_uuid) await idbDelete(img.thumbnail_uuid);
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

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
