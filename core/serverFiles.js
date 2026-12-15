/**
 * 「绘梦」酒馆正常存储空间（user/images/）文件与外置索引引擎
 * - 所有配置图片（Vibe 预览图、原图、画风封面、角色参考立绘）、Vibe 编码数据、图库插图与日志索引
 *   统一存放在酒馆服务端正常文件目录 user/images/ 下（通过 /api/images/upload 与 /api/images/delete）
 * - 彻底脱离浏览器 IndexedDB 缓存与容易拖慢酒馆启动/保存性能的 settings.json（extension_settings）
 * - 跨手机/电脑访问同一酒馆或备份酒馆 user/images 目录时，Vibe 预览图与所有数据 100% 自动同步
 */

import { getStContext } from './stBridge.js';
import { uint8ToBase64, base64ToUint8 } from './zip.js';

export const DRAWING_DREAMS_DATA_FOLDER = 'drawing_dreams_data';
export const DRAWING_DREAMS_CONFIG_FOLDER = 'drawing_dreams_config';
export const LEGACY_HUIMENG_DATA_FOLDER = 'huimeng_data';
export const LEGACY_HUIMENG_CONFIG_FOLDER = 'huimeng_config';

// 兼容别名（指向新目录常量，防止外部引用报错）
export const HUIMENG_DATA_FOLDER = DRAWING_DREAMS_DATA_FOLDER;
export const HUIMENG_CONFIG_FOLDER = DRAWING_DREAMS_CONFIG_FOLDER;

const FALLBACK_MANIFEST_PREFIX = 'drawing_dreams_srv_manifest_v1_';
const LEGACY_FALLBACK_MANIFEST_PREFIX = 'huimeng_srv_manifest_v1_';

// 记录本会话内已确认存在 / 已确认不存在（或已删除）的服务端相对路径，彻底杜绝向 /api/images/delete 发送不存在的文件路径触发 TauriTavern 后端报错弹窗
const knownExistingServerPaths = new Set();
const knownMissingServerPaths = new Set();

function markServerPathExists(rawPath) {
  const p = normalizeDeletePath(rawPath);
  if (!p || !p.startsWith('user/images/')) return;
  knownExistingServerPaths.add(p);
  knownMissingServerPaths.delete(p);
}

function markServerPathMissing(rawPath) {
  const p = normalizeDeletePath(rawPath);
  if (!p || !p.startsWith('user/images/')) return;
  knownExistingServerPaths.delete(p);
  knownMissingServerPaths.add(p);
}

/**
 * 规范化为浏览器可直接 fetch / <img src> 访问的 URL（确保以 / 开头，保留 data:/blob:/http(s):）
 */
export function normalizeServerUrl(rawPath) {
  if (!rawPath || typeof rawPath !== 'string') return '';
  const trimmed = rawPath.trim();
  if (!trimmed) return '';
  if (
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://')
  ) {
    return trimmed;
  }
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

/**
 * 规范化为酒馆 /api/images/delete 所需的相对路径（去除前导 / 与查询参数）
 */
export function normalizeDeletePath(rawPath) {
  if (!rawPath || typeof rawPath !== 'string') return '';
  const noQuery = rawPath.trim().split('?')[0].split('#')[0];
  return noQuery.replace(/^\/+/, '');
}

export function sanitizeUploadFilename(name, fallback = 'hm_file') {
  const cleaned = String(name || '')
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || fallback;
}

/**
 * 上传二进制 Base64 文件到酒馆正常存储空间（user/images/<folder>/<filename>.<format>）
 */
export async function uploadServerFile({
  base64,
  format = 'png',
  folder = DRAWING_DREAMS_CONFIG_FOLDER,
  filename = '',
} = {}) {
  if (typeof fetch !== 'function') {
    throw new Error('当前环境不支持网络请求');
  }
  let cleanBase64 = String(base64 || '').trim();
  if (cleanBase64.startsWith('data:')) {
    const commaIdx = cleanBase64.indexOf(',');
    cleanBase64 = commaIdx !== -1 ? cleanBase64.slice(commaIdx + 1) : '';
  }
  cleanBase64 = cleanBase64.replace(/\s+/g, '');
  if (!cleanBase64) {
    throw new Error('上传内容为空');
  }

  const safeExt = String(format || 'png')
    .toLowerCase()
    .replace(/^image\//, '')
    .replace(/[^a-z0-9]/g, '') || 'png';

  const ctx = getStContext();
  const payload = {
    image: cleanBase64,
    format: safeExt,
  };
  if (folder) {
    payload.ch_name = String(folder).trim();
  }
  if (filename) {
    payload.filename = sanitizeUploadFilename(filename);
  }

  const resp = await fetch('/api/images/upload', {
    method: 'POST',
    headers: ctx.getRequestHeaders(),
    body: JSON.stringify(payload),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => resp.statusText);
    throw new Error(`写入酒馆存储空间失败（HTTP ${resp.status}）：${String(errText || '').slice(0, 120)}`);
  }

  const json = await resp.json();
  const savedPath = String(json?.path || '').trim();
  if (!savedPath) {
    throw new Error('酒馆存储接口未返回文件路径');
  }

  const normalizedSavedPath = normalizeDeletePath(savedPath);
  markServerPathExists(normalizedSavedPath);

  return {
    path: normalizedSavedPath,
    url: normalizeServerUrl(savedPath),
  };
}

/**
 * 上传 UTF-8 文本/JSON 到酒馆正常存储空间（SillyTavern /api/images/upload 原样落盘 Buffer，零重编码损耗）
 */
export async function uploadServerTextFile({
  text,
  folder = DRAWING_DREAMS_CONFIG_FOLDER,
  filename = '',
} = {}) {
  const bytes = new TextEncoder().encode(String(text ?? ''));
  const base64 = uint8ToBase64(bytes);
  return uploadServerFile({
    base64,
    format: 'png',
    folder,
    filename,
  });
}

/**
 * 轻量探测酒馆静态目录 user/images/... 下文件是否真实存在（拿到响应头即关闭流，零大图下载流量，也不会触发 /api/* 后端报错弹窗）
 */
export async function serverFileExists(rawPath) {
  const cleanPath = normalizeDeletePath(rawPath);
  if (!cleanPath || !cleanPath.startsWith('user/images/')) return false;
  if (knownMissingServerPaths.has(cleanPath)) return false;
  if (knownExistingServerPaths.has(cleanPath)) return true;
  if (typeof fetch !== 'function') return false;

  const baseUrl = normalizeServerUrl(cleanPath);
  const url = `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}t=${Date.now()}`;
  try {
    const ctx = getStContext();
    const resp = await fetch(url, {
      method: 'GET',
      headers: ctx.getRequestHeaders(),
      cache: 'no-store',
    });
    if (resp.body && typeof resp.body.cancel === 'function') {
      resp.body.cancel().catch(() => {});
    }
    if (resp.ok) {
      markServerPathExists(cleanPath);
      return true;
    }
    if (resp.status === 404 || resp.status === 410) {
      markServerPathMissing(cleanPath);
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * 从酒馆正常存储空间删除文件（严格保护旧版 st-chatu8 目录，且仅在文件确实存在时才调用 /api/images/delete，彻底杜绝 File not found 报错弹窗）
 */
export async function deleteServerFile(rawPath) {
  const delPath = normalizeDeletePath(rawPath);
  if (!delPath || !delPath.startsWith('user/images/')) return false;
  // 铁律：严禁触碰旧版 st-chatu8 的文件目录
  if (delPath.includes('/chatu8List/') || delPath.includes('/chatu8_config/')) {
    return false;
  }
  if (typeof fetch !== 'function') return false;
  if (knownMissingServerPaths.has(delPath)) return false;

  // 若当前会话尚未确认该文件存在，先静默探测文件是否存在；不存在则直接跳过，避免触发 TauriTavern 后端错误 Toast
  if (!knownExistingServerPaths.has(delPath)) {
    const exists = await serverFileExists(delPath);
    if (!exists) return false;
  }

  try {
    const ctx = getStContext();
    const resp = await fetch('/api/images/delete', {
      method: 'POST',
      headers: ctx.getRequestHeaders(),
      body: JSON.stringify({ path: delPath }),
    });
    markServerPathMissing(delPath);
    return Boolean(resp.ok);
  } catch {
    return false;
  }
}

/**
 * 从酒馆正常存储空间读取文本内容（默认附加时间戳防静态 ETag 旧缓存）
 */
export async function fetchServerText(rawPath, { bustCache = true } = {}) {
  const baseUrl = normalizeServerUrl(rawPath);
  if (!baseUrl || typeof fetch !== 'function') return null;

  const url =
    bustCache && !baseUrl.startsWith('data:') && !baseUrl.startsWith('blob:')
      ? `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}t=${Date.now()}`
      : baseUrl;

  try {
    const ctx = getStContext();
    const resp = await fetch(url, {
      method: 'GET',
      headers: ctx.getRequestHeaders(),
      cache: 'no-store',
    });
    if (!resp.ok) {
      if (resp.status === 404 || resp.status === 410) {
        markServerPathMissing(rawPath);
      }
      return null;
    }
    markServerPathExists(rawPath);
    return await resp.text();
  } catch {
    return null;
  }
}

/**
 * 从酒馆正常存储空间读取二进制字节
 */
export async function fetchServerBytes(rawPath, { bustCache = false } = {}) {
  const baseUrl = normalizeServerUrl(rawPath);
  if (!baseUrl || typeof fetch !== 'function') return null;

  const url =
    bustCache && !baseUrl.startsWith('data:') && !baseUrl.startsWith('blob:')
      ? `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}t=${Date.now()}`
      : baseUrl;

  try {
    const ctx = getStContext();
    const resp = await fetch(url, {
      method: 'GET',
      headers: ctx.getRequestHeaders(),
      cache: bustCache ? 'no-store' : 'default',
    });
    if (!resp.ok) {
      if (resp.status === 404 || resp.status === 410) {
        markServerPathMissing(rawPath);
      }
      return null;
    }
    markServerPathExists(rawPath);
    return new Uint8Array(await resp.arrayBuffer());
  } catch {
    return null;
  }
}

/* ==================== 外置 JSON 清单管理器（彻底脱离 settings.json） ==================== */

const manifestStates = new Map();
let lifecycleBound = false;

function cloneDefault(fallbackValue) {
  if (Array.isArray(fallbackValue)) return [...fallbackValue];
  if (fallbackValue && typeof fallbackValue === 'object') return { ...fallbackValue };
  return fallbackValue;
}

let manifestPathHooks = {
  getPath: null,
  setPath: null,
};

export function registerManifestPathHooks({ getPath, setPath } = {}) {
  manifestPathHooks = {
    getPath: typeof getPath === 'function' ? getPath : null,
    setPath: typeof setPath === 'function' ? setPath : null,
  };
}

function getManifestCanonicalPath(name) {
  const safeName = sanitizeUploadFilename(name, 'manifest');
  return `user/images/${DRAWING_DREAMS_DATA_FOLDER}/${safeName}.png`;
}

function getLegacyManifestCanonicalPath(name) {
  const safeName = sanitizeUploadFilename(name, 'manifest');
  return `user/images/${LEGACY_HUIMENG_DATA_FOLDER}/${safeName}.png`;
}

function isDrawingDreamsDataPath(p) {
  return typeof p === 'string' && p.includes(`/${DRAWING_DREAMS_DATA_FOLDER}/`);
}

function isLegacyHuimengDataPath(p) {
  return typeof p === 'string' && p.includes(`/${LEGACY_HUIMENG_DATA_FOLDER}/`);
}

function getRecordedManifestPath(name) {
  try {
    const p = manifestPathHooks.getPath ? manifestPathHooks.getPath(name) : '';
    return typeof p === 'string' && p.trim() ? normalizeDeletePath(p) : '';
  } catch {
    return '';
  }
}

function recordManifestPath(name, nextPath) {
  try {
    if (manifestPathHooks.setPath && nextPath) {
      manifestPathHooks.setPath(name, normalizeDeletePath(nextPath));
    }
  } catch {
    // 忽略钩子异常
  }
}

function decodeManifestJson(rawText) {
  if (!rawText || typeof rawText !== 'string') return undefined;
  const cleaned = rawText.replace(/^\uFEFF/, '').trim();
  if (!cleaned) return undefined;
  try {
    return JSON.parse(cleaned);
  } catch {
    // 兼容若被包装为 base64 字符串的情况
  }
  try {
    let b64 = cleaned;
    if (b64.startsWith('data:')) {
      const idx = b64.indexOf(',');
      if (idx !== -1) b64 = b64.slice(idx + 1);
    }
    const jsonStr = new TextDecoder('utf-8').decode(base64ToUint8(b64.replace(/\s+/g, '')));
    return JSON.parse(jsonStr);
  } catch {
    return undefined;
  }
}

function getOrCreateManifestState(name, fallbackValue) {
  const key = sanitizeUploadFilename(name, 'manifest');
  if (!manifestStates.has(key)) {
    manifestStates.set(key, {
      name: key,
      loaded: false,
      loadPromise: null,
      data: cloneDefault(fallbackValue),
      lastPath: '',
      dirty: false,
      timer: null,
      writeChain: Promise.resolve(),
    });
  }
  return manifestStates.get(key);
}

function ensureManifestFlushListeners() {
  if (lifecycleBound || typeof window === 'undefined') return;
  lifecycleBound = true;
  const flushAll = () => {
    for (const st of manifestStates.values()) {
      if (st.dirty) {
        flushManifestNow(st).catch(() => {});
      }
    }
  };
  window.addEventListener('pagehide', flushAll);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushAll();
    });
  }
}

async function flushManifestNow(state) {
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
  state.dirty = false;
  const snapshotJson = JSON.stringify(state.data);

  const task = state.writeChain.then(async () => {
    const canonicalPath = getManifestCanonicalPath(state.name);
    const prevLastPath = state.lastPath;
    const recordedPath = getRecordedManifestPath(state.name);
    try {
      const res = await uploadServerTextFile({
        text: snapshotJson,
        folder: DRAWING_DREAMS_DATA_FOLDER,
        filename: state.name,
      });
      const actualPath = normalizeDeletePath(res.path || canonicalPath);
      state.lastPath = actualPath;
      recordManifestPath(state.name, actualPath);

      // 仅清理与本次实际落盘路径不同的历史旧路径（同名覆盖原地更新时零 delete 请求，既更快又彻底杜绝误触发后端删除报错）
      const stalePathsToClean = new Set(
        [prevLastPath, recordedPath].filter(
          (p) =>
            p &&
            normalizeDeletePath(p) !== actualPath &&
            (isDrawingDreamsDataPath(p) || isLegacyHuimengDataPath(p))
        )
      );
      for (const staleP of stalePathsToClean) {
        await deleteServerFile(staleP);
      }
      return true;
    } catch (err) {
      // 仅在纯离线静态 HTML（无酒馆后端）时兜底，绝不污染酒馆 settings.json
      const ctx = getStContext();
      if (!ctx.isST && typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(`${FALLBACK_MANIFEST_PREFIX}${state.name}`, snapshotJson);
          localStorage.removeItem(`${LEGACY_FALLBACK_MANIFEST_PREFIX}${state.name}`);
        } catch {
          // 忽略超限
        }
      } else {
        console.warn(`[绘梦] 保存外置索引 ${state.name} 到酒馆存储失败:`, err?.message || err);
      }
      return false;
    }
  });

  state.writeChain = task.catch(() => false);
  return task;
}

/**
 * 同步读取内存中的外置清单（未加载完成前返回当前默认值或已缓存值）
 */
export function peekServerManifest(name, fallbackValue = {}) {
  const st = getOrCreateManifestState(name, fallbackValue);
  return st.data;
}

export function isServerManifestLoaded(name) {
  const key = sanitizeUploadFilename(name, 'manifest');
  return Boolean(manifestStates.get(key)?.loaded);
}

/**
 * 从酒馆正常存储空间（user/images/drawing_dreams_data/<name>.png）加载外置 JSON 清单
 * - 当新路径尚未命中（或 recordedPath 仍指向旧的 user/images/huimeng_data/...）时，自动回退读取旧路径；
 *   一旦从旧路径读出有效数据，立即迁入 user/images/drawing_dreams_data/<name>.png、更新 manifestPaths 并清理旧文件
 */
export async function loadServerManifest(name, fallbackValue = {}, { forceReload = false } = {}) {
  const st = getOrCreateManifestState(name, fallbackValue);
  if (st.loaded && !forceReload) return st.data;
  if (st.loadPromise && !forceReload) return st.loadPromise;

  st.loadPromise = (async () => {
    try {
      await st.writeChain.catch(() => {});
      const canonicalPath = getManifestCanonicalPath(st.name);
      const legacyCanonicalPath = getLegacyManifestCanonicalPath(st.name);
      const recordedPath = getRecordedManifestPath(st.name);

      const newPaths = [
        isDrawingDreamsDataPath(recordedPath) ? recordedPath : '',
        isDrawingDreamsDataPath(st.lastPath) ? st.lastPath : '',
        canonicalPath,
      ].filter(Boolean);

      const legacyPaths = [
        isLegacyHuimengDataPath(recordedPath) ? recordedPath : '',
        isLegacyHuimengDataPath(st.lastPath) ? st.lastPath : '',
        legacyCanonicalPath,
      ].filter(Boolean);

      const tryPaths = Array.from(new Set([...newPaths, ...legacyPaths]));
      let parsed;
      let hitPath = '';
      for (const candidatePath of tryPaths) {
        const rawText = await fetchServerText(candidatePath, { bustCache: true });
        const decoded = decodeManifestJson(rawText);
        if (decoded !== undefined) {
          parsed = decoded;
          hitPath = candidatePath;
          st.lastPath = candidatePath;
          break;
        }
      }

      if (parsed === undefined) {
        const ctx = getStContext();
        if (!ctx.isST && typeof localStorage !== 'undefined') {
          const localRaw = localStorage.getItem(`${FALLBACK_MANIFEST_PREFIX}${st.name}`);
          parsed = decodeManifestJson(localRaw);
          if (parsed === undefined) {
            const legacyLocalRaw = localStorage.getItem(`${LEGACY_FALLBACK_MANIFEST_PREFIX}${st.name}`);
            parsed = decodeManifestJson(legacyLocalRaw);
            if (parsed !== undefined) {
              try {
                localStorage.setItem(`${FALLBACK_MANIFEST_PREFIX}${st.name}`, JSON.stringify(parsed));
                localStorage.removeItem(`${LEGACY_FALLBACK_MANIFEST_PREFIX}${st.name}`);
              } catch {
                // 忽略超限
              }
            }
          }
        }
      }

      let validPayload = false;
      if (parsed !== undefined && parsed !== null) {
        const expectArray = Array.isArray(fallbackValue);
        if (expectArray && Array.isArray(parsed)) {
          st.data = parsed;
          validPayload = true;
        } else if (!expectArray && typeof parsed === 'object' && !Array.isArray(parsed)) {
          st.data = parsed;
          validPayload = true;
        }
      }

      // 若从旧目录 user/images/huimeng_data/... 读出有效清单数据，立即自动搬家至新目录并清理已确认存在的旧文件
      if (validPayload && hitPath && isLegacyHuimengDataPath(hitPath)) {
        try {
          if (knownExistingServerPaths.has(canonicalPath)) {
            await deleteServerFile(canonicalPath);
          }
          const migrated = await uploadServerTextFile({
            text: JSON.stringify(st.data),
            folder: DRAWING_DREAMS_DATA_FOLDER,
            filename: st.name,
          });
          const actualNewPath = migrated.path || canonicalPath;
          st.lastPath = actualNewPath;
          recordManifestPath(st.name, actualNewPath);
          const legacyToClean = new Set(
            [
              hitPath,
              isLegacyHuimengDataPath(recordedPath) ? recordedPath : '',
            ].filter(Boolean)
          );
          for (const oldLegacyPath of legacyToClean) {
            await deleteServerFile(oldLegacyPath);
          }
        } catch (migErr) {
          console.warn(`[绘梦] 自动迁移清单 ${st.name} 至 ${DRAWING_DREAMS_DATA_FOLDER} 失败:`, migErr?.message || migErr);
        }
      } else if (validPayload && hitPath && isDrawingDreamsDataPath(hitPath) && isLegacyHuimengDataPath(recordedPath)) {
        // 新目录已存在有效清单，但 manifestPaths 仍残留旧路径指针：修正指针并按需清理确实存在的旧文件
        recordManifestPath(st.name, hitPath);
        await deleteServerFile(recordedPath);
      }

      st.loaded = true;
      return st.data;
    } finally {
      st.loadPromise = null;
    }
  })();

  return st.loadPromise;
}

/**
 * 将外置 JSON 清单保存到酒馆正常存储空间（默认 220ms 合并防抖，immediate=true 立即串行落盘）
 */
export function saveServerManifest(name, nextData, { immediate = false, delayMs = 220 } = {}) {
  ensureManifestFlushListeners();
  const st = getOrCreateManifestState(name, Array.isArray(nextData) ? [] : {});
  if (nextData !== undefined) {
    st.data = nextData;
  }
  st.loaded = true;
  st.dirty = true;

  if (immediate) {
    return flushManifestNow(st);
  }

  if (st.timer) clearTimeout(st.timer);
  st.timer = setTimeout(() => {
    st.timer = null;
    if (st.dirty) {
      flushManifestNow(st).catch(() => {});
    }
  }, delayMs);
  return Promise.resolve(true);
}
