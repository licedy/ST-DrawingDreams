/**
 * 「绘梦」统一配置管理模块
 * - 独立命名空间：extension_settings['drawing_dreams']（自动无损迁移旧版 huimeng 配置，绝不修改原版 st-chatu8 配置）
 * - 预留角色、触发器、参考图、副 AI 等全部功能字段结构
 */

import { getStContext } from './stBridge.js';
import {
  importLegacyVibes,
  syncConfigAssetsToServer,
  getConfigImage,
  getConfigText,
  saveConfigImage,
  saveConfigText,
  resolveVibeItemThumbnail,
} from './references.js';
import { loadServerManifest, saveServerManifest, registerManifestPathHooks } from './serverFiles.js';

export const EXTENSION_ID = 'drawing_dreams';
export const LEGACY_HUIMENG_EXTENSION_ID = 'huimeng';
export const LEGACY_EXTENSION_ID = 'st-chatu8';
export const CONFIG_EXPORT_FORMAT = 'drawing-dreams-config';
export const LEGACY_CONFIG_EXPORT_FORMAT = 'huimeng-config';
export const MAX_GEN_LOGS = 50;
export const GEN_LOGS_MANIFEST = 'gen_logs';

function attachRuntimeLogsProperty(targetObj, initialLogs = []) {
  const safeLogs = Array.isArray(initialLogs) ? initialLogs.slice(0, MAX_GEN_LOGS) : [];
  Object.defineProperty(targetObj, 'logs', {
    value: safeLogs,
    writable: true,
    enumerable: false,
    configurable: true,
  });
  return targetObj;
}

export function createDefaultNaiProfile() {
  return {
    model: 'nai-diffusion-4-5-full',
    width: 832,
    height: 1216,
    steps: 28,
    scale: 5,
    cfgRescale: 0,
    sampler: 'k_euler_ancestral',
    noiseSchedule: 'karras',
    v5Schedule: 'none',
    v5Effort: 'high',
    seed: 0,
    aqtEnabled: true,
    ucpPreset: 'Heavy',
    addFurryDataset: false,
    sm: true,
    smDyn: true,
    decrisper: false,
    variety: false,
    aiDefaultCoords: true,
    straightAlpha: false,
  };
}

export function createDefaultConfig() {
  return {
    schemaVersion: 1,
    general: {
      enabled: true,
      insertMode: 'inline', // inline=同层默认 | external=非同层（积木3接入）
      startTag: 'image###',
      endTag: '###',
      autoGenerate: false,
      pregenEnabled: true,
      aiAutoResolution: true,
      genIntervalMs: 800,
      imageAlign: 'center', // left | center | right
      imageScale: '100', // 100 | 75 | 50 | 25
      collapseByDefault: false,
      clickToPreview: true,
      dblClickRegen: true,
      showFab: true,
      fabSize: 46,
      fabOpacity: 0.9,
      fabEdgeDock: true,
      fabPos: { side: 'right', right: 14, bottom: 76 },
    },
    novelai: {
      apiKey: '',
      apiKeySecretId: '',
      client: 'browser', // browser | jiuguan
      siteMode: 'official', // official | custom
      customSiteUrl: '',
      activeProfileId: '默认',
      profiles: {
        '默认': createDefaultNaiProfile(),
      },
    },
    styles: {
      activePresetId: '默认',
      activeGroup: '__ALL__', // '__ALL__' = 全部分组，或具体分组名
      groups: ['默认分组'],
      randomEnabled: false,
      presets: {
        '默认': {
          fixedPrompt: '',
          fixedPromptEnd: '',
          negativePrompt: '',
          previewImageId: '',
          group: '默认分组',
        },
        '日系赛璐璐': {
          fixedPrompt: 'anime coloring, crisp lineart, vibrant lighting',
          fixedPromptEnd: 'detailed background, cinematic composition',
          negativePrompt: '3d, realistic, blurry background',
          previewImageId: '',
          group: '默认分组',
        },
      },
      replacements: [
        // 示例格式：{ from: '原词', to: '画图词', enabled: true }
      ],
    },
    storage: {
      target: 'browser', // 'browser'（存到浏览器 IndexedDB）| 'server'（存到酒馆服务端）——仅控制聊天生图缓存，插件配置与 Vibe 始终存服务端正常目录以支持 TauriTavern 跨端同步
      compressionMode: 'none', // 'none'（原始无损PNG）| 'lossless_png'（100%无损PNG精简压缩）| 'webp_hq'（极高画质WebP 0.98）
      convertToJpeg: false, // 兼容旧版开关：旧配置开启时自动迁移为 'webp_hq'
      quickDelete: false,
      packClean: false,
      serverStorage: {}, // 旧版内联字段（已自动迁出至外置 gallery_index，始终保持空对象以防拖慢 settings.json）
      manifestPaths: {}, // 外置索引文件真实服务端路径指针（仅几十字路径，跟随 TauriTavern 同步）
    },
    // 场景自动换画风（提示词触发器）
    triggers: {
      enabled: false,
      rules: [], // { id, enabled, keyword, action, value, removeKeyword }
    },
    // 画风参考（Vibe 滤镜库 + 单条生效 / 画风组双模式）
    references: {
      vibeEnabled: false,
      vibeGroupEnabled: false,
      activeSingleVibeId: '',
      singleVibeStrength: 0.6,
      normalizeStrength: true,
      activeVibeGroupId: '__ALL__',
      vibeLibrary: [], // { id, name, imageId, previewImageId, vibeDataId, thumbnail, defaultStrength, allEnabled, infoExtracted, encodings, availableModels, source, legacyKey }
      vibeGroups: {
        '默认分组': { name: '默认分组', items: [] }, // items: [{ vibeId, enabled, strength }]
      },
      vibes: [], // 兼容更早版本平铺结构，会自动迁入 vibeLibrary + 默认分组
      assetPaths: {}, // 配置资源服务端路径表 { [id]: { path, kind, mimeType } }，跟随 TauriTavern settings.json 跨端同步且零 Base64
      charRefEnabled: false,
      charRefs: [],
    },
    // 角色与换装（角色卡片 + 衣柜 + 精准暗号/兜底外貌）
    characters: {
      enabled: false,
      autoMatchNames: true,
      autoSenseFromText: false,
      stripUnmatchedTokens: true,
      dedupeConflictingTraits: false,
      items: [],
    },
    // 正文清洗引擎
    cleaner: {
      enabled: true,
      stripTags: ['think', 'thinking', 'thought', 'imgthink', 'status'],
      stripHtml: true,
      stripCodeBlocks: true,
      ignoreExistingImageTags: true,
      preWordMap: [], // { from, to, enabled }
      postWordMap: [], // { from, to, enabled }
      regexEnabled: false,
      regexRules: [], // { pattern, flags, replacement, enabled }
    },
    // 副 AI 非同层出图与世界书（支持复用酒馆连接 + OpenAI 兼容 + 原生 Google AI Studio Gemini）
    assistant: {
      enabled: false,
      provider: 'openai', // 'st_current' | 'openai' | 'gemini'
      transport: 'st_proxy', // 'st_proxy'（酒馆后端转发，无跨域）| 'direct'（浏览器直连）
      autoWriteOnMessage: false,
      contextFloors: 3,
      apiUrl: '',
      apiKey: '',
      model: '',
      geminiApiUrl: 'https://generativelanguage.googleapis.com',
      geminiApiKey: '',
      geminiModel: 'gemini-2.5-flash',
      stModelOverride: '',
      temperature: 0.7,
      maxTokens: 1024,
      systemPrompt: '',
      worldBooks: {
        enabled: false,
        selectedWorlds: {},
        selectedEntries: {},
      },
    },
  };
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function deepMergeDefaults(defaults, saved) {
  if (!isPlainObject(defaults)) return saved !== undefined ? saved : defaults;
  const out = { ...defaults };
  if (!isPlainObject(saved)) return out;
  for (const key of Object.keys(saved)) {
    const sv = saved[key];
    const dv = defaults[key];
    if (
      key === 'profiles' ||
      key === 'presets' ||
      key === 'serverStorage' ||
      key === 'manifestPaths' ||
      key === 'assetPaths' ||
      key === 'selectedWorlds' ||
      key === 'selectedEntries' ||
      key === 'vibeGroups'
    ) {
      out[key] = isPlainObject(sv) ? { ...sv } : (isPlainObject(dv) ? { ...dv } : {});
    } else if (isPlainObject(dv) && isPlainObject(sv)) {
      out[key] = deepMergeDefaults(dv, sv);
    } else if (sv !== undefined) {
      out[key] = sv;
    }
  }
  return out;
}

const configListeners = new Set();

export function onConfigChange(fn) {
  configListeners.add(fn);
  return () => configListeners.delete(fn);
}

function emitConfigChange(reason = 'update') {
  const cfg = getConfig();
  configListeners.forEach((fn) => {
    try { fn(cfg, reason); } catch (e) { console.error('[绘梦] 配置监听异常:', e); }
  });
}

export function getConfig() {
  const ctx = getStContext();
  let migratedFromLegacyHuimeng = false;

  if (!ctx.extensionSettings[EXTENSION_ID] || !isPlainObject(ctx.extensionSettings[EXTENSION_ID])) {
    const legacyHuimeng = ctx.extensionSettings[LEGACY_HUIMENG_EXTENSION_ID];
    if (isPlainObject(legacyHuimeng)) {
      const runtimeLogs = Array.isArray(legacyHuimeng.logs) ? [...legacyHuimeng.logs] : [];
      const cloned = JSON.parse(JSON.stringify(legacyHuimeng));
      if (runtimeLogs.length > 0 && !Array.isArray(cloned.logs)) {
        cloned.logs = runtimeLogs;
      }
      ctx.extensionSettings[EXTENSION_ID] = cloned;
      delete ctx.extensionSettings[LEGACY_HUIMENG_EXTENSION_ID];
      migratedFromLegacyHuimeng = true;
    } else {
      const fresh = attachRuntimeLogsProperty(createDefaultConfig(), []);
      Object.defineProperty(fresh, '__huimengHydrated', {
        value: true,
        enumerable: false,
        configurable: true,
      });
      ctx.extensionSettings[EXTENSION_ID] = fresh;
      return ctx.extensionSettings[EXTENSION_ID];
    }
  }

  if (!ctx.extensionSettings[EXTENSION_ID].__huimengHydrated) {
    const rawSaved = ctx.extensionSettings[EXTENSION_ID];
    const legacyInlineLogs = Array.isArray(rawSaved.logs) ? rawSaved.logs : [];
    const merged = deepMergeDefaults(createDefaultConfig(), rawSaved);
    delete merged.logs;

    // 保留用户自选的聊天图片存储位置（存到浏览器 / 存到酒馆服务端）
    merged.storage.target = merged.storage.target === 'server' ? 'server' : 'browser';
    if (!isPlainObject(merged.storage.manifestPaths)) {
      merged.storage.manifestPaths = {};
    }
    if (!isPlainObject(merged.references.assetPaths)) {
      merged.references.assetPaths = {};
    }

    // 兼容迁移旧版 convertToJpeg 开关 -> 三档压缩模式
    const rawCompressionMode = rawSaved?.storage?.compressionMode;
    if (
      rawCompressionMode === 'none' ||
      rawCompressionMode === 'lossless_png' ||
      rawCompressionMode === 'webp_hq'
    ) {
      merged.storage.compressionMode = rawCompressionMode;
    } else if (merged.storage.convertToJpeg) {
      merged.storage.compressionMode = 'webp_hq';
    } else {
      merged.storage.compressionMode = 'none';
    }
    merged.storage.convertToJpeg = merged.storage.compressionMode === 'webp_hq';

    // 补全每个 NAI 参数档案的默认字段
    if (!isPlainObject(merged.novelai.profiles) || Object.keys(merged.novelai.profiles).length === 0) {
      merged.novelai.profiles = { '默认': createDefaultNaiProfile() };
      merged.novelai.activeProfileId = '默认';
    } else {
      for (const id of Object.keys(merged.novelai.profiles)) {
        merged.novelai.profiles[id] = { ...createDefaultNaiProfile(), ...merged.novelai.profiles[id] };
      }
      if (!merged.novelai.profiles[merged.novelai.activeProfileId]) {
        merged.novelai.activeProfileId = Object.keys(merged.novelai.profiles)[0];
      }
    }
    if (!isPlainObject(merged.styles.presets) || Object.keys(merged.styles.presets).length === 0) {
      merged.styles.presets = { '默认': { fixedPrompt: '', fixedPromptEnd: '', negativePrompt: '' } };
      merged.styles.activePresetId = '默认';
    } else if (!merged.styles.presets[merged.styles.activePresetId]) {
      merged.styles.activePresetId = Object.keys(merged.styles.presets)[0];
    }
    if (!Array.isArray(merged.styles.replacements)) merged.styles.replacements = [];

    // 将生图日志挂载为不可枚举内存属性，脱离 settings.json 序列化，彻底消除每次出图重写庞大 settings.json 的性能开销
    attachRuntimeLogsProperty(merged, legacyInlineLogs);
    if (legacyInlineLogs.length > 0) {
      Object.defineProperty(merged, '__legacyLogsPendingFlush', {
        value: true,
        writable: true,
        enumerable: false,
        configurable: true,
      });
    }

    // 确保 Vibe 滤镜库与方案分组结构完整（兼容旧版 vibeGroups[].vibes 与平铺 vibes）
    if (!Array.isArray(merged.references.vibeLibrary)) {
      merged.references.vibeLibrary = [];
    }
    if (!isPlainObject(merged.references.vibeGroups) || Object.keys(merged.references.vibeGroups).length === 0) {
      merged.references.vibeGroups = {
        '默认分组': { name: '默认分组', items: [] },
      };
    }
    if (
      merged.references.activeVibeGroupId !== '__ALL__' &&
      !merged.references.vibeGroups[merged.references.activeVibeGroupId]
    ) {
      merged.references.activeVibeGroupId = Object.keys(merged.references.vibeGroups)[0];
    }

    Object.defineProperty(merged, '__huimengHydrated', {
      value: true,
      enumerable: false,
      configurable: true,
    });
    ctx.extensionSettings[EXTENSION_ID] = merged;
    if (migratedFromLegacyHuimeng) {
      ctx.saveSettingsImmediate();
    }
  }
  return ctx.extensionSettings[EXTENSION_ID];
}

registerManifestPathHooks({
  getPath(name) {
    const cfg = getConfig();
    return cfg?.storage?.manifestPaths?.[name] || '';
  },
  setPath(name, nextPath) {
    const cfg = getConfig();
    if (!cfg.storage.manifestPaths || typeof cfg.storage.manifestPaths !== 'object') {
      cfg.storage.manifestPaths = {};
    }
    if (cfg.storage.manifestPaths[name] !== nextPath) {
      cfg.storage.manifestPaths[name] = nextPath;
      saveConfig('manifest-path');
    }
  },
});

export async function initServerLogsStorage() {
  const cfg = getConfig();
  const remoteLogs = await loadServerManifest(GEN_LOGS_MANIFEST, []);
  const localLegacy = Array.isArray(cfg.logs) ? cfg.logs : [];

  if (localLegacy.length > 0 || remoteLogs.length > 0) {
    const seen = new Set();
    const combined = [];
    for (const item of [...localLegacy, ...remoteLogs]) {
      if (!item || typeof item !== 'object') continue;
      const key = item.id || `${item.time}_${item.rawTag || ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      combined.push(item);
    }
    combined.sort((a, b) => (b.time || 0) - (a.time || 0));
    attachRuntimeLogsProperty(cfg, combined.slice(0, MAX_GEN_LOGS));
  } else {
    attachRuntimeLogsProperty(cfg, []);
  }

  if (cfg.__legacyLogsPendingFlush) {
    cfg.__legacyLogsPendingFlush = false;
    await saveServerManifest(GEN_LOGS_MANIFEST, cfg.logs, { immediate: true });
    saveConfig('slim-logs', true);
  }
  return cfg.logs;
}

export function getStorageCompressionMode(cfg = getConfig()) {
  const mode = cfg?.storage?.compressionMode;
  if (mode === 'none' || mode === 'lossless_png' || mode === 'webp_hq') return mode;
  return cfg?.storage?.convertToJpeg ? 'webp_hq' : 'none';
}

export function normalizeStyleVibeOverride(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const mode = src.mode === 'custom' || src.mode === 'off' ? src.mode : 'group';
  const items = Array.isArray(src.items)
    ? src.items
        .filter((it) => it && typeof it === 'object' && it.vibeId)
        .map((it) => {
          const n = Number(it.strength);
          return {
            vibeId: String(it.vibeId),
            enabled: it.enabled !== false,
            strength: Math.min(1, Math.max(0.01, Number.isFinite(n) && n > 0 ? n : 0.6)),
          };
        })
    : [];
  return {
    enabled: Boolean(src.enabled),
    mode,
    groupId: typeof src.groupId === 'string' ? src.groupId : '',
    normalizeStrength: src.normalizeStrength !== false,
    items,
  };
}

export function saveConfig(reason = 'update', immediate = false) {
  const ctx = getStContext();
  if (immediate) {
    ctx.saveSettingsImmediate();
  } else {
    ctx.saveSettingsDebounced();
  }
  emitConfigChange(reason);
}

export function getActiveNaiProfile(cfg = getConfig()) {
  const id = cfg.novelai.activeProfileId;
  if (!cfg.novelai.profiles[id]) {
    const first = Object.keys(cfg.novelai.profiles)[0] || '默认';
    if (!cfg.novelai.profiles[first]) {
      cfg.novelai.profiles[first] = createDefaultNaiProfile();
    }
    cfg.novelai.activeProfileId = first;
  }
  return cfg.novelai.profiles[cfg.novelai.activeProfileId];
}

export const STYLE_ALL_GROUP = '__ALL__';

export function ensureStyleGroups(cfg = getConfig()) {
  if (!cfg.styles || typeof cfg.styles !== 'object') {
    cfg.styles = createDefaultConfig().styles;
  }
  if (!cfg.styles.presets || typeof cfg.styles.presets !== 'object') {
    cfg.styles.presets = { 默认: { fixedPrompt: '', fixedPromptEnd: '', negativePrompt: '', previewImageId: '', group: '默认分组' } };
  }
  if (!Array.isArray(cfg.styles.groups)) {
    cfg.styles.groups = ['默认分组'];
  }
  if (!cfg.styles.groups.includes('默认分组')) {
    cfg.styles.groups.unshift('默认分组');
  }

  for (const preset of Object.values(cfg.styles.presets)) {
    if (!preset || typeof preset !== 'object') continue;
    const g = String(preset.group || '').trim() || '默认分组';
    preset.group = g;
    if (!cfg.styles.groups.includes(g)) {
      cfg.styles.groups.push(g);
    }
  }

  if (
    !cfg.styles.activeGroup ||
    (cfg.styles.activeGroup !== STYLE_ALL_GROUP && !cfg.styles.groups.includes(cfg.styles.activeGroup))
  ) {
    cfg.styles.activeGroup = STYLE_ALL_GROUP;
  }

  return {
    groups: cfg.styles.groups,
    activeGroup: cfg.styles.activeGroup,
  };
}

export function getStylePresetNamesByGroup(groupFilter = STYLE_ALL_GROUP, cfg = getConfig()) {
  ensureStyleGroups(cfg);
  const presets = cfg.styles.presets || {};
  const allNames = Object.keys(presets);
  if (!groupFilter || groupFilter === STYLE_ALL_GROUP) return allNames;
  return allNames.filter((name) => (presets[name]?.group || '默认分组') === groupFilter);
}

export function getActiveStylePreset(cfg = getConfig()) {
  ensureStyleGroups(cfg);
  const id = cfg.styles.activePresetId;
  if (!cfg.styles.presets[id]) {
    const first = Object.keys(cfg.styles.presets)[0] || '默认';
    if (!cfg.styles.presets[first]) {
      cfg.styles.presets[first] = { fixedPrompt: '', fixedPromptEnd: '', negativePrompt: '', previewImageId: '', group: '默认分组' };
    }
    cfg.styles.activePresetId = first;
  }
  return {
    id: cfg.styles.activePresetId,
    preset: cfg.styles.presets[cfg.styles.activePresetId],
  };
}

export function pickEffectiveStylePreset(cfg = getConfig()) {
  const keys = Object.keys(cfg.styles.presets || {});
  if (keys.length === 0) {
    return {
      id: '默认',
      isRandom: false,
      preset: { fixedPrompt: '', fixedPromptEnd: '', negativePrompt: '' },
    };
  }
  if (cfg.styles.randomEnabled && keys.length > 1) {
    const pickedId = keys[Math.floor(Math.random() * keys.length)];
    return {
      id: pickedId,
      isRandom: true,
      preset: cfg.styles.presets[pickedId],
    };
  }
  const active = getActiveStylePreset(cfg);
  return { id: active.id, isRandom: false, preset: active.preset };
}

export function appendGenLog(entry) {
  const cfg = getConfig();
  if (!Array.isArray(cfg.logs)) {
    attachRuntimeLogsProperty(cfg, []);
  }
  const item = {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    time: Date.now(),
    status: entry.status || 'ok', // ok | error | cache
    model: entry.model || '',
    size: entry.size || '',
    durationSec: entry.durationSec ?? null,
    styleName: entry.styleName || '',
    notes: entry.notes || '',
    rawTag: entry.rawTag || '',
    finalPrompt: entry.finalPrompt || '',
    negativePrompt: entry.negativePrompt || '',
    error: entry.error || '',
  };
  cfg.logs.unshift(item);
  if (cfg.logs.length > MAX_GEN_LOGS) {
    cfg.logs.length = MAX_GEN_LOGS;
  }
  saveServerManifest(GEN_LOGS_MANIFEST, cfg.logs).catch(() => {});
  emitConfigChange('logs');
  return item;
}

export function clearGenLogs() {
  const cfg = getConfig();
  attachRuntimeLogsProperty(cfg, []);
  saveServerManifest(GEN_LOGS_MANIFEST, cfg.logs, { immediate: true }).catch(() => {});
  emitConfigChange('logs');
}

export function exportConfigJson({ includeLogs = false } = {}) {
  const cfg = getConfig();
  const clone = JSON.parse(JSON.stringify(cfg));
  if (clone.storage) {
    clone.storage.target = clone.storage.target === 'server' ? 'server' : 'browser';
    clone.storage.serverStorage = {};
  }
  if (includeLogs && Array.isArray(cfg.logs)) {
    clone.logs = [...cfg.logs];
  }
  return JSON.stringify(
    {
      format: CONFIG_EXPORT_FORMAT,
      schemaVersion: 2,
      exportedAt: new Date().toISOString(),
      data: clone,
    },
    null,
    2
  );
}

/**
 * 导出包含完整关联资源包（Vibe 预览图、原图、编码数据、画风封面、角色参考立绘）的全量备份 JSON
 * - 跨酒馆实例或换电脑导入时，所有 Vibe 预览图与参考图 100% 完整还原并直接写入酒馆存储空间
 */
export async function exportFullConfigBundleJson({ includeLogs = false } = {}) {
  const cfg = getConfig();
  await syncConfigAssetsToServer(cfg, { cleanBrowserCache: false }).catch(() => {});

  const clone = JSON.parse(JSON.stringify(cfg));
  if (clone.storage) {
    clone.storage.target = clone.storage.target === 'server' ? 'server' : 'browser';
    clone.storage.serverStorage = {};
  }
  if (includeLogs && Array.isArray(cfg.logs)) {
    clone.logs = [...cfg.logs];
  }

  const imageIds = new Set();
  const textIds = new Set();

  const vibeList = Array.isArray(clone.references?.vibeLibrary) ? clone.references.vibeLibrary : [];
  const liveVibes = Array.isArray(cfg.references?.vibeLibrary) ? cfg.references.vibeLibrary : [];

  for (let i = 0; i < vibeList.length; i++) {
    const v = vibeList[i];
    if (!v || typeof v !== 'object') continue;
    v.thumbnail = '';
    if (v.previewImageId) imageIds.add(v.previewImageId);
    if (v.imageId) imageIds.add(v.imageId);
    if (v.vibeDataId) textIds.add(v.vibeDataId);
    if (v.encodings && typeof v.encodings === 'object') {
      for (const tid of Object.values(v.encodings)) {
        if (tid) textIds.add(tid);
      }
    }
    if (!v.previewImageId && !v.imageId) {
      const liveItem = liveVibes[i] || v;
      const fallbackThumb = await resolveVibeItemThumbnail(liveItem).catch(() => null);
      if (fallbackThumb) {
        const synthId = `cfgimg_prev_${v.id}`;
        v.previewImageId = synthId;
        imageIds.add(synthId);
        await saveConfigImage(fallbackThumb, synthId).catch(() => {});
      }
    }
  }

  if (clone.styles?.presets && typeof clone.styles.presets === 'object') {
    for (const preset of Object.values(clone.styles.presets)) {
      if (preset?.previewImageId) imageIds.add(preset.previewImageId);
    }
  }

  if (Array.isArray(clone.characters?.items)) {
    for (const ch of clone.characters.items) {
      if (ch?.refImageId) imageIds.add(ch.refImageId);
    }
  }

  const assets = { images: {}, texts: {} };
  for (const imgId of imageIds) {
    const dataUrl = await getConfigImage(imgId).catch(() => null);
    if (dataUrl) assets.images[imgId] = dataUrl;
  }
  for (const txtId of textIds) {
    const txt = await getConfigText(txtId).catch(() => null);
    if (txt) assets.texts[txtId] = txt;
  }

  return JSON.stringify(
    {
      format: CONFIG_EXPORT_FORMAT,
      schemaVersion: 2,
      exportedAt: new Date().toISOString(),
      data: clone,
      assets,
    },
    null,
    2
  );
}

export async function importConfigJson(jsonText) {
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('JSON 格式不正确，请检查文件内容');
  }
  const isWrappedBundle =
    (parsed?.format === CONFIG_EXPORT_FORMAT || parsed?.format === LEGACY_CONFIG_EXPORT_FORMAT) &&
    isPlainObject(parsed.data);
  const payload = isWrappedBundle ? parsed.data : parsed;
  if (!isPlainObject(payload) || (!payload.general && !payload.novelai && !payload.styles)) {
    throw new Error('这份文件不是有效的绘梦配置备份');
  }

  // 先将备份包内附带的 Vibe 预览图、编码数据、画风封面与角色立绘还原写入酒馆正常存储空间
  const bundleAssets = isPlainObject(parsed?.assets) ? parsed.assets : null;
  if (bundleAssets) {
    if (isPlainObject(bundleAssets.images)) {
      for (const [id, dataUrl] of Object.entries(bundleAssets.images)) {
        if (id && typeof dataUrl === 'string' && dataUrl.length > 32) {
          await saveConfigImage(dataUrl, id).catch(() => {});
        }
      }
    }
    if (isPlainObject(bundleAssets.texts)) {
      for (const [id, txt] of Object.entries(bundleAssets.texts)) {
        if (id && (typeof txt === 'string' || isPlainObject(txt))) {
          const str = typeof txt === 'string' ? txt : JSON.stringify(txt);
          await saveConfigText(str, id).catch(() => {});
        }
      }
    }
  }

  const current = getConfig();
  const freshlyUploadedPaths = isPlainObject(current?.references?.assetPaths)
    ? { ...current.references.assetPaths }
    : {};
  const preservedLogs = Array.isArray(current.logs) ? current.logs : [];
  const incomingLogs = Array.isArray(payload.logs) && payload.logs.length > 0 ? payload.logs : preservedLogs;

  const merged = deepMergeDefaults(createDefaultConfig(), payload);
  delete merged.logs;
  merged.storage.target = merged.storage.target === 'server' ? 'server' : 'browser';
  merged.storage.serverStorage = {};
  merged.references.assetPaths = {
    ...(isPlainObject(merged.references?.assetPaths) ? merged.references.assetPaths : {}),
    ...freshlyUploadedPaths,
  };
  attachRuntimeLogsProperty(merged, incomingLogs);

  Object.defineProperty(merged, '__huimengHydrated', {
    value: true,
    enumerable: false,
    configurable: true,
  });

  const ctx = getStContext();
  ctx.extensionSettings[EXTENSION_ID] = merged;
  await syncConfigAssetsToServer(merged, { cleanBrowserCache: true }).catch(() => {});
  saveConfig('import', true);
  return merged;
}

function toBool(v, fallback = false) {
  if (v === true || v === 'true' || v === 1 || v === '1') return true;
  if (v === false || v === 'false' || v === 0 || v === '0') return false;
  return fallback;
}

function parseLegacyReplacements(legacy) {
  const list = [];
  const profileId = legacy.prompt_replace_id || '默认';
  const rawText = legacy.prompt_replace?.[profileId]?.text || '';
  if (typeof rawText !== 'string' || !rawText.trim()) return list;

  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const from = line.slice(0, eqIdx).trim();
    const right = line.slice(eqIdx + 1).trim();
    // 跳过旧版默认示例词
    if (/^触发词\d+$/.test(from)) continue;
    const pipeIdx = right.indexOf('|');
    if (pipeIdx !== -1) {
      const action = right.slice(0, pipeIdx).trim();
      const to = right.slice(pipeIdx + 1).trim();
      if (action === '替换' || action === '替换分角色') {
        list.push({ from, to, enabled: true });
      }
    } else if (right) {
      list.push({ from, to: right, enabled: true });
    }
  }
  return list;
}

/**
 * 一键从旧版 st-chatu8 导入配置（只读，绝不改动 extension_settings['st-chatu8']）
 */
export function getLegacyChatu8Settings() {
  const ctx = getStContext();
  const legacy = ctx.extensionSettings?.[LEGACY_EXTENSION_ID];
  return isPlainObject(legacy) ? legacy : null;
}

export function importFromLegacyChatu8() {
  const legacy = getLegacyChatu8Settings();
  if (!legacy) {
    throw new Error('未检测到旧版 st-chatu8 配置（请确认旧版插件曾在此酒馆保存过设置）');
  }

  const cfg = getConfig();
  const summary = [];

  // 1. NAI 账号与通道
  const legacyKey = typeof legacy.novelaiApi === 'string' ? legacy.novelaiApi.trim() : '';
  if (legacyKey && legacyKey !== '000000') {
    cfg.novelai.apiKey = legacyKey;
    summary.push('NAI Key');
  }
  if (legacy.client === 'jiuguan' || legacy.client === 'browser') {
    cfg.novelai.client = legacy.client;
  }
  if (legacy.novelaisite && legacy.novelaisite !== '官网') {
    cfg.novelai.siteMode = 'custom';
    if (legacy.novelaiOtherSite) cfg.novelai.customSiteUrl = String(legacy.novelaiOtherSite).trim();
  } else {
    cfg.novelai.siteMode = 'official';
  }

  // 2. NAI 模型参数与参数档案
  const mapLegacyProfile = (src) => ({
    ...createDefaultNaiProfile(),
    model: src.novelaimode || cfg.novelai.profiles[cfg.novelai.activeProfileId]?.model || 'nai-diffusion-4-5-full',
    width: Number(src.novelai_width) || 832,
    height: Number(src.novelai_height) || 1216,
    steps: Number(src.novelai_steps) || 28,
    scale: Number(src.nai3Scale) || 5,
    cfgRescale: Number(src.cfg_rescale) || 0,
    sampler: src.novelai_sampler || 'k_euler_ancestral',
    noiseSchedule: src.Schedule || 'karras',
    v5Schedule: src.novelai_v5_schedule || 'none',
    v5Effort: src.novelai_v5_effort || 'high',
    seed: Number(src.novelai_seed) || 0,
    aqtEnabled: src.AQT_novelai !== undefined ? Boolean(String(src.AQT_novelai).trim()) : true,
    ucpPreset: src.UCP_novelai || 'Heavy',
    addFurryDataset: toBool(src.addFurryDataset, false),
    sm: toBool(src.sm, true),
    smDyn: toBool(src.dyn, true),
    decrisper: toBool(src.nai3Deceisp, false),
    variety: toBool(src.nai3Variety, false),
    aiDefaultCoords: toBool(src.AI_use_coords, true),
    straightAlpha: toBool(src.novelai_straight_alpha, false),
  });

  let importedProfileCount = 0;
  if (isPlainObject(legacy.novelai_profiles) && Object.keys(legacy.novelai_profiles).length > 0) {
    for (const [name, prof] of Object.entries(legacy.novelai_profiles)) {
      if (!isPlainObject(prof)) continue;
      cfg.novelai.profiles[name] = mapLegacyProfile({ ...legacy, ...prof });
      importedProfileCount++;
    }
    if (legacy.novelai_profile_id && cfg.novelai.profiles[legacy.novelai_profile_id]) {
      cfg.novelai.activeProfileId = legacy.novelai_profile_id;
    }
  } else {
    cfg.novelai.profiles['默认'] = mapLegacyProfile(legacy);
    cfg.novelai.activeProfileId = '默认';
    importedProfileCount = 1;
  }
  summary.push(`${importedProfileCount} 套模型档案`);

  // 3. 画风预设
  let importedStyleCount = 0;
  if (isPlainObject(legacy.yushe)) {
    for (const [name, y] of Object.entries(legacy.yushe)) {
      if (!isPlainObject(y)) continue;
      cfg.styles.presets[name] = {
        fixedPrompt: String(y.fixedPrompt || ''),
        fixedPromptEnd: String(y.fixedPrompt_end || ''),
        negativePrompt: String(y.negativePrompt || ''),
        previewImageId: String(y.previewImageId || y.imageId || cfg.styles.presets[name]?.previewImageId || ''),
        group: String(y.group || cfg.styles.presets[name]?.group || '默认分组'),
      };
      importedStyleCount++;
    }
    if (legacy.yusheid_novelai && cfg.styles.presets[legacy.yusheid_novelai]) {
      cfg.styles.activePresetId = legacy.yusheid_novelai;
    }
    cfg.styles.randomEnabled = toBool(legacy.randomYushe, false);
    if (importedStyleCount > 0) summary.push(`${importedStyleCount} 套画风预设`);
  }

  // 4. 替换词
  const legacyReps = parseLegacyReplacements(legacy);
  if (legacyReps.length > 0) {
    const existingFrom = new Set(cfg.styles.replacements.map((r) => r.from));
    let added = 0;
    for (const r of legacyReps) {
      if (!existingFrom.has(r.from)) {
        cfg.styles.replacements.push(r);
        existingFrom.add(r.from);
        added++;
      }
    }
    if (added > 0) summary.push(`${added} 条词替换`);
  }

  // 5. 标记与基础显示设置
  if (typeof legacy.startTag === 'string' && legacy.startTag.trim()) {
    cfg.general.startTag = legacy.startTag;
  }
  if (typeof legacy.endTag === 'string' && legacy.endTag.trim()) {
    cfg.general.endTag = legacy.endTag;
  }
  if (['left', 'center', 'right'].includes(legacy.imageAlignment)) {
    cfg.general.imageAlign = legacy.imageAlignment;
  }
  if (['100', '75', '50', '25'].includes(String(legacy.imageSizeScale))) {
    cfg.general.imageScale = String(legacy.imageSizeScale);
  }
  cfg.general.collapseByDefault = toBool(legacy.collapseImage, cfg.general.collapseByDefault);
  cfg.general.pregenEnabled = toBool(legacy.enablePregen, cfg.general.pregenEnabled);
  cfg.general.aiAutoResolution = legacy.aiAutonomousResolution !== false && legacy.aiAutonomousResolution !== 'false';
  if (legacy.imageGenInterval !== undefined) {
    cfg.general.genIntervalMs = Math.max(0, Number(legacy.imageGenInterval) || 0);
  }
  cfg.general.autoGenerate = toBool(legacy.zidongdianji, cfg.general.autoGenerate);
  cfg.general.clickToPreview = toBool(legacy.clickToPreview, true);
  cfg.general.dblClickRegen = toBool(legacy.dbclike, true);
  summary.push('标记与显示习惯');

  // 6. 存储设置（继承旧版图片保存位置偏好，保留浏览器/酒馆服务端可选）
  if (legacy.jiuguanchucun === true || legacy.jiuguanchucun === 'true') {
    cfg.storage.target = 'server';
  }
  if (toBool(legacy.convertToJpegStorage, false) && cfg.storage.compressionMode === 'none') {
    cfg.storage.compressionMode = 'webp_hq';
    cfg.storage.convertToJpeg = true;
  }

  // 7. 尝试导入旧版角色预设（如有）
  let legacyCharCount = 0;
  const legacyCharContainers = [
    legacy.characters,
    legacy.characterPresets,
    legacy.character_presets,
    legacy.rolePresets,
    legacy.characterProfiles,
  ];
  const existingCharNames = new Set((cfg.characters.items || []).map((c) => String(c.name || '').trim().toLowerCase()));
  for (const container of legacyCharContainers) {
    const entries = Array.isArray(container)
      ? container.map((v) => [v?.name, v])
      : isPlainObject(container)
        ? Object.entries(container)
        : [];
    for (const [k, v] of entries) {
      if (!isPlainObject(v)) continue;
      const cName = String(v.name || k || '').trim();
      if (!cName || existingCharNames.has(cName.toLowerCase())) continue;
      const outfits = [];
      const rawOutfits = v.outfits || v.clothes || v.costumes;
      if (Array.isArray(rawOutfits)) {
        rawOutfits.forEach((o, i) =>
          outfits.push({
            id: `outfit_${Date.now()}_${legacyCharCount}_${i}`,
            name: String(o?.name || `服装 ${i + 1}`),
            prompt: String(o?.prompt || o?.tags || ''),
          })
        );
      } else if (isPlainObject(rawOutfits)) {
        Object.entries(rawOutfits).forEach(([oName, oVal], i) =>
          outfits.push({
            id: `outfit_${Date.now()}_${legacyCharCount}_${i}`,
            name: oName,
            prompt: typeof oVal === 'string' ? oVal : String(oVal?.prompt || oVal?.tags || ''),
          })
        );
      }
      if (outfits.length === 0) {
        outfits.push({
          id: `outfit_${Date.now()}_${legacyCharCount}_0`,
          name: '默认服装',
          prompt: String(v.clothing || ''),
        });
      }
      cfg.characters.items.push({
        id: `char_${Date.now()}_${legacyCharCount}`,
        name: cName,
        aliases: Array.isArray(v.aliases) ? v.aliases.join('|') : String(v.aliases || v.triggers || ''),
        enabled: v.enabled !== false,
        appearance: String(v.appearance || v.prompt || v.positivePrompt || v.features || ''),
        negativePrompt: String(v.negativePrompt || v.uc || ''),
        refImageId: String(v.imageId || v.avatarImageId || ''),
        bindToCharRef: false,
        activeOutfitId: outfits[0].id,
        outfits,
      });
      existingCharNames.add(cName.toLowerCase());
      legacyCharCount++;
    }
  }
  if (legacyCharCount > 0) {
    cfg.characters.enabled = true;
    summary.push(`${legacyCharCount} 个角色预设`);
  }

  // 8. 继承旧版 Vibe 画风参考预设与组合，并立即同步所有预览图与编码至酒馆正常存储空间
  const vibeRes = importLegacyVibes(legacy, cfg);
  if (vibeRes.importedCount > 0) {
    summary.push(`${vibeRes.importedCount} 条 Vibe 画风参考`);
  }

  saveConfig('legacy-import', true);
  syncConfigAssetsToServer(cfg, { cleanBrowserCache: false }).catch(() => {});
  return {
    importedSummary: summary.join('、'),
    legacyServerImageCount: isPlainObject(legacy.jiuguanStorage) ? Object.keys(legacy.jiuguanStorage).length : 0,
  };
}
