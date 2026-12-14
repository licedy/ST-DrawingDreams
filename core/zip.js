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

/* ==================== 纯 JS 零依赖标准 ZIP 打包器（用于图库批量打包下载） ==================== */

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32Bytes(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * 将多个文件打包为标准无压缩（Stored）ZIP 字节数组
 * 图片本身（PNG/JPG/WebP）已高度压缩，Stored 模式速度最快、内存占用最低，兼容所有手机与电脑解压工具
 * @param {Array<{ name: string, bytes: Uint8Array }>} files
 * @returns {Uint8Array}
 */
export function createZipBytes(files) {
  const encoder = new TextEncoder();
  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((now.getSeconds() >> 1) & 0x1f);
  const dosDate =
    ((Math.max(1980, now.getFullYear()) - 1980) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    if (!file || !file.bytes) continue;
    const data = file.bytes instanceof Uint8Array ? file.bytes : new Uint8Array(file.bytes);
    const nameBytes = encoder.encode(String(file.name || 'image.png'));
    const crc = crc32Bytes(data);
    const size = data.length;

    // Local File Header (30 bytes + name)
    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true); // signature
    lv.setUint16(4, 20, true); // version needed (2.0)
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // method: stored
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    // Central Directory Header (46 bytes + name)
    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true); // signature
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, 0x0800, true); // UTF-8 flag
    cv.setUint16(10, 0, true); // method: stored
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);

    localParts.push(lh, data);
    centralParts.push(ch);
    offset += lh.length + data.length;
  }

  let cdSize = 0;
  for (const part of centralParts) cdSize += part.length;

  // End of Central Directory Record (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, centralParts.length, true);
  ev.setUint16(10, centralParts.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLen = offset + cdSize + eocd.length;
  const result = new Uint8Array(totalLen);
  let pos = 0;
  for (const part of localParts) {
    result.set(part, pos);
    pos += part.length;
  }
  for (const part of centralParts) {
    result.set(part, pos);
    pos += part.length;
  }
  result.set(eocd, pos);
  return result;
}

export function createZipBlob(files) {
  return new Blob([createZipBytes(files)], { type: 'application/zip' });
}
