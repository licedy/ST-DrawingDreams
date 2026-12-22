/**
 * 「绘梦」NovelAI 文生图核心引擎
 * - 严格核对原版 /index.js L89599-91045，完整支持 NAI v3 / v4 / v4.5 / v5
 * - 支持浏览器直连与酒馆后端代理切换、一键测试连接（含会员等级与额度）
 * - 支持多套参数档案、画风预设与随机抽画风、两列式词替换、AI 自主横竖图、串行排队与间隔控制
 */

import { getStContext } from './stBridge.js';
import {
  getConfig,
  getActiveNaiProfile,
  pickEffectiveStylePreset,
  appendGenLog,
  saveConfig,
  syncPresetAssetFieldToBaseline,
} from './config.js';
import { extractImageBase64FromResponse } from './zip.js';
import { saveImageToCache, normalizeTagForKey } from './storage.js';
import { expandCharacterPrompts, parseMultiCharacterPrompt, parseParenthesizedCharacterBlocks } from './characters.js';
import { applyPromptTriggers } from './triggers.js';
import {
  resolveVibePayloadForModel,
  resolveDirectorRefPayloadForModel,
  getActiveVibeList,
  isVibeActiveForStyle,
  saveConfigImage,
} from './references.js';

export const NAI_MODELS = [
  { id: 'nai-diffusion-5-full', label: 'NAI V5 Full（最新主力）', family: 'v5' },
  { id: 'nai-diffusion-5-curated', label: 'NAI V5 Curated（清新精选）', family: 'v5' },
  { id: 'nai-diffusion-4-5-full', label: 'NAI V4.5 Full（稳定常用）', family: 'v45' },
  { id: 'nai-diffusion-4-5-curated', label: 'NAI V4.5 Curated（精选）', family: 'v45' },
  { id: 'nai-diffusion-4-full', label: 'NAI V4 Full', family: 'v4' },
  { id: 'nai-diffusion-4-curated-preview', label: 'NAI V4 Curated', family: 'v4' },
  { id: 'nai-diffusion-3', label: 'NAI V3 Anime（经典）', family: 'v3' },
];

export const NAI_SAMPLERS = [
  { id: 'k_euler_ancestral', label: 'Euler Ancestral（推荐）' },
  { id: 'k_euler', label: 'Euler' },
  { id: 'k_dpmpp_2s_ancestral', label: 'DPM++ 2S Ancestral' },
  { id: 'k_dpmpp_2m_sde', label: 'DPM++ 2M SDE' },
  { id: 'k_dpmpp_2m', label: 'DPM++ 2M' },
  { id: 'k_dpmpp_sde', label: 'DPM++ SDE' },
  { id: 'ddim_v3', label: 'DDIM v3（仅 V3/V4）' },
];

export const NAI_SCHEDULES = [
  { id: 'karras', label: 'Karras（推荐）' },
  { id: 'native', label: 'Native' },
  { id: 'exponential', label: 'Exponential' },
  { id: 'polyexponential', label: 'Polyexponential' },
];

export const NAI_V5_SCHEDULES = [
  { id: 'none', label: '自动（不发送，推荐）' },
  { id: 'karras', label: 'Karras' },
  { id: 'exponential', label: 'Exponential' },
  { id: 'polyexponential', label: 'Polyexponential' },
];

export const NAI_UCP_PRESETS = [
  { id: 'Heavy', label: '重度防崩（Heavy）' },
  { id: 'Light', label: '轻度防崩（Light）' },
  { id: 'Human Focus', label: '人物特化（Human Focus）' },
  { id: 'Furry Focus', label: '兽人特化（Furry Focus）' },
  { id: 'None', label: '关闭内置负词（None）' },
];

export const NAI_SIZE_PRESETS = [
  { label: '竖图 832×1216', w: 832, h: 1216 },
  { label: '横图 1216×832', w: 1216, h: 832 },
  { label: '方图 1024×1024', w: 1024, h: 1024 },
  { label: '大竖图 1024×1536', w: 1024, h: 1536 },
  { label: '大横图 1536×1024', w: 1536, h: 1024 },
];

const REFERENCE_PIXEL_COUNT = 1011712;
const SIGMA_MAGIC_NUMBER = 19;
const SIGMA_MAGIC_NUMBER_V4_5 = 58;
const REQUEST_TIMEOUT_MS = 180000;

export function calculateSkipCfgAboveSigma(width, height, modelName) {
  const magic = String(modelName || '').includes('nai-diffusion-4-5')
    ? SIGMA_MAGIC_NUMBER_V4_5
    : SIGMA_MAGIC_NUMBER;
  const ratio = (width * height) / REFERENCE_PIXEL_COUNT;
  return Math.pow(ratio, 0.5) * magic;
}

export function getAqtForModel(model, enabled) {
  if (!enabled) return '';
  switch (model) {
    case 'nai-diffusion-4-curated-preview':
      return 'rating:general, best quality, very aesthetic, absurdres';
    case 'nai-diffusion-4-full':
      return 'no text, best quality, very aesthetic, absurdres';
    case 'nai-diffusion-4-5-full':
      return 'very aesthetic, masterpiece, no text';
    case 'nai-diffusion-4-5-curated':
      return 'very aesthetic, masterpiece, no text, -0.8::feet::, rating:general';
    case 'nai-diffusion-5-full':
    case 'nai-diffusion-5-curated':
      return 'very aesthetic, masterpiece, no text';
    case 'nai-diffusion-3':
      return 'best quality, amazing quality, very aesthetic, absurdres';
    default:
      return 'very aesthetic, masterpiece, no text';
  }
}

export function getUcpForModel(model, ucpPreset) {
  const m = String(model || '');
  const u = String(ucpPreset || 'Heavy');
  const norm = u.toLowerCase().replace(/[\s_-]+/g, '');
  if (norm === 'none' || !norm) return '';

  if (m === 'nai-diffusion-3') {
    if (norm === 'heavy') return 'lowres, {bad}, error, fewer, extra, missing, worst quality, jpeg artifacts, bad quality, watermark, unfinished, displeasing, chromatic aberration, signature, extra digits, artistic error, username, scan, [abstract]';
    if (norm === 'light') return 'lowres, jpeg artifacts, worst quality, watermark, blurry, very displeasing';
    if (norm === 'humanfocus') return 'lowres, {bad}, error, fewer, extra, missing, worst quality, jpeg artifacts, bad quality, watermark, unfinished, displeasing, chromatic aberration, signature, extra digits, artistic error, username, scan, [abstract], bad anatomy, bad hands, @_@, mismatched pupils, heart-shaped pupils, glowing eyes';
    return '';
  }

  if (m === 'nai-diffusion-4-full') {
    if (norm === 'heavy') return 'blurry, lowres, error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, multiple views, logo, too many watermarks, white blank page, blank page';
    if (norm === 'light') return 'blurry, lowres, error, worst quality, bad quality, jpeg artifacts, very displeasing, white blank page, blank page';
    return '';
  }

  if (m === 'nai-diffusion-4-curated-preview') {
    if (norm === 'heavy') return 'blurry, lowres, error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, logo, dated, signature, multiple views, gigantic breasts, white blank page, blank page';
    if (norm === 'light') return 'blurry, lowres, error, worst quality, bad quality, jpeg artifacts, very displeasing, logo, dated, signature, white blank page, blank page';
    return '';
  }

  if (m === 'nai-diffusion-4-5-curated') {
    if (norm === 'humanfocus') return 'blurry, lowres, upscaled, artistic error, film grain, scan artifacts, bad anatomy, bad hands, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, halftone, multiple views, logo, too many watermarks, @_@, mismatched pupils, glowing eyes, negative space, blank page';
    if (norm === 'heavy' || norm === 'light') return 'blurry, lowres, upscaled, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, halftone, multiple views, logo, too many watermarks, negative space, blank page';
    return '';
  }

  if (m === 'nai-diffusion-4-5-full') {
    if (norm === 'humanfocus') return 'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page, @_@, mismatched pupils, glowing eyes, bad anatomy';
    if (norm === 'heavy') return 'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page';
    if (norm === 'light') return 'lowres, artistic error, scan artifacts, worst quality, bad quality, jpeg artifacts, multiple views, very displeasing, too many watermarks, negative space, blank page';
    if (norm === 'furryfocus') return '{worst quality}, distracting watermark, unfinished, bad quality, {widescreen}, upscale, {sequence}, {{grandfathered content}}, blurred foreground, chromatic aberration, sketch, everyone, [sketch background], simple, [flat colors], ych (character), outline, multiple scenes, [[horror (theme)]], comic';
    return '';
  }

  if (m.includes('nai-diffusion-5')) {
    if (norm === 'humanfocus') return 'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page, @_@, mismatched pupils, glowing eyes, bad anatomy';
    if (norm === 'heavy') return 'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page';
    if (norm === 'light') return 'lowres, bad hands, bad anatomy, artistic error, sepia, white haze, worst quality, very displeasing, jpeg artifacts, 0::ai-generated::';
    if (norm === 'furryfocus') return '{worst quality}, distracting watermark, unfinished, bad quality, {widescreen}, upscale, {sequence}, {{grandfathered content}}, blurred foreground, chromatic aberration, sketch, everyone, [sketch background], simple, [flat colors], ych (character), outline, multiple scenes, [[horror (theme)]], comic';
    return '';
  }

  return '';
}

/**
 * 解析 AI 自主分辨率（兼容原版 WxH 格式 + 横图/竖图/方图提示词）
 */
export function extractAndStripPromptSize(text) {
  if (typeof text !== 'string') {
    return { text: '', width: null, height: null, matched: false };
  }
  const sizeRegex = /,?\s*[\(\[]?\s*(\d{3,4})\s*[xX×*]\s*(\d{3,4})\s*[\)\]]?(?=[.;\s,]|$)/;
  const match = text.match(sizeRegex);
  if (match) {
    const w = Math.min(2048, Math.max(64, Math.round(parseInt(match[1], 10) / 64) * 64));
    const h = Math.min(2048, Math.max(64, Math.round(parseInt(match[2], 10) / 64) * 64));
    const cleaned = text
      .replace(sizeRegex, '')
      .replace(/\bsize\s*:\s*;?\s*/gi, '')
      .replace(/,\s*,+/g, ', ')
      .replace(/^[\s,;]+|[\s,;]+$/g, '')
      .trim();
    return { text: cleaned, width: w, height: h, matched: true };
  }

  // 兼容简洁关键词：横图/landscape -> 1216x832, 竖图/portrait -> 832x1216, 方图/square -> 1024x1024
  const orientRegex = /(?:^|[,;\s\(\[])(?:size\s*:\s*)?(landscape|portrait|square|横图|竖图|方图)[\)\]]?(?=[.,;\s]|$)/i;
  const oMatch = text.match(orientRegex);
  if (oMatch) {
    const k = oMatch[1].toLowerCase();
    const map = {
      landscape: [1216, 832],
      '横图': [1216, 832],
      portrait: [832, 1216],
      '竖图': [832, 1216],
      square: [1024, 1024],
      '方图': [1024, 1024],
    };
    const [w, h] = map[k] || [832, 1216];
    const cleaned = text
      .replace(orientRegex, '')
      .replace(/,\s*,+/g, ', ')
      .replace(/^[,\s;]+|[,\s;]+$/g, '')
      .trim();
    return { text: cleaned, width: w, height: h, matched: true };
  }

  return { text, width: null, height: null, matched: false };
}

function stripChineseAnnotations(text) {
  if (typeof text !== 'string') return '';
  let result = text;
  let prev;
  do {
    prev = result;
    result = result.replace(/（[^（）]*）/g, '');
  } while (result !== prev);
  return result.trim();
}

export function applyWordReplacements(prompt, replacements) {
  if (!prompt || !Array.isArray(replacements) || replacements.length === 0) {
    return prompt || '';
  }
  let out = prompt;
  for (const rule of replacements) {
    if (!rule || rule.enabled === false) continue;
    const from = String(rule.from || '').trim();
    if (!from) continue;
    const to = String(rule.to ?? '');
    const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(escaped, 'gi'), () => to);
  }
  return out.replace(/,\s*,+/g, ', ').replace(/^,\s*|\s*,\s*$/g, '').trim();
}

function joinParts(parts) {
  return parts
    .map((p) => String(p || '').trim().replace(/^,+|,+$/g, '').trim())
    .filter(Boolean)
    .join(', ');
}

// parseMultiCharacterPrompt 已统一迁至 ./characters.js（支持 A1~E5 与 coordinates）

function generateRandomSeed() {
  return Math.floor(Math.random() * 4294967295) + 1;
}

/**
 * 清理与校验 NAI 请求参数（严格对齐原版 cleanNovelAIPayload / validateNovelAIPayload）
 */
export function cleanAndValidateNaiParameters(rawParams, actualModel, v5Schedule = 'none') {
  const p = { ...rawParams };
  const isV3 = actualModel === 'nai-diffusion-3';
  const isV4 = actualModel.includes('nai-diffusion-4');
  const isV5 = actualModel.includes('nai-diffusion-5');

  const stripDirectorRefs = () => {
    delete p.director_reference_images;
    delete p.director_reference_images_cached;
    delete p.director_reference_descriptions;
    delete p.director_reference_information_extracted;
    delete p.director_reference_strength_values;
    delete p.director_reference_secondary_strength_values;
  };

  if (isV3) {
    delete p.reference_image_multiple_cached;
    delete p.v4_prompt;
    delete p.v4_negative_prompt;
    delete p.characterPrompts;
    delete p.autoSmea;
    delete p.inpaintImg2ImgStrength;
    stripDirectorRefs();
  } else if (isV4) {
    delete p.reference_image_multiple;
    delete p.reference_information_extracted_multiple;
    if (!actualModel.includes('4-5')) {
      stripDirectorRefs();
    }
  } else if (isV5) {
    delete p.reference_image_multiple;
    delete p.reference_information_extracted_multiple;
    delete p.skip_cfg_above_sigma;
    if (!v5Schedule || v5Schedule === 'none') {
      delete p.noise_schedule;
    } else {
      p.noise_schedule = v5Schedule;
    }
    if (Array.isArray(p.reference_strength_multiple) && p.reference_strength_multiple.length === 0) {
      delete p.reference_strength_multiple;
    }
    if (Array.isArray(p.reference_image_multiple_cached) && p.reference_image_multiple_cached.length === 0) {
      delete p.reference_image_multiple_cached;
    }
    if (
      Array.isArray(p.director_reference_images_cached) &&
      p.director_reference_images_cached.length === 0
    ) {
      stripDirectorRefs();
    }
    if (p.sampler === 'ddim_v3') {
      p.sampler = 'k_euler_ancestral';
    }
    if (actualModel.includes('medium')) {
      delete p.cfg_rescale;
      p.steps = 14;
      p.sampler = 'k_euler_ancestral';
      stripDirectorRefs();
    }
  }

  for (const refKey of [
    'reference_image_multiple',
    'reference_image_multiple_cached',
    'reference_information_extracted_multiple',
    'reference_strength_multiple',
  ]) {
    if (Array.isArray(p[refKey]) && p[refKey].length === 0) {
      delete p[refKey];
    }
  }

  for (const field of ['width', 'height', 'scale', 'sampler', 'steps', 'seed']) {
    if (p[field] === undefined || p[field] === null || Number.isNaN(p[field])) {
      throw new Error(`生图参数缺少有效字段: ${field}`);
    }
  }
  return p;
}

/**
 * 构建完整 NovelAI 请求体（串联角色展开、触发器、分角色防串色、画风与参数）
 */
export function buildNovelAIRequest(
  rawTag,
  cfg = getConfig(),
  {
    messageText = '',
    promptOverride = null,
    styleNameOverride = null,
    stylePresetOverride = null,
    seedOverride = null,
    skipTriggers = false,
  } = {}
) {
  const profile = getActiveNaiProfile(cfg);
  const sourcePrompt =
    promptOverride !== null && promptOverride !== undefined
      ? normalizeTagForKey(promptOverride)
      : normalizeTagForKey(rawTag);
  const sizeInfo = extractAndStripPromptSize(sourcePrompt);
  const cleanText = stripChineseAnnotations(sizeInfo.text);

  const width = cfg.general.aiAutoResolution && sizeInfo.matched ? sizeInfo.width : Number(profile.width) || 832;
  const height = cfg.general.aiAutoResolution && sizeInfo.matched ? sizeInfo.height : Number(profile.height) || 1216;

  const baseModel = profile.model || 'nai-diffusion-4-5-full';
  const isV5 = baseModel.includes('nai-diffusion-5');
  const isV3 = baseModel === 'nai-diffusion-3';
  const isMediumEffort = baseModel === 'nai-diffusion-5-full' && profile.v5Effort === 'medium';
  const actualModel = isMediumEffort ? 'nai-diffusion-5-full-medium' : baseModel;

  let baseStylePicked;
  if (stylePresetOverride && typeof stylePresetOverride === 'object') {
    baseStylePicked = {
      id: String(styleNameOverride || '测试画风'),
      preset: {
        fixedPrompt: String(stylePresetOverride.fixedPrompt || ''),
        fixedPromptEnd: String(stylePresetOverride.fixedPromptEnd || ''),
        negativePrompt: String(stylePresetOverride.negativePrompt || ''),
        vibeOverride: stylePresetOverride.vibeOverride || null,
      },
      isRandom: false,
    };
  } else if (styleNameOverride && cfg?.styles?.presets?.[styleNameOverride]) {
    baseStylePicked = {
      id: styleNameOverride,
      preset: cfg.styles.presets[styleNameOverride],
      isRandom: false,
    };
  } else {
    baseStylePicked = pickEffectiveStylePreset(cfg);
  }
  const aqt = getAqtForModel(baseModel, profile.aqtEnabled);
  const ucp = getUcpForModel(baseModel, profile.ucpPreset);

  const hasExplicitSceneComp = !isV3 && cleanText.includes('Scene Composition');
  const parenMc = !hasExplicitSceneComp
    ? parseParenthesizedCharacterBlocks(cleanText, profile.aiDefaultCoords)
    : { matched: false, baseScene: cleanText, chars: [], cleanedFlatPrompt: cleanText };
  const isParenMultiChar = !isV3 && parenMc.matched && parenMc.chars.length >= 2;
  const isMultiChar = hasExplicitSceneComp || isParenMultiChar;

  let basePromptCore = parenMc.matched && !isParenMultiChar ? parenMc.cleanedFlatPrompt : cleanText;
  let parsedChars = [];
  const matchedCharacters = [];
  const characterNegatives = [];
  const boundRefImageIds = [];
  const seenCharNames = new Set();
  const seenRefIds = new Set();

  const collectCharMeta = (res) => {
    for (const m of res.matchedCharacters || []) {
      const k = `${m.name}:${m.outfit}`;
      if (!seenCharNames.has(k)) {
        seenCharNames.add(k);
        matchedCharacters.push(m);
      }
    }
    for (const r of res.boundRefImageIds || []) {
      if (r.imageId && !seenRefIds.has(r.imageId)) {
        seenRefIds.add(r.imageId);
        boundRefImageIds.push(r);
      }
    }
  };

  if (isMultiChar) {
    const mc = hasExplicitSceneComp
      ? parseMultiCharacterPrompt(cleanText, profile.aiDefaultCoords)
      : { baseScene: parenMc.baseScene, chars: parenMc.chars };
    const sceneCharRes = expandCharacterPrompts(mc.baseScene, { messageText: '', cfg });
    basePromptCore = sceneCharRes.prompt;
    collectCharMeta(sceneCharRes);
    for (const neg of sceneCharRes.characterNegatives || []) {
      characterNegatives.push(neg);
    }

    parsedChars = mc.chars.map((c) => {
      const charRes = expandCharacterPrompts(c.prompt, { messageText: '', cfg });
      collectCharMeta(charRes);
      const mergedUc = joinParts([c.uc, ...(charRes.characterNegatives || [])]);
      const cleanedCharPrompt = applyWordReplacements(charRes.prompt, cfg.styles.replacements)
        .replace(/\b1boy\b/gi, 'boy')
        .replace(/\b1girl\b/gi, 'girl')
        .replace(/^(girl|boy|woman|man|female|male|other)\s*,\s*\1\b/i, '$1');
      return {
        ...c,
        prompt: cleanedCharPrompt,
        uc: mergedUc,
      };
    });
  } else {
    const charRes = expandCharacterPrompts(basePromptCore, { messageText, cfg });
    basePromptCore = charRes.prompt;
    collectCharMeta(charRes);
    for (const neg of charRes.characterNegatives || []) {
      characterNegatives.push(neg);
    }
  }

  // 触发器规则评估（可自动换画风预设、追加正/后/负词、删暗号词；对比试画时可跳过以防意外切走画风）
  const trigRes = skipTriggers
    ? { stylePicked: baseStylePicked, cleanedPrompt: basePromptCore, extraPos: [], extraEnd: [], extraNeg: [], matchedRules: [] }
    : applyPromptTriggers(basePromptCore, baseStylePicked, cfg);
  const stylePicked = trigRes.stylePicked;
  basePromptCore = trigRes.cleanedPrompt;

  const replacedMain = applyWordReplacements(basePromptCore, cfg.styles.replacements);
  let finalPrompt = joinParts([
    stylePicked.preset.fixedPrompt,
    ...(trigRes.extraPos || []),
    replacedMain,
    ...(trigRes.extraEnd || []),
    stylePicked.preset.fixedPromptEnd,
    aqt,
  ]);
  if (profile.addFurryDataset) {
    finalPrompt = finalPrompt ? `fur dataset, ${finalPrompt}` : 'fur dataset';
  }

  const negativePrompt = joinParts([
    stylePicked.preset.negativePrompt,
    ...(trigRes.extraNeg || []),
    ...(!isMultiChar ? characterNegatives : []),
    ucp,
  ]);

  const numericSeedOverride = Number(seedOverride);
  const seed =
    Number.isFinite(numericSeedOverride) && numericSeedOverride > 0
      ? Math.floor(numericSeedOverride)
      : !profile.seed || Number(profile.seed) <= 0
        ? generateRandomSeed()
        : Number(profile.seed);
  const useCoords = !profile.aiDefaultCoords;
  const skipCfg = profile.variety ? calculateSkipCfgAboveSigma(width, height, baseModel) : null;

  let parameters;
  if (isV3) {
    parameters = {
      params_version: 3,
      width,
      height,
      scale: Number.isFinite(Number(profile.scale)) ? Math.max(0, Number(profile.scale)) : 5,
      sampler: profile.sampler || 'k_euler_ancestral',
      steps: Number(profile.steps) || 28,
      n_samples: 1,
      ucPreset: 3,
      qualityToggle: Boolean(profile.aqtEnabled),
      sm: Boolean(profile.sm),
      sm_dyn: Boolean(profile.sm && profile.smDyn),
      dynamic_thresholding: Boolean(profile.decrisper),
      controlnet_strength: 1,
      legacy: false,
      legacy_uc: false,
      add_original_image: true,
      cfg_rescale: Number(profile.cfgRescale) || 0,
      noise_schedule: profile.noiseSchedule || 'karras',
      skip_cfg_above_sigma: skipCfg,
      legacy_v3_extend: false,
      seed,
      negative_prompt: negativePrompt,
      reference_image_multiple: [],
      reference_information_extracted_multiple: [],
      reference_strength_multiple: [],
    };
  } else {
    const characterPrompts = parsedChars.map((c) => ({
      enabled: true,
      prompt: c.prompt,
      center: { ...c.center },
      uc: c.uc,
    }));
    const v4_prompt = {
      caption: {
        base_caption: finalPrompt,
        char_captions: parsedChars.map((c) => ({
          char_caption: c.prompt,
          centers: [{ ...c.center }],
        })),
      },
      use_coords: useCoords,
      use_order: true,
    };
    const v4_negative_prompt = {
      caption: {
        base_caption: negativePrompt,
        char_captions: parsedChars.map((c) => ({
          char_caption: c.uc,
          centers: [{ ...c.center }],
        })),
      },
      legacy_uc: false,
    };

    parameters = {
      autoSmea: false,
      normalize_reference_strength_multiple: false,
      inpaintImg2ImgStrength: 1,
      params_version: isV5 ? 4 : 3,
      width,
      height,
      scale: Number.isFinite(Number(profile.scale)) ? Math.max(0, Number(profile.scale)) : 5,
      sampler: profile.sampler || 'k_euler_ancestral',
      steps: Number(profile.steps) || 28,
      n_samples: 1,
      ucPreset: 3,
      qualityToggle: Boolean(profile.aqtEnabled),
      dynamic_thresholding: Boolean(profile.decrisper),
      controlnet_strength: 1,
      legacy: false,
      legacy_uc: false,
      add_original_image: true,
      cfg_rescale: Number(profile.cfgRescale) || 0,
      noise_schedule: profile.noiseSchedule || 'karras',
      skip_cfg_above_sigma: skipCfg,
      legacy_v3_extend: false,
      seed,
      negative_prompt: negativePrompt,
      reference_image_multiple_cached: [],
      reference_strength_multiple: [],
      use_coords: useCoords,
      characterPrompts,
      v4_prompt,
      v4_negative_prompt,
    };
  }

  if (isV5) {
    const normUcp = String(profile.ucpPreset || '').toLowerCase().replace(/[\s_-]+/g, '');
    let ucPresetInt = 0;
    if (normUcp === 'heavy') ucPresetInt = 1;
    else if (normUcp === 'furryfocus') ucPresetInt = 2;
    else if (normUcp === 'light') ucPresetInt = 3;
    else if (normUcp === 'humanfocus') ucPresetInt = 4;
    parameters.tag_hint_uc_preset = ucPresetInt;
    parameters.tag_hint_qt = profile.aqtEnabled ? 1 : 0;
    parameters.straight_alpha = Boolean(profile.straightAlpha);
    if (profile.straightAlpha) {
      parameters.tag_hint_transparent_background = true;
    }
  }

  if (parameters.sampler === 'k_euler_ancestral') {
    parameters.deliberate_euler_ancestral_bug = false;
    parameters.prefer_brownian = true;
  }

  const cleanedParameters = cleanAndValidateNaiParameters(parameters, actualModel, profile.v5Schedule);

  // 浏览器直连完整请求体
  const directBody = {
    input: finalPrompt,
    model: actualModel,
    action: 'generate',
    parameters: cleanedParameters,
    use_new_shared_trial: true,
  };

  // 酒馆后端代理请求体（/api/novelai/generate-image）
  let tavernPrompt = finalPrompt;
  if (isMultiChar && parsedChars.length > 0) {
    tavernPrompt = [finalPrompt, ...parsedChars.map((c) => c.prompt)].join(' | ');
  }
  const tavernBody = {
    prompt: tavernPrompt,
    model: actualModel,
    sampler: cleanedParameters.sampler,
    scheduler: cleanedParameters.noise_schedule,
    steps: cleanedParameters.steps,
    scale: cleanedParameters.scale,
    width: cleanedParameters.width,
    height: cleanedParameters.height,
    negative_prompt: cleanedParameters.negative_prompt,
    decrisper: cleanedParameters.dynamic_thresholding,
    variety_boost: cleanedParameters.skip_cfg_above_sigma,
    sm: cleanedParameters.sm,
    sm_dyn: cleanedParameters.sm_dyn,
    seed: cleanedParameters.seed,
  };
  if (isV5) {
    tavernBody.tag_hint_uc_preset = cleanedParameters.tag_hint_uc_preset;
    tavernBody.tag_hint_qt = cleanedParameters.tag_hint_qt;
    tavernBody.straight_alpha = cleanedParameters.straight_alpha;
    tavernBody.use_new_shared_trial = true;
    if (!cleanedParameters.noise_schedule) delete tavernBody.scheduler;
  }

  const notes = [];
  if (isMultiChar && parsedChars.length > 0) {
    notes.push(`分角色隔离：${parsedChars.length}人`);
  }
  if (cfg.general.aiAutoResolution && sizeInfo.matched) {
    notes.push(`自主画幅：${cleanedParameters.width}×${cleanedParameters.height}`);
  }
  if (matchedCharacters.length > 0) {
    notes.push(`角色：${matchedCharacters.map((c) => (c.outfit ? `${c.name}(${c.outfit})` : c.name)).join('、')}`);
  }
  if ((trigRes.matchedRules || []).length > 0) {
    notes.push(`触发器：${trigRes.matchedRules.join('；')}`);
  }

  const displayFinalPrompt =
    isMultiChar && parsedChars.length > 0
      ? [finalPrompt, ...parsedChars.map((c, idx) => `[角色${idx + 1}] ${c.prompt}`)].join(' | ')
      : finalPrompt;

  return {
    actualModel,
    baseModel,
    finalPrompt,
    displayFinalPrompt,
    negativePrompt,
    width: cleanedParameters.width,
    height: cleanedParameters.height,
    seed: cleanedParameters.seed,
    steps: cleanedParameters.steps,
    scale: cleanedParameters.scale,
    cfgRescale: cleanedParameters.cfg_rescale ?? 0,
    sampler: cleanedParameters.sampler,
    noiseSchedule: cleanedParameters.noise_schedule || (isV5 ? 'auto' : profile.noiseSchedule || 'karras'),
    ucpPreset: profile.ucpPreset || 'Heavy',
    aqtEnabled: Boolean(profile.aqtEnabled),
    styleName: stylePicked.id,
    stylePreset: stylePicked.preset,
    styleIsRandom: stylePicked.isRandom,
    matchedCharacters,
    matchedRules: trigRes.matchedRules || [],
    boundRefImageIds,
    notes,
    directBody,
    tavernBody,
  };
}

function getEndpointUrl(cfg, path) {
  if (cfg.novelai.siteMode === 'custom' && cfg.novelai.customSiteUrl?.trim()) {
    const base = cfg.novelai.customSiteUrl.trim().replace(/\/+$/, '');
    if (base.endsWith(path)) return base;
    return `${base}${path}`;
  }
  return `https://image.novelai.net${path}`;
}

/**
 * 一键测试 NovelAI 连接（查询订阅状态与剩余额度）
 */
export async function testNovelAIConnection(cfg = getConfig()) {
  const apiKey = String(cfg.novelai.apiKey || '').trim();
  if (!apiKey || apiKey === '000000') {
    throw new Error('请先填写有效的 NovelAI API Key');
  }

  const urls =
    cfg.novelai.siteMode === 'custom' && cfg.novelai.customSiteUrl?.trim()
      ? [getEndpointUrl(cfg, '/user/subscription')]
      : ['https://image.novelai.net/user/subscription', 'https://api.novelai.net/user/subscription'];

  let lastErr = null;
  for (const url of urls) {
    try {
      const resp = await fetch(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
      });
      if (!resp.ok) {
        if (resp.status === 401) {
          throw new Error('API Key 无效或已过期（401）');
        }
        throw new Error(`连接失败（HTTP ${resp.status}）`);
      }
      const data = await resp.json();
      const tierMap = { 0: '免费版', 1: 'Tablet 会员', 2: 'Scroll 会员', 3: 'Opus 会员' };
      const tierLabel = tierMap[data.tier] || `会员等级 ${data.tier}`;
      const fixedAnlas = data.trainingStepsLeft?.fixedTrainingStepsLeft ?? 0;
      const purchasedAnlas = data.trainingStepsLeft?.purchasedTrainingSteps ?? 0;
      const totalAnlas = fixedAnlas + purchasedAnlas;
      return {
        ok: true,
        active: Boolean(data.active),
        tier: data.tier,
        tierLabel,
        anlas: totalAnlas,
        v5Percent: typeof data.usage?.percent === 'number' ? data.usage.percent : null,
      };
    } catch (err) {
      lastErr = err;
      if (String(err.message).includes('401')) throw err;
    }
  }
  throw lastErr || new Error('无法连接到 NovelAI，请检查网络或代理设置');
}

// 串行生图队列（支持间隔控制与去重提示）
let serialChain = Promise.resolve();
let lastFinishedAt = 0;
const inflightByTag = new Map();

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function isTagGenerating(rawTag) {
  return inflightByTag.has(normalizeTagForKey(rawTag));
}

async function syncTavernSecretKey(apiKey, cfg, signal) {
  const ctx = getStContext();
  const readResp = await fetch('/api/secrets/read', {
    method: 'POST',
    headers: ctx.getRequestHeaders(),
    body: JSON.stringify({}),
    signal,
  });
  if (!readResp.ok) return;

  if (cfg.novelai.apiKeySecretId) {
    await fetch('/api/secrets/delete', {
      method: 'POST',
      headers: ctx.getRequestHeaders(),
      body: JSON.stringify({ id: cfg.novelai.apiKeySecretId, key: 'api_key_novel' }),
      signal,
    }).catch(() => {});
  }

  const writeResp = await fetch('/api/secrets/write', {
    method: 'POST',
    headers: ctx.getRequestHeaders(),
    body: JSON.stringify({ key: 'api_key_novel', value: apiKey, label: '绘梦设置的 NovelAI Key' }),
    signal,
  });
  if (!writeResp.ok) {
    throw new Error(`写入酒馆密钥失败：${await writeResp.text()}`);
  }
  const text = await writeResp.text();
  try {
    const parsed = JSON.parse(text);
    if (parsed?.id) {
      cfg.novelai.apiKeySecretId = parsed.id;
      saveConfig('secret-id');
      await fetch('/api/secrets/rotate', {
        method: 'POST',
        headers: ctx.getRequestHeaders(),
        body: JSON.stringify({ id: parsed.id, key: 'api_key_novel' }),
        signal,
      });
    }
  } catch {
    // 部分酒馆版本返回纯文本，继续请求
  }
}

/**
 * 串行排队调用 NovelAI 生成图片，自动接入 Vibe / 角色参考图、解压 ZIP、写入缓存、记录日志
 */
export function generateImageWithNovelAI(
  rawTag,
  { onQueueWait, messageText = '', promptOverride = null, cacheKeyTag = null } = {}
) {
  const normalizedTag = normalizeTagForKey(rawTag);
  const storageKeyTag = normalizeTagForKey(cacheKeyTag || rawTag);
  const effectiveSource = promptOverride !== null ? normalizeTagForKey(promptOverride) : normalizedTag;
  if (!effectiveSource) {
    return Promise.reject(new Error('提示词为空，无法生图'));
  }

  const dedupeKey = promptOverride !== null ? `${storageKeyTag}::${effectiveSource}` : storageKeyTag;

  // 若同一条提示词已在排队或生成中，复用同一 Promise 防止重复扣费
  if (inflightByTag.has(dedupeKey)) {
    return inflightByTag.get(dedupeKey);
  }

  const taskPromise = (serialChain = serialChain.then(async () => {
    const cfg = getConfig();
    const apiKey = String(cfg.novelai.apiKey || '').trim();
    if (!apiKey || apiKey === '000000') {
      const err = new Error('还没填 NovelAI API Key，请先到「画室」页填写');
      appendGenLog({ status: 'error', rawTag: effectiveSource, error: err.message });
      throw err;
    }

    // 生图间隔等待
    const intervalMs = Math.max(0, Number(cfg.general.genIntervalMs) || 0);
    const sinceLast = Date.now() - lastFinishedAt;
    if (lastFinishedAt > 0 && sinceLast < intervalMs) {
      if (typeof onQueueWait === 'function') onQueueWait(intervalMs - sinceLast);
      await sleep(intervalMs - sinceLast);
    }

    const profile = getActiveNaiProfile(cfg);
    const req = buildNovelAIRequest(normalizedTag, cfg, { messageText, promptOverride });
    const startTs = Date.now();
    const controller = new AbortController();
    let watchdogTimer = null;
    const timer = setTimeout(() => controller.abort(new Error('生图超时（180 秒无响应）')), REQUEST_TIMEOUT_MS);

    const runCore = async () => {
      let base64Image = '';
      const runtimeNotes = [...(req.notes || [])];

      let vibeCount = 0;
      let vibeNames = [];
      let charRefCount = 0;
      if (cfg.novelai.client === 'jiuguan') {
        if (cfg.novelai.siteMode === 'custom') {
          throw new Error('酒馆后端模式暂不支持自定义反代站点，请切到「浏览器直连」');
        }
        if (
          isVibeActiveForStyle(cfg, req.stylePreset) &&
          getActiveVibeList(cfg, req.stylePreset).some((v) => v && v.enabled !== false)
        ) {
          const msg = '酒馆后端代理不支持 Vibe 画风参考（请切为「浏览器直连」）';
          runtimeNotes.push(msg);
          console.warn(`[绘梦] ${msg}`);
        }
        const ctx = getStContext();
        await syncTavernSecretKey(apiKey, cfg, controller.signal);
        const resp = await fetch('/api/novelai/generate-image', {
          method: 'POST',
          headers: ctx.getRequestHeaders(),
          body: JSON.stringify(req.tavernBody),
          signal: controller.signal,
        });
        if (!resp.ok) {
          throw new Error(`酒馆后端生图失败（HTTP ${resp.status}）：${(await resp.text()).slice(0, 180)}`);
        }
        const rawText = await resp.text();
        base64Image = await extractImageBase64FromResponse(rawText);
      } else {
        // 浏览器直连模式：装配画风参考（Vibe，支持当前画风专属设置）与人物长相参考（Director Ref）
        const hasStyleVibeOverride = Boolean(req.stylePreset?.vibeOverride?.enabled);
        const styleVibeMode = hasStyleVibeOverride ? String(req.stylePreset.vibeOverride.mode || 'group') : '';
        const vibePayload = await resolveVibePayloadForModel(req.actualModel, cfg, req.stylePreset);
        if (vibePayload) {
          const {
            count,
            appliedNames = [],
            appliedLabels = [],
            skippedReasons = [],
            ...vibeFields
          } = vibePayload;
          if (count > 0) {
            vibeCount = count;
            vibeNames = appliedLabels.length > 0 ? appliedLabels : appliedNames;
            Object.assign(req.directBody.parameters, vibeFields);
            runtimeNotes.push(`${hasStyleVibeOverride ? 'Vibe(画风专属)' : 'Vibe'}：${vibeNames.join('、')}`);
            saveConfig('vibe-cache');
          }
          if (skippedReasons.length > 0) {
            runtimeNotes.push(`Vibe 跳过：${skippedReasons.join('；')}`);
          }
        } else if (hasStyleVibeOverride) {
          if (styleVibeMode === 'off' && cfg.references?.vibeEnabled) {
            runtimeNotes.push('Vibe：本画风已设不用');
          } else if (styleVibeMode === 'custom') {
            runtimeNotes.push('Vibe(画风专属)：未加入启用滤镜（已跳过全局 Vibe）');
          }
        }

        const dirPayload = await resolveDirectorRefPayloadForModel(req.actualModel, req.boundRefImageIds, cfg);
        if (dirPayload) {
          const { count, ...dirFields } = dirPayload;
          charRefCount = count || 0;
          Object.assign(req.directBody.parameters, dirFields);
          runtimeNotes.push(`人物参考 ${count} 张`);
        }

        req.directBody.parameters = cleanAndValidateNaiParameters(
          req.directBody.parameters,
          req.actualModel,
          profile.v5Schedule
        );

        const url = getEndpointUrl(cfg, '/ai/generate-image');
        const resp = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/x-zip-compressed, application/zip, image/png, */*',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(req.directBody),
          signal: controller.signal,
        });
        if (!resp.ok) {
          let detail = '';
          try {
            detail = (await resp.text()).slice(0, 180);
          } catch {
            detail = resp.statusText;
          }
          if (resp.status === 401) throw new Error('API Key 无效或未授权（401）');
          if (resp.status === 402) throw new Error('NovelAI 账户点数不足（402）');
          if (resp.status === 429) throw new Error('请求过于频繁，触发限流（429），请调大出图间隔');
          throw new Error(`NovelAI 返回错误（HTTP ${resp.status}）：${detail}`);
        }
        const buf = await resp.arrayBuffer();
        base64Image = await extractImageBase64FromResponse(buf);
      }

      if (!base64Image) {
        throw new Error('接口已返回但未能解析出有效图片');
      }

      const dataUrl = `data:image/png;base64,${base64Image}`;
      const durationSec = Number(((Date.now() - startTs) / 1000).toFixed(1));

      const saved = await saveImageToCache(storageKeyTag, dataUrl, {
        genParams: {
          engine: 'NovelAI',
          model: req.actualModel,
          width: req.width,
          height: req.height,
          steps: req.steps,
          scale: req.scale,
          cfgRescale: req.cfgRescale,
          sampler: req.sampler,
          noiseSchedule: req.noiseSchedule,
          seed: req.seed,
          styleName: req.styleName,
          ucpPreset: req.ucpPreset,
          aqtEnabled: req.aqtEnabled,
          vibeCount,
          vibeNames,
          charRefCount,
          resolvedPrompt: req.displayFinalPrompt || req.finalPrompt,
          negativePrompt: req.negativePrompt,
          rawTag: storageKeyTag,
          editedTag: promptOverride !== null ? effectiveSource : undefined,
        },
      });

      appendGenLog({
        status: 'ok',
        model: req.actualModel,
        size: `${req.width}×${req.height}`,
        durationSec,
        styleName: req.styleIsRandom ? `${req.styleName}（随机）` : req.styleName,
        rawTag: effectiveSource,
        finalPrompt: req.displayFinalPrompt || req.finalPrompt,
        negativePrompt: req.negativePrompt,
        notes: runtimeNotes.join(' | '),
      });

      // 非阻塞后台更新画风自动预览图（仅针对未设预览图或处于自动跟随态的预设，手动上传/推送过的永不覆盖）
      maybeAutoUpdateStylePreview(req.styleName, dataUrl, cfg).catch((err) => {
        console.warn('[绘梦] 自动更新画风预览图失败（已忽略）:', err);
      });

      return {
        ...saved,
        durationSec,
        requestInfo: req,
      };
    };

    try {
      const watchdogPromise = new Promise((_, reject) => {
        watchdogTimer = setTimeout(() => {
          controller.abort(new Error('生图任务超时，已自动释放队列'));
          reject(new Error('生图任务超时（已自动释放队列，可直接重试）'));
        }, REQUEST_TIMEOUT_MS + 15000);
      });
      return await Promise.race([runCore(), watchdogPromise]);
    } catch (err) {
      const msg = err?.message || String(err);
      appendGenLog({
        status: 'error',
        model: req.actualModel,
        size: `${req.width}×${req.height}`,
        styleName: req.styleName,
        rawTag: effectiveSource,
        finalPrompt: req.finalPrompt,
        negativePrompt: req.negativePrompt,
        error: msg,
      });
      throw err;
    } finally {
      clearTimeout(timer);
      if (watchdogTimer) clearTimeout(watchdogTimer);
      lastFinishedAt = Date.now();
    }
  }));

  // 避免链条被前一次失败阻断
  serialChain = serialChain.catch(() => {});

  inflightByTag.set(dedupeKey, taskPromise);
  taskPromise.finally(() => {
    inflightByTag.delete(dedupeKey);
  });

  return taskPromise;
}

/**
 * 体检与 A/B 对比专用试画接口：
 * - 支持传入指定画风对象与固定种子（便于同种子左右对比效果）；
 * - 走同一条串行队列与当前画室模型/Vibe 设置；
 * - 自动保存至图库独立的「诊断对比」专区（category: 'audit'），绝不混入正常聊天图库、也不覆盖画风自动预览图。
 */
export function generateTestPreviewWithNovelAI(
  testPrompt,
  { styleName = '测试画风', stylePresetOverride = null, seed = null, auditLabel = '', onQueueWait } = {}
) {
  const cleanTag = normalizeTagForKey(testPrompt);
  if (!cleanTag) {
    return Promise.reject(new Error('请先填写体检测试提示词'));
  }

  const taskPromise = (serialChain = serialChain.then(async () => {
    const cfg = getConfig();
    const apiKey = String(cfg.novelai.apiKey || '').trim();
    if (!apiKey || apiKey === '000000') {
      throw new Error('还没填 NovelAI API Key，请先到「画室参数」页填写');
    }

    const intervalMs = Math.max(0, Number(cfg.general.genIntervalMs) || 0);
    const sinceLast = Date.now() - lastFinishedAt;
    if (lastFinishedAt > 0 && sinceLast < intervalMs) {
      if (typeof onQueueWait === 'function') onQueueWait(intervalMs - sinceLast);
      await sleep(intervalMs - sinceLast);
    }

    const profile = getActiveNaiProfile(cfg);
    const req = buildNovelAIRequest(cleanTag, cfg, {
      styleNameOverride: styleName,
      stylePresetOverride,
      seedOverride: seed,
      skipTriggers: true,
    });

    const startTs = Date.now();
    const controller = new AbortController();
    let watchdogTimer = null;
    const timer = setTimeout(() => controller.abort(new Error('试画超时（180 秒无响应）')), REQUEST_TIMEOUT_MS);

    const runCore = async () => {
      let base64Image = '';
      let appliedVibeNames = [];
      let appliedVibeCount = 0;
      if (cfg.novelai.client === 'jiuguan') {
        if (cfg.novelai.siteMode === 'custom') {
          throw new Error('酒馆后端模式暂不支持自定义反代站点，请切到「浏览器直连」');
        }
        const ctx = getStContext();
        await syncTavernSecretKey(apiKey, cfg, controller.signal);
        const resp = await fetch('/api/novelai/generate-image', {
          method: 'POST',
          headers: ctx.getRequestHeaders(),
          body: JSON.stringify(req.tavernBody),
          signal: controller.signal,
        });
        if (!resp.ok) {
          throw new Error(`酒馆后端试画失败（HTTP ${resp.status}）：${(await resp.text()).slice(0, 180)}`);
        }
        const rawText = await resp.text();
        base64Image = await extractImageBase64FromResponse(rawText);
      } else {
        const vibePayload = await resolveVibePayloadForModel(req.actualModel, cfg, req.stylePreset);
        if (vibePayload && vibePayload.count > 0) {
          appliedVibeCount = vibePayload.count;
          appliedVibeNames = Array.isArray(vibePayload.appliedLabels) && vibePayload.appliedLabels.length > 0
            ? vibePayload.appliedLabels
            : Array.isArray(vibePayload.appliedNames)
              ? vibePayload.appliedNames
              : [];
          const { count: _c, appliedNames: _a, appliedLabels: _l, skippedReasons: _s, ...vibeFields } = vibePayload;
          Object.assign(req.directBody.parameters, vibeFields);
        }
        req.directBody.parameters = cleanAndValidateNaiParameters(
          req.directBody.parameters,
          req.actualModel,
          profile.v5Schedule
        );
        const url = getEndpointUrl(cfg, '/ai/generate-image');
        const resp = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/x-zip-compressed, application/zip, image/png, */*',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(req.directBody),
          signal: controller.signal,
        });
        if (!resp.ok) {
          let detail = '';
          try {
            detail = (await resp.text()).slice(0, 180);
          } catch {
            detail = resp.statusText;
          }
          if (resp.status === 401) throw new Error('API Key 无效或未授权（401）');
          if (resp.status === 402) throw new Error('NovelAI 账户点数不足（402）');
          if (resp.status === 429) throw new Error('请求过于频繁，触发限流（429），请稍后再试');
          throw new Error(`NovelAI 返回错误（HTTP ${resp.status}）：${detail}`);
        }
        const buf = await resp.arrayBuffer();
        base64Image = await extractImageBase64FromResponse(buf);
      }

      if (!base64Image) {
        throw new Error('接口已返回但未能解析出有效图片');
      }

      const dataUrl = `data:image/png;base64,${base64Image}`;
      const durationSec = Number(((Date.now() - startTs) / 1000).toFixed(1));
      const storageTag = `audit_test::${cleanTag}::${req.styleName}::${req.seed}::${Date.now()}`;
      const genParams = {
        engine: 'NovelAI',
        category: 'audit',
        isAuditTest: true,
        auditLabel: String(auditLabel || req.styleName || '诊断对比'),
        displayPrompt: cleanTag,
        model: req.actualModel,
        width: req.width,
        height: req.height,
        steps: req.steps,
        scale: req.scale,
        cfgRescale: req.cfgRescale,
        sampler: req.sampler,
        noiseSchedule: req.noiseSchedule,
        seed: req.seed,
        styleName: req.styleName,
        ucpPreset: req.ucpPreset,
        aqtEnabled: req.aqtEnabled,
        vibeCount: appliedVibeCount,
        vibeNames: appliedVibeNames,
        resolvedPrompt: req.finalPrompt,
        negativePrompt: req.negativePrompt,
        rawTag: storageTag,
        characterName: '',
      };

      let saved = null;
      try {
        saved = await saveImageToCache(storageTag, dataUrl, { genParams });
      } catch (saveErr) {
        console.warn('[绘梦] 诊断对比图写入图库专区失败（仍保留当次预览）:', saveErr);
      }

      return {
        dataUrl: saved?.src || dataUrl,
        rawDataUrl: dataUrl,
        savedEntry: saved?.entry ? { ...saved.entry, md5: saved.md5, rawTag: storageTag } : null,
        md5: saved?.md5 || '',
        genParams,
        durationSec,
        seed: req.seed,
        width: req.width,
        height: req.height,
        model: req.actualModel,
        styleName: req.styleName,
        finalPrompt: req.finalPrompt,
        negativePrompt: req.negativePrompt,
      };
    };

    try {
      const watchdogPromise = new Promise((_, reject) => {
        watchdogTimer = setTimeout(() => {
          controller.abort(new Error('试画超时，已自动释放队列'));
          reject(new Error('试画超时（已自动释放队列，可直接重试）'));
        }, REQUEST_TIMEOUT_MS + 15000);
      });
      return await Promise.race([runCore(), watchdogPromise]);
    } finally {
      clearTimeout(timer);
      if (watchdogTimer) clearTimeout(watchdogTimer);
      lastFinishedAt = Date.now();
    }
  }));

  serialChain = serialChain.catch(() => {});
  return taskPromise;
}

/**
 * 将基础模型名映射为 NovelAI 官方局部重绘模型名（对齐原版 /_legacy/index.js L91045-91075）
 */
export function resolveInpaintModel(baseModel, v5Effort = 'high') {
  const m = String(baseModel || 'nai-diffusion-4-5-full');
  if (m === 'nai-diffusion-5-full') {
    return v5Effort === 'medium'
      ? 'nai-diffusion-5-full-medium-inpainting'
      : 'nai-diffusion-5-full-inpainting';
  }
  if (m === 'nai-diffusion-5-curated') return 'nai-diffusion-5-curated-inpainting';
  if (m === 'nai-diffusion-4-5-full') return 'nai-diffusion-4-5-full-inpainting';
  if (m === 'nai-diffusion-4-5-curated') return 'nai-diffusion-4-5-curated-inpainting';
  if (m === 'nai-diffusion-4-full') return 'nai-diffusion-4-full-inpainting';
  if (m === 'nai-diffusion-4-curated-preview') return 'nai-diffusion-4-curated-inpainting';
  if (m === 'nai-diffusion-3') return 'nai-diffusion-3-inpainting';
  return m.endsWith('-inpainting') ? m : `${m}-inpainting`;
}

/**
 * 构建 NovelAI 局部重绘（action: "infill"）请求体
 */
export function buildNovelAIInpaintRequest({
  rawTag,
  sourceBase64,
  maskBase64,
  promptOverride = null,
  strength = 0.65,
  width,
  height,
  messageText = '',
  cfg = getConfig(),
}) {
  const profile = getActiveNaiProfile(cfg);
  const req = buildNovelAIRequest(rawTag, cfg, { messageText, promptOverride });
  const inpaintModel = resolveInpaintModel(req.baseModel, profile.v5Effort);
  const clampedStrength = Math.min(0.99, Math.max(0.05, Number(strength) || 0.65));
  const alignedW = Math.max(64, Math.round((Number(width) || req.width) / 64) * 64);
  const alignedH = Math.max(64, Math.round((Number(height) || req.height) / 64) * 64);
  const seed = generateRandomSeed();

  const cleanImageB64 = String(sourceBase64 || '').includes(',')
    ? String(sourceBase64).split(',')[1]
    : String(sourceBase64 || '');
  const cleanMaskB64 = String(maskBase64 || '').includes(',')
    ? String(maskBase64).split(',')[1]
    : String(maskBase64 || '');

  const inpaintParams = {
    ...req.directBody.parameters,
    width: alignedW,
    height: alignedH,
    seed,
    extra_noise_seed: seed,
    image: cleanImageB64,
    mask: cleanMaskB64,
    strength: 0.7,
    noise: 0,
    add_original_image: false,
    inpaintImg2ImgStrength: clampedStrength,
    img2img: {
      strength: clampedStrength,
      color_correct: true,
    },
  };

  const cleanedParams = cleanAndValidateNaiParameters(inpaintParams, inpaintModel, profile.v5Schedule);

  return {
    inpaintModel,
    width: alignedW,
    height: alignedH,
    seed,
    strength: clampedStrength,
    req,
    directBody: {
      input: req.finalPrompt,
      model: inpaintModel,
      action: 'infill',
      parameters: cleanedParams,
      use_new_shared_trial: true,
    },
  };
}

/**
 * 调用 NovelAI 官方局部重绘接口（infill），解压回写到原槽位历史图缓存
 */
export function inpaintImageWithNovelAI({
  rawTag,
  cacheKeyTag = null,
  sourceDataUrl,
  maskBase64,
  promptOverride = null,
  strength = 0.65,
  width,
  height,
  messageText = '',
}) {
  const storageKeyTag = normalizeTagForKey(cacheKeyTag || rawTag);

  const taskPromise = (serialChain = serialChain.then(async () => {
    const cfg = getConfig();
    const apiKey = String(cfg.novelai.apiKey || '').trim();
    if (!apiKey || apiKey === '000000') {
      throw new Error('还没填 NovelAI API Key，请先到「画室」页填写');
    }

    const inpaintReq = buildNovelAIInpaintRequest({
      rawTag,
      sourceBase64: sourceDataUrl,
      maskBase64,
      promptOverride,
      strength,
      width,
      height,
      messageText,
      cfg,
    });

    const startTs = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('局部重绘超时（180 秒无响应）')), REQUEST_TIMEOUT_MS);

    try {
      const url = getEndpointUrl(cfg, '/ai/generate-image');
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/x-zip-compressed, application/zip, image/png, */*',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(inpaintReq.directBody),
        signal: controller.signal,
      });

      if (!resp.ok) {
        const detail = await resp.text().catch(() => resp.statusText);
        if (resp.status === 401) throw new Error('API Key 无效或未授权（401）');
        if (resp.status === 402) throw new Error('NovelAI 账户点数不足（402）');
        throw new Error(`局部重绘失败（HTTP ${resp.status}）：${String(detail).slice(0, 160)}`);
      }

      const buf = await resp.arrayBuffer();
      const base64Image = await extractImageBase64FromResponse(buf);
      if (!base64Image) {
        throw new Error('局部重绘未解析出有效图片');
      }

      const dataUrl = `data:image/png;base64,${base64Image}`;
      const durationSec = Number(((Date.now() - startTs) / 1000).toFixed(1));

      const saved = await saveImageToCache(storageKeyTag, dataUrl, {
        genParams: {
          engine: 'NovelAI Inpaint',
          model: inpaintReq.inpaintModel,
          width: inpaintReq.width,
          height: inpaintReq.height,
          steps: inpaintReq.req.steps,
          scale: inpaintReq.req.scale,
          cfgRescale: inpaintReq.req.cfgRescale,
          sampler: inpaintReq.req.sampler,
          noiseSchedule: inpaintReq.req.noiseSchedule,
          seed: inpaintReq.seed,
          strength: inpaintReq.strength,
          styleName: inpaintReq.req.styleName,
          resolvedPrompt: inpaintReq.req.finalPrompt,
          negativePrompt: inpaintReq.req.negativePrompt,
          rawTag: storageKeyTag,
          editedTag: promptOverride !== null ? normalizeTagForKey(promptOverride) : undefined,
        },
      });

      appendGenLog({
        status: 'ok',
        model: inpaintReq.inpaintModel,
        size: `${inpaintReq.width}×${inpaintReq.height}`,
        durationSec,
        styleName: inpaintReq.req.styleName,
        rawTag: promptOverride !== null ? normalizeTagForKey(promptOverride) : storageKeyTag,
        finalPrompt: inpaintReq.req.finalPrompt,
        negativePrompt: inpaintReq.req.negativePrompt,
        notes: `局部重绘（强度 ${inpaintReq.strength}）`,
      });

      return { ...saved, durationSec };
    } catch (err) {
      appendGenLog({
        status: 'error',
        model: inpaintReq.inpaintModel,
        size: `${inpaintReq.width}×${inpaintReq.height}`,
        styleName: inpaintReq.req.styleName,
        rawTag: storageKeyTag,
        finalPrompt: inpaintReq.req.finalPrompt,
        negativePrompt: inpaintReq.req.negativePrompt,
        error: err?.message || String(err),
        notes: '局部重绘失败',
      });
      throw err;
    } finally {
      clearTimeout(timer);
      lastFinishedAt = Date.now();
    }
  }));

  serialChain = serialChain.catch(() => {});
  return taskPromise;
}

/**
 * 将刚生成的图片在浏览器内存中压缩为轻量画风预览图（maxSide=768px，约 40~90KB）
 */
function makeLightweightStyleThumb(dataUrl, maxSide = 768) {
  if (!dataUrl || typeof document === 'undefined' || typeof Image === 'undefined') {
    return Promise.resolve(dataUrl || '');
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width || 1;
        const h = img.naturalHeight || img.height || 1;
        const scale = Math.min(1, maxSide / Math.max(w, h));
        const tw = Math.max(1, Math.round(w * scale));
        const th = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement('canvas');
        canvas.width = tw;
        canvas.height = th;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, tw, th);
        ctx.drawImage(img, 0, 0, tw, th);
        let out = '';
        try {
          out = canvas.toDataURL('image/webp', 0.88);
          if (!out || !out.startsWith('data:image/webp')) out = '';
        } catch {
          out = '';
        }
        if (!out) {
          out = canvas.toDataURL('image/jpeg', 0.88);
        }
        resolve(out || dataUrl);
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

/**
 * 生图成功后，仅为尚无预览图的画风自动配一张默认封面：
 * - 仅在开启 `cfg.styles.autoPreviewFromGen` 且该画风当前没有任何预览图（`!preset.previewImageId`）时触发一次；
 * - 一旦已有预览图（无论是自动配的首张还是手动上传/推送），后续出图均不再自动覆盖，零重复读写、零旧图堆积；
 * - 若想重新自动配图，只需点「清除」即可在下次出图时重新自动配一张，或随时点「换图」手动更换。
 */
export async function maybeAutoUpdateStylePreview(styleName, dataUrl, cfg = getConfig()) {
  if (!styleName || !dataUrl) return false;
  if (cfg?.styles?.autoPreviewFromGen === false) return false;
  const preset = cfg?.styles?.presets?.[styleName];
  if (!preset) return false;

  // 已有预览图（无论自动还是手动）即直接跳过，不再自动覆写
  if (preset.previewImageId) {
    return false;
  }

  const thumbUrl = await makeLightweightStyleThumb(dataUrl, 768);
  if (!thumbUrl) return false;

  const imgId = await saveConfigImage(thumbUrl, '');
  if (!imgId) return false;

  // 异步压缩/上传期间再次校验：若期间用户已手动上传或已有其他图先写入，则清理多余副本不覆盖
  const latestPreset = cfg?.styles?.presets?.[styleName];
  if (!latestPreset || latestPreset.previewImageId) {
    return false;
  }

  latestPreset.previewImageId = imgId;
  latestPreset.previewSource = 'auto';
  syncPresetAssetFieldToBaseline('style', styleName, 'previewImageId', imgId, cfg);
  syncPresetAssetFieldToBaseline('style', styleName, 'previewSource', 'auto', cfg);
  saveConfig('styles-autopreview', false);
  return true;
}

