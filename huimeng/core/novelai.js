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
} from './config.js';
import { extractImageBase64FromResponse } from './zip.js';
import { saveImageToCache, normalizeTagForKey } from './storage.js';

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
  const sizeRegex = /,?\s*(\d{2,4})\s*[xX×]\s*(\d{2,4})(?=[;\s,]|$)/;
  const match = text.match(sizeRegex);
  if (match) {
    const w = Math.max(64, Math.round(parseInt(match[1], 10) / 64) * 64);
    const h = Math.max(64, Math.round(parseInt(match[2], 10) / 64) * 64);
    const cleaned = text
      .replace(sizeRegex, '')
      .replace(/\bsize\s*:\s*;?\s*/gi, '')
      .replace(/^\s*[,;]+\s*/, '')
      .trim();
    return { text: cleaned, width: w, height: h, matched: true };
  }

  // 兼容简洁关键词：横图/landscape -> 1216x832, 竖图/portrait -> 832x1216, 方图/square -> 1024x1024
  const orientRegex = /(?:^|[,;\s])(?:size\s*:\s*)?(landscape|portrait|square|横图|竖图|方图)(?=[,;\s]|$)/i;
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
    const cleaned = text.replace(orientRegex, '').replace(/^[,\s;]+|[,\s;]+$/g, '').trim();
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
    out = out.replace(new RegExp(escaped, 'gi'), to);
  }
  return out.replace(/,\s*,+/g, ', ').replace(/^,\s*|\s*,\s*$/g, '').trim();
}

function joinParts(parts) {
  return parts
    .map((p) => String(p || '').trim().replace(/^,+|,+$/g, '').trim())
    .filter(Boolean)
    .join(', ');
}

function parseCoordinateCenter(raw) {
  if (!raw) return { x: 0.5, y: 0.5 };
  const s = String(raw).trim();
  const m = s.match(/([0-9.]+)\s*,\s*([0-9.]+)/);
  if (m) {
    const x = Math.min(1, Math.max(0, parseFloat(m[1])));
    const y = Math.min(1, Math.max(0, parseFloat(m[2])));
    if (!Number.isNaN(x) && !Number.isNaN(y)) return { x, y };
  }
  return { x: 0.5, y: 0.5 };
}

function parseMultiCharacterPrompt(promptText, useAiDefaultCoords) {
  const sceneMatch = promptText.match(/Scene Composition:([\s\S]*?);/i);
  const baseScene = sceneMatch ? sceneMatch[1].trim() : promptText;
  const chars = [];
  const charRegex = /Character\s+(\d+)\s+Prompt:([\s\S]*?)(?:\|\s*centers\s*:\s*([^;]+?))?\s*;/gi;
  let m;
  while ((m = charRegex.exec(promptText)) !== null) {
    const id = parseInt(m[1], 10);
    const content = (m[2] || '').trim();
    if (!content) continue;
    chars.push({
      id,
      prompt: content,
      uc: '',
      center: useAiDefaultCoords ? { x: 0.5, y: 0.5 } : parseCoordinateCenter(m[3]),
    });
  }
  const ucRegex = /Character\s+(\d+)\s+UC:([\s\S]*?);/gi;
  let u;
  while ((u = ucRegex.exec(promptText)) !== null) {
    const id = parseInt(u[1], 10);
    const target = chars.find((c) => c.id === id);
    if (target) target.uc = (u[2] || '').trim();
  }
  chars.sort((a, b) => a.id - b.id);
  return { baseScene, chars };
}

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

  if (isV3) {
    delete p.reference_image_multiple_cached;
    delete p.v4_prompt;
    delete p.v4_negative_prompt;
    delete p.characterPrompts;
    delete p.autoSmea;
    delete p.inpaintImg2ImgStrength;
  } else if (isV4) {
    delete p.reference_image_multiple;
    delete p.reference_information_extracted_multiple;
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
    if (p.sampler === 'ddim_v3') {
      p.sampler = 'k_euler_ancestral';
    }
    if (actualModel.includes('medium')) {
      delete p.cfg_rescale;
      p.steps = 14;
      p.sampler = 'k_euler_ancestral';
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
 * 构建完整 NovelAI 请求体（便于真实生图与自动化单测校验）
 */
export function buildNovelAIRequest(rawTag, cfg = getConfig()) {
  const profile = getActiveNaiProfile(cfg);
  const normalized = normalizeTagForKey(rawTag);
  const sizeInfo = extractAndStripPromptSize(normalized);
  const cleanText = stripChineseAnnotations(sizeInfo.text);

  const width = cfg.general.aiAutoResolution && sizeInfo.matched ? sizeInfo.width : Number(profile.width) || 832;
  const height = cfg.general.aiAutoResolution && sizeInfo.matched ? sizeInfo.height : Number(profile.height) || 1216;

  const baseModel = profile.model || 'nai-diffusion-4-5-full';
  const isV5 = baseModel.includes('nai-diffusion-5');
  const isV3 = baseModel === 'nai-diffusion-3';
  const isMediumEffort = baseModel === 'nai-diffusion-5-full' && profile.v5Effort === 'medium';
  const actualModel = isMediumEffort ? 'nai-diffusion-5-full-medium' : baseModel;

  const stylePicked = pickEffectiveStylePreset(cfg);
  const aqt = getAqtForModel(baseModel, profile.aqtEnabled);
  const ucp = getUcpForModel(baseModel, profile.ucpPreset);

  const isMultiChar = !isV3 && cleanText.includes('Scene Composition');
  let basePromptCore = cleanText;
  let parsedChars = [];

  if (isMultiChar) {
    const mc = parseMultiCharacterPrompt(cleanText, profile.aiDefaultCoords);
    basePromptCore = mc.baseScene;
    parsedChars = mc.chars.map((c) => ({
      ...c,
      prompt: applyWordReplacements(c.prompt, cfg.styles.replacements)
        .replace(/\b1boy\b/gi, 'boy')
        .replace(/\b1girl\b/gi, 'girl'),
    }));
  }

  const replacedMain = applyWordReplacements(basePromptCore, cfg.styles.replacements);
  let finalPrompt = joinParts([
    stylePicked.preset.fixedPrompt,
    replacedMain,
    stylePicked.preset.fixedPromptEnd,
    aqt,
  ]);
  if (profile.addFurryDataset) {
    finalPrompt = finalPrompt ? `fur dataset, ${finalPrompt}` : 'fur dataset';
  }

  const negativePrompt = joinParts([stylePicked.preset.negativePrompt, ucp]);

  const seed = !profile.seed || Number(profile.seed) <= 0 ? generateRandomSeed() : Number(profile.seed);
  const useCoords = !profile.aiDefaultCoords;
  const skipCfg = profile.variety ? calculateSkipCfgAboveSigma(width, height, baseModel) : null;

  let parameters;
  if (isV3) {
    parameters = {
      params_version: 3,
      width,
      height,
      scale: Number(profile.scale) || 5,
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
      scale: Number(profile.scale) || 5,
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

  return {
    actualModel,
    finalPrompt,
    negativePrompt,
    width: cleanedParameters.width,
    height: cleanedParameters.height,
    seed: cleanedParameters.seed,
    steps: cleanedParameters.steps,
    styleName: stylePicked.id,
    styleIsRandom: stylePicked.isRandom,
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

async function syncTavernSecretKey(apiKey, cfg) {
  const ctx = getStContext();
  const readResp = await fetch('/api/secrets/read', {
    method: 'POST',
    headers: ctx.getRequestHeaders(),
    body: JSON.stringify({}),
  });
  if (!readResp.ok) return;

  if (cfg.novelai.apiKeySecretId) {
    await fetch('/api/secrets/delete', {
      method: 'POST',
      headers: ctx.getRequestHeaders(),
      body: JSON.stringify({ id: cfg.novelai.apiKeySecretId, key: 'api_key_novel' }),
    }).catch(() => {});
  }

  const writeResp = await fetch('/api/secrets/write', {
    method: 'POST',
    headers: ctx.getRequestHeaders(),
    body: JSON.stringify({ key: 'api_key_novel', value: apiKey, label: '绘梦设置的 NovelAI Key' }),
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
      });
    }
  } catch {
    // 部分酒馆版本返回纯文本，继续请求
  }
}

/**
 * 串行排队调用 NovelAI 生成图片，自动解压 ZIP、写入缓存、记录日志
 */
export function generateImageWithNovelAI(rawTag, { onQueueWait } = {}) {
  const normalizedTag = normalizeTagForKey(rawTag);
  if (!normalizedTag) {
    return Promise.reject(new Error('提示词为空，无法生图'));
  }

  // 若同一条提示词已在排队或生成中，复用同一 Promise 防止重复扣费
  if (inflightByTag.has(normalizedTag)) {
    return inflightByTag.get(normalizedTag);
  }

  const taskPromise = (serialChain = serialChain.then(async () => {
    const cfg = getConfig();
    const apiKey = String(cfg.novelai.apiKey || '').trim();
    if (!apiKey || apiKey === '000000') {
      const err = new Error('还没填 NovelAI API Key，请先到「画室」页填写');
      appendGenLog({ status: 'error', rawTag: normalizedTag, error: err.message });
      throw err;
    }

    // 生图间隔等待
    const intervalMs = Math.max(0, Number(cfg.general.genIntervalMs) || 0);
    const sinceLast = Date.now() - lastFinishedAt;
    if (lastFinishedAt > 0 && sinceLast < intervalMs) {
      if (typeof onQueueWait === 'function') onQueueWait(intervalMs - sinceLast);
      await sleep(intervalMs - sinceLast);
    }

    const req = buildNovelAIRequest(normalizedTag, cfg);
    const startTs = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('生图超时（180 秒无响应）')), REQUEST_TIMEOUT_MS);

    try {
      let base64Image = '';

      if (cfg.novelai.client === 'jiuguan') {
        if (cfg.novelai.siteMode === 'custom') {
          throw new Error('酒馆后端模式暂不支持自定义反代站点，请切到「浏览器直连」');
        }
        const ctx = getStContext();
        await syncTavernSecretKey(apiKey, cfg);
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

      const saved = await saveImageToCache(normalizedTag, dataUrl, {
        genParams: {
          engine: 'NovelAI',
          model: req.actualModel,
          width: req.width,
          height: req.height,
          steps: req.steps,
          seed: req.seed,
          styleName: req.styleName,
          resolvedPrompt: req.finalPrompt,
          negativePrompt: req.negativePrompt,
          rawTag: normalizedTag,
        },
      });

      appendGenLog({
        status: 'ok',
        model: req.actualModel,
        size: `${req.width}×${req.height}`,
        durationSec,
        styleName: req.styleIsRandom ? `${req.styleName}（随机）` : req.styleName,
        rawTag: normalizedTag,
        finalPrompt: req.finalPrompt,
        negativePrompt: req.negativePrompt,
      });

      return {
        ...saved,
        durationSec,
        requestInfo: req,
      };
    } catch (err) {
      const msg = err?.message || String(err);
      appendGenLog({
        status: 'error',
        model: req.actualModel,
        size: `${req.width}×${req.height}`,
        styleName: req.styleName,
        rawTag: normalizedTag,
        finalPrompt: req.finalPrompt,
        negativePrompt: req.negativePrompt,
        error: msg,
      });
      throw err;
    } finally {
      clearTimeout(timer);
      lastFinishedAt = Date.now();
    }
  }));

  // 避免链条被前一次失败阻断
  serialChain = serialChain.catch(() => {});

  inflightByTag.set(normalizedTag, taskPromise);
  taskPromise.finally(() => {
    inflightByTag.delete(normalizedTag);
  });

  return taskPromise;
}
