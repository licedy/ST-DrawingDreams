/**
 * 「绘梦」单张图片控制台
 * - 支持历史多图左右切换、手势左滑/右滑、底部缩略图条、键盘方向键/ESC、同步回聊天槽位
 * - 支持滚轮缩放、双指捏合缩放、双击 2 倍缩放/复位、放大后拖拽平移
 * - 底部操作栏：横屏全屏、下载原图（保留原始元数据）、生成参数（含 seed/步数/服从度/采样器/噪点表及 PNG 实时反解）、设为画风预览、删除图片
 */

import {
  getMergedImagesByMd5,
  resolveImageDataUrl,
  setActiveImageIndex,
  deleteCachedImageWithUndo,
  restoreDeletedImages,
  ensureEntryGenParams,
  formatBytes,
} from '../core/storage.js';
import { getConfig, saveConfig, syncPresetAssetFieldToBaseline } from '../core/config.js';
import { saveConfigImage } from '../core/references.js';
import { extractPngGenParams } from '../core/pngMeta.js';
import { refreshSlotByElement, scanAllMessages } from '../core/chatRunner.js';
import { base64ToUint8 } from '../core/zip.js';
import { syncHuimengTheme } from './themeSync.js';
import { shieldOverlayElement, setActiveViewerKeyHandler } from './overlayShield.js';
import { enhanceSelectDropdowns, closeActiveDropdown } from './dropdownMemory.js';

let activeViewerEl = null;
let activeCleanup = null;

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDateTime(ts) {
  if (!ts) return '未知';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatSourceLabel(source) {
  if (source === 'legacy-server') return '旧版酒馆服务端';
  if (source === 'legacy-db') return '旧版浏览器缓存（chatu8_gallery）';
  if (source === 'server') return '绘梦酒馆服务端';
  if (source === 'db') return '浏览器缓存（drawing_dreams_gallery）';
  return '本地/对话原图';
}

function makePreviewThumbDataUrl(src, maxSide = 2048) {
  return new Promise((resolve, reject) => {
    // 手动从看图器推送为画风预览时：若本身就是 3.5MB 以内的原图 DataURL，直接原样无损保留，点开绝不糊
    if (typeof src === 'string' && src.startsWith('data:image/') && src.length <= 4.7 * 1024 * 1024) {
      return resolve(src);
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        if (!w || !h) return reject(new Error('无法读取图片尺寸'));
        const ratio = Math.min(1, maxSide / Math.max(w, h));
        const tw = Math.max(1, Math.round(w * ratio));
        const th = Math.max(1, Math.round(h * ratio));
        const canvas = document.createElement('canvas');
        canvas.width = tw;
        canvas.height = th;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, tw, th);
        const webp = canvas.toDataURL('image/webp', 0.98);
        if (webp && webp.startsWith('data:image/webp')) {
          return resolve(webp);
        }
        resolve(canvas.toDataURL('image/jpeg', 0.98));
      } catch (err) {
        reject(err);
      }
    };
    img.onerror = () => reject(new Error('加载图片生成预览图失败'));
    img.src = src;
  });
}

/**
 * 原样下载原图（完整保留原始 PNG 元数据 / NovelAI 信息块，不经 Canvas 重绘）
 */
export async function downloadOriginalImageWithMetadata(src, filenameBase = 'drawing_dreams_original') {
  if (!src) throw new Error('图片地址为空');

  let blob;
  let ext = 'png';

  if (src.startsWith('data:')) {
    const commaIdx = src.indexOf(',');
    if (commaIdx === -1) throw new Error('图片数据格式异常');
    const header = src.slice(0, commaIdx);
    const body = src.slice(commaIdx + 1);
    const mimeMatch = header.match(/^data:([^;]+)/i);
    const mime = mimeMatch ? mimeMatch[1].toLowerCase() : 'image/png';
    if (mime.includes('jpeg') || mime.includes('jpg')) ext = 'jpg';
    else if (mime.includes('webp')) ext = 'webp';
    else if (mime.includes('gif')) ext = 'gif';
    const bytes = base64ToUint8(body);
    blob = new Blob([bytes], { type: mime });
  } else {
    const resp = await fetch(src);
    if (!resp.ok) throw new Error(`拉取原图失败（HTTP ${resp.status}）`);
    blob = await resp.blob();
    const mime = (blob.type || '').toLowerCase();
    if (mime.includes('jpeg') || mime.includes('jpg')) ext = 'jpg';
    else if (mime.includes('webp')) ext = 'webp';
    else if (mime.includes('gif')) ext = 'gif';
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filenameBase}.${ext}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function closeImageViewerModal() {
  if (activeViewerEl) {
    const dockedToast = activeViewerEl.querySelector('.hm-toast-stack');
    if (dockedToast && typeof document !== 'undefined' && document.body) {
      dockedToast.classList.remove('is-in-viewer-stage');
      document.body.appendChild(dockedToast);
    }
  }
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.remove('hm-viewer-open');
  }
  setActiveViewerKeyHandler(null);
  if (activeCleanup) {
    try {
      activeCleanup();
    } catch {
      // 忽略清理异常
    }
    activeCleanup = null;
  }
  if (activeViewerEl && activeViewerEl.parentNode) {
    activeViewerEl.parentNode.removeChild(activeViewerEl);
  }
  activeViewerEl = null;
}

export async function openImageViewerModal({
  src,
  rawTag = '',
  md5 = '',
  entry = null,
  index = 0,
  slotEl = null,
  galleryList = null,
  galleryIndex = 0,
  quickDelete = false,
  onDeleted = null,
  onRestored = null,
  showToast = () => {},
} = {}) {
  closeImageViewerModal();

  const isGalleryBrowse = Array.isArray(galleryList) && galleryList.length > 0;
  const effectiveMd5 = md5 || entry?.md5 || '';
  let items = isGalleryBrowse
    ? galleryList.map((gEntry, i) => ({
        entry: gEntry,
        src: i === galleryIndex ? src || gEntry?._directSrc || '' : gEntry?._directSrc || '',
        thumbSrc: i === galleryIndex ? src || gEntry?._directSrc || '' : gEntry?._directSrc || '',
        _pngMeta: null,
        _pngMetaTried: false,
      }))
    : [
        {
          entry: entry ? { ...entry, md5: effectiveMd5 || entry.md5 } : null,
          src: src || '',
          thumbSrc: src || '',
          _pngMeta: null,
          _pngMetaTried: false,
        },
      ];
  let currentIndex = isGalleryBrowse ? Math.max(0, Math.min(galleryIndex, items.length - 1)) : 0;
  let effectiveRawTag = rawTag || entry?.genParams?.displayPrompt || entry?.genParams?.rawTag || entry?.rawTag || '';

  // 视图状态
  let isLandscape = false;
  let paramsOpen = false;
  let stylePickerOpen = false;
  let deleteArmed = false;

  // 缩放和平移状态
  let scale = 1;
  let translateX = 0;
  let translateY = 0;
  let isDragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let lastTouchDist = 0;
  let swipeStartX = 0;
  let swipeStartY = 0;
  let swipeActive = false;

  const backdrop = document.createElement('div');
  backdrop.id = 'huimeng-image-viewer';
  backdrop.className = 'hm-viewer-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-label', '单张图片控制台');

  backdrop.innerHTML = `
    <div class="hm-viewer-shell" id="hm-v-shell">
      <!-- 顶部栏：居中页码 + 右上角关闭 -->
      <div class="hm-viewer-top" id="hm-v-top">
        <div class="hm-viewer-counter" id="hm-v-counter">1 / 1</div>
        <button type="button" class="hm-viewer-close" id="hm-v-close" title="关闭 (ESC)" aria-label="关闭">×</button>
      </div>

      <!-- 主图舞台（支持左右切图、滚轮/双指缩放、拖拽与滑动） -->
      <div class="hm-viewer-stage" id="hm-v-stage">
        <button type="button" class="hm-viewer-nav is-prev" id="hm-v-prev" aria-label="上一张" title="上一张 (←)">‹</button>
        <div class="hm-viewer-img-wrap" id="hm-v-img-wrap">
          <img id="hm-v-img" src="${escapeHtml(src || '')}" alt="绘梦原图预览" referrerPolicy="no-referrer" draggable="false" />
        </div>
        <button type="button" class="hm-viewer-nav is-next" id="hm-v-next" aria-label="下一张" title="下一张 (→)">›</button>
      </div>

      <!-- 底部控制区：缩略图条 + 操作按钮栏 + 设为画风预览条 + 完整生成参数面板 -->
      <div class="hm-viewer-bottom" id="hm-v-bottom">
        <div class="hm-viewer-thumbs" id="hm-v-thumbs"></div>
        <div class="hm-viewer-bar" id="hm-v-bar">
          <button type="button" class="hm-viewer-btn" id="hm-v-landscape">横屏全屏</button>
          <button type="button" class="hm-viewer-btn is-primary" id="hm-v-download">下载原图</button>
          <button type="button" class="hm-viewer-btn" id="hm-v-params-btn">生成参数</button>
          <button type="button" class="hm-viewer-btn" id="hm-v-set-style">设为画风预览</button>
          <button type="button" class="hm-viewer-btn is-danger" id="hm-v-delete">删除图片</button>
        </div>
        <div class="hm-viewer-style-picker" id="hm-v-style-picker"></div>
        <div class="hm-viewer-params" id="hm-v-params"></div>
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);
  document.body.classList.add('hm-viewer-open');
  shieldOverlayElement(backdrop);
  syncHuimengTheme(backdrop);
  activeViewerEl = backdrop;

  const shellEl = backdrop.querySelector('#hm-v-shell');
  const counterEl = backdrop.querySelector('#hm-v-counter');
  const stageEl = backdrop.querySelector('#hm-v-stage');
  const existingToastStack = document.querySelector('body > .hm-toast-stack');
  if (existingToastStack && stageEl) {
    existingToastStack.classList.add('is-in-viewer-stage');
    stageEl.appendChild(existingToastStack);
  }
  const imgEl = backdrop.querySelector('#hm-v-img');
  const prevBtn = backdrop.querySelector('#hm-v-prev');
  const nextBtn = backdrop.querySelector('#hm-v-next');
  const thumbsEl = backdrop.querySelector('#hm-v-thumbs');
  const landscapeBtn = backdrop.querySelector('#hm-v-landscape');
  const downloadBtn = backdrop.querySelector('#hm-v-download');
  const paramsBtn = backdrop.querySelector('#hm-v-params-btn');
  const setStyleBtn = backdrop.querySelector('#hm-v-set-style');
  const deleteBtn = backdrop.querySelector('#hm-v-delete');
  const stylePickerEl = backdrop.querySelector('#hm-v-style-picker');
  const paramsEl = backdrop.querySelector('#hm-v-params');

  function applyTransform() {
    imgEl.style.transform = `translate3d(${translateX}px, ${translateY}px, 0) scale(${scale})`;
    imgEl.style.cursor = scale > 1 ? (isDragging ? 'grabbing' : 'grab') : 'zoom-in';
  }

  function resetZoom() {
    scale = 1;
    translateX = 0;
    translateY = 0;
    applyTransform();
  }

  function applyModes() {
    shellEl.classList.toggle('is-landscape', isLandscape);
    landscapeBtn.textContent = isLandscape ? '竖屏模式' : '横屏全屏';
    landscapeBtn.classList.toggle('is-active', isLandscape);
    resetZoom();
  }

  function renderStylePicker() {
    if (!stylePickerOpen) {
      stylePickerEl.classList.remove('is-open');
      setStyleBtn.classList.remove('is-active');
      stylePickerEl.innerHTML = '';
      return;
    }
    stylePickerEl.classList.add('is-open');
    setStyleBtn.classList.add('is-active');

    const cfg = getConfig();
    const presets = cfg.styles?.presets || {};
    const names = Object.keys(presets);
    if (names.length === 0) {
      stylePickerEl.innerHTML = `<span style="font-size:12px;color:var(--hm-muted);">当前没有画风预设，请先在「画室参数 → 画风预设」里新建</span>`;
      return;
    }

    const cur = items[currentIndex] || {};
    const hintStyle = cur.entry?.genParams?.styleName || cfg.styles?.activePresetId || names[0];
    const defaultSel = names.includes(hintStyle) ? hintStyle : names[0];

    stylePickerEl.innerHTML = `
      <span class="hm-vsp-label">绑到画风：</span>
      <select class="hm-select" id="hm-vsp-select" style="flex:1;min-width:120px;min-height:32px;">
        ${names
          .map((n) => `<option value="${escapeHtml(n)}"${n === defaultSel ? ' selected' : ''}>${escapeHtml(n)}</option>`)
          .join('')}
      </select>
      <button type="button" class="hm-btn hm-btn-sm hm-btn-primary" id="hm-vsp-confirm">设为预览图</button>
      <button type="button" class="hm-btn hm-btn-sm" id="hm-vsp-cancel">取消</button>
    `;

    enhanceSelectDropdowns(stylePickerEl);

    stylePickerEl.querySelector('#hm-vsp-cancel')?.addEventListener('click', (e) => {
      e.stopPropagation();
      closeActiveDropdown();
      stylePickerOpen = false;
      renderStylePicker();
    });

    stylePickerEl.querySelector('#hm-vsp-confirm')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      const targetName = stylePickerEl.querySelector('#hm-vsp-select')?.value;
      const curItem = items[currentIndex];
      if (!targetName || !presets[targetName]) return;
      if (!curItem?.src) {
        showToast('图片尚未加载完成', 'error');
        return;
      }
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = '保存中...';
      try {
        let thumbUrl = '';
        try {
          thumbUrl = await makePreviewThumbDataUrl(curItem.src, 2048);
        } catch {
          thumbUrl = curItem.src.startsWith('data:') ? curItem.src : '';
        }
        if (!thumbUrl) throw new Error('无法读取该图片数据以生成预览');
        const imgId = await saveConfigImage(thumbUrl, presets[targetName].previewImageId || '');
        presets[targetName].previewImageId = imgId;
        presets[targetName].previewSource = 'manual';
        syncPresetAssetFieldToBaseline('style', targetName, 'previewImageId', imgId, cfg);
        syncPresetAssetFieldToBaseline('style', targetName, 'previewSource', 'manual', cfg);
        saveConfig('styles-preview', true);
        stylePickerOpen = false;
        renderStylePicker();
        showToast(`已设为画风「${targetName}」的预览图`, 'success');
      } catch (err) {
        showToast(err?.message || '设置画风预览图失败', 'error');
        btn.disabled = false;
        btn.textContent = '设为预览图';
      }
    });
  }

  function renderParamsPanel() {
    if (!paramsOpen) {
      paramsEl.classList.remove('is-open');
      paramsBtn.classList.remove('is-active');
      return;
    }
    paramsEl.classList.add('is-open');
    paramsBtn.classList.add('is-active');

    const cur = items[currentIndex] || {};
    const ent = cur.entry || {};
    const gp = ent.genParams || {};
    const pm = cur._pngMeta || {};

    // 按需水合外置 gallery_params.png 完整生图参数（日常聊天零加载，打开参数面板或切图即时补齐）
    if (cur.entry && cur.entry.hasExtParams && !cur._extParamsHydrated) {
      cur._extParamsHydrated = true;
      ensureEntryGenParams(cur.entry, cur.entry.md5 || effectiveMd5)
        .then(() => {
          if (activeViewerEl === backdrop && items[currentIndex] === cur) {
            renderParamsPanel();
          }
        })
        .catch(() => {});
    }

    // 如果尚未尝试解析 PNG 内嵌元数据，异步解析一次并刷新参数面板（兼容旧图 / 无 genParams 的图）
    if (cur.src && !cur._pngMetaTried) {
      cur._pngMetaTried = true;
      extractPngGenParams(cur.src)
        .then((meta) => {
          if (meta && activeViewerEl === backdrop) {
            cur._pngMeta = meta;
            if (paramsOpen && items[currentIndex] === cur) {
              renderParamsPanel();
            }
          }
        })
        .catch(() => {});
    }

    const model = gp.model || pm.model || '未记录';
    const w = gp.width || pm.width || imgEl.naturalWidth || 0;
    const h = gp.height || pm.height || imgEl.naturalHeight || 0;
    const resStr = w && h ? `${w} × ${h}` : '未记录';
    const seedVal = gp.seed ?? pm.seed;
    const stepsVal = gp.steps ?? pm.steps;
    const scaleVal = gp.scale ?? pm.scale;
    const rescaleVal = gp.cfgRescale ?? pm.cfgRescale;
    const samplerVal = gp.sampler || pm.sampler || '';
    const noiseVal = gp.noiseSchedule || pm.noiseSchedule || '';
    const styleVal = gp.styleName || '';
    const vibeNames = Array.isArray(gp.vibeNames) ? gp.vibeNames.filter(Boolean) : [];
    const refParts = [];
    if (vibeNames.length === 0 && gp.vibeCount > 0) refParts.push(`Vibe ×${gp.vibeCount}`);
    if (gp.charRefCount > 0) refParts.push(`人物参考 ×${gp.charRefCount}`);
    if (gp.inpaint) refParts.push(`局部重绘（幅度 ${gp.strength ?? ''}）`);

    const rawPrompt = gp.displayPrompt || gp.rawTag || ent.rawTag || effectiveRawTag || '';
    const finalPrompt = gp.resolvedPrompt || gp.prompt || pm.resolvedPrompt || rawPrompt || '无记录';
    const negPrompt = gp.negativePrompt || gp.uc || pm.negativePrompt || '';

    paramsEl.innerHTML = `
      <div class="hm-viewer-params-grid">
        <div><span class="hm-vp-k">模型</span><span class="hm-vp-v">${escapeHtml(model)}</span></div>
        <div><span class="hm-vp-k">尺寸</span><span class="hm-vp-v">${escapeHtml(resStr)}</span></div>
        <div>
          <span class="hm-vp-k">种子 (Seed)</span>
          <span class="hm-vp-v hm-vp-seed-row">
            <span>${seedVal !== undefined && seedVal !== null && seedVal !== '' ? escapeHtml(String(seedVal)) : '未记录'}</span>
            ${
              seedVal !== undefined && seedVal !== null && seedVal !== ''
                ? `<button type="button" class="hm-btn hm-btn-sm" id="hm-vp-copy-seed" style="min-height:22px;padding:0 6px;font-size:11px;">复制</button>`
                : ''
            }
          </span>
        </div>
        <div><span class="hm-vp-k">步数 (Steps)</span><span class="hm-vp-v">${stepsVal ? `${escapeHtml(String(stepsVal))} 步` : '未记录'}</span></div>
        <div><span class="hm-vp-k">服从度 (CFG)</span><span class="hm-vp-v">${scaleVal !== undefined && scaleVal !== null ? escapeHtml(String(scaleVal)) : '未记录'}</span></div>
        <div><span class="hm-vp-k">色彩平衡</span><span class="hm-vp-v">${rescaleVal !== undefined && rescaleVal !== null ? escapeHtml(String(rescaleVal)) : '未记录'}</span></div>
        <div><span class="hm-vp-k">采样器</span><span class="hm-vp-v">${escapeHtml(samplerVal || '未记录')}</span></div>
        <div><span class="hm-vp-k">噪点表</span><span class="hm-vp-v">${escapeHtml(noiseVal || '未记录')}</span></div>
        ${styleVal ? `<div><span class="hm-vp-k">画风预设</span><span class="hm-vp-v">${escapeHtml(styleVal)}</span></div>` : ''}
        ${gp.auditLabel ? `<div><span class="hm-vp-k">诊断对比</span><span class="hm-vp-v">${escapeHtml(gp.auditLabel)}</span></div>` : ''}
        ${vibeNames.length > 0 ? `<div style="grid-column:1 / -1;"><span class="hm-vp-k">Vibe 参考</span><span class="hm-vp-v">${escapeHtml(vibeNames.join('、'))}</span></div>` : ''}
        ${refParts.length > 0 ? `<div><span class="hm-vp-k">附加参考</span><span class="hm-vp-v">${escapeHtml(refParts.join(' · '))}</span></div>` : ''}
        <div><span class="hm-vp-k">来源</span><span class="hm-vp-v">${escapeHtml(formatSourceLabel(ent.source))}${ent.size ? ` · ${escapeHtml(formatBytes(ent.size))}` : ''}</span></div>
        <div><span class="hm-vp-k">时间</span><span class="hm-vp-v">${escapeHtml(formatDateTime(ent.date))}</span></div>
      </div>
      ${
        rawPrompt && rawPrompt !== finalPrompt
          ? `<div class="hm-vp-block"><div class="hm-vp-label">${gp.isAuditTest ? '体检测试词' : '原始 Tag'}</div><div class="hm-vp-code">${escapeHtml(rawPrompt)}</div></div>`
          : ''
      }
      <div class="hm-vp-block">
        <div class="hm-vp-label">
          <span>正面提示词</span>
          <button type="button" class="hm-btn hm-btn-sm" id="hm-vp-copy-pos">复制正面词</button>
        </div>
        <div class="hm-vp-code">${escapeHtml(finalPrompt)}</div>
      </div>
      ${
        negPrompt
          ? `<div class="hm-vp-block">
               <div class="hm-vp-label">
                 <span>负面提示词</span>
                 <button type="button" class="hm-btn hm-btn-sm" id="hm-vp-copy-neg">复制负面词</button>
               </div>
               <div class="hm-vp-code">${escapeHtml(negPrompt)}</div>
             </div>`
          : ''
      }
    `;

    paramsEl.querySelector('#hm-vp-copy-seed')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(String(seedVal));
        showToast('种子已复制', 'success');
      } catch {
        showToast('复制失败，请手动选中', 'error');
      }
    });

    paramsEl.querySelector('#hm-vp-copy-pos')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(finalPrompt);
        showToast('正面提示词已复制', 'success');
      } catch {
        showToast('复制失败，请手动选中复制', 'error');
      }
    });

    paramsEl.querySelector('#hm-vp-copy-neg')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(negPrompt);
        showToast('负面提示词已复制', 'success');
      } catch {
        showToast('复制失败，请手动选中复制', 'error');
      }
    });
  }

  function renderThumbs() {
    if (items.length <= 1) {
      thumbsEl.innerHTML = '';
      thumbsEl.style.display = 'none';
      return;
    }
    thumbsEl.style.display = 'flex';
    // 图库可能包含数百张图：缩略图条按当前页前后窗口渲染（±12），兼顾流畅与定位
    const maxWindow = 12;
    const start = items.length > 30 ? Math.max(0, currentIndex - maxWindow) : 0;
    const end = items.length > 30 ? Math.min(items.length, currentIndex + maxWindow + 1) : items.length;

    const sliceHtml = [];
    for (let i = start; i < end; i++) {
      const it = items[i];
      sliceHtml.push(`
      <button type="button" class="hm-viewer-thumb${i === currentIndex ? ' is-active' : ''}" data-vthumb="${i}" aria-label="第 ${i + 1} 张">
        ${it.thumbSrc ? `<img src="${escapeHtml(it.thumbSrc)}" alt="" />` : `<span>${i + 1}</span>`}
      </button>
    `);
    }
    thumbsEl.innerHTML = sliceHtml.join('');

    thumbsEl.querySelectorAll('[data-vthumb]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        switchToIndex(Number(btn.dataset.vthumb));
      });
    });

    const activeThumb = thumbsEl.querySelector('.hm-viewer-thumb.is-active');
    activeThumb?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });

    // 异步懒加载窗口内尚未加载的缩略图
    for (let i = start; i < end; i++) {
      const it = items[i];
      if (!it.thumbSrc && !it._thumbLoading && it.entry) {
        it._thumbLoading = true;
        resolveImageDataUrl(it.entry, true)
          .then((tSrc) => {
            it._thumbLoading = false;
            if (!tSrc) return;
            it.thumbSrc = tSrc;
            if (activeViewerEl !== backdrop) return;
            const btn = thumbsEl.querySelector(`[data-vthumb="${i}"]`);
            if (btn) btn.innerHTML = `<img src="${escapeHtml(tSrc)}" alt="" />`;
          })
          .catch(() => {
            it._thumbLoading = false;
          });
      }
    }
  }

  let renderReqSeq = 0;

  async function renderCurrentImage({ syncChat = false } = {}) {
    const reqSeq = ++renderReqSeq;
    const cur = items[currentIndex];
    if (!cur) return;

    deleteArmed = false;
    deleteBtn.textContent = quickDelete ? '直接删除' : '删除图片';

    const canDelete = Boolean(cur.entry && cur.entry.md5 && cur.entry.source !== 'legacy-server');
    deleteBtn.style.display = canDelete ? '' : 'none';

    const auditTag = cur.entry?.genParams?.auditLabel ? ` · ${cur.entry.genParams.auditLabel}` : '';
    counterEl.textContent = `${currentIndex + 1} / ${items.length}${auditTag}`;
    const showNav = items.length > 1;
    prevBtn.style.display = showNav ? 'inline-flex' : 'none';
    nextBtn.style.display = showNav ? 'inline-flex' : 'none';

    resetZoom();

    if (cur.src) {
      imgEl.src = cur.src;
    } else if (cur.thumbSrc) {
      imgEl.src = cur.thumbSrc;
    }

    if (cur.entry && cur.entry.hasExtParams && !cur._extParamsHydrated) {
      cur._extParamsHydrated = true;
      ensureEntryGenParams(cur.entry, cur.entry.md5 || effectiveMd5)
        .then(() => {
          if (activeViewerEl === backdrop && reqSeq === renderReqSeq) {
            if (!effectiveRawTag) {
              effectiveRawTag = cur.entry?.genParams?.displayPrompt || cur.entry?.genParams?.rawTag || '';
            }
            renderStylePicker();
            renderParamsPanel();
          }
        })
        .catch(() => {});
    }

    renderThumbs();
    renderStylePicker();
    renderParamsPanel();

    if (!cur.src && cur.entry) {
      const loadedSrc = (await resolveImageDataUrl(cur.entry, false).catch(() => '')) || '';
      if (loadedSrc) {
        cur.src = loadedSrc;
        if (!cur.thumbSrc) cur.thumbSrc = loadedSrc;
      }
      if (activeViewerEl !== backdrop || reqSeq !== renderReqSeq) return;
      if (cur.src) {
        imgEl.src = cur.src;
        renderParamsPanel();
      }
    }

    // 预热左右相邻各 1 张原图，图库连翻丝滑不卡顿
    if (isGalleryBrowse && items.length > 1) {
      const neighborIndices = [
        (currentIndex + 1) % items.length,
        (currentIndex - 1 + items.length) % items.length,
      ];
      neighborIndices.forEach((ni) => {
        const nb = items[ni];
        if (nb && !nb.src && !nb._preloading && nb.entry) {
          nb._preloading = true;
          resolveImageDataUrl(nb.entry, false)
            .then((u) => {
              if (u) nb.src = u;
            })
            .catch(() => {})
            .finally(() => {
              nb._preloading = false;
            });
        }
      });
    }

    if (!isGalleryBrowse && syncChat && effectiveMd5 && items.length > 0) {
      try {
        await setActiveImageIndex(effectiveMd5, currentIndex);
        if (slotEl) await refreshSlotByElement(slotEl);
      } catch {
        // 忽略同步异常
      }
    }
  }

  function switchToIndex(nextIdx) {
    if (items.length <= 1) return;
    currentIndex = ((nextIdx % items.length) + items.length) % items.length;
    renderCurrentImage({ syncChat: !isGalleryBrowse });
  }

  async function toggleFullscreen(enable) {
    try {
      if (enable && !document.fullscreenElement && backdrop.requestFullscreen) {
        await backdrop.requestFullscreen().catch(() => {});
      } else if (!enable && document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen().catch(() => {});
      }
    } catch {
      // 移动端静默回退
    }
  }

  // ---------- 按钮事件 ----------
  backdrop.querySelector('#hm-v-close').addEventListener('click', () => {
    toggleFullscreen(false);
    closeImageViewerModal();
  });

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) {
      toggleFullscreen(false);
      closeImageViewerModal();
    }
  });

  prevBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    switchToIndex(currentIndex - 1);
  });

  nextBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    switchToIndex(currentIndex + 1);
  });

  landscapeBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    isLandscape = !isLandscape;
    applyModes();
    await toggleFullscreen(isLandscape);
  });

  // 下载原图：完整保留原始元数据（不剥离 PNG chunk / 隐写）
  downloadBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    const cur = items[currentIndex];
    if (!cur?.src) return showToast('原图尚未加载完成', 'error');
    const prevText = downloadBtn.textContent;
    downloadBtn.disabled = true;
    downloadBtn.textContent = '下载中...';
    try {
      const curMd5 = cur.entry?.md5 || effectiveMd5;
      const nameTag = curMd5 ? curMd5.slice(0, 8) : 'image';
      await downloadOriginalImageWithMetadata(cur.src, `huimeng_raw_${nameTag}_${Date.now()}`);
      showToast('已下载原图（完整保留原始元数据）', 'success');
    } catch (err) {
      showToast(`下载失败：${err?.message || err}`, 'error');
    } finally {
      downloadBtn.disabled = false;
      downloadBtn.textContent = prevText;
    }
  });

  paramsBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    paramsOpen = !paramsOpen;
    if (paramsOpen) {
      stylePickerOpen = false;
      renderStylePicker();
    }
    renderParamsPanel();
  });

  setStyleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    stylePickerOpen = !stylePickerOpen;
    if (stylePickerOpen) {
      paramsOpen = false;
      renderParamsPanel();
    }
    renderStylePicker();
  });

  deleteBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    const cur = items[currentIndex];
    if (!cur?.entry) return;
    if (!quickDelete && !deleteArmed) {
      deleteArmed = true;
      deleteBtn.textContent = '再点确认删除';
      return;
    }
    const deletedEntry = cur.entry;
    const deletedIdx = currentIndex;
    try {
      const delRes = await deleteCachedImageWithUndo(deletedEntry, { captureUndo: Boolean(quickDelete) });
      items.splice(deletedIdx, 1);
      if (quickDelete && delRes?.undoRecord) {
        const undoSnap = delRes.undoRecord;
        const badgeLabel = `#${deletedIdx + 1}`;
        showToast(`已删 ${badgeLabel}`, 'success', {
          actionLabel: '撤销',
          durationMs: 7500,
          undoMeta: {
            previewBytes: undoSnap.thumbBytes || undoSnap.fullBytes || null,
            badge: badgeLabel,
            hint: cur.rawTag || deletedEntry?.rawTag || '',
            count: 1,
          },
          onAction: async ({ silent = false } = {}) => {
            try {
              const restored = await restoreDeletedImages([undoSnap]);
              if (restored.restoredCount > 0) {
                const liveEntry = restored.restoredEntries?.[0] || deletedEntry;
                if (activeViewerEl === backdrop) {
                  const restoredSrc = (await resolveImageDataUrl(liveEntry, false).catch(() => '')) || cur.src || '';
                  const insertPos = Math.max(0, Math.min(deletedIdx, items.length));
                  items.splice(insertPos, 0, {
                    ...cur,
                    entry: liveEntry,
                    src: restoredSrc,
                    thumbSrc: restoredSrc,
                  });
                  currentIndex = insertPos;
                  await renderCurrentImage({ syncChat: !isGalleryBrowse });
                }
                if (slotEl && slotEl.isConnected) {
                  await refreshSlotByElement(slotEl);
                } else {
                  scanAllMessages({ forceRehydrate: true }).catch(() => {});
                }
                if (typeof onRestored === 'function') onRestored([liveEntry]);
                if (!silent) {
                  showToast('已恢复图片', 'success', { durationMs: 1600 });
                }
              }
            } catch (restoreErr) {
              showToast(restoreErr?.message || '撤销恢复失败', 'error');
            }
          },
        });
      } else {
        showToast('已删除当前图片', 'success');
      }
      if (typeof onDeleted === 'function') onDeleted(deletedEntry);
      scanAllMessages({ forceRehydrate: true, allowAutoGenerate: false }).catch(() => {});
      if (items.length === 0) {
        if (slotEl) await refreshSlotByElement(slotEl);
        toggleFullscreen(false);
        closeImageViewerModal();
        return;
      }
      if (currentIndex >= items.length) currentIndex = items.length - 1;
      await renderCurrentImage({ syncChat: !isGalleryBrowse });
    } catch (err) {
      deleteArmed = false;
      deleteBtn.textContent = quickDelete ? '直接删除' : '删除图片';
      showToast(err?.message || '删除失败', 'error');
    }
  });

  // ---------- 缩放 / 拖拽 / 触摸手势 ----------
  imgEl.addEventListener('dblclick', (e) => {
    e.stopPropagation();
    if (scale > 1.1) {
      resetZoom();
    } else {
      scale = 2.2;
      translateX = 0;
      translateY = 0;
      applyTransform();
    }
  });

  stageEl.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 1.18 : 0.85;
      scale = Math.min(8, Math.max(1, scale * delta));
      if (scale <= 1.02) {
        scale = 1;
        translateX = 0;
        translateY = 0;
      }
      applyTransform();
    },
    { passive: false }
  );

  imgEl.addEventListener('mousedown', (e) => {
    if (scale <= 1) return;
    e.preventDefault();
    isDragging = true;
    dragStartX = e.clientX - translateX;
    dragStartY = e.clientY - translateY;
    applyTransform();
  });

  const onMouseMove = (e) => {
    if (!isDragging) return;
    translateX = e.clientX - dragStartX;
    translateY = e.clientY - dragStartY;
    applyTransform();
  };

  const onMouseUp = () => {
    if (!isDragging) return;
    isDragging = false;
    applyTransform();
  };

  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', onMouseUp);

  stageEl.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length === 2) {
        swipeActive = false;
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        lastTouchDist = Math.hypot(dx, dy);
      } else if (e.touches.length === 1) {
        const t = e.touches[0];
        if (scale > 1) {
          isDragging = true;
          dragStartX = t.clientX - translateX;
          dragStartY = t.clientY - translateY;
        } else {
          swipeActive = true;
          swipeStartX = t.clientX;
          swipeStartY = t.clientY;
        }
      }
    },
    { passive: true }
  );

  stageEl.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches.length === 2 && lastTouchDist > 0) {
        e.preventDefault();
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const dist = Math.hypot(dx, dy);
        scale = Math.min(8, Math.max(1, scale * (dist / lastTouchDist)));
        lastTouchDist = dist;
        if (scale <= 1.02) {
          scale = 1;
          translateX = 0;
          translateY = 0;
        }
        applyTransform();
      } else if (e.touches.length === 1 && isDragging && scale > 1) {
        e.preventDefault();
        const t = e.touches[0];
        translateX = t.clientX - dragStartX;
        translateY = t.clientY - dragStartY;
        applyTransform();
      }
    },
    { passive: false }
  );

  stageEl.addEventListener('touchend', (e) => {
    if (e.touches.length < 2) lastTouchDist = 0;
    if (e.touches.length === 0) {
      if (swipeActive && scale <= 1 && e.changedTouches.length === 1) {
        const t = e.changedTouches[0];
        const dx = t.clientX - swipeStartX;
        const dy = t.clientY - swipeStartY;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.4 && items.length > 1) {
          switchToIndex(dx < 0 ? currentIndex + 1 : currentIndex - 1);
        }
      }
      isDragging = false;
      swipeActive = false;
    }
  });

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      if (isLandscape) {
        isLandscape = false;
        applyModes();
        toggleFullscreen(false);
      } else {
        closeImageViewerModal();
      }
    } else if (e.key === 'ArrowLeft') {
      switchToIndex(currentIndex - 1);
    } else if (e.key === 'ArrowRight') {
      switchToIndex(currentIndex + 1);
    }
  };
  setActiveViewerKeyHandler(onKeyDown);

  activeCleanup = () => {
    closeActiveDropdown();
    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('mouseup', onMouseUp);
    setActiveViewerKeyHandler(null);
    if (document.fullscreenElement === backdrop && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
  };

  await renderCurrentImage({ syncChat: false });

  if (!isGalleryBrowse && effectiveMd5) {
    try {
      const merged = await getMergedImagesByMd5(effectiveMd5);
      if (merged && Array.isArray(merged.images) && merged.images.length > 0 && activeViewerEl === backdrop) {
        effectiveRawTag = effectiveRawTag || merged.rawTag || '';
        const targetUuid = entry?.uuid || '';
        const targetPath = entry?.path || '';
        let resolvedIdx = Number.isInteger(index) ? index : merged.currentIndex;

        const nextItems = merged.images.map((imgEntry, i) => {
          const isMatch =
            (targetUuid && imgEntry.uuid === targetUuid) ||
            (targetPath && imgEntry.path === targetPath);
          if (isMatch) resolvedIdx = i;
          return {
            entry: { ...imgEntry, md5: effectiveMd5 },
            src: isMatch ? src || '' : '',
            thumbSrc: isMatch ? src || '' : '',
            _pngMeta: null,
            _pngMetaTried: false,
          };
        });

        currentIndex = Math.max(0, Math.min(resolvedIdx, nextItems.length - 1));
        items = nextItems;
        await renderCurrentImage({ syncChat: false });

        Promise.all(
          items.map(async (it) => {
            if (!it.thumbSrc && it.entry) {
              it.thumbSrc = (await resolveImageDataUrl(it.entry, true).catch(() => '')) || '';
            }
          })
        ).then(() => {
          if (activeViewerEl === backdrop) renderThumbs();
        });
      }
    } catch {
      // 忽略合并读取异常
    }
  }
}
