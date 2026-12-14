/**
 * 「绘梦」单张图片控制台（完全参照原版 st-chatu8 showImagePreview 交互）
 * - 支持历史多图左右切换、手势左滑/右滑、底部缩略图条、键盘方向键/ESC、同步回聊天槽位
 * - 支持滚轮缩放、双指捏合缩放、双击 2 倍缩放/复位、放大后拖拽平移
 * - 底部操作栏：横屏全屏、沉浸全屏、下载原图（保留原始元数据）、查看生成参数、删除当前图片
 */

import {
  getMergedImagesByMd5,
  resolveImageDataUrl,
  setActiveImageIndex,
  deleteCachedImage,
  formatBytes,
} from '../core/storage.js';
import { refreshSlotByElement } from '../core/chatRunner.js';
import { base64ToUint8 } from '../core/zip.js';
import { syncHuimengTheme } from './themeSync.js';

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
  if (source === 'server') return '绘梦酒馆服务端';
  if (source === 'db') return '浏览器缓存（IndexedDB）';
  return '本地缓存';
}

/**
 * 原样下载原图（完整保留原始 PNG 元数据 / NovelAI 信息块，不经 Canvas 重绘）
 */
export async function downloadOriginalImageWithMetadata(src, filenameBase = 'huimeng_original') {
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
  onDeleted = null,
  showToast = () => {},
} = {}) {
  closeImageViewerModal();

  // 先用当前图片立即打开，避免任何等待卡顿，再异步拉取同 md5 的完整历史版本
  const effectiveMd5 = md5 || entry?.md5 || '';
  let items = [
    {
      entry: entry ? { ...entry, md5: effectiveMd5 || entry.md5 } : null,
      src: src || '',
      thumbSrc: src || '',
    },
  ];
  let currentIndex = 0;
  let effectiveRawTag = rawTag || entry?.genParams?.rawTag || entry?.rawTag || '';

  // 视图状态
  let isLandscape = false;
  let isImmersive = false;
  let paramsOpen = false;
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

      <!-- 沉浸模式右上角悬浮控制（旋转 + 退出沉浸） -->
      <div class="hm-viewer-float-tools" id="hm-v-float-tools">
        <button type="button" class="hm-viewer-float-btn" id="hm-v-float-rot" title="切换横竖屏">⟳</button>
        <button type="button" class="hm-viewer-float-btn" id="hm-v-float-exit" title="退出沉浸全屏">×</button>
      </div>

      <!-- 主图舞台（支持左右切图、滚轮/双指缩放、拖拽与滑动） -->
      <div class="hm-viewer-stage" id="hm-v-stage">
        <button type="button" class="hm-viewer-nav is-prev" id="hm-v-prev" aria-label="上一张" title="上一张 (←)">‹</button>
        <div class="hm-viewer-img-wrap" id="hm-v-img-wrap">
          <img id="hm-v-img" src="${escapeHtml(src || '')}" alt="绘梦原图预览" referrerPolicy="no-referrer" draggable="false" />
        </div>
        <button type="button" class="hm-viewer-nav is-next" id="hm-v-next" aria-label="下一张" title="下一张 (→)">›</button>
      </div>

      <!-- 底部控制区：缩略图条 + 操作按钮栏 + 生成参数面板 -->
      <div class="hm-viewer-bottom" id="hm-v-bottom">
        <div class="hm-viewer-thumbs" id="hm-v-thumbs"></div>
        <div class="hm-viewer-bar" id="hm-v-bar">
          <button type="button" class="hm-viewer-btn" id="hm-v-landscape">横屏全屏</button>
          <button type="button" class="hm-viewer-btn" id="hm-v-immersive">沉浸全屏</button>
          <button type="button" class="hm-viewer-btn is-primary" id="hm-v-download">下载原图</button>
          <button type="button" class="hm-viewer-btn" id="hm-v-params-btn">生成参数</button>
          <button type="button" class="hm-viewer-btn is-danger" id="hm-v-delete">删除图片</button>
        </div>
        <div class="hm-viewer-params" id="hm-v-params"></div>
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);
  syncHuimengTheme(backdrop);
  activeViewerEl = backdrop;

  const shellEl = backdrop.querySelector('#hm-v-shell');
  const counterEl = backdrop.querySelector('#hm-v-counter');
  const stageEl = backdrop.querySelector('#hm-v-stage');
  const imgEl = backdrop.querySelector('#hm-v-img');
  const prevBtn = backdrop.querySelector('#hm-v-prev');
  const nextBtn = backdrop.querySelector('#hm-v-next');
  const thumbsEl = backdrop.querySelector('#hm-v-thumbs');
  const landscapeBtn = backdrop.querySelector('#hm-v-landscape');
  const immersiveBtn = backdrop.querySelector('#hm-v-immersive');
  const downloadBtn = backdrop.querySelector('#hm-v-download');
  const paramsBtn = backdrop.querySelector('#hm-v-params-btn');
  const deleteBtn = backdrop.querySelector('#hm-v-delete');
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
    shellEl.classList.toggle('is-immersive', isImmersive);
    landscapeBtn.textContent = isLandscape ? '竖屏模式' : '横屏全屏';
    landscapeBtn.classList.toggle('is-active', isLandscape);
    immersiveBtn.classList.toggle('is-active', isImmersive);
    resetZoom();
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
    const model = gp.model || '未记录';
    const resStr = gp.width && gp.height ? `${gp.width} × ${gp.height}` : '未记录';
    const stepsStr = gp.steps ? `${gp.steps} 步` : '';
    const scaleStr = gp.scale != null ? `服从度 ${gp.scale}` : '';
    const seedStr = gp.seed != null ? `种子 ${gp.seed}` : '';
    const styleStr = gp.styleName || '';
    const detailLine = [stepsStr, scaleStr, seedStr, styleStr].filter(Boolean).join(' · ') || '默认参数';
    const rawPrompt = gp.rawTag || ent.rawTag || effectiveRawTag || '';
    const finalPrompt = gp.resolvedPrompt || gp.prompt || rawPrompt || '无记录';
    const negPrompt = gp.negativePrompt || gp.uc || '';

    paramsEl.innerHTML = `
      <div class="hm-viewer-params-grid">
        <div><span class="hm-vp-k">模型</span><span class="hm-vp-v">${escapeHtml(model)}</span></div>
        <div><span class="hm-vp-k">尺寸</span><span class="hm-vp-v">${escapeHtml(resStr)}</span></div>
        <div><span class="hm-vp-k">参数</span><span class="hm-vp-v">${escapeHtml(detailLine)}</span></div>
        <div><span class="hm-vp-k">来源</span><span class="hm-vp-v">${escapeHtml(formatSourceLabel(ent.source))}${ent.size ? ` · ${escapeHtml(formatBytes(ent.size))}` : ''}</span></div>
        <div><span class="hm-vp-k">时间</span><span class="hm-vp-v">${escapeHtml(formatDateTime(ent.date))}</span></div>
      </div>
      ${
        rawPrompt && rawPrompt !== finalPrompt
          ? `<div class="hm-vp-block"><div class="hm-vp-label">原始 Tag</div><div class="hm-vp-code">${escapeHtml(rawPrompt)}</div></div>`
          : ''
      }
      <div class="hm-vp-block">
        <div class="hm-vp-label">
          <span>正面提示词</span>
          <button type="button" class="hm-btn hm-btn-sm" id="hm-vp-copy-pos">复制提示词</button>
        </div>
        <div class="hm-vp-code">${escapeHtml(finalPrompt)}</div>
      </div>
      ${
        negPrompt
          ? `<div class="hm-vp-block"><div class="hm-vp-label">负面提示词</div><div class="hm-vp-code">${escapeHtml(negPrompt)}</div></div>`
          : ''
      }
    `;

    paramsEl.querySelector('#hm-vp-copy-pos')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(finalPrompt);
        showToast('提示词已复制', 'success');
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
    thumbsEl.innerHTML = items
      .map(
        (it, i) => `
      <button type="button" class="hm-viewer-thumb${i === currentIndex ? ' is-active' : ''}" data-vthumb="${i}" aria-label="第 ${i + 1} 张">
        ${it.thumbSrc ? `<img src="${escapeHtml(it.thumbSrc)}" alt="" />` : `<span>${i + 1}</span>`}
      </button>
    `
      )
      .join('');

    thumbsEl.querySelectorAll('[data-vthumb]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        switchToIndex(Number(btn.dataset.vthumb));
      });
    });

    const activeThumb = thumbsEl.querySelector('.hm-viewer-thumb.is-active');
    activeThumb?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }

  async function renderCurrentImage({ syncChat = false } = {}) {
    const cur = items[currentIndex];
    if (!cur) return;

    deleteArmed = false;
    deleteBtn.textContent = '删除图片';

    const canDelete = Boolean(cur.entry && cur.entry.md5 && cur.entry.source !== 'legacy-server');
    deleteBtn.style.display = canDelete ? '' : 'none';

    counterEl.textContent = `${currentIndex + 1} / ${items.length}`;
    const showNav = items.length > 1;
    prevBtn.style.display = showNav ? 'inline-flex' : 'none';
    nextBtn.style.display = showNav ? 'inline-flex' : 'none';

    resetZoom();

    if (!cur.src && cur.entry) {
      cur.src = (await resolveImageDataUrl(cur.entry, false).catch(() => '')) || '';
    }
    if (cur.src) {
      imgEl.src = cur.src;
    }

    renderThumbs();
    renderParamsPanel();

    if (syncChat && effectiveMd5 && items.length > 0) {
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
    renderCurrentImage({ syncChat: true });
  }

  async function toggleFullscreen(enable) {
    try {
      if (enable && !document.fullscreenElement && backdrop.requestFullscreen) {
        await backdrop.requestFullscreen().catch(() => {});
      } else if (!enable && document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen().catch(() => {});
      }
    } catch {
      // 某些移动端浏览器不支持 Fullscreen API，静默回退到固定全屏层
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
    await toggleFullscreen(isLandscape || isImmersive);
  });

  immersiveBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    isImmersive = !isImmersive;
    if (isImmersive) paramsOpen = false;
    applyModes();
    renderParamsPanel();
    await toggleFullscreen(isImmersive || isLandscape);
  });

  backdrop.querySelector('#hm-v-float-rot').addEventListener('click', (e) => {
    e.stopPropagation();
    isLandscape = !isLandscape;
    applyModes();
  });

  backdrop.querySelector('#hm-v-float-exit').addEventListener('click', async (e) => {
    e.stopPropagation();
    isImmersive = false;
    isLandscape = false;
    applyModes();
    await toggleFullscreen(false);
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
      const nameTag = effectiveMd5 ? effectiveMd5.slice(0, 8) : 'image';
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
    renderParamsPanel();
  });

  deleteBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    const cur = items[currentIndex];
    if (!cur?.entry) return;
    if (!deleteArmed) {
      deleteArmed = true;
      deleteBtn.textContent = '再点确认删除';
      return;
    }
    try {
      await deleteCachedImage(cur.entry);
      items.splice(currentIndex, 1);
      showToast('已删除当前图片', 'success');
      if (typeof onDeleted === 'function') onDeleted();
      if (items.length === 0) {
        if (slotEl) await refreshSlotByElement(slotEl);
        toggleFullscreen(false);
        closeImageViewerModal();
        return;
      }
      if (currentIndex >= items.length) currentIndex = items.length - 1;
      await renderCurrentImage({ syncChat: true });
    } catch (err) {
      deleteArmed = false;
      deleteBtn.textContent = '删除图片';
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

  // 鼠标拖拽平移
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

  // 触摸：双指缩放 + 单指平移（放大时）+ 单指左右滑切换（1x 时）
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

  // 键盘快捷键
  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      if (isImmersive || isLandscape) {
        isImmersive = false;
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
  document.addEventListener('keydown', onKeyDown, true);

  activeCleanup = () => {
    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('mouseup', onMouseUp);
    document.removeEventListener('keydown', onKeyDown, true);
    if (document.fullscreenElement === backdrop && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
  };

  // 先渲染当前单张，再异步载入同 md5 下全部历史版本与缩略图
  await renderCurrentImage({ syncChat: false });

  if (effectiveMd5) {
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
          };
        });

        currentIndex = Math.max(0, Math.min(resolvedIdx, nextItems.length - 1));
        items = nextItems;
        await renderCurrentImage({ syncChat: false });

        // 异步补齐所有缩略图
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
      // 忽略合并读取异常，保留当前单张视图
    }
  }
}
