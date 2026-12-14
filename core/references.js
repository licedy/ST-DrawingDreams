/**
 * 「绘梦」参考图工坊引擎（兼容旧版 chatu8_config_images 数据库）
 * - IndexedDB：直连 chatu8_config_images（版本 2，store: config_images，keyPath: "id"）
 * - Vibe Transfer：支持调用 /ai/encode-vibe 编码并缓存至 chatu8_config_images，
 *   按模型（V3 / V4 / V4.5 / V5）组装 reference_image_multiple / reference_image_multiple_cached / reference_strength_multiple
 * - 人物长相参考（NAI v4.5 / v5）：合并简化为统一卡片列表 + 自动接收角色绑定的立绘参考图，
 *   按原版分桶缩放组装 director_reference_images_cached / descriptions / strength 等全套字段
 */

import { getConfig } from './config.js';
import { uint8ToBase64, base64ToUint8 } from './zip.js';

export const CONFIG_IDB_NAME = 'chatu8_config_images';
export const CONFIG_IDB_VERSION = 2;
export const CONFIG_IDB_STORE = 'config_images';

let configDbInstance = null;
let configDbPromise = null;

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
  const db = await openConfigImagesDB();
  const rec = await new Promise((resolve, reject) => {
    const tx = db.transaction([CONFIG_IDB_STORE], 'readonly');
    const req = tx.objectStore(CONFIG_IDB_STORE).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
  if (!rec || !rec.data) return null;
  if (typeof rec.data === 'string') {
    return rec.data.startsWith('data:') ? rec.data : `data:${rec.mimeType || 'image/png'};base64,${rec.data}`;
  }
  const bytes = rec.data instanceof Uint8Array ? rec.data : new Uint8Array(rec.data);
  const mime = rec.mimeType || 'image/png';
  return `data:${mime};base64,${uint8ToBase64(bytes)}`;
}

export async function saveConfigText(text, existingId = '') {
  const db = await openConfigImagesDB();
  const id = existingId || `cfgtxt_${genUUID()}`;
  await new Promise((resolve, reject) => {
    const tx = db.transaction([CONFIG_IDB_STORE], 'readwrite');
    tx.objectStore(CONFIG_IDB_STORE).put({
      id,
      data: String(text || ''),
      mimeType: 'application/json',
      date: Date.now(),
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  return id;
}

export async function getConfigText(id) {
  if (!id) return null;
  const db = await openConfigImagesDB();
  const rec = await new Promise((resolve, reject) => {
    const tx = db.transaction([CONFIG_IDB_STORE], 'readonly');
    const req = tx.objectStore(CONFIG_IDB_STORE).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
  if (!rec || rec.data === undefined || rec.data === null) return null;
  if (typeof rec.data === 'string') return rec.data;
  try {
    return new TextDecoder().decode(rec.data);
  } catch {
    return null;
  }
}

export async function deleteConfigImage(id) {
  if (!id) return;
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
  if (m.includes('5-curated')) return 'v5curated';
  if (m.includes('5-full')) return 'v5full';
  if (m.includes('4-5-curated')) return 'v4-5curated';
  if (m.includes('4-5-full')) return 'v4-5full';
  if (m.includes('4-curated')) return 'v4curated';
  if (m.includes('4-full')) return 'v4full';
  if (m.includes('diffusion-3')) return 'v3';
  return 'v4-5full';
}

function getNaiEndpoint(cfg, path) {
  if (cfg.novelai.siteMode === 'custom' && cfg.novelai.customSiteUrl?.trim()) {
    const base = cfg.novelai.customSiteUrl.trim().replace(/\/+$/, '');
    return base.endsWith(path) ? base : `${base}${path}`;
  }
  return `https://image.novelai.net${path}`;
}

/**
 * 调用 NovelAI /ai/encode-vibe 编码画风参考图并缓存在 chatu8_config_images 中
 */
export async function encodeVibeWithNovelAI({ imageId, model, infoExtracted = 1, cfg = getConfig() }) {
  const apiKey = String(cfg.novelai?.apiKey || '').trim();
  if (!apiKey || apiKey === '000000') {
    throw new Error('请先填写有效的 NovelAI API Key 再编码 Vibe');
  }
  const dataUrl = await getConfigImage(imageId);
  if (!dataUrl) {
    throw new Error('未找到参考图原图，请重新上传');
  }
  const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
  const encodeModel = String(model || 'nai-diffusion-4-5-full').replace('-medium', '');

  const url = getNaiEndpoint(cfg, '/ai/encode-vibe');
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      image: base64,
      information_extracted: Math.min(1, Math.max(0.01, Number(infoExtracted) || 1)),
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

  const cachePayload = {
    identifier: 'novelai-vibe-transfer',
    version: 1,
    model: encodeModel,
    encodingKey: encKey,
    information_extracted: Number(infoExtracted) || 1,
    encoding: encodedBase64,
    encodedAt: Date.now(),
  };

  const vibeDataId = await saveConfigText(JSON.stringify(cachePayload));
  return { vibeDataId, encodingKey: encKey, encodedBase64 };
}

/**
 * 为当前模型组装 Vibe Transfer 请求参数（支持 V3 直传、V4/V4.5/V5 自动复用缓存或按需编码）
 */
export async function resolveVibePayloadForModel(actualModel, cfg = getConfig()) {
  const refCfg = cfg.references || {};
  if (!refCfg.vibeEnabled) return null;
  const activeVibes = (refCfg.vibes || []).filter((v) => v && v.enabled !== false && v.imageId);
  if (activeVibes.length === 0) return null;

  const isV3 = actualModel === 'nai-diffusion-3';
  const encKey = getVibeEncodingKeyForModel(actualModel);

  if (isV3) {
    const images = [];
    const infos = [];
    const strengths = [];
    for (const v of activeVibes) {
      const dataUrl = await getConfigImage(v.imageId);
      if (!dataUrl) continue;
      const b64 = await processReferenceImageForNai(dataUrl, actualModel);
      images.push(b64);
      infos.push(Math.min(1, Math.max(0.01, Number(v.infoExtracted) || 1)));
      strengths.push(Math.min(1, Math.max(0.01, Number(v.strength) || 0.6)));
    }
    if (images.length === 0) return null;
    return {
      reference_image_multiple: images,
      reference_information_extracted_multiple: infos,
      reference_strength_multiple: strengths,
      count: images.length,
    };
  }

  // V4 / V4.5 / V5：优先读缓存编码，缺失或模型不匹配时自动编码并写回缓存
  const cachedList = [];
  const rawStrengths = [];
  for (const v of activeVibes) {
    let encodedStr = null;
    if (v.encodings && v.encodings[encKey]) {
      const txt = await getConfigText(v.encodings[encKey]);
      if (txt) {
        try {
          const parsed = JSON.parse(txt);
          encodedStr = parsed.encoding || null;
        } catch {
          encodedStr = null;
        }
      }
    }
    if (!encodedStr) {
      const encoded = await encodeVibeWithNovelAI({
        imageId: v.imageId,
        model: actualModel,
        infoExtracted: v.infoExtracted ?? 1,
        cfg,
      });
      if (!v.encodings) v.encodings = {};
      v.encodings[encKey] = encoded.vibeDataId;
      encodedStr = encoded.encodedBase64;
    }
    if (encodedStr) {
      cachedList.push({
        cache_secret_key: genUUID(),
        data: encodedStr,
      });
      rawStrengths.push(Math.min(1, Math.max(0.01, Number(v.strength) || 0.6)));
    }
  }

  if (cachedList.length === 0) return null;

  const total = rawStrengths.reduce((s, n) => s + n, 0);
  const finalStrengths =
    !refCfg.normalizeStrength && total > 1
      ? rawStrengths.map((s) => Number((s / total).toFixed(4)))
      : rawStrengths;

  return {
    reference_image_multiple_cached: cachedList,
    reference_strength_multiple: finalStrengths,
    normalize_reference_strength_multiple: Boolean(refCfg.normalizeStrength),
    count: cachedList.length,
  };
}

/**
 * 为 NAI v4.5 / v5 组装人物长相参考（合并画室卡片 + 角色卡自动绑定的参考图）
 */
export async function resolveDirectorRefPayloadForModel(actualModel, extraBoundRefs = [], cfg = getConfig()) {
  const m = String(actualModel || '');
  if (!m.includes('4-5') && !m.includes('nai-diffusion-5')) return null;
  if (m.includes('medium')) return null; // 原版规则：V5 medium 不支持精准参考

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
