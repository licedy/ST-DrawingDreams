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
import { importLegacyCharacters } from './characters.js';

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
      pureMode: false, // 纯净模式：一键彻底屏蔽聊天内所有插图、折叠小条、生图按钮与配图栏，并暂停自动出图
      showPureModeQr: true, // 在酒馆快速回复（Quick Reply）中注册并显示「纯净模式」快捷按钮
      pureQrRegisteredOnce: false, // 已初始化挂载过原生「绘梦」快速回复集（后续尊重用户在酒馆 QR 面板中的排序/收纳调整）
      clickToPreview: true,
      dblClickRegen: true,
      showFab: true,
      fabSize: 46,
      fabOpacity: 0.9,
      fabEdgeDock: true,
      fabPos: { side: 'right', right: 14, bottom: 76 },
      panelSyncMode: false, // 电脑端侧栏同步分屏模式（左侧/右侧常驻停靠，聊天区同步可操作）
      panelSyncSide: 'left', // 'left' | 'right'
      panelSyncWidth: 440, // 侧栏宽度 px（340~720）
      scanIframes: false, // 扫描美化卡/状态栏 iframe 内生图标记（默认关闭以省去跨文档遍历开销，按需开启）
      legacyCompatScan: false, // 兼容旧版 <image> 跨格式标记与 st-chatu8 缓存查询（默认关闭以加速启动与扫描，按需开启）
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
      activeGroup: '__ALL__', // '__ALL__' = 全部分组，'__FAV__' = 收藏（虚拟筛选），或具体分组名
      groups: ['默认分组'],
      randomEnabled: false,
      randomFavoritesOnly: false, // 开启随机抽画风时，仅在已收藏画风内随机抽取
      autoPreviewFromGen: true, // 未手动设置预览图的画风，自动用最新出图作为预览（上传/推送后自动锁定不覆盖）
      organizerCols: 0, // 整理画风预览弹窗每排张数：0=自动，或 2/3/4/5/6/8/10
      auditTestPrompt: '1girl, 1boy, upper body, indoor, soft sunlight, detailed face', // 体检对比试画自定义测试词
      presets: {
        '默认': {
          fixedPrompt: '',
          fixedPromptEnd: '',
          negativePrompt: '',
          previewImageId: '',
          previewSource: '', // '' | 'auto' | 'manual'
          group: '默认分组',
          favorite: false,
        },
        '日系赛璐璐': {
          fixedPrompt: 'anime coloring, crisp lineart, vibrant lighting',
          fixedPromptEnd: 'detailed background, cinematic composition',
          negativePrompt: '3d, realistic, blurry background',
          previewImageId: '',
          previewSource: '',
          group: '默认分组',
          favorite: false,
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

/* ==================== 方案 / 画风 / Vibe / 角色手动保存快照与草稿管理 ==================== */
const committedSnapshots = new WeakMap();

function deepCloneSafe(val) {
  if (val === null || val === undefined || typeof val !== 'object') return val;
  try {
    return JSON.parse(JSON.stringify(val));
  } catch {
    return val;
  }
}

function canonicalizeProfile(raw) {
  return { ...createDefaultNaiProfile(), ...(isPlainObject(raw) ? deepCloneSafe(raw) : {}) };
}

function canonicalizeStylePreset(raw) {
  const s = isPlainObject(raw) ? raw : {};
  const ov = normalizeStyleVibeOverride(s.vibeOverride);
  // 若未启用画风专属 Vibe 且没有自定义项，规范化 groupId 避免默认空值误报脏状态
  const normOv =
    !ov.enabled && ov.items.length === 0 && ov.mode === 'group'
      ? { enabled: false, mode: 'group', groupId: '', normalizeStrength: true, items: [] }
      : {
          enabled: Boolean(ov.enabled),
          mode: ov.mode,
          groupId: String(ov.groupId || ''),
          normalizeStrength: ov.normalizeStrength !== false,
          items: ov.items.map((it) => ({
            vibeId: String(it.vibeId),
            enabled: it.enabled !== false,
            strength: Number((Number(it.strength) || 0.6).toFixed(2)),
          })),
        };
  return {
    fixedPrompt: String(s.fixedPrompt || ''),
    fixedPromptEnd: String(s.fixedPromptEnd || ''),
    negativePrompt: String(s.negativePrompt || ''),
    previewImageId: String(s.previewImageId || ''),
    previewSource:
      s.previewSource === 'auto'
        ? 'auto'
        : s.previewSource === 'manual'
          ? 'manual'
          : s.previewImageId
            ? 'manual'
            : '',
    group: String(s.group || '').trim() || '默认分组',
    favorite: Boolean(s.favorite),
    vibeOverride: normOv,
  };
}

function canonicalizeVibeGroup(raw) {
  const g = isPlainObject(raw) ? raw : {};
  return {
    name: String(g.name || ''),
    items: Array.isArray(g.items)
      ? g.items
          .filter((it) => it && typeof it === 'object' && it.vibeId)
          .map((it) => ({
            vibeId: String(it.vibeId),
            enabled: it.enabled !== false,
            strength: Number((Number(it.strength) || 0.6).toFixed(2)),
          }))
      : [],
  };
}

function canonicalizeCharacter(raw) {
  const c = isPlainObject(raw) ? raw : {};
  return {
    id: String(c.id || ''),
    name: String(c.name || ''),
    aliases: String(c.aliases || ''),
    enabled: c.enabled !== false,
    appearance: String(c.appearance || ''),
    negativePrompt: String(c.negativePrompt || ''),
    refImageId: String(c.refImageId || ''),
    bindToCharRef: Boolean(c.bindToCharRef),
    activeOutfitId: String(c.activeOutfitId || ''),
    outfits: Array.isArray(c.outfits)
      ? c.outfits.map((o) => ({
          id: String(o?.id || ''),
          name: String(o?.name || ''),
          prompt: String(o?.prompt || ''),
        }))
      : [],
  };
}

function captureVibeSingleSnapshot(cfg) {
  const ref = cfg?.references || {};
  const defaultStrengths = {};
  const allEnabledMap = {};
  if (Array.isArray(ref.vibeLibrary)) {
    for (const f of ref.vibeLibrary) {
      if (!f || !f.id) continue;
      const ds = Number(f.defaultStrength);
      defaultStrengths[f.id] = Number.isFinite(ds) && ds > 0 ? Number(ds.toFixed(2)) : 0.6;
      allEnabledMap[f.id] = f.allEnabled !== false;
    }
  }
  const sv = Number(ref.singleVibeStrength);
  return {
    singleVibeStrength: Number.isFinite(sv) && sv > 0 ? Number(sv.toFixed(2)) : 0.6,
    defaultStrengths,
    allEnabledMap,
  };
}

function buildSnapshotFromConfig(cfg) {
  const snap = {
    profiles: {},
    styles: {},
    vibeGroups: {},
    vibeSingle: captureVibeSingleSnapshot(cfg),
    characters: {},
  };
  if (isPlainObject(cfg?.novelai?.profiles)) {
    for (const [id, p] of Object.entries(cfg.novelai.profiles)) {
      snap.profiles[id] = deepCloneSafe(p);
    }
  }
  if (isPlainObject(cfg?.styles?.presets)) {
    for (const [id, p] of Object.entries(cfg.styles.presets)) {
      snap.styles[id] = deepCloneSafe(p);
    }
  }
  if (isPlainObject(cfg?.references?.vibeGroups)) {
    for (const [id, g] of Object.entries(cfg.references.vibeGroups)) {
      snap.vibeGroups[id] = deepCloneSafe(g);
    }
  }
  if (Array.isArray(cfg?.characters?.items)) {
    for (const ch of cfg.characters.items) {
      if (ch && ch.id) {
        snap.characters[ch.id] = deepCloneSafe(ch);
      }
    }
  }
  return snap;
}

function getOrInitSnapshot(cfg) {
  if (!cfg || typeof cfg !== 'object') return null;
  let snap = committedSnapshots.get(cfg);
  if (!snap) {
    snap = buildSnapshotFromConfig(cfg);
    committedSnapshots.set(cfg, snap);
  }
  return snap;
}

function buildCommittedSerializableConfig(cfg) {
  const out = { ...cfg };
  const snap = committedSnapshots.get(cfg);
  if (!snap) return out;

  if (isPlainObject(cfg.novelai)) {
    const nextNovelai = { ...cfg.novelai };
    if (isPlainObject(cfg.novelai.profiles) && isPlainObject(snap.profiles)) {
      const nextProfiles = { ...cfg.novelai.profiles };
      for (const id of Object.keys(nextProfiles)) {
        if (Object.prototype.hasOwnProperty.call(snap.profiles, id)) {
          nextProfiles[id] = snap.profiles[id];
        }
      }
      nextNovelai.profiles = nextProfiles;
    }
    out.novelai = nextNovelai;
  }

  if (isPlainObject(cfg.styles)) {
    const nextStyles = { ...cfg.styles };
    if (isPlainObject(cfg.styles.presets) && isPlainObject(snap.styles)) {
      const nextPresets = { ...cfg.styles.presets };
      for (const id of Object.keys(nextPresets)) {
        if (Object.prototype.hasOwnProperty.call(snap.styles, id)) {
          nextPresets[id] = snap.styles[id];
        }
      }
      nextStyles.presets = nextPresets;
    }
    out.styles = nextStyles;
  }

  if (isPlainObject(cfg.references)) {
    const nextRef = { ...cfg.references };
    if (isPlainObject(cfg.references.vibeGroups) && isPlainObject(snap.vibeGroups)) {
      const nextGroups = { ...cfg.references.vibeGroups };
      for (const id of Object.keys(nextGroups)) {
        if (Object.prototype.hasOwnProperty.call(snap.vibeGroups, id)) {
          nextGroups[id] = snap.vibeGroups[id];
        }
      }
      nextRef.vibeGroups = nextGroups;
    }
    if (isPlainObject(snap.vibeSingle)) {
      if (snap.vibeSingle.singleVibeStrength !== undefined) {
        nextRef.singleVibeStrength = snap.vibeSingle.singleVibeStrength;
      }
      if (Array.isArray(cfg.references.vibeLibrary)) {
        nextRef.vibeLibrary = cfg.references.vibeLibrary.map((f) => {
          if (!f || !f.id) return f;
          const hasDs = Object.prototype.hasOwnProperty.call(snap.vibeSingle.defaultStrengths, f.id);
          const hasAe = Object.prototype.hasOwnProperty.call(snap.vibeSingle.allEnabledMap, f.id);
          if (!hasDs && !hasAe) return f;
          return {
            ...f,
            ...(hasDs ? { defaultStrength: snap.vibeSingle.defaultStrengths[f.id] } : {}),
            ...(hasAe ? { allEnabled: snap.vibeSingle.allEnabledMap[f.id] } : {}),
          };
        });
      }
    }
    out.references = nextRef;
  }

  if (isPlainObject(cfg.characters)) {
    const nextChars = { ...cfg.characters };
    if (Array.isArray(cfg.characters.items) && isPlainObject(snap.characters)) {
      nextChars.items = cfg.characters.items.map((item) =>
        item?.id && Object.prototype.hasOwnProperty.call(snap.characters, item.id)
          ? snap.characters[item.id]
          : item
      );
    }
    out.characters = nextChars;
  }

  return out;
}

function attachCommittedConfigSerializer(cfg) {
  if (!cfg || typeof cfg !== 'object') return cfg;
  committedSnapshots.set(cfg, buildSnapshotFromConfig(cfg));
  Object.defineProperty(cfg, 'toJSON', {
    value() {
      return buildCommittedSerializableConfig(this);
    },
    enumerable: false,
    configurable: true,
    writable: true,
  });
  return cfg;
}

export function refreshAllPresetBaselines(cfg = getConfig()) {
  if (!cfg || typeof cfg !== 'object') return;
  committedSnapshots.set(cfg, buildSnapshotFromConfig(cfg));
}

export function isPresetDirty(scope, id = '', cfg = getConfig()) {
  const snap = getOrInitSnapshot(cfg);
  if (!snap) return false;

  if (scope === 'profile') {
    const live = cfg?.novelai?.profiles?.[id];
    const base = snap.profiles?.[id];
    if (!live || !base) return false;
    return JSON.stringify(canonicalizeProfile(live)) !== JSON.stringify(canonicalizeProfile(base));
  }
  if (scope === 'style') {
    const live = cfg?.styles?.presets?.[id];
    const base = snap.styles?.[id];
    if (!live || !base) return false;
    return JSON.stringify(canonicalizeStylePreset(live)) !== JSON.stringify(canonicalizeStylePreset(base));
  }
  if (scope === 'vibeGroup') {
    const live = cfg?.references?.vibeGroups?.[id];
    const base = snap.vibeGroups?.[id];
    if (!live || !base) return false;
    return JSON.stringify(canonicalizeVibeGroup(live)) !== JSON.stringify(canonicalizeVibeGroup(base));
  }
  if (scope === 'vibeSingle') {
    const ref = cfg?.references || {};
    const curVal = Number((Number(ref.singleVibeStrength) || 0.6).toFixed(2));
    const baseVal = Number((Number(snap.vibeSingle?.singleVibeStrength) || 0.6).toFixed(2));
    return curVal !== baseVal;
  }
  if (scope === 'vibeAll') {
    const lib = Array.isArray(cfg?.references?.vibeLibrary) ? cfg.references.vibeLibrary : [];
    const baseMap = snap.vibeSingle || { defaultStrengths: {}, allEnabledMap: {} };
    for (const f of lib) {
      if (!f || !f.id) continue;
      if (!Object.prototype.hasOwnProperty.call(baseMap.defaultStrengths, f.id)) continue;
      const curStr = Number((Number(f.defaultStrength) || 0.6).toFixed(2));
      const baseStr = Number((Number(baseMap.defaultStrengths[f.id]) || 0.6).toFixed(2));
      if (curStr !== baseStr) return true;
      const curEn = f.allEnabled !== false;
      const baseEn = baseMap.allEnabledMap[f.id] !== false;
      if (curEn !== baseEn) return true;
    }
    return false;
  }
  if (scope === 'character') {
    const live = Array.isArray(cfg?.characters?.items) ? cfg.characters.items.find((c) => c && c.id === id) : null;
    const base = snap.characters?.[id];
    if (!live || !base) return false;
    return JSON.stringify(canonicalizeCharacter(live)) !== JSON.stringify(canonicalizeCharacter(base));
  }
  return false;
}

export function syncPresetBaselineOnly(scope, id = '', cfg = getConfig()) {
  const snap = getOrInitSnapshot(cfg);
  if (!snap) return;

  if (scope === 'profile') {
    if (cfg?.novelai?.profiles?.[id]) {
      snap.profiles[id] = deepCloneSafe(cfg.novelai.profiles[id]);
    }
  } else if (scope === 'style') {
    if (cfg?.styles?.presets?.[id]) {
      snap.styles[id] = deepCloneSafe(cfg.styles.presets[id]);
    }
  } else if (scope === 'vibeGroup') {
    if (cfg?.references?.vibeGroups?.[id]) {
      snap.vibeGroups[id] = deepCloneSafe(cfg.references.vibeGroups[id]);
    }
  } else if (scope === 'vibeSingle' || scope === 'vibeAll') {
    snap.vibeSingle = captureVibeSingleSnapshot(cfg);
  } else if (scope === 'character') {
    const live = Array.isArray(cfg?.characters?.items) ? cfg.characters.items.find((c) => c && c.id === id) : null;
    if (live) {
      snap.characters[id] = deepCloneSafe(live);
    }
  }
}

export function commitPresetSnapshot(scope, id = '', cfg = getConfig()) {
  syncPresetBaselineOnly(scope, id, cfg);
  saveConfig(`${scope}-save`, true);
}

export function revertPresetDraft(scope, id = '', cfg = getConfig()) {
  const snap = getOrInitSnapshot(cfg);
  if (!snap) return false;

  if (scope === 'profile') {
    if (!Object.prototype.hasOwnProperty.call(snap.profiles, id)) return false;
    cfg.novelai.profiles[id] = deepCloneSafe(snap.profiles[id]);
    emitConfigChange('profile-revert');
    return true;
  }
  if (scope === 'style') {
    if (!Object.prototype.hasOwnProperty.call(snap.styles, id)) return false;
    cfg.styles.presets[id] = deepCloneSafe(snap.styles[id]);
    emitConfigChange('style-revert');
    return true;
  }
  if (scope === 'vibeGroup') {
    if (!Object.prototype.hasOwnProperty.call(snap.vibeGroups, id)) return false;
    cfg.references.vibeGroups[id] = deepCloneSafe(snap.vibeGroups[id]);
    emitConfigChange('vibe-group-revert');
    return true;
  }
  if (scope === 'vibeSingle') {
    const ref = cfg.references;
    if (!ref || !snap.vibeSingle) return false;
    ref.singleVibeStrength = snap.vibeSingle.singleVibeStrength;
    if (ref.activeSingleVibeId && Array.isArray(ref.vibeLibrary)) {
      const target = ref.vibeLibrary.find((f) => f && f.id === ref.activeSingleVibeId);
      if (target && Object.prototype.hasOwnProperty.call(snap.vibeSingle.defaultStrengths, target.id)) {
        target.defaultStrength = snap.vibeSingle.defaultStrengths[target.id];
      }
    }
    emitConfigChange('vibe-single-revert');
    return true;
  }
  if (scope === 'vibeAll') {
    const lib = Array.isArray(cfg?.references?.vibeLibrary) ? cfg.references.vibeLibrary : [];
    const baseMap = snap.vibeSingle;
    if (!baseMap) return false;
    for (const f of lib) {
      if (!f || !f.id) continue;
      if (Object.prototype.hasOwnProperty.call(baseMap.defaultStrengths, f.id)) {
        f.defaultStrength = baseMap.defaultStrengths[f.id];
      }
      if (Object.prototype.hasOwnProperty.call(baseMap.allEnabledMap, f.id)) {
        f.allEnabled = baseMap.allEnabledMap[f.id];
      }
    }
    emitConfigChange('vibe-all-revert');
    return true;
  }
  if (scope === 'character') {
    if (!Object.prototype.hasOwnProperty.call(snap.characters, id) || !Array.isArray(cfg?.characters?.items)) {
      return false;
    }
    const idx = cfg.characters.items.findIndex((c) => c && c.id === id);
    if (idx < 0) return false;
    cfg.characters.items[idx] = deepCloneSafe(snap.characters[id]);
    emitConfigChange('character-revert');
    return true;
  }
  return false;
}

export function renamePresetBaseline(scope, oldId, newId, cfg = getConfig()) {
  const snap = getOrInitSnapshot(cfg);
  if (!snap || !oldId || !newId || oldId === newId) return;
  const bucket =
    scope === 'profile'
      ? snap.profiles
      : scope === 'style'
        ? snap.styles
        : scope === 'vibeGroup'
          ? snap.vibeGroups
          : null;
  if (!bucket) return;
  if (Object.prototype.hasOwnProperty.call(bucket, oldId)) {
    bucket[newId] = bucket[oldId];
    if (scope === 'vibeGroup' && bucket[newId]) {
      bucket[newId].name = newId;
    }
    delete bucket[oldId];
  } else {
    syncPresetBaselineOnly(scope, newId, cfg);
  }
}

export function deletePresetBaseline(scope, id, cfg = getConfig()) {
  const snap = getOrInitSnapshot(cfg);
  if (!snap || !id) return;
  if (scope === 'profile') delete snap.profiles[id];
  else if (scope === 'style') delete snap.styles[id];
  else if (scope === 'vibeGroup') delete snap.vibeGroups[id];
  else if (scope === 'character') delete snap.characters[id];
}

export function syncPresetAssetFieldToBaseline(scope, id, field, value, cfg = getConfig()) {
  const snap = getOrInitSnapshot(cfg);
  if (!snap || !id || !field) return;
  if (scope === 'style') {
    if (!snap.styles[id] && cfg?.styles?.presets?.[id]) {
      snap.styles[id] = deepCloneSafe(cfg.styles.presets[id]);
    }
    if (snap.styles[id]) {
      snap.styles[id][field] = value;
    }
  } else if (scope === 'character') {
    if (!snap.characters[id]) {
      const live = Array.isArray(cfg?.characters?.items) ? cfg.characters.items.find((c) => c && c.id === id) : null;
      if (live) snap.characters[id] = deepCloneSafe(live);
    }
    if (snap.characters[id]) {
      snap.characters[id][field] = value;
    }
  }
}

export function syncStyleGroupRenameToBaseline(oldGroupName, newGroupName, cfg = getConfig()) {
  const snap = getOrInitSnapshot(cfg);
  if (!snap?.styles) return;
  for (const preset of Object.values(snap.styles)) {
    if (preset && preset.group === oldGroupName) {
      preset.group = newGroupName;
    }
  }
}

export function syncStyleVibeGroupRefToBaseline(oldGroupName, nextGroupName, cfg = getConfig()) {
  const snap = getOrInitSnapshot(cfg);
  if (!snap?.styles) return;
  for (const preset of Object.values(snap.styles)) {
    if (preset?.vibeOverride?.groupId === oldGroupName) {
      preset.vibeOverride.groupId = nextGroupName;
    }
  }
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
      attachCommittedConfigSerializer(fresh);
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
    merged.general.scanIframes = Boolean(merged.general.scanIframes);
    merged.general.legacyCompatScan = Boolean(merged.general.legacyCompatScan);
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
    attachCommittedConfigSerializer(merged);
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

export function setPureMode(nextVal, cfg = getConfig()) {
  const target = Boolean(nextVal);
  if (Boolean(cfg?.general?.pureMode) === target) return target;
  cfg.general.pureMode = target;
  saveConfig('pure-mode', true);
  return target;
}

export function togglePureMode(cfg = getConfig()) {
  return setPureMode(!cfg?.general?.pureMode, cfg);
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
export const STYLE_FAV_GROUP = '__FAV__';

export function renameObjectKeyInPlace(obj, oldKey, newKey) {
  if (!obj || typeof obj !== 'object' || oldKey === newKey || !(oldKey in obj)) return;
  const entries = Object.entries(obj);
  for (const k of Object.keys(obj)) delete obj[k];
  for (const [k, v] of entries) {
    obj[k === oldKey ? newKey : k] = v;
  }
}

export function ensureStyleGroups(cfg = getConfig()) {
  if (!cfg.styles || typeof cfg.styles !== 'object') {
    cfg.styles = createDefaultConfig().styles;
  }
  if (!cfg.styles.presets || typeof cfg.styles.presets !== 'object') {
    cfg.styles.presets = {
      默认: { fixedPrompt: '', fixedPromptEnd: '', negativePrompt: '', previewImageId: '', group: '默认分组', favorite: false },
    };
  }
  if (!Array.isArray(cfg.styles.groups)) {
    cfg.styles.groups = ['默认分组'];
  }
  // 清洗空白与重复分组名，保留用户顺序；仅在完全为空时兜底「默认分组」，不再强行把改过名的默认分组重新塞回
  const cleanedGroups = [];
  for (const rawG of cfg.styles.groups) {
    const g = String(rawG || '').trim();
    if (!g || g === STYLE_ALL_GROUP || g === STYLE_FAV_GROUP) continue;
    if (!cleanedGroups.includes(g)) cleanedGroups.push(g);
  }
  if (cleanedGroups.length === 0) {
    cleanedGroups.push('默认分组');
  }
  cfg.styles.groups = cleanedGroups;
  const fallbackGroup = cfg.styles.groups[0] || '默认分组';

  for (const preset of Object.values(cfg.styles.presets)) {
    if (!preset || typeof preset !== 'object') continue;
    const rawGroup = String(preset.group || '').trim();
    const g = rawGroup && rawGroup !== STYLE_ALL_GROUP && rawGroup !== STYLE_FAV_GROUP ? rawGroup : fallbackGroup;
    preset.group = g;
    if (preset.favorite === undefined) preset.favorite = false;
    else preset.favorite = Boolean(preset.favorite);
    if (!cfg.styles.groups.includes(g)) {
      cfg.styles.groups.push(g);
    }
  }

  if (
    !cfg.styles.activeGroup ||
    (cfg.styles.activeGroup !== STYLE_ALL_GROUP &&
      cfg.styles.activeGroup !== STYLE_FAV_GROUP &&
      !cfg.styles.groups.includes(cfg.styles.activeGroup))
  ) {
    cfg.styles.activeGroup = STYLE_ALL_GROUP;
  }

  return {
    groups: cfg.styles.groups,
    activeGroup: cfg.styles.activeGroup,
  };
}

export function getStylePresetNamesByGroup(groupFilter = STYLE_ALL_GROUP, cfg = getConfig()) {
  const { groups } = ensureStyleGroups(cfg);
  const fallbackGroup = groups[0] || '默认分组';
  const presets = cfg.styles.presets || {};
  const allNames = Object.keys(presets);
  if (!groupFilter || groupFilter === STYLE_ALL_GROUP) return allNames;
  if (groupFilter === STYLE_FAV_GROUP) {
    return allNames.filter((name) => Boolean(presets[name]?.favorite));
  }
  return allNames.filter((name) => (presets[name]?.group || fallbackGroup) === groupFilter);
}

export function getFavoriteStylePresetNames(cfg = getConfig()) {
  return getStylePresetNamesByGroup(STYLE_FAV_GROUP, cfg);
}

export function toggleStyleFavorite(styleName, cfg = getConfig()) {
  const preset = cfg?.styles?.presets?.[styleName];
  if (!preset) return false;
  const next = !Boolean(preset.favorite);
  preset.favorite = next;
  syncPresetAssetFieldToBaseline('style', styleName, 'favorite', next, cfg);
  saveConfig('styles', true);
  return next;
}

export function renameStyleGroupInConfig(oldName, newName, cfg = getConfig()) {
  ensureStyleGroups(cfg);
  const cleanOld = String(oldName || '').trim();
  const cleanNew = String(newName || '').trim().slice(0, 20);
  if (!cleanNew || cleanNew === STYLE_ALL_GROUP || cleanNew === STYLE_FAV_GROUP || cleanNew === '全部分组' || cleanNew === '收藏') {
    return { ok: false, error: '请输入有效的分组名称（不可与内置视图重名）' };
  }
  if (!cleanOld || !cfg.styles.groups.includes(cleanOld)) {
    return { ok: false, error: '未找到要改名的分组' };
  }
  if (cleanNew === cleanOld) {
    return { ok: true, unchanged: true, name: cleanOld };
  }
  if (cfg.styles.groups.includes(cleanNew)) {
    return { ok: false, error: '目标分组名已存在，请换个名字' };
  }
  cfg.styles.groups = cfg.styles.groups.map((g) => (g === cleanOld ? cleanNew : g));
  Object.values(cfg.styles.presets).forEach((p) => {
    if (p && p.group === cleanOld) p.group = cleanNew;
  });
  syncStyleGroupRenameToBaseline(cleanOld, cleanNew, cfg);
  if (cfg.styles.activeGroup === cleanOld) {
    cfg.styles.activeGroup = cleanNew;
  }
  saveConfig('styles', true);
  return { ok: true, name: cleanNew };
}

export function renameStylePresetInConfig(oldName, newName, cfg = getConfig()) {
  const cleanOld = String(oldName || '').trim();
  const cleanNew = String(newName || '').trim();
  if (!cleanNew) return { ok: false, error: '请先输入画风名称' };
  if (!cleanOld || !Object.prototype.hasOwnProperty.call(cfg?.styles?.presets || {}, cleanOld)) {
    return { ok: false, error: '未找到要改名的画风预设' };
  }
  if (cleanNew === cleanOld) {
    return { ok: true, unchanged: true, name: cleanOld };
  }
  if (Object.prototype.hasOwnProperty.call(cfg.styles.presets, cleanNew)) {
    return { ok: false, error: '已有同名画风，请换个名字' };
  }
  renameObjectKeyInPlace(cfg.styles.presets, cleanOld, cleanNew);
  renamePresetBaseline('style', cleanOld, cleanNew, cfg);
  if (cfg.styles.activePresetId === cleanOld) {
    cfg.styles.activePresetId = cleanNew;
  }
  if (Array.isArray(cfg.triggers?.rules)) {
    cfg.triggers.rules.forEach((rule) => {
      if (!rule) return;
      if ((rule.action === 'switch_style' || !rule.action) && rule.value === cleanOld) {
        rule.value = cleanNew;
      }
      if (rule.stylePresetId === cleanOld) {
        rule.value = cleanNew;
        delete rule.stylePresetId;
      }
    });
  }
  saveConfig('styles', true);
  return { ok: true, name: cleanNew };
}

export function getActiveStylePreset(cfg = getConfig()) {
  const { groups } = ensureStyleGroups(cfg);
  const fallbackGroup = groups[0] || '默认分组';
  const id = cfg.styles.activePresetId;
  if (!cfg.styles.presets[id]) {
    const first = Object.keys(cfg.styles.presets)[0] || '默认';
    if (!cfg.styles.presets[first]) {
      cfg.styles.presets[first] = { fixedPrompt: '', fixedPromptEnd: '', negativePrompt: '', previewImageId: '', group: fallbackGroup, favorite: false };
    }
    cfg.styles.activePresetId = first;
  }
  return {
    id: cfg.styles.activePresetId,
    preset: cfg.styles.presets[cfg.styles.activePresetId],
  };
}

export function pickEffectiveStylePreset(cfg = getConfig()) {
  const presets = cfg.styles.presets || {};
  const keys = Object.keys(presets);
  if (keys.length === 0) {
    return {
      id: '默认',
      isRandom: false,
      preset: { fixedPrompt: '', fixedPromptEnd: '', negativePrompt: '' },
    };
  }
  if (cfg.styles.randomEnabled) {
    if (cfg.styles.randomFavoritesOnly) {
      const favKeys = keys.filter((k) => Boolean(presets[k]?.favorite));
      if (favKeys.length > 0) {
        const pickedId =
          favKeys.length > 1 ? favKeys[Math.floor(Math.random() * favKeys.length)] : favKeys[0];
        return {
          id: pickedId,
          isRandom: true,
          isFavoriteRandom: true,
          preset: presets[pickedId],
        };
      }
      // 暂无收藏时稳妥回退当前选中的画风，不误抽未收藏画风
      const active = getActiveStylePreset(cfg);
      return { id: active.id, isRandom: false, preset: active.preset };
    }
    if (keys.length > 1) {
      const pickedId = keys[Math.floor(Math.random() * keys.length)];
      return {
        id: pickedId,
        isRandom: true,
        preset: presets[pickedId],
      };
    }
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
    if (isPlainObject(parsed?.entries)) {
      throw new Error('这是酒馆世界书文件，请在酒馆顶栏「世界书 → 导入」中导入');
    }
    throw new Error('这份文件不是有效的绘梦配置备份');
  }

  // 先将备份包内附带的 Vibe 预览图、编码数据、画风封面与角色立绘还原写入酒馆正常存储空间
  const bundleAssets = isPlainObject(parsed?.assets) ? parsed.assets : null;
  const uploadedAssetIds = new Set();
  if (bundleAssets) {
    if (isPlainObject(bundleAssets.images)) {
      for (const [id, dataUrl] of Object.entries(bundleAssets.images)) {
        if (id && typeof dataUrl === 'string' && dataUrl.length > 32) {
          const savedId = await saveConfigImage(dataUrl, id).catch(() => '');
          if (savedId) uploadedAssetIds.add(savedId);
        }
      }
    }
    if (isPlainObject(bundleAssets.texts)) {
      for (const [id, txt] of Object.entries(bundleAssets.texts)) {
        if (id && (typeof txt === 'string' || isPlainObject(txt))) {
          const str = typeof txt === 'string' ? txt : JSON.stringify(txt);
          const savedId = await saveConfigText(str, id).catch(() => '');
          if (savedId) uploadedAssetIds.add(savedId);
        }
      }
    }
  }

  const current = getConfig();
  const prevAssetPaths = isPlainObject(current?.references?.assetPaths)
    ? { ...current.references.assetPaths }
    : {};
  const uploadedBundlePaths = {};
  for (const id of uploadedAssetIds) {
    if (prevAssetPaths[id]) {
      uploadedBundlePaths[id] = prevAssetPaths[id];
    }
  }
  const preservedLogs = Array.isArray(current.logs) ? current.logs : [];
  const incomingLogs = Array.isArray(payload.logs) && payload.logs.length > 0 ? payload.logs : preservedLogs;

  const merged = deepMergeDefaults(createDefaultConfig(), payload);
  delete merged.logs;
  merged.storage.target = merged.storage.target === 'server' ? 'server' : 'browser';
  merged.storage.serverStorage = {};
  merged.references.assetPaths = {
    ...prevAssetPaths,
    ...(isPlainObject(merged.references?.assetPaths) ? merged.references.assetPaths : {}),
    ...uploadedBundlePaths,
  };
  attachRuntimeLogsProperty(merged, incomingLogs);

  Object.defineProperty(merged, '__huimengHydrated', {
    value: true,
    enumerable: false,
    configurable: true,
  });

  const ctx = getStContext();
  attachCommittedConfigSerializer(merged);
  ctx.extensionSettings[EXTENSION_ID] = merged;
  await syncConfigAssetsToServer(merged, { cleanBrowserCache: true }).catch(() => {});
  refreshAllPresetBaselines(merged);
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
  cfg.general.legacyCompatScan = true;
  summary.push('标记与显示习惯');

  // 6. 存储设置（继承旧版图片保存位置偏好，保留浏览器/酒馆服务端可选）
  if (legacy.jiuguanchucun === true || legacy.jiuguanchucun === 'true') {
    cfg.storage.target = 'server';
  }
  if (toBool(legacy.convertToJpegStorage, false) && cfg.storage.compressionMode === 'none') {
    cfg.storage.compressionMode = 'webp_hq';
    cfg.storage.convertToJpeg = true;
  }

  // 7. 尝试导入旧版角色预设（统一复用 importLegacyCharacters：空服装默认不锁定，有服装才锁定）
  const legacyCharCount = importLegacyCharacters(legacy, cfg);
  if (legacyCharCount > 0) {
    summary.push(`${legacyCharCount} 个角色预设`);
  }

  // 8. 继承旧版 Vibe 画风参考预设与组合，并立即同步所有预览图与编码至酒馆正常存储空间
  const vibeRes = importLegacyVibes(legacy, cfg);
  if (vibeRes.importedCount > 0) {
    summary.push(`${vibeRes.importedCount} 条 Vibe 画风参考`);
  }

  refreshAllPresetBaselines(cfg);
  saveConfig('legacy-import', true);
  syncConfigAssetsToServer(cfg, { cleanBrowserCache: false }).catch(() => {});
  return {
    importedSummary: summary.join('、'),
    legacyServerImageCount: isPlainObject(legacy.jiuguanStorage) ? Object.keys(legacy.jiuguanStorage).length : 0,
  };
}
