/**
 * 「绘梦」参考图工坊引擎（100% 兼容旧版 chatu8_config_images 数据库、旧版酒馆服务端存储与 .naiv4vibe / 分组 JSON 格式）
 * - 存储读取兼容：
 *   1) 自动兼容读取旧版酒馆服务端配置存储（extension_settings['st-chatu8'].configImageStorage[id].path）
 *   2) 直连 IndexedDB chatu8_config_images（版本 2，store: config_images，keyPath: "id"），兼容嵌套 data 结构与 dataURL/base64 文本
 * - Vibe Transfer：
 *   1) 支持导入官方 .naiv4vibe / .naiv4vibebundle、旧版 st-chatu8 导出的 Vibe 分组 .json 与预设 .json
 *   2) 支持导出单条 .naiv4vibe 与导出整组兼容旧版的分组 .json
 *   3) 支持上传普通图片调用 /ai/encode-vibe 编码并以标准 .naiv4vibe 格式缓存在 chatu8_config_images
 *   4) 支持按原分组完整继承旧版 st-chatu8 的 vibeGroups 与 vibePresets（通过 vibeDataId 精准回溯预设名与缩略图）
 *   5) 按模型（V3 / V4 / V4.5 / V5）组装 reference_image_multiple / reference_image_multiple_cached / reference_strength_multiple
 * - 人物长相参考（NAI v4.5 / v5）：合并简化为统一卡片列表 + 自动接收角色绑定的立绘参考图
 */

import { getConfig } from './config.js';
import { getStContext } from './stBridge.js';
import { uint8ToBase64, base64ToUint8 } from './zip.js';

export const CONFIG_IDB_NAME = 'chatu8_config_images';
export const CONFIG_IDB_VERSION = 2;
export const CONFIG_IDB_STORE = 'config_images';

let configDbInstance = null;
let configDbPromise = null;

// 运行期内存缓存：避免每次渲染重复拉取服务端大 JSON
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
  // 兼容旧版酒馆服务端存储为纯 base64 文本的情况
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

  // 1) 优先兼容读取旧版酒馆服务端存储（configImageStorage[id].path）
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

  // 2) 回退读取浏览器 IndexedDB（兼容旧版嵌套 data.data 与 Blob/ArrayBuffer/string）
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

  // 1) 优先兼容读取旧版酒馆服务端配置存储（extension_settings['st-chatu8'].configImageStorage[id].path）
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

  // 2) 回退读取浏览器 IndexedDB（兼容旧版嵌套 data.data、ArrayBuffer、Blob、dataURL）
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

/**
 * 将参考图缩放到 NovelAI 标准分桶（V5 等比白底填充，V4.5/V3 适配尺寸），返回纯 base64
 */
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
    if (val.encoding && typeof val.encoding === 'object' && typeof val.encoding.data === 'string' && val.encoding.data.length > 20) {
      return val.encoding.data;
    }
  }
  return null;
}

/**
 * 解析单个/多个 .naiv4vibe / .naiv4vibebundle / 旧版 data:base64 URL / 简易缓存 JSON
 * 始终返回标准 vibe 对象数组
 */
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

  // 官方 bundle 文件（包含多条 vibe）
  if (parsed.identifier === 'novelai-vibe-transfer-bundle' && Array.isArray(parsed.vibes)) {
    return parsed.vibes.filter((v) => v && typeof v === 'object');
  }

  // 单个官方 .naiv4vibe 或兼容格式
  if (
    parsed.identifier === 'novelai-vibe-transfer' ||
    (parsed.encodings && typeof parsed.encodings === 'object') ||
    typeof parsed.encoding === 'string'
  ) {
    return [parsed];
  }

  return [];
}

/**
 * 列出单个 vibe JSON 内已包含有效编码的模型键（如 ['v4-5full', 'v5full']）
 */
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

/**
 * 从 vibe JSON 中按指定模型键提取 base64 编码字符串
 */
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

  // 兼容旧简易缓存格式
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

/**
 * 从 vibe JSON 提取预览图 DataURL（优先 thumbnail，其次内置 image）
 */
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

/**
 * 异步读取某条 Vibe 卡片的预览缩略图（兼容 imageId / vibeDataId / 旧版服务端存储 / thumbnail）
 */
export async function resolveVibeItemThumbnail(vibeItem) {
  if (!vibeItem) return null;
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

/**
 * 异步核验一组 Vibe 的真实编码模型与数据可读性（兼容旧版服务端存储与 IndexedDB）
 * 会原地补全 item.availableModels 与 item.encodings，返回 { changed, statusById }
 */
export async function hydrateVibeGroupMetadata(vibeList) {
  const statusById = new Map();
  let changed = false;
  if (!Array.isArray(vibeList)) return { changed: false, statusById };

  for (const item of vibeList) {
    if (!item || typeof item !== 'object') continue;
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
 * 将单条 vibeObj 写入 chatu8_config_images 并构造绘梦标准 Vibe 卡片条目
 */
async function persistVibeObjectAsItem(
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

  const finalStrength = Math.min(
    1,
    Math.max(0.05, Number(strength ?? vibeObj.importInfo?.strength) || 0.6)
  );
  const finalInfo = Math.min(
    1,
    Math.max(0.05, Number(infoExtracted ?? vibeObj.importInfo?.information_extracted) || 1)
  );

  const preview = thumbnail || extractVibePreviewDataUrl(vibeObj);
  const smallThumb = preview && preview.length <= 28000 ? preview : '';

  return {
    id: `vibe_${Date.now()}_${idxSeed}_${Math.random().toString(36).slice(2, 6)}`,
    name: String(name || vibeObj.name || `画风 Vibe ${idxSeed + 1}`).trim().slice(0, 28),
    imageId: resolvedImageId,
    vibeDataId,
    thumbnail: smallThumb,
    enabled: true,
    strength: finalStrength,
    infoExtracted: finalInfo,
    encodings,
    availableModels,
    source,
  };
}

/**
 * 导入用户上传的 .naiv4vibe / .naiv4vibebundle 文本，存入 chatu8_config_images
 * 返回可直接加入某分组 vibes 的条目数组
 */
export async function importVibeFileText(rawText, fallbackName = '画风 Vibe') {
  const list = parseVibeFileContent(rawText);
  if (list.length === 0) {
    throw new Error('不支持的文件格式：请上传 .naiv4vibe、.naiv4vibebundle 或旧版导出的 Vibe 分组/预设 .json');
  }

  const baseName = String(fallbackName || '画风 Vibe')
    .replace(/\.(naiv4vibe|naiv4vibebundle|json|txt)$/i, '')
    .trim();

  const created = [];
  for (let i = 0; i < list.length; i++) {
    const vibeObj = list[i];
    const itemName =
      String(vibeObj.name || '').trim() ||
      (list.length > 1 ? `${baseName} #${i + 1}` : baseName || `画风 Vibe ${i + 1}`);
    const item = await persistVibeObjectAsItem(vibeObj, {
      name: itemName,
      source: 'vibe-file',
      idxSeed: i,
    });
    if (item) created.push(item);
  }

  if (created.length === 0) {
    throw new Error('文件里没有找到可用的 Vibe 编码数据');
  }

  return created;
}

/**
 * 统一导入入口：同时支持
 * 1) 旧版 st-chatu8 导出的 Vibe 分组 JSON（{ groups, vibeData, vibePresets?, presetImages? }）
 * 2) 旧版 st-chatu8 导出的 Vibe 预设 JSON（{ presets, images?, vibeData? } 或平铺预设对象）
 * 3) 官方 .naiv4vibe / .naiv4vibebundle / Vibe JSON 数组
 */
export async function importVibeFileOrGroupText(
  rawText,
  { fileName = '画风 Vibe', cfg = getConfig(), targetGroupId = '' } = {}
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

  const { groups: targetGroups, activeGroupId } = ensureVibeGroups(cfg);
  const destGroupId = targetGroupId && targetGroups[targetGroupId] ? targetGroupId : activeGroupId;

  // 情况 1：旧版 st-chatu8 导出的 Vibe 分组 JSON（exportVibeGroup / exportAllVibeGroups）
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

    // 建立 vibeDataId -> 预设信息索引，恢复原预设名与图片
    const presetByVibeId = new Map();
    if (parsed.vibePresets && typeof parsed.vibePresets === 'object') {
      for (const [pName, preset] of Object.entries(parsed.vibePresets)) {
        if (preset && typeof preset === 'object' && preset.vibeDataId) {
          presetByVibeId.set(preset.vibeDataId, { presetName: pName, preset });
        }
      }
    }

    // 保存全部 vibeData 到 chatu8_config_images
    const savedVibeMap = new Map();
    for (const [oldVdId, rawVd] of Object.entries(parsed.vibeData)) {
      const vibeObj = parseVibeFileContent(rawVd)[0];
      if (!vibeObj) continue;
      const availableModels = listAvailableVibeEncodingKeys(vibeObj);
      if (availableModels.length === 0 && !vibeObj.image) continue;
      const newVdId = await saveConfigText(JSON.stringify(vibeObj));
      let embeddedImgId = '';
      if (typeof vibeObj.image === 'string' && vibeObj.image.length > 64) {
        try {
          const dataUrl = vibeObj.image.startsWith('data:')
            ? vibeObj.image
            : `data:image/png;base64,${vibeObj.image}`;
          embeddedImgId = await saveConfigImage(dataUrl);
        } catch {
          embeddedImgId = '';
        }
      }
      savedVibeMap.set(oldVdId, {
        newVdId,
        vibeObj,
        availableModels,
        embeddedImgId,
        preview: extractVibePreviewDataUrl(vibeObj),
      });
    }

    let groupCount = 0;
    let vibeCount = 0;
    let firstGroupName = '';

    for (const [rawGroupName, grpData] of Object.entries(parsed.groups)) {
      if (!grpData || !Array.isArray(grpData.vibes)) continue;
      const baseTitle = String(grpData.name || rawGroupName || '导入分组').trim() || '导入分组';
      let finalGroupName = baseTitle;
      if (targetGroups[finalGroupName] && targetGroups[finalGroupName].vibes.length > 0) {
        let counter = 2;
        while (targetGroups[`${baseTitle} (${counter})`]) counter++;
        finalGroupName = `${baseTitle} (${counter})`;
      }
      if (!targetGroups[finalGroupName]) {
        targetGroups[finalGroupName] = { name: finalGroupName, vibes: [] };
      }

      const items = [];
      grpData.vibes.forEach((vRef, idx) => {
        if (!vRef || typeof vRef !== 'object' || !vRef.vibeDataId) return;
        const saved = savedVibeMap.get(vRef.vibeDataId);
        if (!saved) return;

        const presetHit = presetByVibeId.get(vRef.vibeDataId);
        const oldImgId = vRef.imageId || presetHit?.preset?.imageId || '';
        const mappedImgId = (oldImgId && presetImagesMap[oldImgId]) || saved.embeddedImgId || '';
        const preview =
          vRef.thumbnail || presetHit?.preset?.thumbnail || saved.preview || '';
        const smallThumb =
          typeof preview === 'string' && preview.startsWith('data:image/') && preview.length <= 28000
            ? preview
            : '';

        const encodings = {};
        for (const mk of saved.availableModels) {
          encodings[mk] = saved.newVdId;
        }

        const itemName =
          String(
            vRef.name ||
              presetHit?.presetName ||
              saved.vibeObj.name ||
              `${finalGroupName} #${idx + 1}`
          )
            .trim()
            .slice(0, 28);

        items.push({
          id: `vibe_grp_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
          name: itemName,
          imageId: mappedImgId,
          vibeDataId: saved.newVdId,
          thumbnail: smallThumb,
          enabled: vRef.enabled !== false,
          strength: Math.min(1, Math.max(0.05, Number(vRef.strength ?? presetHit?.preset?.strength) || 0.6)),
          infoExtracted: Math.min(
            1,
            Math.max(0.05, Number(vRef.infoExtract ?? vRef.infoExtracted ?? saved.vibeObj.importInfo?.information_extracted) || 1)
          ),
          encodings,
          availableModels: [...saved.availableModels],
          source: 'vibe-file',
        });
      });

      if (items.length > 0) {
        targetGroups[finalGroupName].vibes.push(...items);
        groupCount++;
        vibeCount += items.length;
        if (!firstGroupName) firstGroupName = finalGroupName;
      }
    }

    if (vibeCount === 0) {
      throw new Error('该 Vibe 分组 JSON 中没有找到有效的 Vibe 编码数据');
    }

    if (firstGroupName) {
      cfg.references.activeVibeGroupId = firstGroupName;
    }
    cfg.references.vibeEnabled = true;

    return { mode: 'groups', groupCount, vibeCount, firstGroupName };
  }

  // 情况 2：旧版 st-chatu8 导出的 Vibe 预设 JSON（{ presets, images?, vibeData? }）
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
    const destList = targetGroups[destGroupId].vibes;
    let vibeCount = 0;
    let idx = 0;

    for (const [pName, preset] of Object.entries(parsed.presets)) {
      if (!preset || typeof preset !== 'object') continue;
      const mappedImgId = preset.imageId && imgMap[preset.imageId] ? imgMap[preset.imageId] : '';
      const rawVd = preset.vibeDataId ? vibeDataDict[preset.vibeDataId] : null;
      const vibeObj = rawVd ? parseVibeFileContent(rawVd)[0] : null;

      if (vibeObj) {
        const item = await persistVibeObjectAsItem(vibeObj, {
          name: preset.name || pName,
          strength: preset.strength,
          infoExtracted: preset.infoExtract ?? preset.infoExtracted,
          imageId: mappedImgId,
          thumbnail: preset.thumbnail || '',
          source: 'vibe-file',
          idxSeed: idx++,
        });
        if (item) {
          destList.push(item);
          vibeCount++;
        }
      } else if (mappedImgId) {
        destList.push({
          id: `vibe_preset_${Date.now()}_${idx++}_${Math.random().toString(36).slice(2, 6)}`,
          name: String(preset.name || pName).slice(0, 28),
          imageId: mappedImgId,
          vibeDataId: '',
          thumbnail: '',
          enabled: true,
          strength: Math.min(1, Math.max(0.05, Number(preset.strength) || 0.6)),
          infoExtracted: Math.min(1, Math.max(0.05, Number(preset.infoExtract ?? preset.infoExtracted) || 1)),
          encodings: {},
          availableModels: [],
          source: 'image',
        });
        vibeCount++;
      }
    }

    if (vibeCount === 0) {
      throw new Error('该预设 JSON 中没有找到可用的 Vibe 数据或参考图');
    }

    cfg.references.vibeEnabled = true;
    return { mode: 'presets', groupCount: 0, vibeCount, firstGroupName: destGroupId };
  }

  // 情况 3：官方 .naiv4vibe / .naiv4vibebundle / Vibe 对象数组
  const items = await importVibeFileText(normalized, fileName);
  targetGroups[destGroupId].vibes.push(...items);
  cfg.references.vibeEnabled = true;
  return { mode: 'vibes', groupCount: 0, vibeCount: items.length, firstGroupName: destGroupId };
}

/**
 * 将当前 Vibe 分组导出为兼容旧版 st-chatu8 的分组 JSON（可互相导入）
 */
export async function exportVibeGroupAsJson(groupId, cfg = getConfig()) {
  const { groups } = ensureVibeGroups(cfg);
  const group = groups[groupId];
  if (!group || !Array.isArray(group.vibes) || group.vibes.length === 0) {
    throw new Error('当前分组内没有可导出的 Vibe');
  }

  const exportedVibes = [];
  const vibeData = {};
  const vibePresets = {};
  const presetImages = {};

  for (let i = 0; i < group.vibes.length; i++) {
    const v = group.vibes[i];
    if (!v) continue;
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
 * 将某条已编码的 Vibe 导出为官方 .naiv4vibe 文件下载
 */
export async function exportVibeItemAsFile(vibeItem) {
  if (!vibeItem) throw new Error('无效的 Vibe 条目');
  const textId = vibeItem.vibeDataId || (vibeItem.encodings ? Object.values(vibeItem.encodings)[0] : '');
  if (!textId) {
    throw new Error('该参考图尚未编码，请先点「编码 Vibe」后再导出 .naiv4vibe 文件');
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
        strength: Number(vibeItem.strength ?? 0.6),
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
 * 确保 references.vibeGroups 与 activeVibeGroupId 结构完整，自动兼容旧平铺 vibes 数组
 */
export function ensureVibeGroups(cfg = getConfig()) {
  if (!cfg.references || typeof cfg.references !== 'object') {
    cfg.references = {
      vibeEnabled: false,
      normalizeStrength: true,
      activeVibeGroupId: '默认分组',
      vibeGroups: {},
      vibes: [],
      charRefEnabled: false,
      charRefs: [],
    };
  }
  const ref = cfg.references;
  if (!ref.vibeGroups || typeof ref.vibeGroups !== 'object') {
    ref.vibeGroups = {};
  }

  if (Array.isArray(ref.vibes) && ref.vibes.length > 0) {
    if (!ref.vibeGroups['默认分组']) {
      ref.vibeGroups['默认分组'] = { name: '默认分组', vibes: [] };
    }
    const target = ref.vibeGroups['默认分组'].vibes;
    const seen = new Set(target.map((v) => v?.id).filter(Boolean));
    for (const v of ref.vibes) {
      if (v && typeof v === 'object' && (!v.id || !seen.has(v.id))) {
        target.push(v);
        if (v.id) seen.add(v.id);
      }
    }
    ref.vibes = [];
  }

  for (const [k, grp] of Object.entries(ref.vibeGroups)) {
    if (!grp || typeof grp !== 'object') {
      delete ref.vibeGroups[k];
      continue;
    }
    if (!grp.name) grp.name = k;
    if (!Array.isArray(grp.vibes)) grp.vibes = [];
  }

  if (Object.keys(ref.vibeGroups).length === 0) {
    ref.vibeGroups['默认分组'] = { name: '默认分组', vibes: [] };
  }

  if (!ref.activeVibeGroupId || !ref.vibeGroups[ref.activeVibeGroupId]) {
    ref.activeVibeGroupId = Object.keys(ref.vibeGroups)[0];
  }

  const activeGroupId = ref.activeVibeGroupId;
  const activeGroup = ref.vibeGroups[activeGroupId];
  return { groups: ref.vibeGroups, activeGroupId, activeGroup };
}

/**
 * 获取当前激活分组的 Vibe 列表
 */
export function getActiveVibeList(cfg = getConfig()) {
  return ensureVibeGroups(cfg).activeGroup.vibes;
}

/**
 * 从旧版 st-chatu8 配置继承 Vibe 分组与预设（完整保留分组结构，按 vibeDataId 关联原预设名/缩略图，只读复用底层存储，绝不改动旧版）
 */
export function importLegacyVibes(legacy, cfg = getConfig()) {
  if (!legacy || typeof legacy !== 'object') {
    return { importedCount: 0, repairedCount: 0, groupCount: 0, activeCount: 0 };
  }
  const { groups: targetGroups } = ensureVibeGroups(cfg);

  const presets = legacy.vibePresets && typeof legacy.vibePresets === 'object' ? legacy.vibePresets : {};
  const legacyGroups = legacy.vibeGroups && typeof legacy.vibeGroups === 'object' ? legacy.vibeGroups : {};
  const legacyActiveGroupId = String(legacy.vibeGroupId || '');

  // 按 vibeDataId 建立旧版预设反向索引（因为旧版 vibeGroups 里每条通常只存 { vibeDataId, strength }）
  const presetByVibeDataId = new Map();
  for (const [pName, preset] of Object.entries(presets)) {
    if (preset && typeof preset === 'object' && preset.vibeDataId) {
      presetByVibeDataId.set(preset.vibeDataId, { presetName: pName, preset });
    }
  }

  const makeVibeItem = ({
    name,
    vibeDataId = '',
    imageId = '',
    thumbnail = '',
    model = '',
    strength = 0.6,
    infoExtracted = 1,
    enabled = true,
    legacyKey = '',
    idxSeed = 0,
  }) => {
    const encKey = model ? getVibeEncodingKeyForModel(model) : '';
    const encodings = {};
    const availableModels = [];
    if (vibeDataId && encKey) {
      encodings[encKey] = vibeDataId;
      availableModels.push(encKey);
    }
    const smallThumb =
      typeof thumbnail === 'string' && thumbnail.startsWith('data:image/') && thumbnail.length <= 28000
        ? thumbnail
        : '';

    return {
      id: `vibe_legacy_${Date.now()}_${idxSeed}_${Math.random().toString(36).slice(2, 5)}`,
      name: String(name || '旧版 Vibe').slice(0, 28),
      imageId: String(imageId || ''),
      vibeDataId: String(vibeDataId || ''),
      thumbnail: smallThumb,
      enabled: Boolean(enabled),
      strength: Math.min(1, Math.max(0.05, Number(strength) || 0.6)),
      infoExtracted: Math.min(1, Math.max(0.05, Number(infoExtracted) || 1)),
      encodings,
      availableModels,
      source: 'legacy',
      legacyKey,
    };
  };

  let importedCount = 0;
  let repairedCount = 0;

  const pushOrRepairInGroup = (groupName, itemData) => {
    if (!itemData.vibeDataId && !itemData.imageId) return false;
    const cleanGroupName = String(groupName || '默认分组').trim() || '默认分组';
    if (!targetGroups[cleanGroupName]) {
      targetGroups[cleanGroupName] = { name: cleanGroupName, vibes: [] };
    }
    const list = targetGroups[cleanGroupName].vibes;
    const existing = list.find(
      (v) =>
        (itemData.legacyKey && v.legacyKey === itemData.legacyKey) ||
        (itemData.vibeDataId && v.vibeDataId === itemData.vibeDataId) ||
        (!itemData.vibeDataId && itemData.imageId && v.imageId === itemData.imageId)
    );
    if (existing) {
      // 如果旧条目此前导入时缺失名称/缩略图/原图 ID，顺手补齐修复
      let patched = false;
      if ((!existing.imageId || existing.imageId === '') && itemData.imageId) {
        existing.imageId = String(itemData.imageId);
        patched = true;
      }
      if (
        !existing.thumbnail &&
        typeof itemData.thumbnail === 'string' &&
        itemData.thumbnail.startsWith('data:image/') &&
        itemData.thumbnail.length <= 28000
      ) {
        existing.thumbnail = itemData.thumbnail;
        patched = true;
      }
      if (
        itemData.name &&
        existing.name !== itemData.name &&
        (/^.+ #\d+$/.test(existing.name || '') || existing.name === '旧版 Vibe')
      ) {
        existing.name = String(itemData.name).slice(0, 28);
        patched = true;
      }
      if (patched) repairedCount++;
      return false;
    }
    list.push(makeVibeItem({ ...itemData, idxSeed: list.length }));
    return true;
  };

  const importedGroupNames = new Set();
  const importedPresetKeys = new Set();
  let resolvedActiveGroupName = '';

  // 1) 按原分组完整继承 legacy.vibeGroups
  for (const [gKey, grp] of Object.entries(legacyGroups)) {
    if (!grp || !Array.isArray(grp.vibes) || grp.vibes.length === 0) continue;
    const groupTitle = String(grp.name || gKey || '').trim() || gKey;
    let addedInGroup = 0;
    grp.vibes.forEach((gv, idx) => {
      if (!gv || typeof gv !== 'object') return;
      const byName = gv.presetName && presets[gv.presetName]
        ? { presetName: gv.presetName, preset: presets[gv.presetName] }
        : null;
      const byId = gv.vibeDataId ? presetByVibeDataId.get(gv.vibeDataId) : null;
      const matched = byName || byId;
      const presetRef = matched?.preset || null;

      const ok = pushOrRepairInGroup(groupTitle, {
        name: gv.name || matched?.presetName || `${groupTitle} #${idx + 1}`,
        vibeDataId: gv.vibeDataId || presetRef?.vibeDataId || '',
        imageId: gv.imageId || presetRef?.imageId || '',
        thumbnail: gv.thumbnail || presetRef?.thumbnail || '',
        model: gv.model || presetRef?.model || legacy.novelaimode || '',
        strength: gv.strength ?? presetRef?.strength ?? 0.6,
        infoExtracted: gv.infoExtract ?? gv.infoExtracted ?? presetRef?.infoExtract ?? 1,
        enabled: gv.enabled !== false,
        legacyKey: `group:${gKey}:${idx}`,
      });
      if (ok) {
        importedCount++;
        addedInGroup++;
      }
      if (matched?.presetName) importedPresetKeys.add(matched.presetName);
      if (gv.vibeDataId) importedPresetKeys.add(`vd:${gv.vibeDataId}`);
    });
    if (addedInGroup > 0) importedGroupNames.add(groupTitle);
    if (gKey === legacyActiveGroupId && targetGroups[groupTitle]) {
      resolvedActiveGroupName = groupTitle;
    }
  }

  // 2) 导入未被分组涵盖的独立 vibePresets
  const standaloneGroupName = Object.keys(legacyGroups).length > 0 ? '旧版预设' : '默认分组';
  for (const [pName, preset] of Object.entries(presets)) {
    if (!preset || typeof preset !== 'object') continue;
    if (importedPresetKeys.has(pName) || (preset.vibeDataId && importedPresetKeys.has(`vd:${preset.vibeDataId}`))) {
      continue;
    }
    const ok = pushOrRepairInGroup(standaloneGroupName, {
      name: preset.name || pName,
      vibeDataId: preset.vibeDataId || '',
      imageId: preset.imageId || '',
      thumbnail: preset.thumbnail || '',
      model: preset.model || legacy.novelaimode || '',
      strength: preset.strength ?? 0.6,
      infoExtracted: preset.infoExtract ?? preset.infoExtracted ?? 1,
      enabled: true,
      legacyKey: `preset:${pName}`,
    });
    if (ok) {
      importedCount++;
      importedGroupNames.add(standaloneGroupName);
    }
  }

  if (resolvedActiveGroupName && targetGroups[resolvedActiveGroupName]) {
    cfg.references.activeVibeGroupId = resolvedActiveGroupName;
  } else if (
    targetGroups[cfg.references.activeVibeGroupId]?.vibes?.length === 0 &&
    importedGroupNames.size > 0
  ) {
    cfg.references.activeVibeGroupId = Array.from(importedGroupNames)[0];
  }

  if (legacy.normalizeRefStrength !== undefined) {
    cfg.references.normalizeStrength = isSettingTrue(legacy.normalizeRefStrength);
  }

  const activeList = getActiveVibeList(cfg);
  const activeCount = activeList.filter((v) => v && v.enabled !== false).length;
  if (
    activeCount > 0 &&
    (isSettingTrue(legacy.enableVibeGroupTransfer) ||
      isSettingTrue(legacy.enableVibeTransfer) ||
      isSettingTrue(legacy.nai3VibeTransfer) ||
      legacy.vibeGroupId ||
      Object.keys(presets).length > 0)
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

/**
 * 调用 NovelAI /ai/encode-vibe 编码画风参考图，并以官方 .naiv4vibe 格式缓存在 chatu8_config_images 中
 */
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

  // 如果原本是旧版只读 ID，写新副本到 IndexedDB，绝不覆盖旧版数据
  const isLegacyServerId = Boolean(existingVibeDataId && getLegacyServerConfigStorage()[existingVibeDataId]);
  const vibeDataId = await saveConfigText(
    JSON.stringify(baseObj),
    isLegacyServerId ? '' : existingVibeDataId || ''
  );
  const availableModels = listAvailableVibeEncodingKeys(baseObj);
  return { vibeDataId, encodingKey: encKey, encodedBase64, availableModels };
}

/**
 * 为当前模型组装 Vibe Transfer 请求参数（支持 .naiv4vibe 文件、旧版服务端与 IndexedDB 缓存、V3 直传、V4/V4.5/V5 自动按需编码）
 * 返回：{ ...apiFields, count, appliedNames, skippedReasons } 或 null（未启用时）
 */
export async function resolveVibePayloadForModel(actualModel, cfg = getConfig()) {
  const refCfg = cfg.references || {};
  if (!refCfg.vibeEnabled) return null;
  const activeVibes = getActiveVibeList(cfg).filter(
    (v) => v && v.enabled !== false && (v.vibeDataId || v.imageId || (v.encodings && Object.keys(v.encodings).length > 0))
  );
  if (activeVibes.length === 0) return null;

  const isV3 = actualModel === 'nai-diffusion-3';
  const encKey = getVibeEncodingKeyForModel(actualModel);
  const currentModelLabel = formatVibeEncodingKeyLabel(encKey);
  const appliedNames = [];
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
      images.push(b64);
      infos.push(Math.min(1, Math.max(0.01, Number(v.infoExtracted) || 1)));
      strengths.push(Math.min(1, Math.max(0.01, Number(v.strength) || 0.6)));
      appliedNames.push(v.name || 'Vibe');
    }
    if (images.length === 0) {
      return { count: 0, appliedNames, skippedReasons };
    }
    return {
      reference_image_multiple: images,
      reference_information_extracted_multiple: infos,
      reference_strength_multiple: strengths,
      count: images.length,
      appliedNames,
      skippedReasons,
    };
  }

  // V4 / V4.5 / V5：优先读 .naiv4vibe 或缓存编码（兼容旧版服务端与本地库），缺失时若有原图则自动编码并写回缓存
  const cachedList = [];
  const rawStrengths = [];

  for (const v of activeVibes) {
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

    // 顺手更新准确的 availableModels，方便界面显示
    if (foundModelKeys.size > 0) {
      v.availableModels = Array.from(foundModelKeys);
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
        if (!v.encodings) v.encodings = {};
        v.encodings[encKey] = encoded.vibeDataId;
        v.vibeDataId = encoded.vibeDataId;
        v.availableModels = encoded.availableModels;
        encodedStr = encoded.encodedBase64;
      } catch (err) {
        skippedReasons.push(`「${v.name || 'Vibe'}」自动编码失败：${err?.message || '未知错误'}`);
      }
    }

    if (encodedStr) {
      cachedList.push({
        cache_secret_key: genUUID(),
        data: encodedStr,
      });
      rawStrengths.push(Math.min(1, Math.max(0.01, Number(v.strength) || 0.6)));
      appliedNames.push(v.name || 'Vibe');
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
    return { count: 0, appliedNames, skippedReasons };
  }

  const total = rawStrengths.reduce((s, n) => s + n, 0);
  const isNAI45 = String(actualModel || '').includes('nai-diffusion-4-5');
  const shouldAutoNormalize = Boolean(refCfg.normalizeStrength) && isNAI45;
  const finalStrengths =
    !shouldAutoNormalize && total > 1
      ? rawStrengths.map((s) => Number((s / total).toFixed(4)))
      : rawStrengths;

  return {
    reference_image_multiple_cached: cachedList,
    reference_strength_multiple: finalStrengths,
    normalize_reference_strength_multiple: Boolean(refCfg.normalizeStrength),
    count: cachedList.length,
    appliedNames,
    skippedReasons,
  };
}

/**
 * 为 NAI v4.5 / v5 组装人物长相参考（合并画室卡片 + 角色卡自动绑定的参考图）
 */
export async function resolveDirectorRefPayloadForModel(actualModel, extraBoundRefs = [], cfg = getConfig()) {
  const m = String(actualModel || '');
  if (!m.includes('4-5') && !m.includes('nai-diffusion-5')) return null;
  if (m.includes('medium')) return null;

  const isV5 = m.includes('nai-diffusion-5');
  const refCfg = cfg.references || {};
  const list = [];
  const seenIds = new Set();

  if (refCfg.charRefEnabled && Array.isArray(refCfg.charRefs)) {
    for (const item of refCfg.charRefs) {
      if (item && item.enabled !== false && item.imageId && !seenIds.has(item.imageId)) {
        seenIds.add(item.imageId);
        list.push(item);
      }
    }
  }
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
