/**
 * 「绘梦」画风参考（Vibe 滤镜库 + 方案分组）与角色绑图参考引擎
 * - 存储读取兼容：
 *   1) 自动兼容读取旧版酒馆服务端配置存储（extension_settings['st-chatu8'].configImageStorage[id].path）
 *   2) 直连 IndexedDB chatu8_config_images（版本 2，store: config_images，keyPath: "id"）
 * - Vibe 架构（滤镜库 + 方案分组分离）：
 *   1) vibeLibrary：统一保管所有导入的 .naiv4vibe / .naiv4vibebundle、图片编码与旧版预设
 *   2) vibeGroups：每个方案分组只保存引用清单 items: [{ vibeId, enabled, strength }]，可自由组合与单独开关/调强度
 *   3) 100% 无损自动迁移旧结构（vibeGroups[].vibes / ref.vibes）
 *   4) 支持导入官方 .naiv4vibe / .naiv4vibebundle、旧版 Vibe 分组 .json 与预设 .json，并支持导出单条与整组
 * - 角色参考图（NAI v4.5 / v5）：直接服务「角色与换装」页绑定的立绘参考图
 */

import { getConfig, normalizeStyleVibeOverride } from './config.js';
import { getStContext } from './stBridge.js';
import { uint8ToBase64, base64ToUint8 } from './zip.js';

export const CONFIG_IDB_NAME = 'chatu8_config_images';
export const CONFIG_IDB_VERSION = 2;
export const CONFIG_IDB_STORE = 'config_images';
export const VIBE_ALL_GROUP_ID = '__ALL__';

let configDbInstance = null;
let configDbPromise = null;

const vibeTextRuntimeCache = new Map();

function genUUID() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 8;
    return v.toString(16);
  });
}

function isSettingTrue(val) {
  return val === true || val === 'true' || val === 1 || val === '1';
}

function getLegacyServerConfigStorage() {
  try {
    const ctx = getStContext();
    const legacy = ctx.extensionSettings?.['st-chatu8'];
    if (legacy && legacy.configImageStorage && typeof legacy.configImageStorage === 'object') {
      return legacy.configImageStorage;
    }
  } catch {
    // 忽略读取异常
  }
  return {};
}

function decodeBase64ToUtf8(b64) {
  const bytes = base64ToUint8(String(b64 || '').replace(/\s+/g, ''));
  return new TextDecoder('utf-8').decode(bytes);
}

function decodeDataUrlToText(dataUrl) {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return '';
  const header = dataUrl.slice(0, commaIdx);
  const body = dataUrl.slice(commaIdx + 1);
  if (header.includes(';base64')) {
    return decodeBase64ToUtf8(body);
  }
  return decodeURIComponent(body);
}

function normalizeDecodedConfigText(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/^\uFEFF/, '');
  const trimmed = cleaned.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('data:')) {
    try {
      return decodeDataUrlToText(trimmed).replace(/^\uFEFF/, '');
    } catch {
      return null;
    }
  }
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return trimmed;
  }
  if (/^[A-Za-z0-9+/=\r\n]+$/.test(trimmed) && trimmed.length >= 16) {
    try {
      const decoded = decodeBase64ToUtf8(trimmed).replace(/^\uFEFF/, '').trim();
      if (decoded.startsWith('{') || decoded.startsWith('[') || decoded.startsWith('data:')) {
        return decoded.startsWith('data:') ? decodeDataUrlToText(decoded) : decoded;
      }
    } catch {
      // 回退原文本
    }
  }
  return cleaned;
}

function unwrapLegacyRecordData(rec) {
  if (!rec || typeof rec !== 'object') return { rawData: null, mimeType: '' };
  let target = rec;
  if (
    rec.data &&
    typeof rec.data === 'object' &&
    !(rec.data instanceof Blob) &&
    !(rec.data instanceof ArrayBuffer) &&
    !ArrayBuffer.isView(rec.data) &&
    'data' in rec.data
  ) {
    target = rec.data;
  }
  const rawData = target.data !== undefined ? target.data : rec.data;
  const mimeType = target.mimeType || rec.mimeType || '';
  return { rawData, mimeType };
}

function blobToDataUrl(blob, fallbackMime = 'image/png') {
  return new Promise((resolve, reject) => {
    if (typeof FileReader !== 'undefined') {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('读取图片 Blob 失败'));
      reader.readAsDataURL(blob);
      return;
    }
    blob
      .arrayBuffer()
      .then((buf) => {
        const mime = blob.type || fallbackMime;
        resolve(`data:${mime};base64,${uint8ToBase64(new Uint8Array(buf))}`);
      })
      .catch(reject);
  });
}

export async function openConfigImagesDB() {
  if (configDbInstance) return configDbInstance;
  if (configDbPromise) return configDbPromise;

  if (typeof indexedDB === 'undefined') {
    throw new Error('当前环境不支持 IndexedDB');
  }

  const openWithVer = (ver) =>
    new Promise((resolve, reject) => {
      const req = ver !== undefined ? indexedDB.open(CONFIG_IDB_NAME, ver) : indexedDB.open(CONFIG_IDB_NAME);
      req.onupgradeneeded = (ev) => {
        const db = ev.target.result;
        if (!db.objectStoreNames.contains(CONFIG_IDB_STORE)) {
          db.createObjectStore(CONFIG_IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = (ev) => {
        const db = ev.target.result;
        db.onversionchange = () => {
          db.close();
          configDbInstance = null;
        };
        resolve(db);
      };
      req.onerror = (ev) => reject(ev.target.error || new Error('打开配置图库失败'));
    });

  configDbPromise = (async () => {
    try {
      configDbInstance = await openWithVer(CONFIG_IDB_VERSION);
      return configDbInstance;
    } catch (err) {
      if (err && err.name === 'VersionError') {
        configDbInstance = await openWithVer(undefined);
        return configDbInstance;
      }
      throw err;
    } finally {
      configDbPromise = null;
    }
  })();

  return configDbPromise;
}

export async function saveConfigImage(dataUrl, existingId = '') {
  const db = await openConfigImagesDB();
  const id = existingId || `cfgimg_${genUUID()}`;
  const isDataUrl = typeof dataUrl === 'string' && dataUrl.startsWith('data:');
  const mime = isDataUrl ? dataUrl.slice(5, dataUrl.indexOf(';')) || 'image/png' : 'image/png';
  const b64 = isDataUrl ? dataUrl.split(',')[1] : String(dataUrl || '');
  const bytes = base64ToUint8(b64);

  await new Promise((resolve, reject) => {
    const tx = db.transaction([CONFIG_IDB_STORE], 'readwrite');
    tx.objectStore(CONFIG_IDB_STORE).put({
      id,
      data: bytes.buffer,
      mimeType: mime,
      date: Date.now(),
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  return id;
}

export async function getConfigImage(id) {
  if (!id) return null;

  const serverEntry = getLegacyServerConfigStorage()[id];
  if (serverEntry && serverEntry.path && typeof fetch === 'function') {
    try {
      const resp = await fetch(serverEntry.path);
      if (resp.ok) {
        const blob = await resp.blob();
        if (blob && blob.size > 0) {
          return await blobToDataUrl(blob, serverEntry.mimeType || 'image/png');
        }
      }
    } catch {
      // 回退 IndexedDB
    }
  }

  try {
    const db = await openConfigImagesDB();
    const rec = await new Promise((resolve, reject) => {
      const tx = db.transaction([CONFIG_IDB_STORE], 'readonly');
      const req = tx.objectStore(CONFIG_IDB_STORE).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    if (!rec) return null;
    const { rawData, mimeType } = unwrapLegacyRecordData(rec);
    if (!rawData) return null;
    const mime = mimeType || 'image/png';
    if (typeof rawData === 'string') {
      return rawData.startsWith('data:') ? rawData : `data:${mime};base64,${rawData}`;
    }
    if (typeof Blob !== 'undefined' && rawData instanceof Blob) {
      return await blobToDataUrl(rawData, mime);
    }
    const bytes = rawData instanceof Uint8Array
      ? rawData
      : ArrayBuffer.isView(rawData)
        ? new Uint8Array(rawData.buffer, rawData.byteOffset, rawData.byteLength)
        : new Uint8Array(rawData);
    return `data:${mime};base64,${uint8ToBase64(bytes)}`;
  } catch {
    return null;
  }
}

export async function saveConfigText(text, existingId = '') {
  const db = await openConfigImagesDB();
  const id = existingId || `cfgtxt_${genUUID()}`;
  const str = String(text || '');
  await new Promise((resolve, reject) => {
    const tx = db.transaction([CONFIG_IDB_STORE], 'readwrite');
    tx.objectStore(CONFIG_IDB_STORE).put({
      id,
      data: str,
      mimeType: 'application/json',
      date: Date.now(),
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  vibeTextRuntimeCache.set(id, str);
  return id;
}

export async function getConfigText(id) {
  if (!id) return null;
  if (vibeTextRuntimeCache.has(id)) {
    return vibeTextRuntimeCache.get(id);
  }

  const serverEntry = getLegacyServerConfigStorage()[id];
  if (serverEntry && serverEntry.path && typeof fetch === 'function') {
    try {
      const resp = await fetch(serverEntry.path);
      if (resp.ok) {
        const rawText = await resp.text();
        const normalized = normalizeDecodedConfigText(rawText);
        if (normalized) {
          vibeTextRuntimeCache.set(id, normalized);
          return normalized;
        }
      }
    } catch (err) {
      console.warn('[绘梦] 从旧版服务端读取 Vibe 配置失败，尝试本地库:', id, err?.message || err);
    }
  }

  try {
    const db = await openConfigImagesDB();
    const rec = await new Promise((resolve, reject) => {
      const tx = db.transaction([CONFIG_IDB_STORE], 'readonly');
      const req = tx.objectStore(CONFIG_IDB_STORE).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    if (!rec) return null;
    const { rawData } = unwrapLegacyRecordData(rec);
    if (rawData === undefined || rawData === null) return null;

    let decoded = null;
    if (typeof rawData === 'string') {
      decoded = normalizeDecodedConfigText(rawData);
    } else if (typeof Blob !== 'undefined' && rawData instanceof Blob) {
      decoded = normalizeDecodedConfigText(await rawData.text());
    } else if (rawData instanceof ArrayBuffer || ArrayBuffer.isView(rawData)) {
      const bytes = rawData instanceof Uint8Array
        ? rawData
        : ArrayBuffer.isView(rawData)
          ? new Uint8Array(rawData.buffer, rawData.byteOffset, rawData.byteLength)
          : new Uint8Array(rawData);
      decoded = normalizeDecodedConfigText(new TextDecoder('utf-8').decode(bytes));
    } else if (typeof rawData === 'object') {
      decoded = JSON.stringify(rawData);
    }

    if (decoded) {
      vibeTextRuntimeCache.set(id, decoded);
      return decoded;
    }
  } catch {
    // 忽略读取异常
  }
  return null;
}

export async function deleteConfigImage(id) {
  if (!id) return;
  vibeTextRuntimeCache.delete(id);
  try {
    const db = await openConfigImagesDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction([CONFIG_IDB_STORE], 'readwrite');
      tx.objectStore(CONFIG_IDB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // 忽略删除异常
  }
}

const REFERENCE_BUCKETS = {
  v4_5: [
    { width: 1024, height: 1536, ratio: 1024 / 1536 },
    { width: 1536, height: 1024, ratio: 1536 / 1024 },
    { width: 1472, height: 1472, ratio: 1 },
  ],
  v5: [
    { width: 1024, height: 1536, ratio: 1024 / 1536 },
    { width: 1536, height: 1024, ratio: 1536 / 1024 },
    { width: 1472, height: 1472, ratio: 1 },
  ],
};

function selectBucket(w, h, buckets) {
  const ar = w / h;
  let best = buckets[0];
  let bestDiff = Math.abs(Math.log(ar / best.ratio));
  for (let i = 1; i < buckets.length; i++) {
    const diff = Math.abs(Math.log(ar / buckets[i].ratio));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = buckets[i];
    }
  }
  return best;
}

export async function processReferenceImageForNai(dataUrl, model = 'nai-diffusion-4-5-full') {
  const isV5 = String(model).includes('nai-diffusion-5');
  const buckets = isV5 ? REFERENCE_BUCKETS.v5 : REFERENCE_BUCKETS.v4_5;

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const ow = img.naturalWidth || img.width;
      const oh = img.naturalHeight || img.height;
      if (!ow || !oh) return reject(new Error('无法读取参考图尺寸'));
      const bucket = selectBucket(ow, oh, buckets);
      const canvas = document.createElement('canvas');
      canvas.width = bucket.width;
      canvas.height = bucket.height;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      if (isV5) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, bucket.width, bucket.height);
        const scale = Math.min(bucket.width / ow, bucket.height / oh);
        const dw = Math.round(ow * scale);
        const dh = Math.round(oh * scale);
        const ox = Math.floor((bucket.width - dw) / 2);
        const oy = Math.floor((bucket.height - dh) / 2);
        ctx.drawImage(img, ox, oy, dw, dh);
      } else {
        ctx.drawImage(img, 0, 0, bucket.width, bucket.height);
      }
      const pngUrl = canvas.toDataURL('image/png');
      resolve(pngUrl.split(',')[1]);
    };
    img.onerror = () => reject(new Error('参考图加载失败'));
    img.src = dataUrl.startsWith('data:') ? dataUrl : `data:image/png;base64,${dataUrl}`;
  });
}

export function getVibeEncodingKeyForModel(model) {
  const m = String(model || '');
  if (m.includes('4-5-curated') || m === 'v4-5curated') return 'v4-5curated';
  if (m.includes('4-5-full') || m === 'v4-5full') return 'v4-5full';
  if (m.includes('diffusion-5-curated') || m === 'v5curated') return 'v5curated';
  if (m.includes('diffusion-5-full') || m === 'v5full') return 'v5full';
  if (m.includes('4-curated') || m === 'v4curated') return 'v4curated';
  if (m.includes('4-full') || m === 'v4full') return 'v4full';
  if (m.includes('diffusion-3') || m === 'v3') return 'v3';
  return 'v4-5full';
}

export function formatVibeEncodingKeyLabel(encKey) {
  const map = {
    v5full: 'V5 Full',
    v5curated: 'V5 Curated',
    'v4-5full': 'V4.5 Full',
    'v4-5curated': 'V4.5 Curated',
    v4full: 'V4 Full',
    v4curated: 'V4 Curated',
    v3: 'V3',
  };
  return map[encKey] || String(encKey || '');
}

function readEncodingString(val) {
  if (typeof val === 'string' && val.length > 20) return val;
  if (val && typeof val === 'object') {
    if (typeof val.data === 'string' && val.data.length > 20) return val.data;
    if (typeof val.encoding === 'string' && val.encoding.length > 20) return val.encoding;
    if (
      val.encoding &&
      typeof val.encoding === 'object' &&
      typeof val.encoding.data === 'string' &&
      val.encoding.data.length > 20
    ) {
      return val.encoding.data;
    }
  }
  return null;
}

export function parseVibeFileContent(rawInput) {
  if (!rawInput) return [];

  let parsed = null;
  if (typeof rawInput === 'object') {
    parsed = rawInput;
  } else if (typeof rawInput === 'string') {
    const normalized = normalizeDecodedConfigText(rawInput);
    if (!normalized) return [];
    try {
      parsed = JSON.parse(normalized);
    } catch {
      return [];
    }
  }

  if (!parsed || typeof parsed !== 'object') return [];

  if (Array.isArray(parsed)) {
    return parsed.filter(
      (v) =>
        v &&
        typeof v === 'object' &&
        (v.identifier === 'novelai-vibe-transfer' ||
          (v.encodings && typeof v.encodings === 'object') ||
          typeof v.encoding === 'string')
    );
  }

  if (parsed.identifier === 'novelai-vibe-transfer-bundle' && Array.isArray(parsed.vibes)) {
    return parsed.vibes.filter((v) => v && typeof v === 'object');
  }

  if (
    parsed.identifier === 'novelai-vibe-transfer' ||
    (parsed.encodings && typeof parsed.encodings === 'object') ||
    typeof parsed.encoding === 'string'
  ) {
    return [parsed];
  }

  return [];
}

export function listAvailableVibeEncodingKeys(vibeObj) {
  if (!vibeObj || typeof vibeObj !== 'object') return [];
  const keys = new Set();

  if (vibeObj.encodings && typeof vibeObj.encodings === 'object') {
    for (const [modelKey, bucket] of Object.entries(vibeObj.encodings)) {
      if (!bucket) continue;
      if (readEncodingString(bucket)) {
        keys.add(modelKey);
      } else if (typeof bucket === 'object') {
        const hasValid = Object.values(bucket).some((entry) => Boolean(readEncodingString(entry)));
        if (hasValid) keys.add(modelKey);
      }
    }
  }

  if (readEncodingString(vibeObj.encoding)) {
    const ek = vibeObj.encodingKey || getVibeEncodingKeyForModel(vibeObj.model || 'nai-diffusion-4-5-full');
    keys.add(ek);
  }

  return Array.from(keys);
}

export function extractEncodingFromVibeJson(vibeObj, encKey) {
  if (!vibeObj || typeof vibeObj !== 'object') return null;

  const bucket = vibeObj.encodings?.[encKey];
  const directStr = readEncodingString(bucket);
  if (directStr) {
    return {
      encoding: directStr,
      infoExtracted: Number(vibeObj.importInfo?.information_extracted) || 1,
    };
  }
  if (bucket && typeof bucket === 'object') {
    for (const entry of Object.values(bucket)) {
      const str = readEncodingString(entry);
      if (str) {
        return {
          encoding: str,
          infoExtracted:
            Number(entry?.params?.information_extracted) ||
            Number(vibeObj.importInfo?.information_extracted) ||
            1,
        };
      }
    }
  }

  const topStr = readEncodingString(vibeObj.encoding);
  if (topStr) {
    const storedKey = vibeObj.encodingKey || getVibeEncodingKeyForModel(vibeObj.model || '');
    if (!storedKey || storedKey === encKey) {
      return {
        encoding: topStr,
        infoExtracted: Number(vibeObj.information_extracted) || 1,
      };
    }
  }

  return null;
}

export function extractVibePreviewDataUrl(vibeObj) {
  if (!vibeObj || typeof vibeObj !== 'object') return null;
  const candidate = vibeObj.thumbnail || vibeObj.image;
  if (typeof candidate !== 'string' || !candidate.trim()) return null;
  const trimmed = candidate.trim();
  if (trimmed.startsWith('data:image/')) return trimmed;
  if (/^[A-Za-z0-9+/=\r\n]+$/.test(trimmed) && trimmed.length > 64) {
    return `data:image/png;base64,${trimmed.replace(/\s+/g, '')}`;
  }
  return null;
}

export async function resolveVibeItemThumbnail(vibeItem) {
  if (!vibeItem) return null;
  if (vibeItem.previewImageId) {
    const customUrl = await getConfigImage(vibeItem.previewImageId).catch(() => null);
    if (customUrl) return customUrl;
  }
  if (typeof vibeItem.thumbnail === 'string' && vibeItem.thumbnail.startsWith('data:image/')) {
    return vibeItem.thumbnail;
  }
  if (vibeItem.imageId) {
    const imgUrl = await getConfigImage(vibeItem.imageId).catch(() => null);
    if (imgUrl) return imgUrl;
  }
  const textId = vibeItem.vibeDataId || (vibeItem.encodings ? Object.values(vibeItem.encodings)[0] : '');
  if (textId) {
    const raw = await getConfigText(textId).catch(() => null);
    const list = parseVibeFileContent(raw);
    if (list[0]) {
      const preview = extractVibePreviewDataUrl(list[0]);
      if (preview) return preview;
    }
  }
  return null;
}

/* ==================== Vibe 滤镜库 + 方案分组核心存储层 ==================== */

function clampStrength(v, fallback = 0.6) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(1, Math.max(0.05, Number(n.toFixed(2))));
}

function clampInfo(v, fallback = 1) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(1, Math.max(0.05, Number(n.toFixed(2))));
}

/**
 * 内部辅助：向 vibeLibrary 写入或复用一条滤镜（按 id / vibeDataId / imageId 去重并补齐缺失信息）
 */
export function upsertFilterIntoLibrary(library, raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!raw.vibeDataId && !raw.imageId && !(raw.encodings && Object.keys(raw.encodings).length > 0)) {
    return null;
  }

  const existing = library.find(
    (item) =>
      item &&
      ((raw.id && item.id === raw.id) ||
        (raw.vibeDataId && item.vibeDataId === raw.vibeDataId) ||
        (!raw.vibeDataId && raw.imageId && item.imageId === raw.imageId))
  );

  if (existing) {
    let repaired = false;
    if (!existing.imageId && raw.imageId) {
      existing.imageId = String(raw.imageId);
      repaired = true;
    }
    if (!existing.vibeDataId && raw.vibeDataId) {
      existing.vibeDataId = String(raw.vibeDataId);
      repaired = true;
    }
    if (
      !existing.thumbnail &&
      typeof raw.thumbnail === 'string' &&
      raw.thumbnail.startsWith('data:image/') &&
      raw.thumbnail.length <= 28000
    ) {
      existing.thumbnail = raw.thumbnail;
      repaired = true;
    }
    if (raw.encodings && typeof raw.encodings === 'object') {
      if (!existing.encodings || typeof existing.encodings !== 'object') existing.encodings = {};
      for (const [k, v] of Object.entries(raw.encodings)) {
        if (v && !existing.encodings[k]) {
          existing.encodings[k] = v;
          repaired = true;
        }
      }
    }
    if (Array.isArray(raw.availableModels) && raw.availableModels.length > 0) {
      const merged = Array.from(new Set([...(existing.availableModels || []), ...raw.availableModels]));
      if (merged.length !== (existing.availableModels || []).length) {
        existing.availableModels = merged;
        repaired = true;
      }
    }
    if (
      raw.name &&
      existing.name !== raw.name &&
      (!existing.name || /^.+ #\d+$/.test(existing.name) || existing.name === '旧版 Vibe')
    ) {
      existing.name = String(raw.name).trim().slice(0, 28);
      repaired = true;
    }
    return { filter: existing, added: false, repaired };
  }

  const smallThumb =
    typeof raw.thumbnail === 'string' && raw.thumbnail.startsWith('data:image/') && raw.thumbnail.length <= 28000
      ? raw.thumbnail
      : '';

  const filter = {
    id: raw.id || `vibe_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: String(raw.name || '画风滤镜').trim().slice(0, 28),
    imageId: String(raw.imageId || ''),
    previewImageId: String(raw.previewImageId || ''),
    vibeDataId: String(raw.vibeDataId || ''),
    thumbnail: smallThumb,
    defaultStrength: clampStrength(raw.defaultStrength ?? raw.strength, 0.6),
    allEnabled: raw.allEnabled !== false,
    infoExtracted: clampInfo(raw.infoExtracted ?? raw.infoExtract, 1),
    encodings: raw.encodings && typeof raw.encodings === 'object' ? { ...raw.encodings } : {},
    availableModels: Array.isArray(raw.availableModels) ? [...raw.availableModels] : [],
    source: raw.source || 'vibe-file',
    legacyKey: raw.legacyKey || '',
  };

  library.push(filter);
  return { filter, added: true, repaired: false };
}

/**
 * 确保 references.vibeLibrary 与 references.vibeGroups 结构完整，并 100% 无损自动迁移旧版嵌入式 vibes 结构
 */
export function ensureVibeStore(cfg = getConfig()) {
  if (!cfg.references || typeof cfg.references !== 'object') {
    cfg.references = {
      vibeEnabled: false,
      vibeGroupEnabled: false,
      activeSingleVibeId: '',
      singleVibeStrength: 0.6,
      normalizeStrength: true,
      activeVibeGroupId: VIBE_ALL_GROUP_ID,
      vibeLibrary: [],
      vibeGroups: {},
      vibes: [],
      charRefEnabled: false,
      charRefs: [],
    };
  }
  const ref = cfg.references;
  if (!Array.isArray(ref.vibeLibrary)) ref.vibeLibrary = [];
  if (!ref.vibeGroups || typeof ref.vibeGroups !== 'object') ref.vibeGroups = {};

  // 原地清洗 vibeLibrary（保持数组引用稳定）
  for (let i = ref.vibeLibrary.length - 1; i >= 0; i--) {
    const f = ref.vibeLibrary[i];
    if (!f || typeof f !== 'object' || !f.id) {
      ref.vibeLibrary.splice(i, 1);
    }
  }

  // 1) 若存在更早期平铺 ref.vibes，迁移进 vibeLibrary + 默认分组
  if (Array.isArray(ref.vibes) && ref.vibes.length > 0) {
    if (!ref.vibeGroups['默认分组']) {
      ref.vibeGroups['默认分组'] = { name: '默认分组', items: [] };
    }
    const defGrp = ref.vibeGroups['默认分组'];
    if (!Array.isArray(defGrp.items)) defGrp.items = [];
    for (const oldV of ref.vibes) {
      const res = upsertFilterIntoLibrary(ref.vibeLibrary, oldV);
      if (res && !defGrp.items.some((it) => it.vibeId === res.filter.id)) {
        defGrp.items.push({
          vibeId: res.filter.id,
          enabled: oldV.enabled !== false,
          strength: clampStrength(oldV.strength, res.filter.defaultStrength),
        });
      }
    }
    ref.vibes = [];
  }

  // 2) 遍历所有分组：将旧结构 grp.vibes 自动无损迁移到 vibeLibrary + grp.items
  for (const [gKey, grp] of Object.entries(ref.vibeGroups)) {
    if (!grp || typeof grp !== 'object') {
      delete ref.vibeGroups[gKey];
      continue;
    }
    if (!grp.name) grp.name = gKey;
    if (!Array.isArray(grp.items)) grp.items = [];

    if (Array.isArray(grp.vibes) && grp.vibes.length > 0) {
      for (const oldV of grp.vibes) {
        const res = upsertFilterIntoLibrary(ref.vibeLibrary, oldV);
        if (res && !grp.items.some((it) => it.vibeId === res.filter.id)) {
          grp.items.push({
            vibeId: res.filter.id,
            enabled: oldV.enabled !== false,
            strength: clampStrength(oldV.strength, res.filter.defaultStrength),
          });
        }
      }
      delete grp.vibes;
    }
  }

  if (Object.keys(ref.vibeGroups).length === 0) {
    ref.vibeGroups['默认分组'] = { name: '默认分组', items: [] };
  }

  // 建立滤镜库索引并清理失效引用
  const libMap = new Map();
  for (const f of ref.vibeLibrary) {
    f.allEnabled = f.allEnabled !== false;
    f.defaultStrength = clampStrength(f.defaultStrength, 0.6);
    libMap.set(f.id, f);
  }
  for (const grp of Object.values(ref.vibeGroups)) {
    const seen = new Set();
    for (let i = 0; i < grp.items.length; ) {
      const it = grp.items[i];
      if (!it || typeof it !== 'object' || !it.vibeId || !libMap.has(it.vibeId) || seen.has(it.vibeId)) {
        grp.items.splice(i, 1);
        continue;
      }
      seen.add(it.vibeId);
      it.enabled = it.enabled !== false;
      it.strength = clampStrength(it.strength, libMap.get(it.vibeId)?.defaultStrength ?? 0.6);
      i++;
    }
  }

  if (
    ref.activeVibeGroupId !== VIBE_ALL_GROUP_ID &&
    (!ref.activeVibeGroupId || !ref.vibeGroups[ref.activeVibeGroupId])
  ) {
    ref.activeVibeGroupId = VIBE_ALL_GROUP_ID;
  }

  // 单条 Vibe 与画风组双模式字段补全
  if (typeof ref.vibeGroupEnabled !== 'boolean') {
    const curGrp = ref.activeVibeGroupId === VIBE_ALL_GROUP_ID ? null : ref.vibeGroups[ref.activeVibeGroupId];
    const hasMultiEnabled = curGrp
      ? curGrp.items.filter((it) => it && it.enabled !== false).length > 1
      : false;
    ref.vibeGroupEnabled = Boolean(ref.vibeEnabled && hasMultiEnabled);
  }
  if (!ref.activeSingleVibeId || !libMap.has(ref.activeSingleVibeId)) {
    ref.activeSingleVibeId = ref.vibeLibrary[0]?.id || '';
  }
  ref.singleVibeStrength = clampStrength(
    ref.singleVibeStrength,
    libMap.get(ref.activeSingleVibeId)?.defaultStrength ?? 0.6
  );

  const activeGroupId = ref.activeVibeGroupId;
  const activeGroup = activeGroupId === VIBE_ALL_GROUP_ID ? null : ref.vibeGroups[activeGroupId];
  return {
    library: ref.vibeLibrary,
    groups: ref.vibeGroups,
    activeGroupId,
    activeGroup,
    libMap,
  };
}

// 兼容别名
export function ensureVibeGroups(cfg = getConfig()) {
  return ensureVibeStore(cfg);
}

/**
 * 将某个分组内的引用项解析为完整展示/生图对象数组
 * - 当 groupId === VIBE_ALL_GROUP_ID ('__ALL__') 时，返回滤镜库全部滤镜（按各自的 allEnabled 与 defaultStrength 生效）
 */
export function resolveGroupVibeEntries(groupId, cfg = getConfig()) {
  const { library, groups, libMap } = ensureVibeStore(cfg);
  if (groupId === VIBE_ALL_GROUP_ID) {
    return library.map((filter) => ({
      ...filter,
      vibeId: filter.id,
      enabled: filter.allEnabled !== false,
      strength: clampStrength(filter.defaultStrength, 0.6),
      _filterRef: filter,
      _groupItem: null,
      _allMode: true,
    }));
  }
  const grp = groups[groupId];
  if (!grp || !Array.isArray(grp.items)) return [];
  const out = [];
  for (const item of grp.items) {
    const filter = libMap.get(item.vibeId);
    if (!filter) continue;
    out.push({
      ...filter,
      vibeId: filter.id,
      enabled: item.enabled !== false,
      strength: clampStrength(item.strength, filter.defaultStrength),
      _filterRef: filter,
      _groupItem: item,
      _allMode: false,
    });
  }
  return out;
}

/**
 * 判断当前画风下是否启用 Vibe（勾选画风专属 Vibe 时以该画风设置为准，否则跟随全局开关）
 */
export function isVibeActiveForStyle(cfg = getConfig(), stylePreset = null) {
  if (stylePreset?.vibeOverride?.enabled) {
    const ov = normalizeStyleVibeOverride(stylePreset.vibeOverride);
    return ov.mode !== 'off';
  }
  return Boolean(cfg.references?.vibeEnabled);
}

/**
 * 获取当前生效的 Vibe 条目列表：
 * - 若传入的画风预设勾选了「单独设置本画风 Vibe」，优先走该画风的专属设置（复用分组 / 专属自定义 / 关闭）
 * - 否则跟随全局设置：未开启「启用画风组」时仅返回单选的 1 条 Vibe；开启时返回当前激活分组
 */
export function getActiveVibeList(cfg = getConfig(), stylePreset = null) {
  const { groups, activeGroupId, libMap } = ensureVibeStore(cfg);

  if (stylePreset?.vibeOverride?.enabled) {
    const ov = normalizeStyleVibeOverride(stylePreset.vibeOverride);
    if (ov.mode === 'off') return [];
    if (ov.mode === 'group') {
      const targetGroupId = ov.groupId && groups[ov.groupId] ? ov.groupId : Object.keys(groups)[0] || '';
      if (!targetGroupId) return [];
      return resolveGroupVibeEntries(targetGroupId, cfg);
    }
    if (ov.mode === 'custom') {
      const out = [];
      for (const item of ov.items) {
        const filter = libMap.get(item.vibeId);
        if (!filter) continue;
        out.push({
          ...filter,
          vibeId: filter.id,
          enabled: item.enabled !== false,
          strength: clampStrength(item.strength, filter.defaultStrength),
          _filterRef: filter,
          _styleCustomItem: item,
        });
      }
      return out;
    }
  }

  const ref = cfg.references;
  if (!ref.vibeGroupEnabled) {
    const single = ref.activeSingleVibeId ? libMap.get(ref.activeSingleVibeId) : null;
    if (!single) return [];
    return [
      {
        ...single,
        vibeId: single.id,
        enabled: true,
        strength: clampStrength(ref.singleVibeStrength, single.defaultStrength),
        _filterRef: single,
        _groupItem: null,
        _singleMode: true,
      },
    ];
  }
  return resolveGroupVibeEntries(activeGroupId, cfg);
}

/**
 * 返回引用了某个滤镜的所有分组名列表
 */
export function getGroupsContainingVibe(vibeId, cfg = getConfig()) {
  const { groups } = ensureVibeStore(cfg);
  const names = [];
  for (const [gName, grp] of Object.entries(groups)) {
    if (grp.items.some((it) => it.vibeId === vibeId)) {
      names.push(gName);
    }
  }
  return names;
}

/**
 * 将滤镜库中的一条滤镜加入指定分组
 */
export function addVibeToGroup(groupId, vibeId, cfg = getConfig(), strengthOverride = null) {
  const { groups, libMap } = ensureVibeStore(cfg);
  const grp = groups[groupId];
  const filter = libMap.get(vibeId);
  if (!grp || !filter) return false;
  if (grp.items.some((it) => it.vibeId === vibeId)) return false;
  grp.items.push({
    vibeId,
    enabled: true,
    strength: clampStrength(strengthOverride ?? filter.defaultStrength, 0.6),
  });
  return true;
}

/**
 * 仅将某条滤镜从指定分组移出（滤镜本身仍保留在滤镜库中）
 */
export function removeVibeFromGroup(groupId, vibeId, cfg = getConfig()) {
  const { groups } = ensureVibeStore(cfg);
  const grp = groups[groupId];
  if (!grp) return false;
  const before = grp.items.length;
  grp.items = grp.items.filter((it) => it.vibeId !== vibeId);
  return grp.items.length !== before;
}

/**
 * 从滤镜库彻底删除某条滤镜，并清理所有分组对它的引用（旧版继承不删底层共享库）
 */
export async function deleteVibeFromLibrary(vibeId, cfg = getConfig()) {
  const { library, groups } = ensureVibeStore(cfg);
  const idx = library.findIndex((f) => f.id === vibeId);
  if (idx === -1) return false;
  const target = library[idx];

  library.splice(idx, 1);
  for (const grp of Object.values(groups)) {
    grp.items = grp.items.filter((it) => it.vibeId !== vibeId);
  }
  if (cfg.styles?.presets && typeof cfg.styles.presets === 'object') {
    for (const preset of Object.values(cfg.styles.presets)) {
      if (Array.isArray(preset?.vibeOverride?.items)) {
        preset.vibeOverride.items = preset.vibeOverride.items.filter((it) => it && it.vibeId !== vibeId);
      }
    }
  }
  if (cfg.references?.activeSingleVibeId === vibeId) {
    cfg.references.activeSingleVibeId = library[0]?.id || '';
  }

  if (target.previewImageId) {
    await deleteConfigImage(target.previewImageId).catch(() => {});
  }
  if (target.source !== 'legacy') {
    const stillUsedImg = target.imageId && library.some((f) => f.imageId === target.imageId);
    const stillUsedData = target.vibeDataId && library.some((f) => f.vibeDataId === target.vibeDataId);
    if (target.imageId && !stillUsedImg) await deleteConfigImage(target.imageId);
    if (target.vibeDataId && !stillUsedData) await deleteConfigImage(target.vibeDataId);
  }
  return true;
}

/**
 * 异步核验滤镜库中条目的真实编码模型与底层数据可读性
 */
export async function hydrateVibeGroupMetadata(vibeList) {
  const statusById = new Map();
  let changed = false;
  if (!Array.isArray(vibeList)) return { changed: false, statusById };

  for (const rawItem of vibeList) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = rawItem._filterRef || rawItem;
    const textId = item.vibeDataId || (item.encodings ? Object.values(item.encodings)[0] : '');
    if (!textId) {
      statusById.set(item.id, { readable: Boolean(item.imageId), availableModels: [], hasData: false });
      continue;
    }
    const raw = await getConfigText(textId).catch(() => null);
    const parsed = parseVibeFileContent(raw)[0];
    if (!parsed) {
      statusById.set(item.id, { readable: false, availableModels: [], hasData: false });
      continue;
    }
    const realModels = listAvailableVibeEncodingKeys(parsed);
    const prevKeyStr = (item.availableModels || []).join(',');
    const nextKeyStr = realModels.join(',');
    if (realModels.length > 0 && prevKeyStr !== nextKeyStr) {
      item.availableModels = realModels;
      if (!item.encodings || typeof item.encodings !== 'object') item.encodings = {};
      for (const mk of realModels) {
        item.encodings[mk] = textId;
      }
      changed = true;
    }
    if ((!item.name || /^.+ #\d+$/.test(item.name) || item.name === '旧版 Vibe') && parsed.name) {
      item.name = String(parsed.name).trim().slice(0, 28);
      changed = true;
    }
    statusById.set(item.id, {
      readable: true,
      availableModels: realModels,
      hasData: true,
      hasEmbeddedImage: Boolean(parsed.image),
    });
  }

  return { changed, statusById };
}

/**
 * 将单条 vibeObj 写入 chatu8_config_images 并构造滤镜库标准条目
 */
async function persistVibeObjectAsFilter(
  vibeObj,
  {
    name = '',
    strength,
    infoExtracted,
    imageId = '',
    thumbnail = '',
    source = 'vibe-file',
    idxSeed = 0,
  } = {}
) {
  const availableModels = listAvailableVibeEncodingKeys(vibeObj);
  if (availableModels.length === 0 && !vibeObj.image && !imageId) {
    return null;
  }

  const vibeDataId = await saveConfigText(JSON.stringify(vibeObj));

  let resolvedImageId = imageId || '';
  if (!resolvedImageId && typeof vibeObj.image === 'string' && vibeObj.image.length > 64) {
    try {
      const imgDataUrl = vibeObj.image.startsWith('data:')
        ? vibeObj.image
        : `data:image/png;base64,${vibeObj.image}`;
      resolvedImageId = await saveConfigImage(imgDataUrl);
    } catch {
      resolvedImageId = '';
    }
  }

  const encodings = {};
  for (const mk of availableModels) {
    encodings[mk] = vibeDataId;
  }

  const preview = thumbnail || extractVibePreviewDataUrl(vibeObj);
  const smallThumb = preview && preview.length <= 28000 ? preview : '';

  return {
    id: `vibe_${Date.now()}_${idxSeed}_${Math.random().toString(36).slice(2, 6)}`,
    name: String(name || vibeObj.name || `画风滤镜 ${idxSeed + 1}`).trim().slice(0, 28),
    imageId: resolvedImageId,
    vibeDataId,
    thumbnail: smallThumb,
    defaultStrength: clampStrength(strength ?? vibeObj.importInfo?.strength, 0.6),
    infoExtracted: clampInfo(infoExtracted ?? vibeObj.importInfo?.information_extracted, 1),
    encodings,
    availableModels,
    source,
  };
}

/**
 * 导入单文件 .naiv4vibe / .naiv4vibebundle 为滤镜条目数组
 */
export async function importVibeFileText(rawText, fallbackName = '画风滤镜') {
  const list = parseVibeFileContent(rawText);
  if (list.length === 0) {
    throw new Error('不支持的文件格式：请上传 .naiv4vibe、.naiv4vibebundle 或旧版导出的 Vibe 分组/预设 .json');
  }

  const baseName = String(fallbackName || '画风滤镜')
    .replace(/\.(naiv4vibe|naiv4vibebundle|json|txt)$/i, '')
    .trim();

  const created = [];
  for (let i = 0; i < list.length; i++) {
    const vibeObj = list[i];
    const itemName =
      String(vibeObj.name || '').trim() ||
      (list.length > 1 ? `${baseName} #${i + 1}` : baseName || `画风滤镜 ${i + 1}`);
    const filter = await persistVibeObjectAsFilter(vibeObj, {
      name: itemName,
      source: 'vibe-file',
      idxSeed: i,
    });
    if (filter) created.push(filter);
  }

  if (created.length === 0) {
    throw new Error('文件里没有找到可用的 Vibe 编码数据');
  }

  return created;
}

/**
 * 统一导入入口：
 * - 官方 .naiv4vibe / .naiv4vibebundle / 旧版预设 .json：默认只导入到「滤镜库」（不强制塞进分组；若指定 addToGroupId 才同步加入该组）
 * - 旧版 Vibe 分组 .json（{ groups, vibeData, ... }）：同时导入滤镜到「滤镜库」并还原对应的「方案分组」
 */
export async function importVibeFileOrGroupText(
  rawText,
  { fileName = '画风滤镜', cfg = getConfig(), addToGroupId = '' } = {}
) {
  const normalized = normalizeDecodedConfigText(String(rawText || ''));
  if (!normalized) {
    throw new Error('文件内容为空，无法导入');
  }

  let parsed;
  try {
    parsed = JSON.parse(normalized);
  } catch {
    throw new Error('文件不是有效的 JSON / Vibe 格式，请确认文件完整未损坏');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('不支持的文件格式');
  }

  const { library, groups: targetGroups } = ensureVibeStore(cfg);

  // 情况 1：旧版 st-chatu8 导出的 Vibe 分组 JSON（{ groups, vibeData, vibePresets?, presetImages? }）
  if (
    !Array.isArray(parsed) &&
    parsed.groups &&
    typeof parsed.groups === 'object' &&
    !Array.isArray(parsed.groups) &&
    parsed.vibeData &&
    typeof parsed.vibeData === 'object'
  ) {
    const presetImagesMap = {};
    const rawImages = parsed.presetImages || parsed.images || {};
    if (rawImages && typeof rawImages === 'object') {
      for (const [oldImgId, imgData] of Object.entries(rawImages)) {
        if (typeof imgData === 'string' && imgData.length > 32) {
          try {
            presetImagesMap[oldImgId] = await saveConfigImage(imgData);
          } catch {
            // 忽略单张预览图保存失败
          }
        }
      }
    }

    const presetByVibeId = new Map();
    if (parsed.vibePresets && typeof parsed.vibePresets === 'object') {
      for (const [pName, preset] of Object.entries(parsed.vibePresets)) {
        if (preset && typeof preset === 'object' && preset.vibeDataId) {
          presetByVibeId.set(preset.vibeDataId, { presetName: pName, preset });
        }
      }
    }

    // 先把所有 vibeData 保存入「滤镜库」
    const oldVdToFilter = new Map();
    let idx = 0;
    for (const [oldVdId, rawVd] of Object.entries(parsed.vibeData)) {
      const vibeObj = parseVibeFileContent(rawVd)[0];
      if (!vibeObj) continue;
      const presetHit = presetByVibeId.get(oldVdId);
      const oldImgId = presetHit?.preset?.imageId || '';
      const mappedImgId = (oldImgId && presetImagesMap[oldImgId]) || '';
      const filter = await persistVibeObjectAsFilter(vibeObj, {
        name: presetHit?.presetName || vibeObj.name || `导入滤镜 #${idx + 1}`,
        strength: presetHit?.preset?.strength,
        infoExtracted: presetHit?.preset?.infoExtract ?? presetHit?.preset?.infoExtracted,
        imageId: mappedImgId,
        thumbnail: presetHit?.preset?.thumbnail || '',
        source: 'vibe-file',
        idxSeed: idx++,
      });
      if (filter) {
        const up = upsertFilterIntoLibrary(library, filter);
        if (up) oldVdToFilter.set(oldVdId, up.filter);
      }
    }

    let groupCount = 0;
    let vibeCount = 0;
    let firstGroupName = '';

    for (const [rawGroupName, grpData] of Object.entries(parsed.groups)) {
      if (!grpData || !Array.isArray(grpData.vibes)) continue;
      const baseTitle = String(grpData.name || rawGroupName || '导入分组').trim() || '导入分组';
      let finalGroupName = baseTitle;
      if (targetGroups[finalGroupName] && targetGroups[finalGroupName].items.length > 0) {
        let counter = 2;
        while (targetGroups[`${baseTitle} (${counter})`]) counter++;
        finalGroupName = `${baseTitle} (${counter})`;
      }
      if (!targetGroups[finalGroupName]) {
        targetGroups[finalGroupName] = { name: finalGroupName, items: [] };
      }

      let addedInGroup = 0;
      grpData.vibes.forEach((vRef) => {
        if (!vRef || typeof vRef !== 'object' || !vRef.vibeDataId) return;
        const libFilter = oldVdToFilter.get(vRef.vibeDataId);
        if (!libFilter) return;
        if (vRef.name && /^导入滤镜 #\d+$/.test(libFilter.name)) {
          libFilter.name = String(vRef.name).trim().slice(0, 28);
        }
        if (!targetGroups[finalGroupName].items.some((it) => it.vibeId === libFilter.id)) {
          targetGroups[finalGroupName].items.push({
            vibeId: libFilter.id,
            enabled: vRef.enabled !== false,
            strength: clampStrength(vRef.strength, libFilter.defaultStrength),
          });
          addedInGroup++;
        }
      });

      if (addedInGroup > 0) {
        groupCount++;
        vibeCount += addedInGroup;
        if (!firstGroupName) firstGroupName = finalGroupName;
      }
    }

    if (vibeCount === 0 && oldVdToFilter.size === 0) {
      throw new Error('该 Vibe 分组 JSON 中没有找到有效的 Vibe 编码数据');
    }

    if (firstGroupName) {
      cfg.references.activeVibeGroupId = firstGroupName;
    }

    return { mode: 'groups', groupCount, vibeCount: vibeCount || oldVdToFilter.size, firstGroupName };
  }

  // 情况 2：旧版 st-chatu8 导出的 Vibe 预设 JSON（{ presets, images?, vibeData? }）→ 导入滤镜库
  if (
    !Array.isArray(parsed) &&
    parsed.presets &&
    typeof parsed.presets === 'object' &&
    !Array.isArray(parsed.presets)
  ) {
    const imgMap = {};
    if (parsed.images && typeof parsed.images === 'object') {
      for (const [oldImgId, imgData] of Object.entries(parsed.images)) {
        if (typeof imgData === 'string' && imgData.length > 32) {
          try {
            imgMap[oldImgId] = await saveConfigImage(imgData);
          } catch {
            // 忽略单张图片错误
          }
        }
      }
    }

    const vibeDataDict = parsed.vibeData && typeof parsed.vibeData === 'object' ? parsed.vibeData : {};
    let vibeCount = 0;
    let idx = 0;

    for (const [pName, preset] of Object.entries(parsed.presets)) {
      if (!preset || typeof preset !== 'object') continue;
      const mappedImgId = preset.imageId && imgMap[preset.imageId] ? imgMap[preset.imageId] : '';
      const rawVd = preset.vibeDataId ? vibeDataDict[preset.vibeDataId] : null;
      const vibeObj = rawVd ? parseVibeFileContent(rawVd)[0] : null;

      let filter = null;
      if (vibeObj) {
        filter = await persistVibeObjectAsFilter(vibeObj, {
          name: preset.name || pName,
          strength: preset.strength,
          infoExtracted: preset.infoExtract ?? preset.infoExtracted,
          imageId: mappedImgId,
          thumbnail: preset.thumbnail || '',
          source: 'vibe-file',
          idxSeed: idx++,
        });
      } else if (mappedImgId) {
        filter = {
          id: `vibe_preset_${Date.now()}_${idx++}_${Math.random().toString(36).slice(2, 6)}`,
          name: String(preset.name || pName).slice(0, 28),
          imageId: mappedImgId,
          vibeDataId: '',
          thumbnail: '',
          defaultStrength: clampStrength(preset.strength, 0.6),
          infoExtracted: clampInfo(preset.infoExtract ?? preset.infoExtracted, 1),
          encodings: {},
          availableModels: [],
          source: 'image',
        };
      }

      if (filter) {
        const up = upsertFilterIntoLibrary(library, filter);
        if (up) {
          vibeCount++;
          if (addToGroupId && targetGroups[addToGroupId]) {
            addVibeToGroup(addToGroupId, up.filter.id, cfg, up.filter.defaultStrength);
          }
        }
      }
    }

    if (vibeCount === 0) {
      throw new Error('该预设 JSON 中没有找到可用的 Vibe 数据或参考图');
    }

    return { mode: 'presets', groupCount: 0, vibeCount, firstGroupName: addToGroupId || '' };
  }

  // 情况 3：官方 .naiv4vibe / .naiv4vibebundle / Vibe 对象数组 → 导入滤镜库
  const filters = await importVibeFileText(normalized, fileName);
  let vibeCount = 0;
  for (const f of filters) {
    const up = upsertFilterIntoLibrary(library, f);
    if (up) {
      vibeCount++;
      if (addToGroupId && targetGroups[addToGroupId]) {
        addVibeToGroup(addToGroupId, up.filter.id, cfg, up.filter.defaultStrength);
      }
    }
  }
  return { mode: 'vibes', groupCount: 0, vibeCount, firstGroupName: addToGroupId || '' };
}

/**
 * 将当前方案分组导出为兼容旧版 st-chatu8 的分组 JSON
 */
export async function exportVibeGroupAsJson(groupId, cfg = getConfig()) {
  const entries = resolveGroupVibeEntries(groupId, cfg);
  if (entries.length === 0) {
    throw new Error('当前分组内没有可导出的 Vibe');
  }

  const exportedVibes = [];
  const vibeData = {};
  const vibePresets = {};
  const presetImages = {};

  for (let i = 0; i < entries.length; i++) {
    const v = entries[i];
    const textId = v.vibeDataId || (v.encodings ? Object.values(v.encodings)[0] : '');
    if (!textId) continue;

    const rawText = await getConfigText(textId).catch(() => null);
    const parsed = parseVibeFileContent(rawText)[0];
    if (!parsed) continue;

    vibeData[textId] = parsed;
    exportedVibes.push({
      vibeDataId: textId,
      strength: Number(v.strength ?? 0.6),
      name: v.name || '',
      enabled: v.enabled !== false,
    });

    const presetName = v.name || `${groupId} #${i + 1}`;
    vibePresets[presetName] = {
      name: presetName,
      vibeDataId: textId,
      imageId: v.imageId || '',
      thumbnail: v.thumbnail || '',
      strength: Number(v.strength ?? 0.6),
    };

    if (v.imageId && !presetImages[v.imageId]) {
      const imgData = await getConfigImage(v.imageId).catch(() => null);
      if (imgData) presetImages[v.imageId] = imgData;
    }
  }

  if (exportedVibes.length === 0) {
    throw new Error('当前分组内没有已编码的 Vibe 数据可导出');
  }

  const exportPayload = {
    groups: {
      [groupId]: {
        name: groupId,
        vibes: exportedVibes,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    },
    vibeData,
    vibePresets,
    presetImages,
  };

  const safeName = String(groupId || 'vibe_group')
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim();
  const blob = new Blob([JSON.stringify(exportPayload, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `vibe-group-${safeName || 'huimeng'}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 将滤镜库中的单条已编码 Vibe 导出为官方 .naiv4vibe 文件下载
 */
export async function exportVibeItemAsFile(vibeItem) {
  if (!vibeItem) throw new Error('无效的 Vibe 条目');
  const textId = vibeItem.vibeDataId || (vibeItem.encodings ? Object.values(vibeItem.encodings)[0] : '');
  if (!textId) {
    throw new Error('该滤镜尚未编码，请先点「编码」后再导出 .naiv4vibe 文件');
  }
  const raw = await getConfigText(textId);
  const parsed = parseVibeFileContent(raw)[0];
  if (!parsed) {
    throw new Error('读取 Vibe 编码缓存失败，请重新编码后再导出');
  }

  let outObj = parsed;
  if (!outObj.encodings || typeof outObj.encodings !== 'object') {
    const encKey = outObj.encodingKey || getVibeEncodingKeyForModel(outObj.model || 'nai-diffusion-4-5-full');
    outObj = {
      identifier: 'novelai-vibe-transfer',
      version: 1,
      name: vibeItem.name || 'huimeng_vibe',
      type: 'encoding',
      encodings: {
        [encKey]: {
          huimeng: {
            encoding: outObj.encoding || '',
            params: { information_extracted: Number(vibeItem.infoExtracted ?? 1) },
          },
        },
      },
      importInfo: {
        model: outObj.model || 'nai-diffusion-4-5-full',
        information_extracted: Number(vibeItem.infoExtracted ?? 1),
        strength: Number(vibeItem.defaultStrength ?? vibeItem.strength ?? 0.6),
      },
    };
  }

  const safeName = String(vibeItem.name || 'huimeng_vibe')
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim();
  const blob = new Blob([JSON.stringify(outObj, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeName || 'huimeng_vibe'}.naiv4vibe`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 从旧版 st-chatu8 配置继承：
 * - 所有 vibePresets → 存入「滤镜库」
 * - 所有 vibeGroups → 存入「方案分组」并引用滤镜库中的对应滤镜（保留原分组强度与启用状态）
 */
export function importLegacyVibes(legacy, cfg = getConfig()) {
  if (!legacy || typeof legacy !== 'object') {
    return { importedCount: 0, repairedCount: 0, groupCount: 0, activeCount: 0 };
  }
  const { library, groups: targetGroups } = ensureVibeStore(cfg);

  const presets = legacy.vibePresets && typeof legacy.vibePresets === 'object' ? legacy.vibePresets : {};
  const legacyGroups = legacy.vibeGroups && typeof legacy.vibeGroups === 'object' ? legacy.vibeGroups : {};
  const legacyActiveGroupId = String(legacy.vibeGroupId || '');

  let importedCount = 0;
  let repairedCount = 0;

  const presetByVibeDataId = new Map();
  const filterByVibeDataId = new Map();

  // 1) 先把旧版全部 vibePresets 汇入「滤镜库」
  for (const [pName, preset] of Object.entries(presets)) {
    if (!preset || typeof preset !== 'object') continue;
    if (preset.vibeDataId) {
      presetByVibeDataId.set(preset.vibeDataId, { presetName: pName, preset });
    }
    const encKey = preset.model || legacy.novelaimode ? getVibeEncodingKeyForModel(preset.model || legacy.novelaimode) : '';
    const encodings = {};
    const availableModels = [];
    if (preset.vibeDataId && encKey) {
      encodings[encKey] = preset.vibeDataId;
      availableModels.push(encKey);
    }
    const up = upsertFilterIntoLibrary(library, {
      name: preset.name || pName,
      vibeDataId: preset.vibeDataId || '',
      imageId: preset.imageId || '',
      thumbnail: preset.thumbnail || '',
      defaultStrength: preset.strength ?? 0.6,
      infoExtracted: preset.infoExtract ?? preset.infoExtracted ?? 1,
      encodings,
      availableModels,
      source: 'legacy',
      legacyKey: `preset:${pName}`,
    });
    if (up) {
      if (up.added) importedCount++;
      if (up.repaired) repairedCount++;
      if (up.filter.vibeDataId) filterByVibeDataId.set(up.filter.vibeDataId, up.filter);
    }
  }

  // 2) 按原分组完整继承 legacy.vibeGroups，并在分组中引用滤镜库条目
  const importedGroupNames = new Set();
  let resolvedActiveGroupName = '';

  for (const [gKey, grp] of Object.entries(legacyGroups)) {
    if (!grp || !Array.isArray(grp.vibes) || grp.vibes.length === 0) continue;
    const groupTitle = String(grp.name || gKey || '').trim() || gKey;
    if (!targetGroups[groupTitle]) {
      targetGroups[groupTitle] = { name: groupTitle, items: [] };
    }
    const targetGrp = targetGroups[groupTitle];
    let addedInGroup = 0;

    grp.vibes.forEach((gv, idx) => {
      if (!gv || typeof gv !== 'object') return;
      const byName = gv.presetName && presets[gv.presetName]
        ? { presetName: gv.presetName, preset: presets[gv.presetName] }
        : null;
      const byId = gv.vibeDataId ? presetByVibeDataId.get(gv.vibeDataId) : null;
      const matched = byName || byId;
      const presetRef = matched?.preset || null;

      const vdId = gv.vibeDataId || presetRef?.vibeDataId || '';
      const imgId = gv.imageId || presetRef?.imageId || '';
      if (!vdId && !imgId) return;

      let libFilter = vdId ? filterByVibeDataId.get(vdId) : null;
      if (!libFilter) {
        const modelStr = gv.model || presetRef?.model || legacy.novelaimode || '';
        const encKey = modelStr ? getVibeEncodingKeyForModel(modelStr) : '';
        const encodings = {};
        const availableModels = [];
        if (vdId && encKey) {
          encodings[encKey] = vdId;
          availableModels.push(encKey);
        }
        const up = upsertFilterIntoLibrary(library, {
          name: gv.name || matched?.presetName || `${groupTitle} #${idx + 1}`,
          vibeDataId: vdId,
          imageId: imgId,
          thumbnail: gv.thumbnail || presetRef?.thumbnail || '',
          defaultStrength: gv.strength ?? presetRef?.strength ?? 0.6,
          infoExtracted: gv.infoExtract ?? gv.infoExtracted ?? presetRef?.infoExtract ?? 1,
          encodings,
          availableModels,
          source: 'legacy',
          legacyKey: `group:${gKey}:${idx}`,
        });
        if (up) {
          libFilter = up.filter;
          if (up.added) importedCount++;
          if (up.repaired) repairedCount++;
          if (vdId) filterByVibeDataId.set(vdId, libFilter);
        }
      }

      if (libFilter && !targetGrp.items.some((it) => it.vibeId === libFilter.id)) {
        targetGrp.items.push({
          vibeId: libFilter.id,
          enabled: gv.enabled !== false,
          strength: clampStrength(gv.strength ?? presetRef?.strength, libFilter.defaultStrength),
        });
        addedInGroup++;
      }
    });

    if (addedInGroup > 0) importedGroupNames.add(groupTitle);
    if (gKey === legacyActiveGroupId && targetGroups[groupTitle]) {
      resolvedActiveGroupName = groupTitle;
    }
  }

  if (resolvedActiveGroupName && targetGroups[resolvedActiveGroupName]) {
    cfg.references.activeVibeGroupId = resolvedActiveGroupName;
  } else if (
    targetGroups[cfg.references.activeVibeGroupId]?.items?.length === 0 &&
    importedGroupNames.size > 0
  ) {
    cfg.references.activeVibeGroupId = Array.from(importedGroupNames)[0];
  }

  if (legacy.normalizeRefStrength !== undefined) {
    cfg.references.normalizeStrength = isSettingTrue(legacy.normalizeRefStrength);
  }

  if (isSettingTrue(legacy.enableVibeGroupTransfer) || (legacy.vibeGroupId && importedGroupNames.size > 0)) {
    cfg.references.vibeGroupEnabled = true;
  }

  const activeList = getActiveVibeList(cfg);
  const activeCount = activeList.filter((v) => v && v.enabled !== false).length;
  if (
    activeCount > 0 &&
    (isSettingTrue(legacy.enableVibeGroupTransfer) ||
      isSettingTrue(legacy.enableVibeTransfer) ||
      isSettingTrue(legacy.nai3VibeTransfer) ||
      legacy.vibeGroupId)
  ) {
    cfg.references.vibeEnabled = true;
  }

  return { importedCount, repairedCount, groupCount: importedGroupNames.size, activeCount };
}

function getNaiEndpoint(cfg, path) {
  if (cfg.novelai.siteMode === 'custom' && cfg.novelai.customSiteUrl?.trim()) {
    const base = cfg.novelai.customSiteUrl.trim().replace(/\/+$/, '');
    return base.endsWith(path) ? base : `${base}${path}`;
  }
  return `https://image.novelai.net${path}`;
}

export async function encodeVibeWithNovelAI({
  imageId,
  model,
  infoExtracted = 1,
  name = '',
  existingVibeDataId = '',
  rawImageDataUrl = '',
  cfg = getConfig(),
}) {
  const apiKey = String(cfg.novelai?.apiKey || '').trim();
  if (!apiKey || apiKey === '000000') {
    throw new Error('请先填写有效的 NovelAI API Key 再编码 Vibe');
  }
  const dataUrl = rawImageDataUrl || (imageId ? await getConfigImage(imageId) : null);
  if (!dataUrl) {
    throw new Error('未找到参考图原图，请重新上传图片或导入含当前模型编码的 .naiv4vibe 文件');
  }
  const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
  const encodeModel = String(model || 'nai-diffusion-4-5-full').replace('-medium', '');
  const infoNum = Math.min(1, Math.max(0.01, Number(infoExtracted) || 1));

  const url = getNaiEndpoint(cfg, '/ai/encode-vibe');
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      image: base64,
      information_extracted: infoNum,
      model: encodeModel,
    }),
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => resp.statusText);
    throw new Error(`Vibe 编码失败（HTTP ${resp.status}）：${errText.slice(0, 140)}`);
  }

  const buf = await resp.arrayBuffer();
  const bytes = new Uint8Array(buf);
  if (bytes.length < 100) {
    throw new Error(`Vibe 编码数据异常（仅 ${bytes.length} 字节）`);
  }
  const encodedBase64 = uint8ToBase64(bytes);
  const encKey = getVibeEncodingKeyForModel(encodeModel);

  let baseObj = {
    identifier: 'novelai-vibe-transfer',
    version: 1,
    name: name || 'huimeng_vibe',
    type: 'encoding',
    encodings: {},
    importInfo: {
      model: encodeModel,
      information_extracted: infoNum,
      strength: 0.6,
    },
  };

  if (existingVibeDataId) {
    const prevRaw = await getConfigText(existingVibeDataId).catch(() => null);
    const prevObj = parseVibeFileContent(prevRaw)[0];
    if (prevObj && typeof prevObj === 'object') {
      baseObj = {
        ...baseObj,
        ...prevObj,
        encodings: prevObj.encodings && typeof prevObj.encodings === 'object' ? { ...prevObj.encodings } : {},
      };
    }
  }

  baseObj.encodings[encKey] = {
    [`hm_${Date.now().toString(36)}`]: {
      encoding: encodedBase64,
      params: { information_extracted: infoNum },
    },
  };
  baseObj.importInfo = {
    ...(baseObj.importInfo || {}),
    model: encodeModel,
    information_extracted: infoNum,
  };

  const isLegacyServerId = Boolean(existingVibeDataId && getLegacyServerConfigStorage()[existingVibeDataId]);
  const vibeDataId = await saveConfigText(
    JSON.stringify(baseObj),
    isLegacyServerId ? '' : existingVibeDataId || ''
  );
  const availableModels = listAvailableVibeEncodingKeys(baseObj);
  return { vibeDataId, encodingKey: encKey, encodedBase64, availableModels };
}

function formatVibeStrengthTag(name, strength) {
  const safeName = String(name || 'Vibe').trim() || 'Vibe';
  const s = Number(strength);
  if (!Number.isFinite(s)) return safeName;
  const sText = Number(s.toFixed(2)).toString();
  return `${safeName}(${sText})`;
}

/**
 * 为当前模型组装 Vibe Transfer 请求参数（支持画风预设专属 Vibe 覆盖，否则跟随全局配置）
 */
export async function resolveVibePayloadForModel(actualModel, cfg = getConfig(), stylePreset = null) {
  const refCfg = cfg.references || {};
  if (!isVibeActiveForStyle(cfg, stylePreset)) return null;
  const activeVibes = getActiveVibeList(cfg, stylePreset).filter(
    (v) => v && v.enabled !== false && (v.vibeDataId || v.imageId || (v.encodings && Object.keys(v.encodings).length > 0))
  );
  if (activeVibes.length === 0) return null;

  const useStyleNormalize = stylePreset?.vibeOverride?.enabled
    ? normalizeStyleVibeOverride(stylePreset.vibeOverride).normalizeStrength
    : Boolean(refCfg.normalizeStrength);

  const isV3 = actualModel === 'nai-diffusion-3';
  const encKey = getVibeEncodingKeyForModel(actualModel);
  const currentModelLabel = formatVibeEncodingKeyLabel(encKey);
  const appliedNames = [];
  const appliedLabels = [];
  const skippedReasons = [];

  if (isV3) {
    const images = [];
    const infos = [];
    const strengths = [];
    for (const v of activeVibes) {
      let dataUrl = v.imageId ? await getConfigImage(v.imageId) : null;
      if (!dataUrl && v.vibeDataId) {
        const raw = await getConfigText(v.vibeDataId).catch(() => null);
        const parsed = parseVibeFileContent(raw)[0];
        dataUrl = extractVibePreviewDataUrl(parsed);
      }
      if (!dataUrl) {
        skippedReasons.push(`「${v.name || 'Vibe'}」缺少原图，NAI V3 无法直接参考`);
        continue;
      }
      const b64 = await processReferenceImageForNai(dataUrl, actualModel);
      const st = Math.min(1, Math.max(0.01, Number(v.strength) || 0.6));
      images.push(b64);
      infos.push(Math.min(1, Math.max(0.01, Number(v.infoExtracted) || 1)));
      strengths.push(st);
      appliedNames.push(v.name || 'Vibe');
      appliedLabels.push(formatVibeStrengthTag(v.name, st));
    }
    if (images.length === 0) {
      return { count: 0, appliedNames, appliedLabels, skippedReasons };
    }
    return {
      reference_image_multiple: images,
      reference_information_extracted_multiple: infos,
      reference_strength_multiple: strengths,
      count: images.length,
      appliedNames,
      appliedLabels,
      skippedReasons,
    };
  }

  const cachedList = [];
  const rawStrengths = [];

  for (const v of activeVibes) {
    const libTarget = v._filterRef || v;
    let encodedStr = null;
    let embeddedImage = null;
    let foundAnyData = false;
    const foundModelKeys = new Set();

    const candidateTextIds = [];
    if (v.encodings && v.encodings[encKey]) candidateTextIds.push(v.encodings[encKey]);
    if (v.vibeDataId && !candidateTextIds.includes(v.vibeDataId)) candidateTextIds.push(v.vibeDataId);
    if (v.encodings && typeof v.encodings === 'object') {
      for (const tid of Object.values(v.encodings)) {
        if (tid && !candidateTextIds.includes(tid)) candidateTextIds.push(tid);
      }
    }

    for (const tid of candidateTextIds) {
      const txt = await getConfigText(tid).catch(() => null);
      if (!txt) continue;
      const parsedList = parseVibeFileContent(txt);
      if (parsedList.length > 0) foundAnyData = true;
      for (const obj of parsedList) {
        listAvailableVibeEncodingKeys(obj).forEach((k) => foundModelKeys.add(k));
        if (!embeddedImage && obj.image) {
          embeddedImage = extractVibePreviewDataUrl(obj);
        }
        const hit = extractEncodingFromVibeJson(obj, encKey);
        if (hit && hit.encoding) {
          encodedStr = hit.encoding;
          break;
        }
      }
      if (encodedStr) break;
    }

    if (foundModelKeys.size > 0) {
      libTarget.availableModels = Array.from(foundModelKeys);
    }

    if (!encodedStr && (v.imageId || embeddedImage)) {
      try {
        const encoded = await encodeVibeWithNovelAI({
          imageId: v.imageId,
          rawImageDataUrl: embeddedImage || '',
          model: actualModel,
          infoExtracted: v.infoExtracted ?? 1,
          name: v.name || '',
          existingVibeDataId: v.vibeDataId || '',
          cfg,
        });
        if (!libTarget.encodings) libTarget.encodings = {};
        libTarget.encodings[encKey] = encoded.vibeDataId;
        libTarget.vibeDataId = encoded.vibeDataId;
        libTarget.availableModels = encoded.availableModels;
        encodedStr = encoded.encodedBase64;
      } catch (err) {
        skippedReasons.push(`「${v.name || 'Vibe'}」自动编码失败：${err?.message || '未知错误'}`);
      }
    }

    if (encodedStr) {
      const st = Math.min(1, Math.max(0.01, Number(v.strength) || 0.6));
      cachedList.push({
        cache_secret_key: genUUID(),
        data: encodedStr,
      });
      rawStrengths.push(st);
      appliedNames.push(v.name || 'Vibe');
      appliedLabels.push(formatVibeStrengthTag(v.name, st));
    } else if (!foundAnyData) {
      const reason = `「${v.name || 'Vibe'}」未读取到底层编码文件（请重新导入 .naiv4vibe 或分组 .json）`;
      skippedReasons.push(reason);
      console.warn(`[绘梦] ${reason}`);
    } else {
      const availLabels = Array.from(foundModelKeys).map(formatVibeEncodingKeyLabel).join('/');
      const reason = availLabels
        ? `「${v.name || 'Vibe'}」仅含 ${availLabels} 编码，与当前模型 ${currentModelLabel} 不匹配`
        : `「${v.name || 'Vibe'}」不含当前模型 ${currentModelLabel} 编码且无原图`;
      skippedReasons.push(reason);
      console.warn(`[绘梦] ${reason}`);
    }
  }

  if (cachedList.length === 0) {
    return { count: 0, appliedNames, appliedLabels, skippedReasons };
  }

  const total = rawStrengths.reduce((s, n) => s + n, 0);
  const modelStr = String(actualModel || '');
  const supportsServerNormalize = modelStr.includes('nai-diffusion-4-5') || modelStr.includes('nai-diffusion-5');
  const shouldAutoNormalize = Boolean(useStyleNormalize) && supportsServerNormalize;
  const finalStrengths =
    !shouldAutoNormalize && total > 1
      ? rawStrengths.map((s) => Number((s / total).toFixed(4)))
      : rawStrengths;

  return {
    reference_image_multiple_cached: cachedList,
    reference_strength_multiple: finalStrengths,
    normalize_reference_strength_multiple: Boolean(useStyleNormalize),
    count: cachedList.length,
    appliedNames,
    appliedLabels,
    skippedReasons,
  };
}

/**
 * 为 NAI v4.5 / v5 组装角色绑定的精准人物参考图（来自「角色与换装」页）
 */
export async function resolveDirectorRefPayloadForModel(actualModel, extraBoundRefs = [], _cfg = getConfig()) {
  const m = String(actualModel || '');
  if (!m.includes('4-5') && !m.includes('nai-diffusion-5')) return null;
  if (m.includes('medium')) return null;

  const isV5 = m.includes('nai-diffusion-5');
  const list = [];
  const seenIds = new Set();

  for (const item of extraBoundRefs || []) {
    if (item && item.imageId && !seenIds.has(item.imageId)) {
      seenIds.add(item.imageId);
      list.push(item);
    }
  }

  if (list.length === 0) return null;

  const imagesCached = [];
  const descriptions = [];
  const infoExtracted = [];
  const strengths = [];
  const secondaryStrengths = [];

  for (const ref of list) {
    const dataUrl = await getConfigImage(ref.imageId);
    if (!dataUrl) continue;
    const processed = await processReferenceImageForNai(dataUrl, actualModel);
    const strength = Math.min(1, Math.max(0.05, Number(ref.strength) || 0.8));

    let baseCaption = 'character';
    if (ref.type === 'character_style') {
      baseCaption = isV5 && ref.preferSameOutfit === false ? 'character&style_anyoutfit' : 'character&style';
    } else if (ref.type === 'style') {
      baseCaption = 'style';
    } else if (ref.type === 'costume') {
      baseCaption = 'costume';
    } else if (isV5 && ref.preferSameOutfit) {
      baseCaption = 'character_mainoutfit';
    }

    imagesCached.push({
      cache_secret_key: genUUID(),
      data: processed,
    });
    descriptions.push({
      caption: { base_caption: baseCaption, char_captions: [] },
      legacy_uc: false,
    });
    infoExtracted.push(1);
    strengths.push(strength);
    secondaryStrengths.push(isV5 ? 0 : Number((1 - strength).toFixed(3)));
  }

  if (imagesCached.length === 0) return null;

  return {
    director_reference_images_cached: imagesCached,
    director_reference_descriptions: descriptions,
    director_reference_information_extracted: infoExtracted,
    director_reference_strength_values: strengths,
    director_reference_secondary_strength_values: secondaryStrengths,
    count: imagesCached.length,
  };
}
