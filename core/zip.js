/**
 * 轻量无依赖 NovelAI 响应图像 / ZIP 提取器
 * - 兼容二进制 ZIP（Stored=0 / Deflate=8）、原始 PNG、Base64 ZIP、Base64 PNG、DataURL
 * - 如环境带有 window.JSZip / window.stChatu8JSZip，同时支持作为 Deflate 回退
 * - 智能识别 JSON / HTML 错误响应并给出清晰中文报错
 */

export function uint8ToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  if (typeof btoa === 'function') {
    return btoa(binary);
  }
  return Buffer.from(bytes).toString('base64');
}

export function base64ToUint8(b64) {
  const clean = String(b64 || '').replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  if (typeof atob === 'function') {
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(clean, 'base64'));
}

async function inflateRawBytes(compressedBytes) {
  if (typeof DecompressionStream === 'function') {
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(compressedBytes);
    writer.close();
    const outBuffer = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(outBuffer);
  }
  throw new Error('当前运行环境不支持 DecompressionStream(deflate-raw)');
}

function parseZipEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const len = bytes.length;
  const entries = [];

  // 优先查找 End of Central Directory (0x06054b50)
  const minEocd = Math.max(0, len - 65557);
  let eocdPos = -1;
  for (let i = len - 22; i >= minEocd; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }

  if (eocdPos !== -1) {
    const cdCount = view.getUint16(eocdPos + 10, true);
    const cdOffset = view.getUint32(eocdPos + 16, true);
    let ptr = cdOffset;
    const decoder = new TextDecoder('utf-8');

    for (let idx = 0; idx < cdCount && ptr + 46 <= len; idx++) {
      if (view.getUint32(ptr, true) !== 0x02014b50) break;
      const method = view.getUint16(ptr + 10, true);
      const compSize = view.getUint32(ptr + 20, true);
      const nameLen = view.getUint16(ptr + 28, true);
      const extraLen = view.getUint16(ptr + 30, true);
      const commentLen = view.getUint16(ptr + 32, true);
      const localOffset = view.getUint32(ptr + 42, true);
      const name = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));

      if (localOffset + 30 <= len && view.getUint32(localOffset, true) === 0x04034b50) {
        const lNameLen = view.getUint16(localOffset + 26, true);
        const lExtraLen = view.getUint16(localOffset + 28, true);
        const dataStart = localOffset + 30 + lNameLen + lExtraLen;
        const dataEnd = Math.min(len, dataStart + compSize);
        entries.push({
          name,
          method,
          data: bytes.subarray(dataStart, dataEnd),
        });
      }
      ptr += 46 + nameLen + extraLen + commentLen;
    }
  }

  // 回退：顺序读取 Local File Header (0x04034b50)
  if (entries.length === 0 && len >= 30 && view.getUint32(0, true) === 0x04034b50) {
    const decoder = new TextDecoder('utf-8');
    const method = view.getUint16(8, true);
    const compSize = view.getUint32(18, true);
    const nameLen = view.getUint16(26, true);
    const extraLen = view.getUint16(28, true);
    const name = decoder.decode(bytes.subarray(30, 30 + nameLen));
    const dataStart = 30 + nameLen + extraLen;
    const dataEnd = compSize > 0 ? Math.min(len, dataStart + compSize) : len;
    entries.push({ name, method, data: bytes.subarray(dataStart, dataEnd) });
  }

  return entries;
}

function formatJsonError(parsed, rawText) {
  const errMsg = parsed?.message || parsed?.error?.message || parsed?.error || parsed?.msg || parsed?.detail;
  if (errMsg) {
    return `接口返回错误：${typeof errMsg === 'object' ? JSON.stringify(errMsg) : errMsg}`;
  }
  return `接口返回了 JSON 但没有图片数据：${rawText.slice(0, 150)}`;
}

async function extractFirstImageFromZipBytes(zipBytes) {
  // 1) 纯 JS 原生解析（Stored & Deflate）
  try {
    const entries = parseZipEntries(zipBytes);
    const target =
      entries.find((e) => !e.name.endsWith('/') && /\.(png|jpe?g|webp)$/i.test(e.name)) ||
      entries.find((e) => !e.name.endsWith('/'));

    if (target) {
      let fileBytes;
      if (target.method === 0) {
        fileBytes = target.data;
      } else if (target.method === 8) {
        fileBytes = await inflateRawBytes(target.data);
      } else {
        throw new Error(`不支持的 ZIP 压缩方式: ${target.method}`);
      }
      return uint8ToBase64(fileBytes);
    }
  } catch (nativeErr) {
    // 若存在 JSZip，尝试回退
    const JSZipCtor = typeof window !== 'undefined' ? (window.stChatu8JSZip || window.JSZip) : null;
    if (JSZipCtor && typeof JSZipCtor.loadAsync === 'function') {
      const zip = await JSZipCtor.loadAsync(zipBytes);
      const names = Object.keys(zip.files).filter((k) => !zip.files[k].dir);
      const pick = names.find((k) => /\.(png|jpe?g|webp)$/i.test(k)) || names[0];
      if (!pick) throw new Error('ZIP 压缩包内没有图片文件');
      return await zip.files[pick].async('base64');
    }
    throw nativeErr;
  }

  throw new Error('未能从 ZIP 压缩包中提取到图片');
}

/**
 * 从 NovelAI 返回的 ArrayBuffer / Uint8Array / Blob / Base64 字符串中提取纯 Base64 图像数据
 * @returns {Promise<string>} 纯 Base64（不含 data:image/... 前缀）
 */
export async function extractImageBase64FromResponse(inputData) {
  if (!inputData) {
    throw new Error('返回数据为空，无法提取图片');
  }

  if (typeof inputData === 'string') {
    const trimmed = inputData.trim();
    if (trimmed.startsWith('data:image/')) {
      const idx = trimmed.indexOf(',');
      return idx !== -1 ? trimmed.slice(idx + 1) : trimmed;
    }
    if (trimmed.startsWith('iVBORw0KGgo') || trimmed.startsWith('/9j/')) {
      return trimmed;
    }
    if (trimmed.startsWith('UEsDB')) {
      return await extractFirstImageFromZipBytes(base64ToUint8(trimmed));
    }
    if (trimmed.startsWith('{')) {
      const parsed = JSON.parse(trimmed);
      if (parsed.images?.[0]) return parsed.images[0];
      if (parsed.image) return parsed.image;
      throw new Error(formatJsonError(parsed, trimmed));
    }
    if (trimmed.startsWith('<') && /<!doctype|<html/i.test(trimmed)) {
      const m = trimmed.match(/<title[^>]*>([^<]+)<\/title>/i);
      throw new Error(`接口返回了网页而非图片${m ? `（${m[1].trim()}）` : ''}，请检查网络或代理地址`);
    }
    throw new Error(`无法识别的返回内容：${trimmed.slice(0, 120)}`);
  }

  let bytes = null;
  if (inputData instanceof Uint8Array) {
    bytes = inputData;
  } else if (inputData instanceof ArrayBuffer) {
    bytes = new Uint8Array(inputData);
  } else if (typeof Blob !== 'undefined' && inputData instanceof Blob) {
    bytes = new Uint8Array(await inputData.arrayBuffer());
  }

  if (!bytes || bytes.length === 0) {
    throw new Error('返回数据为空');
  }

  // PNG magic: 89 50 4E 47
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return uint8ToBase64(bytes);
  }
  // JPEG magic: FF D8 FF
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return uint8ToBase64(bytes);
  }
  // ZIP magic: PK (50 4B)
  if (bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    return await extractFirstImageFromZipBytes(bytes);
  }

  // 尝试按文本解析
  const text = new TextDecoder('utf-8').decode(bytes).trim();
  if (text.startsWith('UEsDB') || text.startsWith('iVBORw0KGgo') || text.startsWith('data:image/') || text.startsWith('{') || text.startsWith('<')) {
    return await extractImageBase64FromResponse(text);
  }

  const headHex = Array.from(bytes.slice(0, 4)).map((b) => '0x' + b.toString(16).padStart(2, '0')).join(', ');
  throw new Error(`返回的既不是 ZIP 也不是图片文件（前导字节: ${headHex}）`);
}
