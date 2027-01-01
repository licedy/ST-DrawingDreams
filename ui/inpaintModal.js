/**
 * 「绘梦」极简手机友好局部重绘弹窗（NAI infill）
 * - 360px 触屏手指防滚动涂抹画板（touch-action: none + passive: false preventDefault）
 * - 极简工具栏：画笔 / 橡皮 / 清空 + 画笔粗细滑块 + 重绘强度 Strength（默认 0.65）
 * - 单行选填「想怎么改」：留空复用原图提示词，填中文且配置了副 AI 自动改词，填英文直接生效
 * - 严格按原版 /_legacy/index.js L44798-44836 对蒙版执行 8px 网格对齐并调用 NovelAI infill
 */

import { getConfig } from '../core/config.js';
import { inpaintImageWithNovelAI } from '../core/novelai.js';
import { rewritePromptWithAssistant } from '../core/assistant.js';
import { ensureEntryGenParams } from '../core/storage.js';
import { syncHuimengTheme } from './themeSync.js';
import { shieldOverlayElement } from './overlayShield.js';
import { renderHelpBtn } from './helpTip.js';

let activeInpaintModal = null;
let activeInpaintCleanup = null;

export function closeInpaintModal() {
  if (activeInpaintCleanup) {
    try {
      activeInpaintCleanup();
    } catch {
      // 忽略清理异常
    }
    activeInpaintCleanup = null;
  }
  if (activeInpaintModal && activeInpaintModal.parentNode) {
    activeInpaintModal.parentNode.removeChild(activeInpaintModal);
  }
  activeInpaintModal = null;
}

/**
 * 8px 潜空间网格对齐（严格对齐原版 /_legacy/index.js L44798-44836）
 */
export function applyMaskGridAlignment(dataCanvas) {
  const width = dataCanvas.width;
  const height = dataCanvas.height;
  const srcCtx = dataCanvas.getContext('2d');
  const srcData = srcCtx.getImageData(0, 0, width, height).data;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = width;
  outCanvas.height = height;
  const outCtx = outCanvas.getContext('2d');
  outCtx.fillStyle = '#000000';
  outCtx.fillRect(0, 0, width, height);

  const gridSize = 8;
  const cols = Math.ceil(width / gridSize);
  const rows = Math.ceil(height / gridSize);
  let paintedCells = 0;

  outCtx.fillStyle = '#ffffff';
  for (let gy = 0; gy < rows; gy++) {
    for (let gx = 0; gx < cols; gx++) {
      let hasMask = false;
      const startY = gy * gridSize;
      const endY = Math.min(startY + gridSize, height);
      const startX = gx * gridSize;
      const endX = Math.min(startX + gridSize, width);

      for (let y = startY; y < endY && !hasMask; y++) {
        for (let x = startX; x < endX; x++) {
          const idx = (y * width + x) * 4;
          if (srcData[idx] > 127) {
            hasMask = true;
            break;
          }
        }
      }
      if (hasMask) {
        outCtx.fillRect(startX, startY, endX - startX, endY - startY);
        paintedCells++;
      }
    }
  }

  return {
    paintedCells,
    maskBase64: outCanvas.toDataURL('image/png').split(',')[1],
  };
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('无法加载原图进行涂抹'));
    img.src = src;
  });
}

export async function openInpaintModal({
  rawTag = '',
  src = '',
  entry = null,
  messageText = '',
  onUpdated,
  showToast = () => {},
} = {}) {
  closeInpaintModal();

  if (!src) {
    showToast('当前没有可重绘的图片', 'error');
    return;
  }

  const backdrop = document.createElement('div');
  backdrop.className = 'hm-modal-backdrop';
  backdrop.innerHTML = `
    <div class="hm-modal-card hm-modal-card-inpaint" id="hm-ip-card" role="dialog" aria-modal="true" aria-label="局部重绘">
      <div class="hm-modal-head" id="hm-ip-head">
        <h3 class="hm-modal-title">
          局部重绘
          ${renderHelpBtn(
            '用手指或鼠标在图上涂抹想要修改的局部区域（红色遮罩），只重画涂抹区、保留其他区域不变。\n点数消耗：与普通出图一致 —— Opus 订阅在常规尺寸（≤1024×1024）且 ≤28 步时通常 0 点数（免费）；大尺寸、高步数或非 Opus 订阅消耗付费/订阅点数（Anlas）。\n若填写了中文修改需求且配置了副 AI，改词会消耗副 AI 自身的 API 额度。',
            '局部重绘与点数说明'
          )}
        </h3>
        <button type="button" class="hm-icon-btn" data-act="close" title="关闭">✕</button>
      </div>
      <div class="hm-modal-body" id="hm-ip-body">
        <div class="hm-cost-tag">
          点数：Opus 常规尺寸（≤1024×1024 且 ≤28 步）<b>0 点数（免费）</b> · 超规格/非 Opus 消耗 <b>付费/订阅点数 (Anlas)</b>
        </div>
        <div class="hm-inpaint-stage" id="hm-ip-stage">
          <div class="hm-inpaint-stack" id="hm-ip-stack">
            <canvas id="hm-ip-base" class="hm-inpaint-base-canvas"></canvas>
            <canvas id="hm-ip-display" class="hm-inpaint-mask-canvas"></canvas>
          </div>
        </div>

        <div class="hm-inpaint-tools">
          <button type="button" class="hm-btn hm-btn-sm hm-btn-primary" id="hm-ip-brush">画笔涂抹</button>
          <button type="button" class="hm-btn hm-btn-sm" id="hm-ip-eraser">橡皮擦</button>
          <button type="button" class="hm-btn hm-btn-sm" id="hm-ip-clear">清空涂抹</button>
          <button type="button" class="hm-btn hm-btn-sm hm-inpaint-zoom-btn" id="hm-ip-zoom" title="放大画板以便涂抹手指、五官等细节">放大画板</button>
        </div>

        <div class="hm-slider-row">
          <span>画笔粗细</span>
          <input type="range" id="hm-ip-size" min="8" max="96" step="2" value="36" />
          <span id="hm-ip-size-val">36px</span>
        </div>

        <div class="hm-slider-row">
          <span>重绘强度</span>
          <input type="range" id="hm-ip-strength" min="0.1" max="0.99" step="0.01" value="0.65" />
          <span id="hm-ip-strength-val">0.65</span>
        </div>

        <div class="hm-field">
          <div class="hm-label">想怎么改（选填）</div>
          <input type="text" class="hm-input" id="hm-ip-prompt" placeholder="留空则重画涂抹区；可填中文（副 AI 自动改）或英文词" />
        </div>
      </div>
      <div class="hm-modal-foot" id="hm-ip-foot">
        <button type="button" class="hm-btn" data-act="close">取消</button>
        <button type="button" class="hm-btn hm-btn-primary" id="hm-ip-submit">开始重绘</button>
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);
  shieldOverlayElement(backdrop);
  syncHuimengTheme(backdrop);
  activeInpaintModal = backdrop;

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop || e.target.closest('[data-act="close"]')) {
      closeInpaintModal();
    }
  });

  const cardEl = backdrop.querySelector('#hm-ip-card');
  const headEl = backdrop.querySelector('#hm-ip-head');
  const bodyEl = backdrop.querySelector('#hm-ip-body');
  const footEl = backdrop.querySelector('#hm-ip-foot');
  const stageEl = backdrop.querySelector('#hm-ip-stage');
  const stackEl = backdrop.querySelector('#hm-ip-stack');
  const baseCanvas = backdrop.querySelector('#hm-ip-base');
  const displayCanvas = backdrop.querySelector('#hm-ip-display');
  const brushBtn = backdrop.querySelector('#hm-ip-brush');
  const eraserBtn = backdrop.querySelector('#hm-ip-eraser');
  const clearBtn = backdrop.querySelector('#hm-ip-clear');
  const zoomBtn = backdrop.querySelector('#hm-ip-zoom');
  const sizeInput = backdrop.querySelector('#hm-ip-size');
  const sizeVal = backdrop.querySelector('#hm-ip-size-val');
  const strengthInput = backdrop.querySelector('#hm-ip-strength');
  const strengthVal = backdrop.querySelector('#hm-ip-strength-val');
  const promptInput = backdrop.querySelector('#hm-ip-prompt');
  const submitBtn = backdrop.querySelector('#hm-ip-submit');

  let img;
  try {
    img = await loadImageElement(src);
  } catch (err) {
    showToast(err?.message || '原图加载失败', 'error');
    closeInpaintModal();
    return;
  }

  const origW = Math.max(1, img.naturalWidth || img.width || 1);
  const origH = Math.max(1, img.naturalHeight || img.height || 1);

  baseCanvas.width = origW;
  baseCanvas.height = origH;
  displayCanvas.width = origW;
  displayCanvas.height = origH;

  const baseCtx = baseCanvas.getContext('2d');
  baseCtx.drawImage(img, 0, 0, origW, origH);

  let isStageExpanded = false;
  const fitInpaintStage = () => {
    if (!stageEl || !stackEl || !bodyEl || !cardEl) return;
    const vh = window.innerHeight || document.documentElement.clientHeight || 800;
    const stageStyle = window.getComputedStyle(stageEl);
    const padX = (parseFloat(stageStyle.paddingLeft) || 0) + (parseFloat(stageStyle.paddingRight) || 0);
    const stageExtraY =
      (parseFloat(stageStyle.paddingTop) || 0) +
      (parseFloat(stageStyle.paddingBottom) || 0) +
      (parseFloat(stageStyle.borderTopWidth) || 0) +
      (parseFloat(stageStyle.borderBottomWidth) || 0);

    const availW = Math.max(160, stageEl.clientWidth - padX - 2);

    const maxCardH = Math.min(vh * (isStageExpanded ? 0.95 : 0.94), isStageExpanded ? 980 : 920) - 4;
    const headH = headEl?.offsetHeight || 50;
    const footH = footEl?.offsetHeight || 54;
    const bodyStyle = window.getComputedStyle(bodyEl);
    const bodyPadY = (parseFloat(bodyStyle.paddingTop) || 0) + (parseFloat(bodyStyle.paddingBottom) || 0);
    const rowGap = parseFloat(bodyStyle.rowGap || bodyStyle.gap) || 9;
    const siblings = Array.from(bodyEl.children).filter((el) => el !== stageEl && el.offsetParent !== null);
    const siblingsH = siblings.reduce((sum, el) => sum + el.offsetHeight, 0);
    const gapsH = siblings.length * rowGap;
    const fitNoScrollH = maxCardH - headH - footH - bodyPadY - siblingsH - gapsH - stageExtraY;

    const availH = isStageExpanded
      ? Math.max(300, Math.min(vh * 0.78, 860))
      : Math.max(240, fitNoScrollH);

    const scale = Math.min(availW / origW, availH / origH);
    const dispW = Math.max(1, Math.round(origW * scale));
    const dispH = Math.max(1, Math.round(origH * scale));

    stackEl.style.width = `${dispW}px`;
    stackEl.style.height = `${dispH}px`;
  };

  fitInpaintStage();

  zoomBtn?.addEventListener('click', () => {
    isStageExpanded = !isStageExpanded;
    cardEl?.classList.toggle('is-expanded', isStageExpanded);
    zoomBtn.classList.toggle('is-active', isStageExpanded);
    zoomBtn.textContent = isStageExpanded ? '适屏显示' : '放大画板';
    fitInpaintStage();
  });

  // 离屏黑白蒙版（黑底 + 白笔）
  const dataCanvas = document.createElement('canvas');
  dataCanvas.width = origW;
  dataCanvas.height = origH;
  const dataCtx = dataCanvas.getContext('2d');
  dataCtx.fillStyle = '#000000';
  dataCtx.fillRect(0, 0, origW, origH);

  const dispCtx = displayCanvas.getContext('2d');

  let tool = 'brush'; // brush | eraser
  let brushRadius = Number(sizeInput.value) || 36;
  let isDrawing = false;
  let lastPt = null;

  const setTool = (next) => {
    tool = next;
    brushBtn.classList.toggle('hm-btn-primary', tool === 'brush');
    eraserBtn.classList.toggle('hm-btn-primary', tool === 'eraser');
  };

  brushBtn.addEventListener('click', () => setTool('brush'));
  eraserBtn.addEventListener('click', () => setTool('eraser'));
  clearBtn.addEventListener('click', () => {
    dispCtx.clearRect(0, 0, origW, origH);
    dataCtx.fillStyle = '#000000';
    dataCtx.fillRect(0, 0, origW, origH);
  });

  sizeInput.addEventListener('input', () => {
    brushRadius = Number(sizeInput.value) || 36;
    sizeVal.textContent = `${brushRadius}px`;
  });

  strengthInput.addEventListener('input', () => {
    strengthVal.textContent = Number(strengthInput.value).toFixed(2);
  });

  const getCanvasPoint = (clientX, clientY) => {
    const rect = displayCanvas.getBoundingClientRect();
    const scaleX = origW / Math.max(1, rect.width);
    const scaleY = origH / Math.max(1, rect.height);
    return {
      x: (clientX - rect.left) * scaleX,
      y: (clientY - rect.top) * scaleY,
      scale: (scaleX + scaleY) / 2,
    };
  };

  const paintStroke = (fromPt, toPt) => {
    const radius = Math.max(4, brushRadius * (toPt.scale || 1));

    // 数据蒙版（黑白二值）
    dataCtx.save();
    dataCtx.lineCap = 'round';
    dataCtx.lineJoin = 'round';
    dataCtx.lineWidth = radius;
    dataCtx.strokeStyle = tool === 'brush' ? '#ffffff' : '#000000';
    dataCtx.beginPath();
    dataCtx.moveTo(fromPt.x, fromPt.y);
    dataCtx.lineTo(toPt.x, toPt.y);
    dataCtx.stroke();
    dataCtx.restore();

    // 可视半透明红层
    dispCtx.save();
    dispCtx.lineCap = 'round';
    dispCtx.lineJoin = 'round';
    dispCtx.lineWidth = radius;
    if (tool === 'brush') {
      dispCtx.globalCompositeOperation = 'source-over';
      dispCtx.strokeStyle = 'rgba(239, 68, 68, 0.55)';
    } else {
      dispCtx.globalCompositeOperation = 'destination-out';
      dispCtx.strokeStyle = 'rgba(0, 0, 0, 1)';
    }
    dispCtx.beginPath();
    dispCtx.moveTo(fromPt.x, fromPt.y);
    dispCtx.lineTo(toPt.x, toPt.y);
    dispCtx.stroke();
    dispCtx.restore();
  };

  const onPointerDown = (clientX, clientY) => {
    isDrawing = true;
    const pt = getCanvasPoint(clientX, clientY);
    lastPt = pt;
    paintStroke(pt, { x: pt.x + 0.1, y: pt.y + 0.1, scale: pt.scale });
  };

  const onPointerMove = (clientX, clientY) => {
    if (!isDrawing || !lastPt) return;
    const pt = getCanvasPoint(clientX, clientY);
    paintStroke(lastPt, pt);
    lastPt = pt;
  };

  const onPointerUp = () => {
    isDrawing = false;
    lastPt = null;
  };

  // 鼠标事件
  const onWinMouseMove = (e) => {
    if (isDrawing) onPointerMove(e.clientX, e.clientY);
  };
  displayCanvas.addEventListener('mousedown', (e) => {
    e.preventDefault();
    onPointerDown(e.clientX, e.clientY);
  });
  const onWinResize = () => {
    if (document.activeElement === promptInput) return;
    fitInpaintStage();
  };
  window.addEventListener('mousemove', onWinMouseMove);
  window.addEventListener('mouseup', onPointerUp);
  window.addEventListener('resize', onWinResize);
  activeInpaintCleanup = () => {
    window.removeEventListener('mousemove', onWinMouseMove);
    window.removeEventListener('mouseup', onPointerUp);
    window.removeEventListener('resize', onWinResize);
  };

  // 手机触摸事件（锁死页面滚动，单指流畅涂抹）
  displayCanvas.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length === 0) return;
      e.preventDefault();
      const t = e.touches[0];
      onPointerDown(t.clientX, t.clientY);
    },
    { passive: false }
  );
  displayCanvas.addEventListener(
    'touchmove',
    (e) => {
      if (!isDrawing || e.touches.length === 0) return;
      e.preventDefault();
      const t = e.touches[0];
      onPointerMove(t.clientX, t.clientY);
    },
    { passive: false }
  );
  displayCanvas.addEventListener(
    'touchend',
    (e) => {
      if (isDrawing) e.preventDefault();
      onPointerUp();
    },
    { passive: false }
  );

  submitBtn.addEventListener('click', async () => {
    const aligned = applyMaskGridAlignment(dataCanvas);
    if (aligned.paintedCells === 0) {
      showToast('请先用手指或鼠标涂抹想要修改的区域', 'error');
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = '正在重绘...';

    try {
      if (entry && entry.hasExtParams) {
        await ensureEntryGenParams(entry).catch(() => {});
      }
      const cfg = getConfig();
      const originalPrompt = entry?.genParams?.editedTag || rawTag || '';
      const userWant = promptInput.value.trim();
      let promptOverride = null;

      if (userWant) {
        const hasChinese = /[\u4e00-\u9fa5]/.test(userWant);
        const hasAssistant = Boolean(cfg.assistant?.apiUrl?.trim() && cfg.assistant?.model?.trim());
        if (hasChinese && hasAssistant) {
          submitBtn.textContent = '副 AI 改词中...';
          promptOverride = await rewritePromptWithAssistant(originalPrompt, userWant);
          submitBtn.textContent = '正在重绘...';
        } else {
          promptOverride = originalPrompt ? `${originalPrompt}, ${userWant}` : userWant;
        }
      } else if (entry?.genParams?.editedTag) {
        promptOverride = entry.genParams.editedTag;
      }

      // 将原图转为标准 PNG dataURL（防止 URL 图源未内嵌 base64）
      const cleanSourceDataUrl = baseCanvas.toDataURL('image/png');

      const res = await inpaintImageWithNovelAI({
        rawTag: rawTag || originalPrompt,
        cacheKeyTag: rawTag || originalPrompt,
        sourceDataUrl: cleanSourceDataUrl,
        maskBase64: aligned.maskBase64,
        promptOverride,
        strength: Number(strengthInput.value) || 0.65,
        width: origW,
        height: origH,
        messageText,
      });

      if (typeof onUpdated === 'function') {
        await onUpdated(res);
      }
      showToast(`局部重绘完成（耗时 ${res.durationSec} 秒）`, 'success');
      closeInpaintModal();
    } catch (err) {
      showToast(err?.message || '局部重绘失败', 'error');
      submitBtn.disabled = false;
      submitBtn.textContent = '开始重绘';
    }
  });
}
