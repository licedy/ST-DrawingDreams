/**
 * 「绘梦」PNG 元数据解析工具（零依赖）
 * - 解析 NovelAI 生成 PNG 内嵌的 tEXt / iTXt 信息块（Comment JSON / Description / Software）
 * - 兼容 WebUI parameters 文本格式
 * - 用于为未写入完整 genParams 的旧版缓存图自动补全 seed、steps、scale、sampler、prompt、uc 等完整参数
 */

import { base64ToUint8 } from './zip.js';

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function readU32BE(bytes, off) {
  return (
    ((bytes[off] << 24) >>> 0) +
    ((bytes[off + 1] << 16) >>> 0) +
    ((bytes[off + 2] << 8) >>> 0) +
    (bytes[off + 3] >>> 0)
  );
}

function decodeLatin1(bytes) {
  let out = '';
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return out;
}

function decodeUtf8(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return decodeLatin1(bytes);
  }
}

/**
 * 从 PNG 字节数组中提取所有 tEXt / iTXt 键值与宽高
 */
export function parsePngTextChunksFromBytes(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 33) return null;
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIG[i]) return null;
  }

  const chunks = {};
  let width = null;
  let height = null;
  let offset = 8;

  while (offset + 12 <= bytes.length) {
    const length = readU32BE(bytes, offset);
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7]
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd > bytes.length) break;

    if (type === 'IHDR' && length >= 8) {
      width = readU32BE(bytes, dataStart);
      height = readU32BE(bytes, dataStart + 4);
    } else if (type === 'tEXt' && length > 0) {
      const slice = bytes.subarray(dataStart, dataEnd);
      const sep = slice.indexOf(0);
      if (sep > 0) {
        const key = decodeLatin1(slice.subarray(0, sep));
        const val = decodeUtf8(slice.subarray(sep + 1));
        chunks[key] = val;
      }
    } else if (type === 'iTXt' && length > 0) {
      const slice = bytes.subarray(dataStart, dataEnd);
      const sep1 = slice.indexOf(0);
      if (sep1 > 0 && sep1 + 3 < slice.length) {
        const key = decodeLatin1(slice.subarray(0, sep1));
        const compFlag = slice[sep1 + 1];
        if (compFlag === 0) {
          // 跳过 language tag (\0) 和 translated keyword (\0)
          const sep2 = slice.indexOf(0, sep1 + 3);
          const sep3 = sep2 !== -1 ? slice.indexOf(0, sep2 + 1) : -1;
          if (sep3 !== -1) {
            chunks[key] = decodeUtf8(slice.subarray(sep3 + 1));
          }
        }
      }
    } else if (type === 'IEND') {
      break;
    }

    offset = dataEnd + 4; // 跳过 4 字节 CRC
  }

  return { width, height, chunks };
}

/**
 * 将提取到的 PNG 文本块规范化为统一生成参数对象
 */
export function normalizePngChunksToGenParams(parsed) {
  if (!parsed || !parsed.chunks) return null;
  const { width, height, chunks } = parsed;
  const out = {};
  if (width) out.width = width;
  if (height) out.height = height;

  if (chunks.Software) out.engine = chunks.Software;
  if (chunks.Source) out.model = chunks.Source;
  if (chunks.Description && !out.resolvedPrompt) out.resolvedPrompt = chunks.Description;

  if (chunks.Comment) {
    try {
      const comment = JSON.parse(chunks.Comment);
      if (comment && typeof comment === 'object') {
        if (comment.prompt) out.resolvedPrompt = String(comment.prompt);
        if (comment.uc) out.negativePrompt = String(comment.uc);
        if (comment.seed != null) out.seed = Number(comment.seed);
        if (comment.steps != null) out.steps = Number(comment.steps);
        if (comment.scale != null) out.scale = Number(comment.scale);
        if (comment.cfg_rescale != null) out.cfgRescale = Number(comment.cfg_rescale);
        if (comment.sampler) out.sampler = String(comment.sampler);
        if (comment.noise_schedule) out.noiseSchedule = String(comment.noise_schedule);
        if (comment.width) out.width = Number(comment.width);
        if (comment.height) out.height = Number(comment.height);
        if (comment.sm !== undefined) out.sm = Boolean(comment.sm);
        if (comment.sm_dyn !== undefined) out.smDyn = Boolean(comment.sm_dyn);
        if (comment.v4_prompt?.caption?.base_caption && !out.resolvedPrompt) {
          out.resolvedPrompt = String(comment.v4_prompt.caption.base_caption);
        }
        if (comment.v4_negative_prompt?.caption?.base_caption && !out.negativePrompt) {
          out.negativePrompt = String(comment.v4_negative_prompt.caption.base_caption);
        }
      }
    } catch {
      // 非 JSON Comment 静默跳过
    }
  }

  // 兼容 SD WebUI parameters 文本块
  if (chunks.parameters && !out.resolvedPrompt) {
    const raw = String(chunks.parameters);
    const negIdx = raw.indexOf('Negative prompt:');
    const stepsIdx = raw.indexOf('Steps:');
    if (negIdx !== -1) {
      out.resolvedPrompt = raw.slice(0, negIdx).trim();
      const negEnd = stepsIdx > negIdx ? stepsIdx : raw.length;
      out.negativePrompt = raw.slice(negIdx + 16, negEnd).trim();
    } else if (stepsIdx !== -1) {
      out.resolvedPrompt = raw.slice(0, stepsIdx).trim();
    }
    if (stepsIdx !== -1) {
      const tail = raw.slice(stepsIdx);
      const mSteps = tail.match(/Steps:\s*(\d+)/i);
      const mSampler = tail.match(/Sampler:\s*([^,\n]+)/i);
      const mCfg = tail.match(/CFG scale:\s*([\d.]+)/i);
      const mSeed = tail.match(/Seed:\s*(\d+)/i);
      const mModel = tail.match(/Model:\s*([^,\n]+)/i);
      if (mSteps) out.steps = Number(mSteps[1]);
      if (mSampler) out.sampler = mSampler[1].trim();
      if (mCfg) out.scale = Number(mCfg[1]);
      if (mSeed) out.seed = Number(mSeed[1]);
      if (mModel && !out.model) out.model = mModel[1].trim();
    }
  }

  return Object.keys(out).length > 0 ? out : null;
}

/**
 * 从图片 DataURL 或同源 URL 提取 PNG 生成参数（不抛错，失败返回 null）
 */
export async function extractPngGenParams(src) {
  if (!src || typeof src !== 'string') return null;
  try {
    let bytes = null;
    if (src.startsWith('data:image/png')) {
      const comma = src.indexOf(',');
      if (comma === -1) return null;
      bytes = base64ToUint8(src.slice(comma + 1));
    } else if (src.startsWith('data:')) {
      return null; // JPEG / WebP 无 PNG tEXt 块
    } else {
      const resp = await fetch(src);
      if (!resp.ok) return null;
      const buf = await resp.arrayBuffer();
      bytes = new Uint8Array(buf);
    }
    const parsed = parsePngTextChunksFromBytes(bytes);
    return normalizePngChunksToGenParams(parsed);
  } catch {
    return null;
  }
}
