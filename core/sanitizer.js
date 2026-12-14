/**
 * 「绘梦」纯净图片下载器（防扒画师串与隐写元数据）
 * - 绘制到离屏 Canvas，先铺纯色底再画图像，并强制将所有像素 Alpha 通道设为 255
 * - 彻底清除 NovelAI PNG 的 tEXt/iTXt/zTXt 元数据块以及 Alpha 通道里的 stealth_pngcomp 隐写数据
 */

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('加载图片失败，无法导出纯净图'));
    img.src = src;
  });
}

/**
 * 将图片清洗为完全不含任何元数据与隐写像素的纯净 PNG Blob
 */
export async function sanitizeImageToCleanPngBlob(dataUrlOrUrl) {
  let source = dataUrlOrUrl;

  // 若为同源或可抓取远程 URL，先转成 ObjectURL 避免污染 canvas
  let tempObjectUrl = null;
  if (typeof source === 'string' && !source.startsWith('data:') && !source.startsWith('blob:')) {
    try {
      const resp = await fetch(source);
      if (resp.ok) {
        const blob = await resp.blob();
        tempObjectUrl = URL.createObjectURL(blob);
        source = tempObjectUrl;
      }
    } catch {
      // 回退直接加载
    }
  }

  try {
    const img = await loadImageElement(source);
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (!width || !height) {
      throw new Error('图片尺寸无效');
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    // 先铺不透明纯白底再绘原图
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    // 遍历所有像素强制 Alpha = 255，彻底破坏隐藏在 Alpha LSB 里的 stealth_pngcomp 隐写串
    const imgData = ctx.getImageData(0, 0, width, height);
    const data = imgData.data;
    for (let i = 3; i < data.length; i += 4) {
      data[i] = 255;
    }
    ctx.putImageData(imgData, 0, 0);

    return await new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (!blob) return reject(new Error('导出纯净 PNG 失败'));
        resolve(blob);
      }, 'image/png');
    });
  } finally {
    if (tempObjectUrl) {
      URL.revokeObjectURL(tempObjectUrl);
    }
  }
}

/**
 * 清洗并触发浏览器下载纯净无元数据 PNG 图片
 */
export async function downloadCleanImage(dataUrlOrUrl, filename = '') {
  const safeName = (filename || `huimeng_${Date.now()}`).replace(/\.[^.]+$/, '') + '.png';
  const blob = await sanitizeImageToCleanPngBlob(dataUrlOrUrl);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return { filename: safeName, size: blob.size };
}
