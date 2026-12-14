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
.hm-img-pager-btn {
  position: absolute;
  bottom: 8px;
  z-index: 4;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  border: 1px solid rgba(255,255,255,0.22);
  background: rgba(16,18,26,0.52);
  color: #ffffff;
  font-size: 16px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  padding: 0;
}
.hm-img-pager-btn:hover { background: rgba(16,18,26,0.82); }
.hm-img-pager-btn.is-prev { left: 8px; }
.hm-img-pager-btn.is-next { right: 8px; }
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

// 顶层共享浮动菜单实例
let activePopMenu = null;
let activePopBackdrop = null;
let activePopAnchor = null;
let activePopCleanup = null;
let suppressImgClickUntil = 0;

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
  };
}

function stopBubbleOnly(el) {
  ['pointerdown', 'mousedown', 'touchstart'].forEach((evt) => {
    el.addEventListener(evt, (e) => {
      e.stopPropagation();
    });
  });
}

function openImageActionMenu(anchorBtn, { wrapEl, tag, md5Key, cached }) {
  if (activePopMenu && activePopAnchor === anchorBtn) {
    suppressImgClickUntil = Date.now() + 450;
    closeActiveImageMenu();
    return;
  }
  closeActiveImageMenu();

  let currentCached = cached;

  // 透明防穿透遮罩层：拦截菜单外的所有点击/触摸，彻底防止误触底层图片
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
  backdrop.addEventListener('touchstart', (e) => {
    e.stopPropagation();
  }, { passive: true });
  backdrop.addEventListener('click', dismissFromBackdrop);

  const menu = document.createElement('div');
  menu.className = 'hm-pop-menu';
  menu.setAttribute('role', 'menu');
  stopBubbleOnly(menu);
  menu.addEventListener('click', (e) => e.stopPropagation());

  const rebuildMenuContent = () => {
    menu.innerHTML = '';

    // 多张历史图切换行
    if (currentCached && currentCached.total > 1) {
      const histRow = document.createElement('div');
      histRow.className = 'hm-pop-history';

      const prevBtn = document.createElement('button');
      prevBtn.type = 'button';
      prevBtn.className = 'hm-pop-nav-btn';
      prevBtn.textContent = '◀ 上一张';
      stopBubbleOnly(prevBtn);
      prevBtn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        suppressImgClickUntil = Date.now() + 500;
        const next = await setActiveImageIndex(md5Key, currentCached.index - 1);
        if (next) {
          currentCached = next;
          renderSlotContent(wrapEl, tag, md5Key, next);
          rebuildMenuContent();
        }
      });

      const counter = document.createElement('span');
      counter.textContent = `${currentCached.index + 1}/${currentCached.total}`;

      const nextBtn = document.createElement('button');
      nextBtn.type = 'button';
      nextBtn.className = 'hm-pop-nav-btn';
      nextBtn.textContent = '下一张 ▶';
      stopBubbleOnly(nextBtn);
      nextBtn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        suppressImgClickUntil = Date.now() + 500;
        const next = await setActiveImageIndex(md5Key, currentCached.index + 1);
        if (next) {
          currentCached = next;
          renderSlotContent(wrapEl, tag, md5Key, next);
          rebuildMenuContent();
        }
      });

      histRow.append(prevBtn, counter, nextBtn);
      menu.appendChild(histRow);
    }

    const addAction = (label, onClick, { accent = false } = {}) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = `hm-pop-item${accent ? ' is-accent' : ''}`;
      item.textContent = label;
      stopBubbleOnly(item);
      item.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        suppressImgClickUntil = Date.now() + 500;
        closeActiveImageMenu();
        await onClick();
      });
      menu.appendChild(item);
    };

    addAction('纯净下载', async () => {
      try {
        await downloadCleanImage(currentCached.src, `huimeng_${md5Key.slice(0, 8)}_${Date.now()}.png`);
        notify('已纯净下载（已剥离提示词元数据与隐写信息）', 'success');
      } catch (err) {
        notify(`下载失败：${err?.message || err}`, 'error');
      }
    });

    addAction('编辑 Tag', () => {
      if (typeof onEditTagRequest === 'function') {
        onEditTagRequest({
          rawTag: tag,
          md5: md5Key,
          entry: currentCached.entry,
          slotEl: wrapEl,
          messageText: getMessageContextText(wrapEl),
          onUpdated: () => refreshSlotByElement(wrapEl),
        });
      }
    });

    addAction('局部重绘', () => {
      if (typeof onInpaintRequest === 'function') {
        onInpaintRequest({
          rawTag: tag,
          md5: md5Key,
          src: currentCached.src,
          entry: currentCached.entry,
          slotEl: wrapEl,
          messageText: getMessageContextText(wrapEl),
          onUpdated: () => refreshSlotByElement(wrapEl),
        });
      }
    });

    addAction(
      '重新生成',
      () => {
        triggerSlotGenerate(wrapEl, tag, md5Key);
      },
      { accent: true }
    );

    addAction('折叠图片', () => {
      wrapEl.dataset.hmCollapsed = 'true';
      renderSlotContent(wrapEl, tag, md5Key, currentCached);
    });
  };

  rebuildMenuContent();
  document.body.append(backdrop, menu);
  activePopBackdrop = backdrop;
  activePopMenu = menu;
  activePopAnchor = anchorBtn;

  // 智能防裁切定位（适配 360px 窄屏）
  const anchor = getTopViewportAnchorRect(anchorBtn);
  const menuRect = menu.getBoundingClientRect();
  const margin = 8;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  let left = anchor.right - menuRect.width;
  if (left < margin) left = margin;
  if (left + menuRect.width > vw - margin) {
    left = Math.max(margin, vw - menuRect.width - margin);
  }

  let top = anchor.bottom + 6;
  if (top + menuRect.height > vh - margin) {
    top = Math.max(margin, anchor.top - menuRect.height - 6);
  }

  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;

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

  // 展开态：只保留干净图片本体 + 右上角半透明悬浮 ⋮ 按钮
  const frame = doc.createElement('div');
  frame.className = 'hm-img-frame';

  const img = doc.createElement('img');
  img.src = cached.src;
  img.alt = '绘梦插图';
  img.loading = 'lazy';
  img.referrerPolicy = 'no-referrer';

  // 单击打开单张图片控制台 & 双击直接重画（防冲突 + 防菜单穿透）
  let clickTimer = null;
  img.addEventListener('click', () => {
    if (Date.now() < suppressImgClickUntil || activePopMenu) return;
    const latestCfg = getConfig();
    if (!latestCfg.general.clickToPreview) return;
    if (clickTimer) clearTimeout(clickTimer);
    const delay = latestCfg.general.dblClickRegen ? 230 : 0;
    clickTimer = setTimeout(() => {
      clickTimer = null;
      if (Date.now() < suppressImgClickUntil || activePopMenu) return;
      if (typeof onPreviewRequest === 'function') {
        onPreviewRequest({
          src: cached.src,
          rawTag: tag,
          md5: md5Key,
          entry: cached.entry,
          index: cached.index,
          total: cached.total,
          slotEl: wrapEl,
        });
      }
    }, delay);
  });

  img.addEventListener('dblclick', (e) => {
    if (Date.now() < suppressImgClickUntil || activePopMenu) return;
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
  kebabBtn.setAttribute('aria-label', '图片操作菜单');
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
    openImageActionMenu(kebabBtn, { wrapEl, tag, md5Key, cached });
  });

  frame.append(img, kebabBtn);

  // 多张历史图时：角落轻量左右翻页箭头 + 当前页码角标（不遮挡主体）
  if (cached.total > 1) {
    const pageBadge = doc.createElement('span');
    pageBadge.className = 'hm-img-page-badge';
    pageBadge.textContent = `${cached.index + 1}/${cached.total}`;
    pageBadge.title = `第 ${cached.index + 1} 页，共 ${cached.total} 页`;

    const bindPagerBtn = (btn, delta) => {
      ['pointerdown', 'mousedown', 'touchstart'].forEach((evt) => {
        btn.addEventListener(evt, (e) => {
          e.stopPropagation();
          suppressImgClickUntil = Date.now() + 500;
        });
      });
      btn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        suppressImgClickUntil = Date.now() + 500;
        const next = await setActiveImageIndex(md5Key, cached.index + delta);
        if (next) {
          renderSlotContent(wrapEl, tag, md5Key, next);
        }
      });
    };

    const prevBtn = doc.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'hm-img-pager-btn is-prev';
    prevBtn.title = '上一张';
    prevBtn.setAttribute('aria-label', '上一张');
    prevBtn.textContent = '‹';
    bindPagerBtn(prevBtn, -1);

    const nextBtn = doc.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'hm-img-pager-btn is-next';
    nextBtn.title = '下一张';
    nextBtn.setAttribute('aria-label', '下一张');
    nextBtn.textContent = '›';
    bindPagerBtn(nextBtn, 1);

    frame.append(pageBadge, prevBtn, nextBtn);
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

/**
 * 副 AI 非同层配图：为某一条楼层运行「清洗 → 副 AI 写词 → NAI 生图」
 */
async function runExternalAssistantForMessage(mesEl, triggerBtn) {
  const doc = mesEl.ownerDocument || document;
  const rawText = (mesEl.innerText || mesEl.textContent || '').trim();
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
    const normalizedTag = normalizeTagForKey(res.tag);
    const md5Key = computeTagMd5(normalizedTag);

    const wrap = doc.createElement('div');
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

    if (triggerBtn) {
      triggerBtn.textContent = '再配一张';
      triggerBtn.disabled = false;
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
