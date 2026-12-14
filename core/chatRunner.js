/**
 * 「绘梦」聊天消息与同源 iframe 扫描渲染引擎（第 2 阶段重构）
 * - 默认展开：画面只保留干净图片本体 + 右上角半透明悬浮 ⋮ 按钮，零多余外框与底栏
 * - 点击 ⋮ 弹出防裁切紧凑菜单：历史版本切换、下载无元数据纯净 PNG、编辑 Tag、局部重绘、重新生成、折叠图片
 * - 折叠态渲染精巧小条「已折叠图片 · 点击展开」，点击恢复图片
 * - 同层防误抓：自动跳过 <think>/<thinking>/<thought>/<status> 等受保护区块内的标记
 * - 支持「副 AI 非同层出图」：楼层底部轻量「副 AI 配图」按钮 + 可选自动配图
 */

import { getStContext } from './stBridge.js';
import { getConfig, onConfigChange } from './config.js';
import {
  normalizeTagForKey,
  computeTagMd5,
  getCachedImageByTag,
  setActiveImageIndex,
  findCachedEntryBySrc,
  loadLegacyStegoStorage,
} from './storage.js';
import { generateImageWithNovelAI, isTagGenerating } from './novelai.js';
import { findProtectedTagRanges, stripProtectedTagBlocks } from './cleaner.js';
import { downloadCleanImage } from './sanitizer.js';
import { generateTagWithAssistant } from './assistant.js';

const CODE_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'BUTTON',
  'PRE',
  'CODE',
  'TEXTAREA',
  'KBD',
  'SAMP',
  'VAR',
]);
const CODE_CLASSES = ['hljs', 'highlight', 'prism', 'language-', 'CodeMirror', 'ace_'];

const IFRAME_STYLE_ID = 'huimeng-inline-slot-style';

const SLOT_INLINE_CSS = `
.hm-slot-wrap {
  display: flex;
  flex-direction: column;
  margin: 8px 0;
  width: 100%;
  box-sizing: border-box;
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
}
.hm-slot-wrap[data-align="left"] { align-items: flex-start; }
.hm-slot-wrap[data-align="center"] { align-items: center; }
.hm-slot-wrap[data-align="right"] { align-items: flex-end; }
.hm-slot-card {
  display: inline-flex;
  flex-direction: column;
  gap: 6px;
  max-width: 100%;
  box-sizing: border-box;
}
.hm-slot-card[data-scale="100"] { width: 100%; }
.hm-slot-card[data-scale="75"] { width: 75%; }
.hm-slot-card[data-scale="50"] { width: 50%; }
.hm-slot-card[data-scale="25"] { width: 25%; min-width: 140px; }
.hm-gen-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 38px;
  padding: 7px 14px;
  border-radius: 10px;
  border: 1px solid rgba(255,255,255,0.16);
  background: #232632;
  color: #f3f4f8;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  width: fit-content;
}
.hm-gen-btn[disabled] { opacity: 0.65; cursor: wait; }
.hm-collapse-pill {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 34px;
  padding: 5px 12px;
  border-radius: 9px;
  border: 1px solid rgba(255,255,255,0.16);
  background: #1e212b;
  color: #d1d5df;
  font-size: 12.5px;
  cursor: pointer;
  white-space: nowrap;
  width: fit-content;
}
.hm-img-frame {
  position: relative;
  display: inline-block;
  width: 100%;
  border-radius: 12px;
  overflow: hidden;
  line-height: 0;
  background: transparent;
}
.hm-img-frame img {
  display: block;
  width: 100%;
  height: auto;
  max-height: 78vh;
  object-fit: contain;
  border-radius: 12px;
  cursor: zoom-in;
  user-select: none;
  -webkit-user-drag: none;
}
.hm-img-tap-flash {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  z-index: 4;
  width: 28px;
  height: 44px;
  border-radius: 9px;
  background: rgba(16,18,26,0.58);
  color: #ffffff;
  font-size: 20px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.16s ease;
}
.hm-img-tap-flash.is-left { left: 8px; }
.hm-img-tap-flash.is-right { right: 8px; }
.hm-img-tap-flash.is-show { opacity: 1; }
.hm-img-kebab {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 4;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  border: 1px solid rgba(255,255,255,0.22);
  background: rgba(16,18,26,0.56);
  color: #ffffff;
  font-size: 18px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  padding: 0;
}
.hm-img-kebab:hover { background: rgba(16,18,26,0.82); }
.hm-img-page-badge {
  position: absolute;
  left: 8px;
  top: 8px;
  z-index: 4;
  padding: 2px 7px;
  border-radius: 7px;
  border: 1px solid rgba(255,255,255,0.18);
  background: rgba(16,18,26,0.52);
  color: #ffffff;
  font-size: 11px;
  line-height: 1.3;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}
.hm-img-loading-badge {
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  bottom: 10px;
  padding: 5px 10px;
  border-radius: 8px;
  background: rgba(16,18,26,0.78);
  color: #ffffff;
  font-size: 12px;
  line-height: 1.2;
}
.hm-slot-err {
  font-size: 12px;
  color: #f87171;
  line-height: 1.45;
  max-width: 100%;
  word-break: break-word;
}
.hm-ext-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}
`;

let scanIntervalId = null;
let mutationObserver = null;
let onPreviewRequest = null;
let onNotifyRequest = null;
let onEditTagRequest = null;
let onInpaintRequest = null;

const pregenTriggeredMd5 = new Set();
const autoGenTriggeredSlots = new WeakSet();
const autoExtProcessedMessages = new WeakSet();
const slotStateByWrap = new WeakMap();

// 顶层共享迷你浮动工具栏实例
let activePopMenu = null;
let activePopBackdrop = null;
let activePopAnchor = null;
let activePopCleanup = null;
let suppressImgClickUntil = 0;

const MINI_ICONS = {
  download:
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
  edit:
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  inpaint:
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9.06 11.9 8.07-8.06a2.85 2.85 0 1 1 4.03 4.03l-8.06 8.08"/><path d="M7.07 14.94c-1.66 0-3 1.35-3 3.02 0 1.33-2.5 1.52-2 2.02 1.08 1.1 2.49 2.02 4 2.02 2.2 0 4-1.8 4-4.04a3.01 3.01 0 0 0-3-3.02z"/></svg>',
  regen:
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>',
  collapse:
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>',
};

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function injectSlotStyleToDoc(doc) {
  if (!doc || !doc.head) return;
  if (doc === document && doc.querySelector('link[href*="style.css"]')) {
    return;
  }
  if (doc.getElementById(IFRAME_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = IFRAME_STYLE_ID;
  style.textContent = SLOT_INLINE_CSS;
  doc.head.appendChild(style);
}

function notify(msg, type = 'info') {
  if (typeof onNotifyRequest === 'function') {
    onNotifyRequest(msg, type);
  }
}

export function setChatRunnerCallbacks({ onPreview, onNotify, onEditTag, onInpaint } = {}) {
  onPreviewRequest = onPreview || null;
  onNotifyRequest = onNotify || null;
  onEditTagRequest = onEditTag || null;
  onInpaintRequest = onInpaint || null;
}

function buildTagPattern(cfg) {
  const start = cfg.general.startTag;
  const end = cfg.general.endTag;
  if (!start || !end) return null;
  return new RegExp(`${escapeRegExp(start)}([\\s\\S]*?)${escapeRegExp(end)}`, 'g');
}

function applyDisplayPrefsToSlot(wrapEl, cfg = getConfig()) {
  wrapEl.dataset.align = cfg.general.imageAlign || 'center';
  const card = wrapEl.querySelector('.hm-slot-card');
  if (card) {
    card.dataset.scale = String(cfg.general.imageScale || '100');
  }
}

function getMessageContextText(wrapEl) {
  try {
    const mes = wrapEl.closest('.mes_text');
    if (mes) {
      return (mes.innerText || mes.textContent || '').trim();
    }
  } catch {
    // 忽略异常
  }
  return '';
}

export function refreshAllRenderedSlotsDisplay() {
  const cfg = getConfig();
  document.querySelectorAll('.hm-slot-wrap').forEach((el) => applyDisplayPrefsToSlot(el, cfg));
  document.querySelectorAll('iframe').forEach((iframe) => {
    try {
      const doc = iframe.contentDocument;
      if (doc) {
        doc.querySelectorAll('.hm-slot-wrap').forEach((el) => applyDisplayPrefsToSlot(el, cfg));
      }
    } catch {
      // 忽略跨域 iframe
    }
  });
}

export function closeActiveImageMenu() {
  if (activePopCleanup) {
    try {
      activePopCleanup();
    } catch {
      // 忽略清理异常
    }
    activePopCleanup = null;
  }
  if (activePopMenu && activePopMenu.parentNode) {
    activePopMenu.parentNode.removeChild(activePopMenu);
  }
  if (activePopBackdrop && activePopBackdrop.parentNode) {
    activePopBackdrop.parentNode.removeChild(activePopBackdrop);
  }
  activePopMenu = null;
  activePopBackdrop = null;
  activePopAnchor = null;
}

/**
 * 计算按钮在顶层视口中的坐标（自动兼容同源 iframe 偏移）
 */
function getTopViewportAnchorRect(btnEl) {
  const rect = btnEl.getBoundingClientRect();
  let offsetX = 0;
  let offsetY = 0;
  const doc = btnEl.ownerDocument;
  if (doc && doc !== document) {
    const iframes = document.querySelectorAll('iframe');
    for (const iframe of iframes) {
      try {
        if (iframe.contentDocument === doc) {
          const iRect = iframe.getBoundingClientRect();
          offsetX = iRect.left;
          offsetY = iRect.top;
          break;
        }
      } catch {
        // 忽略跨域
      }
    }
  }
  return {
    top: rect.top + offsetY,
    bottom: rect.bottom + offsetY,
    left: rect.left + offsetX,
    right: rect.right + offsetX,
    width: rect.width,
    height: rect.height,
  };
}

function stopBubbleOnly(el) {
  ['pointerdown', 'mousedown', 'touchstart'].forEach((evt) => {
    el.addEventListener(evt, (e) => {
      e.stopPropagation();
    });
  });
}

/**
 * 零抖动原地翻页：先预解码目标图片，并锁定容器高度后仅替换 img.src 与角标文本，绝不销毁 DOM
 */
async function flipSlotPageInPlace(wrapEl, delta) {
  const state = slotStateByWrap.get(wrapEl);
  if (!state || state.flipping || !state.cached || state.cached.total <= 1) return null;

  state.flipping = true;
  try {
    const next = await setActiveImageIndex(state.md5Key, state.cached.index + delta);
    if (!next || !next.src) return null;

    // 预加载并解码目标图（已缓存则立刻完成），避免 src 切换瞬间闪白或高度塌陷
    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const pre = new Image();
      pre.onload = () => {
        if (typeof pre.decode === 'function') {
          pre.decode().then(done).catch(done);
        } else {
          done();
        }
      };
      pre.onerror = done;
      pre.src = next.src;
      if (pre.complete) {
        if (typeof pre.decode === 'function') {
          pre.decode().then(done).catch(done);
        } else {
          done();
        }
      }
      setTimeout(done, 180);
    });

    const { frameEl, imgEl, pageBadgeEl } = state;
    if (frameEl && imgEl && frameEl.isConnected) {
      const lockedHeight = Math.round(frameEl.getBoundingClientRect().height);
      if (lockedHeight > 0) {
        frameEl.style.minHeight = `${lockedHeight}px`;
      }

      const releaseLock = () => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            if (frameEl) frameEl.style.minHeight = '';
          });
        });
      };

      const fallbackTimer = setTimeout(releaseLock, 200);
      imgEl.addEventListener(
        'load',
        () => {
          clearTimeout(fallbackTimer);
          releaseLock();
        },
        { once: true }
      );
      imgEl.addEventListener(
        'error',
        () => {
          clearTimeout(fallbackTimer);
          releaseLock();
        },
        { once: true }
      );

      imgEl.src = next.src;
      if (imgEl.complete) {
        clearTimeout(fallbackTimer);
        releaseLock();
      }
    }

    state.cached = next;
    if (pageBadgeEl) {
      pageBadgeEl.textContent = `${next.index + 1}/${next.total}`;
      pageBadgeEl.title = `第 ${next.index + 1} 页，共 ${next.total} 页（轻点左右边缘翻页）`;
    }
    return next;
  } finally {
    state.flipping = false;
  }
}

/**
 * 迷你单行图标悬浮工具栏（紧贴 ⋮ 左侧/下方展开，极小占地不挡画面）
 */
function openImageActionMenu(anchorBtn, { wrapEl, tag, md5Key, cached }) {
  if (activePopMenu && activePopAnchor === anchorBtn) {
    suppressImgClickUntil = Date.now() + 450;
    closeActiveImageMenu();
    return;
  }
  closeActiveImageMenu();

  const getCurrentCached = () => slotStateByWrap.get(wrapEl)?.cached || cached;

  // 透明防穿透遮罩层：拦截工具栏外的所有点击/触摸，彻底防止误触底层图片
  const backdrop = document.createElement('div');
  backdrop.className = 'hm-pop-backdrop';
  const dismissFromBackdrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    suppressImgClickUntil = Date.now() + 500;
    closeActiveImageMenu();
  };
  backdrop.addEventListener('pointerdown', dismissFromBackdrop);
  backdrop.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  backdrop.addEventListener(
    'touchstart',
    (e) => {
      e.stopPropagation();
    },
    { passive: true }
  );
  backdrop.addEventListener('click', dismissFromBackdrop);

  const bar = document.createElement('div');
  bar.className = 'hm-pop-menu hm-mini-bar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', '图片快捷操作');
  stopBubbleOnly(bar);
  bar.addEventListener('click', (e) => e.stopPropagation());

  const initCached = getCurrentCached();

  // 多图时：超迷你内联翻页箭头 [‹] 1/3 [›]，零冗余文字
  if (initCached && initCached.total > 1) {
    const navWrap = document.createElement('div');
    navWrap.className = 'hm-mini-nav';

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'hm-mini-btn hm-mini-arrow';
    prevBtn.textContent = '‹';
    prevBtn.title = '上一张';
    prevBtn.setAttribute('aria-label', '上一张');

    const counter = document.createElement('span');
    counter.className = 'hm-mini-count';
    counter.textContent = `${initCached.index + 1}/${initCached.total}`;

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'hm-mini-btn hm-mini-arrow';
    nextBtn.textContent = '›';
    nextBtn.title = '下一张';
    nextBtn.setAttribute('aria-label', '下一张');

    const bindNav = (btn, delta) => {
      stopBubbleOnly(btn);
      btn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        suppressImgClickUntil = Date.now() + 500;
        const next = await flipSlotPageInPlace(wrapEl, delta);
        if (next) {
          counter.textContent = `${next.index + 1}/${next.total}`;
        }
      });
    };
    bindNav(prevBtn, -1);
    bindNav(nextBtn, 1);

    const sep = document.createElement('span');
    sep.className = 'hm-mini-sep';

    navWrap.append(prevBtn, counter, nextBtn);
    bar.append(navWrap, sep);
  }

  const addIconAction = (title, iconSvg, onClick, { accent = false } = {}) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `hm-mini-btn${accent ? ' is-accent' : ''}`;
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.innerHTML = iconSvg;
    stopBubbleOnly(btn);
    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      suppressImgClickUntil = Date.now() + 500;
      closeActiveImageMenu();
      await onClick();
    });
    bar.appendChild(btn);
  };

  addIconAction('纯净下载（去除元数据）', MINI_ICONS.download, async () => {
    const cur = getCurrentCached();
    if (!cur?.src) return;
    try {
      await downloadCleanImage(cur.src, `huimeng_${md5Key.slice(0, 8)}_${Date.now()}.png`);
      notify('已纯净下载（已剥离提示词元数据与隐写信息）', 'success');
    } catch (err) {
      notify(`下载失败：${err?.message || err}`, 'error');
    }
  });

  addIconAction('编辑 Tag', MINI_ICONS.edit, () => {
    const cur = getCurrentCached();
    if (typeof onEditTagRequest === 'function') {
      onEditTagRequest({
        rawTag: tag,
        md5: md5Key,
        entry: cur?.entry,
        slotEl: wrapEl,
        messageText: getMessageContextText(wrapEl),
        onUpdated: () => refreshSlotByElement(wrapEl),
      });
    }
  });

  addIconAction('局部重绘', MINI_ICONS.inpaint, () => {
    const cur = getCurrentCached();
    if (typeof onInpaintRequest === 'function') {
      onInpaintRequest({
        rawTag: tag,
        md5: md5Key,
        src: cur?.src,
        entry: cur?.entry,
        slotEl: wrapEl,
        messageText: getMessageContextText(wrapEl),
        onUpdated: () => refreshSlotByElement(wrapEl),
      });
    }
  });

  addIconAction(
    '重新生成',
    MINI_ICONS.regen,
    () => {
      triggerSlotGenerate(wrapEl, tag, md5Key);
    },
    { accent: true }
  );

  addIconAction('折叠图片', MINI_ICONS.collapse, () => {
    const cur = getCurrentCached();
    wrapEl.dataset.hmCollapsed = 'true';
    renderSlotContent(wrapEl, tag, md5Key, cur);
  });

  document.body.append(backdrop, bar);
  activePopBackdrop = backdrop;
  activePopMenu = bar;
  activePopAnchor = anchorBtn;

  // 优先紧贴 ⋮ 按钮左侧同行展开（几乎零遮挡图片主体）；空间不足时回落到 ⋮ 正下方右对齐
  const anchor = getTopViewportAnchorRect(anchorBtn);
  const barRect = bar.getBoundingClientRect();
  const margin = 8;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  let left = anchor.left - barRect.width - 6;
  let top = anchor.top + (anchor.height - barRect.height) / 2;

  if (left < margin) {
    left = Math.max(margin, Math.min(anchor.right - barRect.width, vw - barRect.width - margin));
    top = anchor.bottom + 6;
  }
  if (top + barRect.height > vh - margin) {
    top = Math.max(margin, anchor.top - barRect.height - 6);
  }
  if (top < margin) top = margin;

  bar.style.left = `${Math.round(left)}px`;
  bar.style.top = `${Math.round(top)}px`;

  const onKeyDown = (e) => {
    if (e.key === 'Escape') closeActiveImageMenu();
  };
  const onResize = () => closeActiveImageMenu();

  document.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('resize', onResize, { passive: true });

  activePopCleanup = () => {
    document.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('resize', onResize);
  };
}

function flashSlotEdge(slotState, side) {
  const el = side === 'left' ? slotState?.flashLeftEl : slotState?.flashRightEl;
  if (!el) return;
  if (slotState.flashTimer) clearTimeout(slotState.flashTimer);
  slotState.flashLeftEl?.classList.remove('is-show');
  slotState.flashRightEl?.classList.remove('is-show');
  el.classList.add('is-show');
  slotState.flashTimer = setTimeout(() => {
    el.classList.remove('is-show');
  }, 220);
}

function getEdgeZone(imgEl, clientX) {
  const rect = imgEl.getBoundingClientRect();
  if (!rect || rect.width <= 0) return 'center';
  const relX = (clientX - rect.left) / rect.width;
  if (relX <= 0.2) return 'left';
  if (relX >= 0.8) return 'right';
  return 'center';
}

function renderSlotContent(wrapEl, tag, md5Key, cached, options = {}) {
  const doc = wrapEl.ownerDocument || document;
  const cfg = getConfig();
  applyDisplayPrefsToSlot(wrapEl, cfg);

  const card = wrapEl.querySelector('.hm-slot-card');
  if (!card) return;
  card.innerHTML = '';

  const isLoading = Boolean(options.loading) || isTagGenerating(tag);
  const errorText = options.error || '';

  // 尚未出图：显示极简生成按钮
  if (!cached || !cached.src) {
    slotStateByWrap.delete(wrapEl);
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'hm-gen-btn';
    btn.disabled = isLoading;
    btn.textContent = isLoading ? '正在绘制中...' : '生成插图';
    btn.addEventListener('click', () => triggerSlotGenerate(wrapEl, tag, md5Key));
    card.appendChild(btn);

    if (errorText) {
      const errEl = doc.createElement('div');
      errEl.className = 'hm-slot-err';
      errEl.textContent = errorText;
      card.appendChild(errEl);
    }
    return;
  }

  // 折叠态：仅显示一条精致的折叠小条，点击即展开
  const collapsed = wrapEl.dataset.hmCollapsed === 'true';
  if (collapsed) {
    slotStateByWrap.delete(wrapEl);
    const pill = doc.createElement('button');
    pill.type = 'button';
    pill.className = 'hm-collapse-pill';
    pill.textContent =
      cached.total > 1 ? `已折叠图片（${cached.total} 张）· 点击展开` : '已折叠图片 · 点击展开';
    pill.addEventListener('click', () => {
      wrapEl.dataset.hmCollapsed = 'false';
      renderSlotContent(wrapEl, tag, md5Key, cached, options);
    });
    card.appendChild(pill);
    return;
  }

  // 展开态：干净图片本体 + 右上角悬浮 ⋮ 按钮（多图时左上角迷你页码，轻点左/右 20% 边缘原地零抖动翻页）
  const frame = doc.createElement('div');
  frame.className = 'hm-img-frame';

  const img = doc.createElement('img');
  img.src = cached.src;
  img.alt = '绘梦插图';
  img.loading = 'lazy';
  img.referrerPolicy = 'no-referrer';

  const slotState = {
    wrapEl,
    tag,
    md5Key,
    cached,
    imgEl: img,
    frameEl: frame,
    pageBadgeEl: null,
    flashLeftEl: null,
    flashRightEl: null,
    flashTimer: null,
    flipping: false,
  };
  slotStateByWrap.set(wrapEl, slotState);

  // 多图：轻点最左侧 20% 上一页、最右侧 20% 下一页；点击中间 60% 打开单张控制台，双击中间 60% 重画
  let clickTimer = null;
  img.addEventListener('click', (e) => {
    if (Date.now() < suppressImgClickUntil || activePopMenu) return;

    if (slotState.cached && slotState.cached.total > 1) {
      const zone = getEdgeZone(img, e.clientX);
      if (zone === 'left' || zone === 'right') {
        e.preventDefault();
        e.stopPropagation();
        if (clickTimer) {
          clearTimeout(clickTimer);
          clickTimer = null;
        }
        flashSlotEdge(slotState, zone);
        flipSlotPageInPlace(wrapEl, zone === 'left' ? -1 : 1);
        return;
      }
    }

    const latestCfg = getConfig();
    if (!latestCfg.general.clickToPreview) return;
    if (clickTimer) clearTimeout(clickTimer);
    const delay = latestCfg.general.dblClickRegen ? 230 : 0;
    clickTimer = setTimeout(() => {
      clickTimer = null;
      if (Date.now() < suppressImgClickUntil || activePopMenu) return;
      const cur = slotState.cached;
      if (typeof onPreviewRequest === 'function' && cur) {
        onPreviewRequest({
          src: cur.src,
          rawTag: tag,
          md5: md5Key,
          entry: cur.entry,
          index: cur.index,
          total: cur.total,
          slotEl: wrapEl,
        });
      }
    }, delay);
  });

  img.addEventListener('dblclick', (e) => {
    if (Date.now() < suppressImgClickUntil || activePopMenu) return;

    // 多图左右 20% 翻页区屏蔽双击重画，方便用户连续快点翻页
    if (slotState.cached && slotState.cached.total > 1) {
      const zone = getEdgeZone(img, e.clientX);
      if (zone === 'left' || zone === 'right') {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
    }

    const latestCfg = getConfig();
    if (!latestCfg.general.dblClickRegen) return;
    e.preventDefault();
    if (clickTimer) {
      clearTimeout(clickTimer);
      clickTimer = null;
    }
    triggerSlotGenerate(wrapEl, tag, md5Key);
  });

  const kebabBtn = doc.createElement('button');
  kebabBtn.type = 'button';
  kebabBtn.className = 'hm-img-kebab';
  kebabBtn.title = '图片操作';
  kebabBtn.setAttribute('aria-label', '图片快捷操作栏');
  kebabBtn.textContent = '⋮';
  ['pointerdown', 'mousedown', 'touchstart'].forEach((evt) => {
    kebabBtn.addEventListener(evt, (e) => {
      e.stopPropagation();
      suppressImgClickUntil = Date.now() + 500;
    });
  });
  kebabBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    suppressImgClickUntil = Date.now() + 500;
    openImageActionMenu(kebabBtn, { wrapEl, tag, md5Key, cached: slotState.cached });
  });

  frame.append(img, kebabBtn);

  // 多张历史图时：左上角极小页码角标 + 左右边缘点击轻反馈指示（不占常驻面积，不干扰酒馆滑屏）
  if (cached.total > 1) {
    const pageBadge = doc.createElement('span');
    pageBadge.className = 'hm-img-page-badge';
    pageBadge.textContent = `${cached.index + 1}/${cached.total}`;
    pageBadge.title = `第 ${cached.index + 1} 页，共 ${cached.total} 页（轻点左右边缘翻页）`;
    slotState.pageBadgeEl = pageBadge;

    const flashLeft = doc.createElement('span');
    flashLeft.className = 'hm-img-tap-flash is-left';
    flashLeft.textContent = '‹';
    flashLeft.setAttribute('aria-hidden', 'true');
    slotState.flashLeftEl = flashLeft;

    const flashRight = doc.createElement('span');
    flashRight.className = 'hm-img-tap-flash is-right';
    flashRight.textContent = '›';
    flashRight.setAttribute('aria-hidden', 'true');
    slotState.flashRightEl = flashRight;

    frame.append(pageBadge, flashLeft, flashRight);
  }

  if (isLoading) {
    const badge = doc.createElement('div');
    badge.className = 'hm-img-loading-badge';
    badge.textContent = '正在重绘...';
    frame.appendChild(badge);
  }

  card.appendChild(frame);

  if (errorText) {
    const errEl = doc.createElement('div');
    errEl.className = 'hm-slot-err';
    errEl.textContent = errorText;
    card.appendChild(errEl);
  }
}

async function triggerSlotGenerate(wrapEl, tag, md5Key) {
  const existing = await getCachedImageByTag(md5Key);
  renderSlotContent(wrapEl, tag, md5Key, existing, { loading: true });

  try {
    const messageText = getMessageContextText(wrapEl);
    const res = await generateImageWithNovelAI(tag, { messageText });
    if (!getConfig().general.collapseByDefault) {
      wrapEl.dataset.hmCollapsed = 'false';
    }
    const latest = await getCachedImageByTag(md5Key);
    renderSlotContent(wrapEl, tag, md5Key, latest || res);
    notify(`出图完成（耗时 ${res.durationSec} 秒）`, 'success');
  } catch (err) {
    const after = await getCachedImageByTag(md5Key);
    const msg = err?.message || '生图失败';
    renderSlotContent(wrapEl, tag, md5Key, after, { error: msg });
    notify(msg, 'error');
  }
}

export async function refreshSlotByElement(wrapEl) {
  if (!wrapEl) return;
  const tag = wrapEl.dataset.hmTag || '';
  const md5Key = wrapEl.dataset.hmMd5 || computeTagMd5(tag);
  const cached = await getCachedImageByTag(md5Key);
  wrapEl.dataset.hmCollapsed = 'false';
  renderSlotContent(wrapEl, tag, md5Key, cached);
}

async function hydrateSlot(wrapEl) {
  const tag = wrapEl.dataset.hmTag || '';
  const md5Key = wrapEl.dataset.hmMd5 || computeTagMd5(tag);
  const cfg = getConfig();

  const cached = await getCachedImageByTag(md5Key);
  if (cached) {
    if (wrapEl.dataset.hmCollapsed === undefined) {
      wrapEl.dataset.hmCollapsed = cfg.general.collapseByDefault ? 'true' : 'false';
    }
    renderSlotContent(wrapEl, tag, md5Key, cached);
    return;
  }

  renderSlotContent(wrapEl, tag, md5Key, null, { loading: isTagGenerating(tag) });

  if (cfg.general.autoGenerate && !autoGenTriggeredSlots.has(wrapEl) && !isTagGenerating(tag)) {
    autoGenTriggeredSlots.add(wrapEl);
    triggerSlotGenerate(wrapEl, tag, md5Key);
  }
}

/**
 * 扫描单个容器元素内的 startTag ... endTag 并替换为插图槽位（自动跳过 <think>/<status> 等受保护区块）
 */
export async function scanElementForImageTags(rootElement) {
  const cfg = getConfig();
  if (!cfg.general.enabled || !rootElement) return 0;
  const pattern = buildTagPattern(cfg);
  if (!pattern) return 0;

  const doc = rootElement.ownerDocument || document;
  injectSlotStyleToDoc(doc);

  const existingSlots = rootElement.querySelectorAll('.hm-slot-wrap');
  for (const slot of existingSlots) {
    if (!slot.querySelector('img') && !slot.dataset.hmRefreshing) {
      slot.dataset.hmRefreshing = '1';
      hydrateSlot(slot).finally(() => {
        delete slot.dataset.hmRefreshing;
      });
    }
  }

  const walker = doc.createTreeWalker(rootElement, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (node.nodeType === Node.ELEMENT_NODE && node.tagName !== 'BR') {
        return NodeFilter.FILTER_SKIP;
      }
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (CODE_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
      if (parent.closest('.hm-slot-wrap, .hm-ext-bar, .image-tag-button, .st-chatu8-image-span')) {
        return NodeFilter.FILTER_REJECT;
      }
      const cls = typeof parent.className === 'string' ? parent.className : '';
      if (cls && CODE_CLASSES.some((c) => cls.includes(c))) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const nodeInfos = [];
  let logicalText = '';
  let node;
  while ((node = walker.nextNode())) {
    const start = logicalText.length;
    const text = node.nodeType === Node.TEXT_NODE ? node.textContent : '\n';
    logicalText += text;
    nodeInfos.push({ node, start, end: logicalText.length });
  }

  if (!logicalText.includes(cfg.general.startTag)) return 0;

  // 同层防误抓：跳过思考链与状态栏等受保护区块区间
  const protectedRanges = findProtectedTagRanges(logicalText, cfg);
  const isInsideProtected = (startIdx, endIdx) =>
    protectedRanges.some((r) => startIdx >= r.start && endIdx <= r.end);

  const matches = [];
  let m;
  while ((m = pattern.exec(logicalText)) !== null) {
    const startIndex = m.index;
    const endIndex = m.index + m[0].length;
    if (isInsideProtected(startIndex, endIndex)) continue;
    matches.push({
      content: m[1],
      startIndex,
      endIndex,
    });
  }
  if (matches.length === 0) return 0;

  let replacedCount = 0;

  for (let i = matches.length - 1; i >= 0; i--) {
    const info = matches[i];
    const touched = nodeInfos.filter((n) => info.startIndex < n.end && info.endIndex > n.start);
    if (touched.length === 0) continue;

    const first = touched[0];
    const last = touched[touched.length - 1];
    const range = doc.createRange();

    try {
      if (first.node.nodeType === Node.TEXT_NODE) {
        const sOff = info.startIndex - first.start;
        if (sOff < 0 || sOff > first.node.textContent.length) continue;
        range.setStart(first.node, sOff);
      } else {
        range.setStartBefore(first.node);
      }

      if (last.node.nodeType === Node.TEXT_NODE) {
        const eOff = info.endIndex - last.start;
        if (eOff < 0 || eOff > last.node.textContent.length) continue;
        range.setEnd(last.node, eOff);
      } else {
        range.setEndAfter(last.node);
      }
    } catch {
      continue;
    }

    const normalizedTag = normalizeTagForKey(info.content);
    if (!normalizedTag) continue;
    const md5Key = computeTagMd5(normalizedTag);

    range.deleteContents();

    const wrap = doc.createElement('div');
    wrap.className = 'hm-slot-wrap';
    wrap.dataset.hmTag = normalizedTag;
    wrap.dataset.hmMd5 = md5Key;
    applyDisplayPrefsToSlot(wrap, cfg);

    const card = doc.createElement('div');
    card.className = 'hm-slot-card';
    card.dataset.scale = String(cfg.general.imageScale || '100');
    wrap.appendChild(card);

    range.insertNode(wrap);
    replacedCount++;
    hydrateSlot(wrap);
  }

  return replacedCount;
}

function getCleanSourceTextForExternal(mesEl) {
  const mesRoot = mesEl.closest?.('.mes');
  const mesIdStr = mesRoot?.getAttribute?.('mesid');
  if (mesIdStr !== null && mesIdStr !== undefined && mesIdStr !== '') {
    const mesId = Number(mesIdStr);
    const ctx = getStContext();
    const msg = Number.isFinite(mesId) && Array.isArray(ctx.chat) ? ctx.chat[mesId] : null;
    if (msg && typeof msg.mes === 'string' && msg.mes.trim()) {
      return msg.mes;
    }
  }
  const clone = mesEl.cloneNode(true);
  clone.querySelectorAll('.hm-slot-wrap, .hm-ext-bar, .image-tag-button, .st-chatu8-image-span').forEach((n) => n.remove());
  return (clone.innerText || clone.textContent || '').trim();
}

function persistExternalTagToChatExtra(mesEl, normalizedTag) {
  const mesRoot = mesEl.closest?.('.mes');
  const mesIdStr = mesRoot?.getAttribute?.('mesid');
  if (mesIdStr === null || mesIdStr === undefined || mesIdStr === '') return;
  const mesId = Number(mesIdStr);
  if (!Number.isFinite(mesId)) return;

  const ctx = getStContext();
  const msg = Array.isArray(ctx.chat) ? ctx.chat[mesId] : null;
  if (!msg) return;

  if (!msg.extra || typeof msg.extra !== 'object') msg.extra = {};
  if (!msg.extra.images || typeof msg.extra.images !== 'object') msg.extra.images = {};
  const swipeKey = String(msg.swipe_id ?? 0);
  if (!Array.isArray(msg.extra.images[swipeKey])) msg.extra.images[swipeKey] = [];

  const exists = msg.extra.images[swipeKey].some(
    (item) => normalizeTagForKey(typeof item === 'string' ? item : item?.tag || '') === normalizedTag
  );
  if (!exists) {
    msg.extra.images[swipeKey].push({ tag: normalizedTag, source: 'huimeng-external', date: Date.now() });
    try {
      if (typeof ctx.saveChat === 'function') {
        ctx.saveChat();
      } else if (typeof window !== 'undefined' && typeof window.saveChatConditional === 'function') {
        window.saveChatConditional();
      }
    } catch {
      // 忽略保存异常
    }
  }
}

/**
 * 副 AI 非同层配图：为某一条楼层运行「清洗 → 角色预判 → 副 AI 写词 → 持久化挂载 → NAI 生图」
 */
async function runExternalAssistantForMessage(mesEl, triggerBtn) {
  const doc = mesEl.ownerDocument || document;
  const rawText = getCleanSourceTextForExternal(mesEl);
  if (!rawText) {
    notify('这条消息没有可供配图的文字内容', 'error');
    return;
  }

  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = '副 AI 正在构思画面...';
  }

  try {
    const res = await generateTagWithAssistant(rawText);
    const rawTag = typeof res === 'string' ? res : res?.tag || '';
    const normalizedTag = normalizeTagForKey(rawTag);
    if (!normalizedTag) {
      throw new Error('副 AI 未生成有效画图提示词');
    }
    const md5Key = computeTagMd5(normalizedTag);

    persistExternalTagToChatExtra(mesEl, normalizedTag);

    let wrap = mesEl.querySelector(`.hm-slot-wrap[data-hm-md5="${md5Key}"]`);
    if (!wrap) {
      wrap = doc.createElement('div');
      wrap.className = 'hm-slot-wrap';
      wrap.dataset.hmTag = normalizedTag;
      wrap.dataset.hmMd5 = md5Key;
      applyDisplayPrefsToSlot(wrap, getConfig());

      const card = doc.createElement('div');
      card.className = 'hm-slot-card';
      card.dataset.scale = String(getConfig().general.imageScale || '100');
      wrap.appendChild(card);

      const bar = mesEl.querySelector('.hm-ext-bar');
      if (bar) {
        mesEl.insertBefore(wrap, bar);
      } else {
        mesEl.appendChild(wrap);
      }
    }

    if (triggerBtn) {
      triggerBtn.textContent = '再配一张';
      triggerBtn.disabled = false;
    }

    const hitNames = Array.isArray(res?.detectedCharacters)
      ? res.detectedCharacters.map((c) => c.name).filter(Boolean)
      : [];
    if (hitNames.length > 0) {
      notify(`副 AI 写词完成（已识别角色：${hitNames.join('、')}），开始出图...`, 'info');
    }

    await triggerSlotGenerate(wrap, normalizedTag, md5Key);
  } catch (err) {
    notify(err?.message || '副 AI 写词失败', 'error');
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.textContent = '副 AI 配图';
    }
  }
}

function mountExternalBarIfNeeded(mesEl) {
  const cfg = getConfig();
  if (cfg.general.insertMode !== 'external') {
    const existing = mesEl.querySelector('.hm-ext-bar');
    if (existing) existing.remove();
    return;
  }

  // 跳过玩家自己的消息气泡（若酒馆标了 is_user="true"）
  const mesRoot = mesEl.closest('.mes');
  if (mesRoot && mesRoot.getAttribute('is_user') === 'true') return;

  if (mesEl.querySelector('.hm-ext-bar')) return;

  const doc = mesEl.ownerDocument || document;
  const bar = doc.createElement('div');
  bar.className = 'hm-ext-bar';

  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = 'hm-gen-btn';
  btn.textContent = '副 AI 配图';
  btn.addEventListener('click', () => runExternalAssistantForMessage(mesEl, btn));
  bar.appendChild(btn);

  mesEl.appendChild(bar);
}

/**
 * 兼容挂载旧版 st-chatu8 存于 chat[mesId].extra.images[swipeKey] 的非内联老图
 */
function mountLegacyExtraImagesForMessage(mesEl) {
  const mesRoot = mesEl.closest?.('.mes');
  const mesIdStr = mesRoot?.getAttribute?.('mesid');
  if (mesIdStr === null || mesIdStr === undefined || mesIdStr === '') return;
  const mesId = Number(mesIdStr);
  if (!Number.isFinite(mesId)) return;

  const ctx = getStContext();
  const msg = Array.isArray(ctx.chat) ? ctx.chat[mesId] : null;
  const extraImages = msg?.extra?.images;
  if (!extraImages || typeof extraImages !== 'object') return;

  const swipeKey = String(msg.swipe_id ?? 0);
  const list = Array.isArray(extraImages[swipeKey])
    ? extraImages[swipeKey]
    : Array.isArray(extraImages['0'])
      ? extraImages['0']
      : null;
  if (!list || list.length === 0) return;

  const doc = mesEl.ownerDocument || document;
  const cfg = getConfig();

  for (const item of list) {
    const rawTag = typeof item === 'string' ? item : item?.tag || '';
    const normalizedTag = normalizeTagForKey(rawTag);
    if (!normalizedTag) continue;
    const md5Key = computeTagMd5(normalizedTag);
    if (mesEl.querySelector(`.hm-slot-wrap[data-hm-md5="${md5Key}"]`)) continue;

    const wrap = doc.createElement('div');
    wrap.className = 'hm-slot-wrap';
    wrap.dataset.hmTag = normalizedTag;
    wrap.dataset.hmMd5 = md5Key;
    wrap.dataset.hmLegacyExtra = '1';
    applyDisplayPrefsToSlot(wrap, cfg);

    const card = doc.createElement('div');
    card.className = 'hm-slot-card';
    card.dataset.scale = String(cfg.general.imageScale || '100');
    wrap.appendChild(card);

    const bar = mesEl.querySelector('.hm-ext-bar');
    if (bar) mesEl.insertBefore(wrap, bar);
    else mesEl.appendChild(wrap);

    hydrateSlot(wrap);
  }
}

/**
 * 兼容接管旧聊天里直接渲染出来的 <img>（例如旧版插件残留、Markdown 图片、未包在 .hm-slot-wrap 内的老图）
 * 让所有老图同样支持单击打开单张图片控制台、双击重新生成
 */
function enhanceStandaloneChatImages(rootEl) {
  if (!rootEl) return;
  const imgs = rootEl.querySelectorAll('img');
  imgs.forEach((img) => {
    if (!img || img.dataset.hmStandaloneBound === '1') return;
    if (img.closest('.hm-slot-wrap, .avatar, .mesAvatarWrapper, .hm-panel-shell')) return;
    if (img.classList.contains('avatar') || img.classList.contains('emoji')) return;
    const src = img.currentSrc || img.getAttribute('src') || '';
    if (!src) return;
    // 跳过小表情/小图标（若已加载完成）
    if (img.complete && img.naturalWidth > 0 && img.naturalWidth < 90 && img.naturalHeight < 90) {
      return;
    }

    img.dataset.hmStandaloneBound = '1';
    img.style.cursor = 'zoom-in';

    let clickTimer = null;
    img.addEventListener('click', (e) => {
      if (Date.now() < suppressImgClickUntil || activePopMenu) return;
      const latestCfg = getConfig();
      if (!latestCfg.general.clickToPreview) return;
      e.stopPropagation();
      if (clickTimer) clearTimeout(clickTimer);
      const delay = latestCfg.general.dblClickRegen ? 230 : 0;
      clickTimer = setTimeout(async () => {
        clickTimer = null;
        if (Date.now() < suppressImgClickUntil || activePopMenu) return;
        const currentSrc = img.currentSrc || img.src || '';
        const hit = await findCachedEntryBySrc(currentSrc).catch(() => null);
        const fallbackTag =
          hit?.rawTag ||
          img.dataset.tag ||
          img.getAttribute('data-tag') ||
          img.getAttribute('data-prompt') ||
          '';
        if (typeof onPreviewRequest === 'function') {
          onPreviewRequest({
            src: currentSrc,
            rawTag: fallbackTag,
            md5: hit?.md5 || '',
            entry: hit || null,
            index: hit?.index ?? 0,
            total: hit?.total ?? 1,
          });
        }
      }, delay);
    });

    img.addEventListener('dblclick', async (e) => {
      if (Date.now() < suppressImgClickUntil || activePopMenu) return;
      const latestCfg = getConfig();
      if (!latestCfg.general.dblClickRegen) return;
      e.preventDefault();
      e.stopPropagation();
      if (clickTimer) {
        clearTimeout(clickTimer);
        clickTimer = null;
      }
      const currentSrc = img.currentSrc || img.src || '';
      const hit = await findCachedEntryBySrc(currentSrc).catch(() => null);
      const foundTag =
        hit?.rawTag ||
        img.dataset.tag ||
        img.getAttribute('data-tag') ||
        img.getAttribute('data-prompt') ||
        '';
      if (!foundTag) {
        notify('这张老图没有关联到生图 Tag，请单击打开控制台查看原图参数后再重画', 'info');
        return;
      }
      try {
        notify('正在按原 Tag 重新绘制...', 'info');
        const mesText = (img.closest('.mes_text')?.innerText || '').trim();
        const res = await generateImageWithNovelAI(foundTag, { messageText: mesText });
        if (res?.src) {
          img.src = res.src;
          notify(`重绘完成（耗时 ${res.durationSec} 秒）`, 'success');
        }
      } catch (err) {
        notify(err?.message || '重绘失败', 'error');
      }
    });
  });
}

/**
 * 扫描页面所有 .mes_text 与同源 iframe
 */
export async function scanAllMessages() {
  const cfg = getConfig();
  if (!cfg.general.enabled) return;

  const mesList = document.querySelectorAll('.mes_text');
  for (const el of mesList) {
    await scanElementForImageTags(el);
    mountLegacyExtraImagesForMessage(el);
    mountExternalBarIfNeeded(el);
    enhanceStandaloneChatImages(el);
  }

  const iframes = document.querySelectorAll('iframe');
  for (const iframe of iframes) {
    try {
      const iframeDoc = iframe.contentDocument;
      if (!iframeDoc || !iframeDoc.body) continue;
      const rect = iframe.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      await scanElementForImageTags(iframeDoc.body);
      enhanceStandaloneChatImages(iframeDoc.body);
    } catch {
      // 跨域 iframe 静默跳过
    }
  }
}

/**
 * 流式预生成：自动先剥离受保护区块，避免思考链内误触发
 */
async function handleStreamingText(streamText) {
  const cfg = getConfig();
  if (!cfg.general.enabled || !cfg.general.pregenEnabled) return;
  if (typeof streamText !== 'string' || !streamText.includes(cfg.general.startTag)) return;

  const safeText = stripProtectedTagBlocks(streamText, cfg);
  const pattern = buildTagPattern(cfg);
  if (!pattern) return;

  let m;
  while ((m = pattern.exec(safeText)) !== null) {
    const tag = normalizeTagForKey(m[1]);
    if (!tag) continue;
    const md5Key = computeTagMd5(tag);
    if (pregenTriggeredMd5.has(md5Key)) continue;
    pregenTriggeredMd5.add(md5Key);

    const cached = await getCachedImageByTag(md5Key);
    if (cached) continue;
    if (isTagGenerating(tag)) continue;

    generateImageWithNovelAI(tag, { messageText: safeText })
      .then(() => scanAllMessages())
      .catch(() => {
        pregenTriggeredMd5.delete(md5Key);
      });
  }
}

async function handleExternalAutoOnMessageReceived() {
  const cfg = getConfig();
  if (!cfg.general.enabled || cfg.general.insertMode !== 'external' || !cfg.assistant?.autoWriteOnMessage) {
    return;
  }
  const mesList = Array.from(document.querySelectorAll('.mes_text')).filter((el) => {
    const mesRoot = el.closest('.mes');
    return !mesRoot || mesRoot.getAttribute('is_user') !== 'true';
  });
  const latest = mesList[mesList.length - 1];
  if (!latest || autoExtProcessedMessages.has(latest)) return;
  if (latest.querySelector('.hm-slot-wrap')) return;
  autoExtProcessedMessages.add(latest);
  const btn = latest.querySelector('.hm-ext-bar .hm-gen-btn');
  await runExternalAssistantForMessage(latest, btn);
}

export function startChatRunner() {
  const ctx = getStContext();
  const { eventSource, eventTypes } = ctx;

  const scheduleScan = () => {
    setTimeout(() => {
      scanAllMessages().catch((e) => console.warn('[绘梦] 扫描消息异常:', e));
    }, 120);
  };

  if (eventSource && typeof eventSource.on === 'function') {
    eventSource.on(eventTypes.MESSAGE_RECEIVED, () => {
      scheduleScan();
      setTimeout(() => {
        handleExternalAutoOnMessageReceived().catch(() => {});
      }, 360);
    });
    eventSource.on(eventTypes.MESSAGE_RENDERED, scheduleScan);
    eventSource.on(eventTypes.MESSAGE_EDITED, scheduleScan);
    eventSource.on(eventTypes.MESSAGE_SWIPED, scheduleScan);
    eventSource.on(eventTypes.CHAT_CHANGED, () => {
      pregenTriggeredMd5.clear();
      closeActiveImageMenu();
      loadLegacyStegoStorage()
        .then(() => scheduleScan())
        .catch(() => scheduleScan());
    });
    if (eventTypes.STREAM_TOKEN_RECEIVED) {
      eventSource.on(eventTypes.STREAM_TOKEN_RECEIVED, (text) => {
        handleStreamingText(typeof text === 'string' ? text : text?.text || '');
      });
    }
  }

  onConfigChange((_cfg, reason) => {
    if (reason === 'display' || reason === 'import' || reason === 'legacy-import') {
      refreshAllRenderedSlotsDisplay();
    }
    if (reason === 'tags' || reason === 'toggle' || reason === 'insert-mode' || reason === 'cleaner') {
      scheduleScan();
    }
  });

  if (!scanIntervalId) {
    scanIntervalId = setInterval(() => {
      if (getConfig().general.enabled) {
        scanAllMessages().catch(() => {});
      }
    }, 3500);
  }

  const chatRoot = document.querySelector('#chat') || document.querySelector('#hm-preview-chat');
  if (chatRoot && typeof MutationObserver !== 'undefined' && !mutationObserver) {
    mutationObserver = new MutationObserver(() => {
      if (getConfig().general.enabled) scheduleScan();
    });
    mutationObserver.observe(chatRoot, { childList: true, subtree: true });
  }

  scheduleScan();
}
