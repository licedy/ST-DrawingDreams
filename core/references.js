/**
 * 「绘梦」参考图工坊引擎（100% 兼容旧版 chatu8_config_images 数据库与 .naiv4vibe 格式）
 * - IndexedDB：直连 chatu8_config_images（版本 2，store: config_images，keyPath: "id"）
 * - Vibe Transfer：
 *   1) 支持直接上传官方 .naiv4vibe / .naiv4vibebundle / .json 文件并导出 .naiv4vibe
 *   2) 支持上传普通图片调用 /ai/encode-vibe 编码并以标准 .naiv4vibe 格式缓存在 chatu8_config_images
 *   3) 支持直接继承旧版 st-chatu8 的 vibePresets 与 vibeGroups（复用 chatu8_config_images 原数据，零破坏）
 *   4) 按模型（V3 / V4 / V4.5 / V5）组装 reference_image_multiple / reference_image_multiple_cached / reference_strength_multiple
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

/**
 * 解析 .naiv4vibe / .naiv4vibebundle / 旧版 data:base64 URL / 简易缓存 JSON
 * 始终返回标准 vibe 对象数组（单个文件返回 1 条，bundle 返回多条）
 */
export function parseVibeFileContent(rawInput) {
  if (!rawInput) return [];

  let parsed = null;
  if (typeof rawInput === 'object') {
    parsed = rawInput;
  } else if (typeof rawInput === 'string') {
    let text = rawInput.trim();
    if (!text) return [];

    // 兼容旧版 st-chatu8 将 Vibe JSON 存成 data:...;base64,... 的格式
    if (text.startsWith('data:')) {
      const commaIdx = text.indexOf(',');
      if (commaIdx === -1) return [];
      const header = text.slice(0, commaIdx);
      const body = text.slice(commaIdx + 1);
      try {
        if (header.includes(';base64')) {
          const bytes = base64ToUint8(body);
          text = new TextDecoder('utf-8').decode(bytes);
        } else {
          text = decodeURIComponent(body);
        }
      } catch {
        return [];
      }
    }

    try {
      parsed = JSON.parse(text);
    } catch {
      return [];
    }
  }

  if (!parsed || typeof parsed !== 'object') return [];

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
      if (typeof bucket === 'string' && bucket.length > 20) {
        keys.add(modelKey);
      } else if (typeof bucket === 'object') {
        const hasValid = Object.values(bucket).some(
          (entry) =>
            (typeof entry === 'string' && entry.length > 20) ||
            (entry && typeof entry.encoding === 'string' && entry.encoding.length > 20)
        );
        if (hasValid) keys.add(modelKey);
      }
    }
  }

  if (typeof vibeObj.encoding === 'string' && vibeObj.encoding.length > 20) {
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
  if (typeof bucket === 'string' && bucket.length > 20) {
    return {
      encoding: bucket,
      infoExtracted: Number(vibeObj.importInfo?.information_extracted) || 1,
    };
  }
  if (bucket && typeof bucket === 'object') {
    for (const entry of Object.values(bucket)) {
      if (typeof entry === 'string' && entry.length > 20) {
        return {
          encoding: entry,
          infoExtracted: Number(vibeObj.importInfo?.information_extracted) || 1,
        };
      }
      if (entry && typeof entry.encoding === 'string' && entry.encoding.length > 20) {
        return {
          encoding: entry.encoding,
          infoExtracted:
            Number(entry.params?.information_extracted) ||
            Number(vibeObj.importInfo?.information_extracted) ||
            1,
        };
      }
    }
  }

  // 兼容旧简易缓存格式
  if (typeof vibeObj.encoding === 'string' && vibeObj.encoding.length > 20) {
    const storedKey = vibeObj.encodingKey || getVibeEncodingKeyForModel(vibeObj.model || '');
    if (!storedKey || storedKey === encKey) {
      return {
        encoding: vibeObj.encoding,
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
 * 异步读取某条 Vibe 卡片的预览缩略图（兼容 imageId / vibeDataId / 旧版 thumbnail）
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
 * 导入用户上传的 .naiv4vibe / .naiv4vibebundle / .json 文本，存入 chatu8_config_images
 * 返回可直接加入 cfg.references.vibes 的条目数组
 */
export async function importVibeFileText(rawText, fallbackName = '画风 Vibe') {
  const list = parseVibeFileContent(rawText);
  if (list.length === 0) {
    throw new Error('这不是有效的 .naiv4vibe 或 .naiv4vibebundle 文件');
  }

  const baseName = String(fallbackName || '画风 Vibe')
    .replace(/\.(naiv4vibe|naiv4vibebundle|json)$/i, '')
    .trim();

  const created = [];
  for (let i = 0; i < list.length; i++) {
    const vibeObj = list[i];
    const availableModels = listAvailableVibeEncodingKeys(vibeObj);
    if (availableModels.length === 0 && !vibeObj.image) {
      continue;
    }

    const vibeDataId = await saveConfigText(JSON.stringify(vibeObj));

    // 若 .naiv4vibe 内嵌了原图，顺带写入一份 imageId，方便后续换模型重编
    let imageId = '';
    if (typeof vibeObj.image === 'string' && vibeObj.image.length > 64) {
      try {
        const imgDataUrl = vibeObj.image.startsWith('data:')
          ? vibeObj.image
          : `data:image/png;base64,${vibeObj.image}`;
        imageId = await saveConfigImage(imgDataUrl);
      } catch {
        imageId = '';
      }
    }

    const encodings = {};
    for (const mk of availableModels) {
      encodings[mk] = vibeDataId;
    }

    const itemName =
      String(vibeObj.name || '').trim() ||
      (list.length > 1 ? `${baseName} #${i + 1}` : baseName || `画风 Vibe ${i + 1}`);

    const strength = Math.min(1, Math.max(0.05, Number(vibeObj.importInfo?.strength) || 0.6));
    const infoExtracted = Math.min(1, Math.max(0.05, Number(vibeObj.importInfo?.information_extracted) || 1));

    // 小体积缩略图直接挂在对象上实现零延迟渲染，大体积按需从 IndexedDB 异步读
    const preview = extractVibePreviewDataUrl(vibeObj);
    const smallThumb = preview && preview.length <= 28000 ? preview : '';

    created.push({
      id: `vibe_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
      name: itemName.slice(0, 28),
      imageId,
      vibeDataId,
      thumbnail: smallThumb,
      enabled: true,
      strength,
      infoExtracted,
      encodings,
      availableModels,
      source: 'vibe-file',
    });
  }

  if (created.length === 0) {
    throw new Error('文件里没有找到可用的 Vibe 编码数据');
  }

  return created;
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

  // 若旧缓存不是标准 encodings 字典，封装为官方 .naiv4vibe 结构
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

  // 若旧版/早期配置里有平铺 vibes，平滑迁移进默认分组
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

  // 清洗每个分组的结构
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
 * 从旧版 st-chatu8 配置继承 Vibe 分组与预设（完整保留分组结构，只读复用 chatu8_config_images，绝不改动旧版）
 */
export function importLegacyVibes(legacy, cfg = getConfig()) {
  if (!legacy || typeof legacy !== 'object') {
    return { importedCount: 0, groupCount: 0, activeCount: 0 };
  }
  const { groups: targetGroups } = ensureVibeGroups(cfg);

  const presets = legacy.vibePresets && typeof legacy.vibePresets === 'object' ? legacy.vibePresets : {};
  const legacyGroups = legacy.vibeGroups && typeof legacy.vibeGroups === 'object' ? legacy.vibeGroups : {};
  const legacyActiveGroupId = String(legacy.vibeGroupId || '');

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

  const pushToGroup = (groupName, itemData) => {
    if (!itemData.vibeDataId && !itemData.imageId) return false;
    const cleanGroupName = String(groupName || '默认分组').trim() || '默认分组';
    if (!targetGroups[cleanGroupName]) {
      targetGroups[cleanGroupName] = { name: cleanGroupName, vibes: [] };
    }
    const list = targetGroups[cleanGroupName].vibes;
    const dup = list.some(
      (v) =>
        (itemData.legacyKey && v.legacyKey === itemData.legacyKey) ||
        (itemData.vibeDataId && v.vibeDataId === itemData.vibeDataId) ||
        (!itemData.vibeDataId && itemData.imageId && v.imageId === itemData.imageId)
    );
    if (dup) return false;
    list.push(makeVibeItem({ ...itemData, idxSeed: list.length }));
    return true;
  };

  let importedCount = 0;
  let importedGroupNames = new Set();
  const importedPresetKeys = new Set();
  let resolvedActiveGroupName = '';

  // 1) 按原分组完整继承 legacy.vibeGroups
  for (const [gKey, grp] of Object.entries(legacyGroups)) {
    if (!grp || !Array.isArray(grp.vibes) || grp.vibes.length === 0) continue;
    const groupTitle = String(grp.name || gKey || '').trim() || gKey;
    let addedInGroup = 0;
    grp.vibes.forEach((gv, idx) => {
      if (!gv || typeof gv !== 'object') return;
      const presetRef = gv.presetName && presets[gv.presetName] ? presets[gv.presetName] : null;
      const ok = pushToGroup(groupTitle, {
        name: gv.name || gv.presetName || `${groupTitle} #${idx + 1}`,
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
      if (gv.presetName) importedPresetKeys.add(gv.presetName);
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
    const ok = pushToGroup(standaloneGroupName, {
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

  // 自动切换到旧版当前激活的分组（或第一个有数据的分组）
  if (resolvedActiveGroupName && targetGroups[resolvedActiveGroupName]) {
    cfg.references.activeVibeGroupId = resolvedActiveGroupName;
  } else if (
    targetGroups[cfg.references.activeVibeGroupId]?.vibes?.length === 0 &&
    importedGroupNames.size > 0
  ) {
    cfg.references.activeVibeGroupId = Array.from(importedGroupNames)[0];
  }

  const activeList = getActiveVibeList(cfg);
  const activeCount = activeList.filter((v) => v && v.enabled !== false).length;
  if (activeCount > 0 && (legacy.enableVibeTransfer || legacy.vibeGroupId || Object.keys(presets).length > 0)) {
    cfg.references.vibeEnabled = true;
  }

  return { importedCount, groupCount: importedGroupNames.size, activeCount };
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

  // 如果已有官方 .naiv4vibe 缓存，合并进同一个 JSON（保留其他模型编码）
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

  const vibeDataId = await saveConfigText(JSON.stringify(baseObj), existingVibeDataId || '');
  const availableModels = listAvailableVibeEncodingKeys(baseObj);
  return { vibeDataId, encodingKey: encKey, encodedBase64, availableModels };
}

/**
 * 为当前模型组装 Vibe Transfer 请求参数（支持 .naiv4vibe 文件、旧版继承缓存、V3 直传、V4/V4.5/V5 自动按需编码）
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

  // V4 / V4.5 / V5：优先读 .naiv4vibe 或缓存编码，缺失时若有原图则自动编码并写回缓存
  const cachedList = [];
  const rawStrengths = [];
  for (const v of activeVibes) {
    let encodedStr = null;
    let embeddedImage = null;

    const candidateTextIds = [];
    if (v.encodings && v.encodings[encKey]) candidateTextIds.push(v.encodings[encKey]);
    if (v.vibeDataId && !candidateTextIds.includes(v.vibeDataId)) candidateTextIds.push(v.vibeDataId);

    for (const tid of candidateTextIds) {
      const txt = await getConfigText(tid).catch(() => null);
      if (!txt) continue;
      const parsedList = parseVibeFileContent(txt);
      for (const obj of parsedList) {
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

    if (!encodedStr && (v.imageId || embeddedImage)) {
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
    }

    if (encodedStr) {
      cachedList.push({
        cache_secret_key: genUUID(),
        data: encodedStr,
      });
      rawStrengths.push(Math.min(1, Math.max(0.01, Number(v.strength) || 0.6)));
    } else {
      console.warn(`[绘梦] Vibe「${v.name || v.id}」不含当前模型（${encKey}）编码且无原图，已跳过`);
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
