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
  findCachedImageForTag,
  resolveImageDataUrl,
  persistActiveImageIndex,
  prewarmImageEntry,
  findCachedEntryBySrc,
  loadLegacyStegoStorage,
  isLegacyStegoReady,
} from './storage.js';
import { generateImageWithNovelAI, isTagGenerating } from './novelai.js';
import { findProtectedTagRanges, stripProtectedTagBlocks, getConfiguredStripTags } from './cleaner.js';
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
  min-height: 32px;
  padding: 5px 12px;
  border-radius: 9px;
  border: 1px solid rgba(255,255,255,0.16);
  background: #232632;
  color: #f3f4f8;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  width: fit-content;
}
.hm-gen-btn[disabled] { opacity: 0.65; cursor: wait; }
.hm-slot-gen-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 32px;
  padding: 5px 11px;
  border-radius: 9px;
  border: 1px solid rgba(255,255,255,0.16);
  background: #1e212b;
  color: #e6e9f2;
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.2;
  cursor: pointer;
  white-space: nowrap;
  width: fit-content;
  max-width: 100%;
  box-sizing: border-box;
}
.hm-slot-gen-btn:hover { border-color: rgba(124,138,255,0.55); background: #262a37; }
.hm-slot-gen-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #7c8aff;
  flex-shrink: 0;
}
.hm-slot-status {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  min-height: 32px;
  padding: 5px 11px;
  border-radius: 9px;
  border: 1px solid rgba(255,255,255,0.14);
  background: #1e212b;
  color: #c8cedb;
  font-size: 12.5px;
  line-height: 1.3;
  width: fit-content;
  max-width: 100%;
  box-sizing: border-box;
}
.hm-slot-status.is-loading {
  white-space: nowrap;
}
.hm-slot-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #7c8aff;
  flex-shrink: 0;
  animation: hmSlotPulse 1.5s ease-in-out infinite;
}
@keyframes hmSlotPulse {
  0%, 100% { opacity: 0.35; }
  50% { opacity: 1; }
}
.hm-slot-status.is-error {
  border-color: rgba(248,113,113,0.4);
  background: #231b20;
  color: #fca5a5;
}
.hm-slot-err-inline {
  font-size: 12px;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hm-slot-retry-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 22px;
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid rgba(248,113,113,0.45);
  background: rgba(248,113,113,0.14);
  color: #fecaca;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
}
.hm-collapse-pill {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
  padding: 5px 11px;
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
  background: rgba(16,18,26,0.78);
  color: #ffffff;
  font-size: 18px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  padding: 0;
}
.hm-img-kebab:hover { background: rgba(16,18,26,0.92); }
.hm-img-page-badge {
  position: absolute;
  left: 8px;
  top: 8px;
  z-index: 4;
  padding: 2px 7px;
  border-radius: 7px;
  border: 1px solid rgba(255,255,255,0.18);
  background: rgba(16,18,26,0.76);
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
html.hm-pure-mode .hm-slot-wrap,
body.hm-pure-mode .hm-slot-wrap,
html.hm-pure-mode .hm-ext-bar,
body.hm-pure-mode .hm-ext-bar,
html.hm-pure-mode .hm-slot-subtitle,
body.hm-pure-mode .hm-slot-subtitle,
html.hm-pure-mode .image-tag-button,
body.hm-pure-mode .image-tag-button,
html.hm-pure-mode .st-chatu8-image-span,
body.hm-pure-mode .st-chatu8-image-span,
html.hm-pure-mode easter_egg,
body.hm-pure-mode easter_egg {
  display: none !important;
}
`;

const LAZY_ROOT_MARGIN = '600px 0px';
const LAZY_VIEWPORT_BUFFER_PX = 600;
const IMMEDIATE_LATEST_COUNT = 3;

let scanIntervalId = null;
let mutationObserver = null;
let mesIntersectionObserver = null;
let observedChatRoot = null;
let scanDebounceTimer = null;
let pendingScheduledScanOpts = null;
let isScanningMessages = false;
let pendingRescanOpts = null;
let streamingUntil = 0;
let generationActiveForAutoGen = false;
let onPreviewRequest = null;
let onNotifyRequest = null;
let onEditTagRequest = null;
let onInpaintRequest = null;

const pregenTriggeredMd5 = new Set();
const autoGenTriggeredMd5 = new Set();
const autoExtProcessedMessages = new WeakSet();
const slotStateByWrap = new WeakMap();
const imgTapStateByImg = new WeakMap();
const delegatedDocs = new WeakSet();
let observedMesElements = new WeakSet();
let scannedMesElements = new WeakSet();
let scannedMesMeta = new WeakMap();
const scanningMesElements = new WeakSet();
let pendingLazyRehydrateMes = new WeakSet();
const lazyScanQueue = [];
let lazyScanQueuedSet = new WeakSet();
let isDrainingLazyQueue = false;
let lastAppliedPureMode = null;
let streamThrottleTimer = null;
let pendingStreamText = '';

function isStreamingNow() {
  return Date.now() < streamingUntil;
}

// 顶层共享迷你浮动工具栏实例
let activePopMenu = null;
let activePopBackdrop = null;
let activePopAnchor = null;
let activePopCleanup = null;
let suppressImgClickUntil = 0;

function isPopMenuOpen() {
  if (activePopMenu && !activePopMenu.isConnected) {
    closeActiveImageMenu();
  }
  return Boolean(activePopMenu);
}

function prewarmAdjacentPages(images, currentIndex) {
  if (!Array.isArray(images) || images.length <= 1) return;
  const len = images.length;
  const nextIdx = (currentIndex + 1) % len;
  const prevIdx = (currentIndex - 1 + len) % len;
  prewarmImageEntry(images[nextIdx]);
  if (prevIdx !== nextIdx) {
    prewarmImageEntry(images[prevIdx]);
  }
}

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
  palette:
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a9 9 0 0 0-9 9c0 4.97 4.03 9 9 9a2.5 2.5 0 0 0 2.5-2.5c0-.64-.24-1.22-.64-1.66a1.5 1.5 0 0 1 1.12-2.5H17a4 4 0 0 0 4-4c0-4.05-3.8-7.34-9-7.34Z"/><circle cx="7.5" cy="11.5" r="1" fill="currentColor" stroke="none"/><circle cx="10.5" cy="7.5" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="8.5" r="1" fill="currentColor" stroke="none"/></svg>',
};

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function applyPureModeClassToDoc(doc, isPure) {
  if (!doc) return;
  try {
    doc.documentElement?.classList?.toggle?.('hm-pure-mode', isPure);
  } catch {
    // 忽略受限文档节点
  }
  try {
    doc.body?.classList?.toggle?.('hm-pure-mode', isPure);
  } catch {
    // 忽略受限文档节点
  }
}

export function syncPureModeDomState(cfg = getConfig()) {
  if (typeof document === 'undefined') return;
  const isPure = Boolean(cfg?.general?.enabled && cfg?.general?.pureMode);
  const bodyHasPure =
    typeof document.body?.classList?.contains === 'function'
      ? Boolean(document.body.classList.contains('hm-pure-mode'))
      : lastAppliedPureMode;
  if (lastAppliedPureMode !== isPure || bodyHasPure !== isPure) {
    lastAppliedPureMode = isPure;
    applyPureModeClassToDoc(document, isPure);
    if (isPure) {
      closeActiveImageMenu();
    }
  }
  if (cfg?.general?.scanIframes && typeof document.getElementsByTagName === 'function') {
    const iframes = document.getElementsByTagName('iframe');
    for (let i = 0; i < iframes.length; i++) {
      try {
        const doc = iframes[i].contentDocument;
        if (doc) {
          injectSlotStyleToDoc(doc);
          applyPureModeClassToDoc(doc, isPure);
        }
      } catch {
        // 跨域 iframe 静默跳过
      }
    }
  }
}

function injectSlotStyleToDoc(doc) {
  if (!doc || !doc.head) return;
  const cfg = getConfig();
  applyPureModeClassToDoc(doc, Boolean(cfg?.general?.enabled && cfg?.general?.pureMode));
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

const SAFE_HTML_TAGS = new Set([
  'DIV', 'P', 'SPAN', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER', 'ASIDE',
  'BLOCKQUOTE', 'UL', 'OL', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BR', 'HR',
  'EM', 'STRONG', 'B', 'I', 'U', 'S', 'DEL', 'INS', 'MARK', 'SMALL', 'SUB', 'SUP',
  'A', 'IMG', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH', 'DETAILS', 'SUMMARY',
]);

function buildProtectedDomTagSet(cfg = getConfig()) {
  const set = new Set();
  for (const raw of getConfiguredStripTags(cfg)) {
    const clean = String(raw || '').replace(/^[<\s/]+|[>\s]+$/g, '').toUpperCase();
    if (clean && !SAFE_HTML_TAGS.has(clean)) {
      set.add(clean);
    }
  }
  return set;
}

/**
 * 安全扫描文本中的 startTag ... endTag 块：
 * - 严禁未闭合的 startTag 跨越后续另一个 startTag（彻底杜绝第一个 image### 漏闭标签或闭标签被转义时，误把第二个 image### 里的 ### 当作闭标签而吞掉中间全部正文）
 * - 对称分隔符（如 ###...###）自动拦截跨段落长篇中文叙事正文，防止误吞章节标题间的小说内容
 */
export function findSafeTagMatches(text, startTag, endTag, protectedRanges = []) {
  if (!text || !startTag || !endTag) return [];
  const overlapsProtected = (s, e) =>
    Array.isArray(protectedRanges) &&
    protectedRanges.some((r) => s < r.end && e > r.start);

  const matches = [];
  let cursor = 0;

  while (cursor < text.length) {
    const sIdx = text.indexOf(startTag, cursor);
    if (sIdx === -1) break;

    const contentStart = sIdx + startTag.length;
    if (overlapsProtected(sIdx, contentStart)) {
      cursor = contentStart;
      continue;
    }

    if (startTag !== endTag) {
      const nextStartIdx = text.indexOf(startTag, contentStart);
      const eIdx = text.indexOf(endTag, contentStart);
      if (eIdx === -1) break;

      // 若下一个 startTag 出现在当前找到的 endTag 之前（或 startTag 本身包含 endTag 后缀如 image### 与 ###），说明当前 startTag 未正常闭合，跳到下一个 startTag，绝不跨段吞掉中间正文
      const hitsNextStart =
        nextStartIdx !== -1 &&
        (nextStartIdx < eIdx || (nextStartIdx === eIdx && startTag.length > endTag.length));
      if (hitsNextStart) {
        cursor = nextStartIdx;
        continue;
      }

      const endIndex = eIdx + endTag.length;
      if (overlapsProtected(sIdx, endIndex)) {
        cursor = nextStartIdx !== -1 && nextStartIdx < endIndex ? nextStartIdx : endIndex;
        continue;
      }

      matches.push({
        content: text.slice(contentStart, eIdx),
        startIndex: sIdx,
        endIndex,
      });
      cursor = endIndex;
    } else {
      const eIdx = text.indexOf(endTag, contentStart);
      if (eIdx === -1) break;
      const endIndex = eIdx + endTag.length;
      if (overlapsProtected(sIdx, endIndex)) {
        cursor = endIndex;
        continue;
      }
      const candidate = text.slice(contentStart, eIdx);
      const strippedVars = candidate.replace(/\$[^$\n]{1,120}\$/g, '');
      const cjkCount = (strippedVars.match(/[\u4e00-\u9fff]/g) || []).length;
      if (cjkCount > 80 && /\n\s*\n/.test(strippedVars)) {
        cursor = eIdx;
        continue;
      }
      matches.push({
        content: candidate,
        startIndex: sIdx,
        endIndex,
      });
      cursor = endIndex;
    }
  }

  return matches;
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
  if (cfg.general?.scanIframes) {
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
  const hadPop =
    Boolean(activePopMenu || activePopBackdrop) ||
    Boolean(typeof document !== 'undefined' && document.body?.classList?.contains?.('hm-pop-open'));
  if (activePopMenu && activePopMenu.parentNode) {
    activePopMenu.parentNode.removeChild(activePopMenu);
  }
  if (activePopBackdrop && activePopBackdrop.parentNode) {
    activePopBackdrop.parentNode.removeChild(activePopBackdrop);
  }
  activePopMenu = null;
  activePopBackdrop = null;
  activePopAnchor = null;
  // 兜底清理任何孤立残留的遮罩或快捷栏，绝不让透明层长期拦截页面点击
  if (hadPop && typeof document !== 'undefined') {
    document.body?.classList?.remove('hm-pop-open');
    document.querySelectorAll('.hm-pop-menu, .hm-pop-backdrop').forEach((n) => {
      try {
        n.remove();
      } catch {
        // 忽略
      }
    });
  }
}

/**
 * 同步重建/获取槽位状态（即使酒馆或第三方扩展通过 innerHTML 重写了 .mes_text，也能即时自愈）
 */
function getOrBuildSlotStateSync(wrapEl) {
  if (!wrapEl) return null;
  const existing = slotStateByWrap.get(wrapEl);
  const frameEl = wrapEl.querySelector('.hm-img-frame');
  const imgEl = frameEl ? frameEl.querySelector('img') : null;
  if (existing && existing.imgEl === imgEl && existing.frameEl === frameEl) {
    return existing;
  }
  const tag = wrapEl.dataset.hmTag || existing?.tag || '';
  const md5Key = wrapEl.dataset.hmMd5 || existing?.md5Key || (tag ? computeTagMd5(tag) : '');
  const state = {
    wrapEl,
    tag,
    md5Key,
    cached: existing?.cached || null,
    imgEl,
    frameEl,
    pageBadgeEl: wrapEl.querySelector('.hm-img-page-badge'),
    flashLeftEl: wrapEl.querySelector('.hm-img-tap-flash.is-left'),
    flashRightEl: wrapEl.querySelector('.hm-img-tap-flash.is-right'),
    flashTimer: null,
    flipSeq: existing?.flipSeq || 0,
  };
  slotStateByWrap.set(wrapEl, state);
  return state;
}

/**
 * 异步确保槽位状态与缓存列表完整（用于 DOM 被酒馆重写/编辑取消后首次点击 ⋮ 或翻页时 0ms 自愈）
 */
async function ensureSlotState(wrapEl) {
  const state = getOrBuildSlotStateSync(wrapEl);
  if (!state) return null;
  if (!state.cached && state.md5Key) {
    const cached = await getCachedImageByTag(state.md5Key).catch(() => null);
    if (cached) {
      state.cached = cached;
      if (state.pageBadgeEl && cached.total > 1) {
        state.pageBadgeEl.textContent = `${cached.index + 1}/${cached.total}`;
      }
      if (cached.total > 1) {
        prewarmAdjacentPages(cached.images, cached.index);
      }
    }
  }
  return state;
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
 * 极速零抖动原地翻页：
 * - 立即从内存列表计算目标页码并同步刷新角标，支持连续快点不丢点击
 * - 直接命中零拷贝 Blob ObjectURL 缓存（0ms）替换 img.src，无 180ms 人为等待
 * - 页码持久化走后台防抖写入，并顺手预热相邻页
 */
async function flipSlotPageInPlace(wrapEl, delta) {
  let state = getOrBuildSlotStateSync(wrapEl);
  if (!state?.cached) {
    state = await ensureSlotState(wrapEl);
  }
  if (!state || !state.cached || !Array.isArray(state.cached.images) || state.cached.images.length <= 1) {
    return null;
  }

  const images = state.cached.images;
  const total = images.length;
  const nextIndex = (((state.cached.index + delta) % total) + total) % total;
  const nextEntry = images[nextIndex];
  if (!nextEntry) return null;

  const seq = (state.flipSeq || 0) + 1;
  state.flipSeq = seq;

  // 立即更新内存页码与左上角页码角标，点击手感零延迟
  state.cached = {
    ...state.cached,
    index: nextIndex,
    total,
    entry: nextEntry,
  };
  if (state.pageBadgeEl) {
    state.pageBadgeEl.textContent = `${nextIndex + 1}/${total}`;
    state.pageBadgeEl.title = `第 ${nextIndex + 1} 页，共 ${total} 页（轻点左右边缘翻页）`;
  }

  // 后台防抖持久化当前页码（绝不阻塞翻页渲染）
  persistActiveImageIndex(state.md5Key, nextIndex);

  const nextSrc = await resolveImageDataUrl(nextEntry, false);
  if (!nextSrc || state.flipSeq !== seq) {
    return state.cached;
  }

  state.cached = {
    ...state.cached,
    src: nextSrc,
    index: nextIndex,
    total,
    entry: nextEntry,
  };

  const { frameEl, imgEl } = state;
  if (frameEl && imgEl && frameEl.isConnected) {
    const lockedHeight = Math.round(frameEl.getBoundingClientRect().height);
    if (lockedHeight > 0) {
      frameEl.style.minHeight = `${lockedHeight}px`;
    }

    const releaseLock = () => {
      if (state.flipSeq !== seq) return;
      requestAnimationFrame(() => {
        if (frameEl && state.flipSeq === seq) frameEl.style.minHeight = '';
      });
    };

    const fallbackTimer = setTimeout(releaseLock, 120);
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

    imgEl.src = nextSrc;
    if (imgEl.complete) {
      clearTimeout(fallbackTimer);
      releaseLock();
    }
  }

  // 预热下一页与上一页，确保下次点击 0ms 瞬切
  prewarmAdjacentPages(images, nextIndex);
  return state.cached;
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
  document.body.classList.add('hm-pop-open');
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

function getImgTapState(imgEl) {
  let st = imgTapStateByImg.get(imgEl);
  if (!st) {
    st = { clickTimer: null, lastCenterTapAt: 0, lastDblRegenAt: 0 };
    imgTapStateByImg.set(imgEl, st);
  }
  return st;
}

function fireSlotDblRegen(wrapEl, imgEl, tag, md5Key) {
  const tap = getImgTapState(imgEl);
  const now = Date.now();
  if (now - tap.lastDblRegenAt < 450) return;
  tap.lastDblRegenAt = now;
  if (tap.clickTimer) {
    clearTimeout(tap.clickTimer);
    tap.clickTimer = null;
  }
  triggerSlotGenerate(wrapEl, tag, md5Key);
}

function isStandaloneChatImage(img) {
  if (!img || img.tagName !== 'IMG') return false;
  if (img.closest('.hm-slot-wrap, .avatar, .mesAvatarWrapper, .hm-panel-shell, #huimeng-root')) return false;
  if (!img.closest('.mes_text')) return false;
  if (img.classList.contains('avatar') || img.classList.contains('emoji')) return false;
  const src = img.currentSrc || img.getAttribute('src') || '';
  if (!src) return false;
  if (img.complete && img.naturalWidth > 0 && img.naturalWidth < 90 && img.naturalHeight < 90) {
    return false;
  }
  return true;
}

/**
 * 统一的文档级事件委托（挂在 document 与每个同源 iframe.contentDocument 上，每文档仅绑定一次）
 * - 即使酒馆或第三方扩展通过 innerHTML 重写/克隆了 .mes_text，单击预览、双击重画、⋮ 快捷栏、左右翻页、折叠展开也永不失效
 * - 同时监听酒馆的小铅笔编辑取消/保存与切页按钮，第一时间触发正文补扫恢复插图
 */
function ensureDocEventDelegation(doc) {
  if (!doc || delegatedDocs.has(doc)) return;
  delegatedDocs.add(doc);

  // 防止按下 ⋮、折叠条或生图按钮时事件冒泡到底层消息/图片
  const onPressDown = (e) => {
    const target = e.target && e.target.nodeType === 1 ? e.target : e.target?.parentElement;
    if (!target || typeof target.closest !== 'function') return;
    if (
      target.closest('.hm-img-kebab') ||
      target.closest('.hm-collapse-pill') ||
      target.closest('.hm-slot-gen-btn') ||
      target.closest('.hm-slot-retry-btn')
    ) {
      e.stopPropagation();
    }
  };
  doc.addEventListener('pointerdown', onPressDown, false);
  doc.addEventListener('mousedown', onPressDown, false);
  doc.addEventListener('touchstart', onPressDown, { passive: true });

  // 阻止在绘梦插图槽位或快捷菜单上横向滑动时触发酒馆整楼消息左右切页（swiped-events）
  const onSwipedEvent = (e) => {
    const target = e.target && e.target.nodeType === 1 ? e.target : e.target?.parentElement;
    if (!target || typeof target.closest !== 'function') return;
    if (
      target.closest(
        '.hm-slot-wrap, .hm-pop-menu, .hm-pop-backdrop, #huimeng-root, #huimeng-image-viewer, .hm-modal-backdrop, .hm-help-backdrop'
      )
    ) {
      e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') {
        e.stopImmediatePropagation();
      }
    }
  };
  doc.addEventListener('swiped-left', onSwipedEvent, true);
  doc.addEventListener('swiped-right', onSwipedEvent, true);

  doc.addEventListener(
    'click',
    (e) => {
      const target = e.target && e.target.nodeType === 1 ? e.target : e.target?.parentElement;
      if (!target || typeof target.closest !== 'function') return;

      // 1) 酒馆小铅笔编辑取消 / 完成 / 左右切换回复 / 加载更多旧消息：即时刷新对应楼层或视口（绝不自动扣点生图）
      const stActionTarget = target.closest(
        '.mes_edit_cancel, .mes_edit_done, .swipe_left, .swipe_right, #show_more_messages'
      );
      if (stActionTarget) {
        streamingUntil = 0;
        closeActiveImageMenu();
        const mesEl = stActionTarget.closest('.mes')?.querySelector('.mes_text') || null;
        if (mesEl) {
          setTimeout(() => {
            if (!isStreamingNow() && mesEl.isConnected) {
              scanSingleMessageElement(mesEl, { forceRehydrate: true, allowAutoGenerate: false }).catch(() => {});
            }
          }, 110);
          setTimeout(() => {
            if (!isStreamingNow() && mesEl.isConnected) {
              scanSingleMessageElement(mesEl, { forceRehydrate: true, allowAutoGenerate: false }).catch(() => {});
            }
          }, 460);
        } else {
          scheduleScanGlobal(140, { forceRehydrate: false, allowAutoGenerate: false });
          setTimeout(() => {
            if (!isStreamingNow()) {
              scanAllMessages({ forceRehydrate: false, allowAutoGenerate: false }).catch(() => {});
            }
          }, 480);
        }
        return;
      }

      // 2) 未缓存槽位「点击生成插图」/ 失败「点击重试」按钮
      const slotGenBtn = target.closest('.hm-slot-wrap [data-hm-action="slot-gen"]');
      if (slotGenBtn) {
        const wrapEl = slotGenBtn.closest('.hm-slot-wrap');
        if (!wrapEl) return;
        e.preventDefault();
        e.stopPropagation();
        const tag = wrapEl.dataset.hmTag || '';
        const md5Key = wrapEl.dataset.hmMd5 || computeTagMd5(tag);
        if (tag && !isTagGenerating(tag)) {
          triggerSlotGenerate(wrapEl, tag, md5Key);
        }
        return;
      }

      // 3) 右上角 ⋮ 快捷操作按钮（绝不受 suppressImgClickUntil 阻断，DOM 重写后自动按 data-hm-* 自愈状态）
      const kebabBtn = target.closest('.hm-slot-wrap .hm-img-kebab');
      if (kebabBtn) {
        const wrapEl = kebabBtn.closest('.hm-slot-wrap');
        if (!wrapEl) return;
        e.preventDefault();
        e.stopPropagation();
        suppressImgClickUntil = Date.now() + 360;
        ensureSlotState(wrapEl)
          .then((state) => {
            if (!state || !kebabBtn.isConnected) return;
            openImageActionMenu(kebabBtn, {
              wrapEl,
              tag: state.tag,
              md5Key: state.md5Key,
              cached: state.cached,
            });
          })
          .catch(() => {});
        return;
      }

      // 4) 折叠小条点击展开
      const pill = target.closest('.hm-slot-wrap .hm-collapse-pill');
      if (pill) {
        const wrapEl = pill.closest('.hm-slot-wrap');
        if (!wrapEl) return;
        e.preventDefault();
        e.stopPropagation();
        wrapEl.dataset.hmCollapsed = 'false';
        const tag = wrapEl.dataset.hmTag || '';
        const md5Key = wrapEl.dataset.hmMd5 || computeTagMd5(tag);
        getCachedImageByTag(md5Key)
          .then((cached) => {
            if (wrapEl.isConnected) {
              renderSlotContent(wrapEl, tag, md5Key, cached);
            }
          })
          .catch(() => {});
        return;
      }

      // 5) 副 AI 配图按钮
      const extBtn = target.closest('.hm-ext-bar .hm-gen-btn');
      if (extBtn) {
        const mesEl = extBtn.closest('.mes_text');
        if (!mesEl) return;
        e.preventDefault();
        e.stopPropagation();
        runExternalAssistantForMessage(mesEl, extBtn);
        return;
      }

      // 5) 绘梦槽位内的图片本体（左右 20% 极速翻页 / 手机双击重画 / 单击打开控制台）
      const slotImg = target.closest('.hm-slot-wrap .hm-img-frame img');
      if (slotImg) {
        if (Date.now() < suppressImgClickUntil) return;
        if (isPopMenuOpen()) {
          closeActiveImageMenu();
          return;
        }
        const wrapEl = slotImg.closest('.hm-slot-wrap');
        if (!wrapEl) return;
        const slotState = getOrBuildSlotStateSync(wrapEl);
        if (!slotState) return;
        const tap = getImgTapState(slotImg);

        // 判断是否处于多图左右 20% 翻页区（即便刚被酒馆重写 DOM，仍可通过页码角标识别多图）
        const hasMultiPages =
          (slotState.cached && slotState.cached.total > 1) ||
          Boolean(slotState.pageBadgeEl);

        if (hasMultiPages) {
          const zone = getEdgeZone(slotImg, e.clientX);
          if (zone === 'left' || zone === 'right') {
            e.preventDefault();
            e.stopPropagation();
            if (tap.clickTimer) {
              clearTimeout(tap.clickTimer);
              tap.clickTimer = null;
            }
            tap.lastCenterTapAt = 0;
            flashSlotEdge(slotState, zone);
            flipSlotPageInPlace(wrapEl, zone === 'left' ? -1 : 1);
            return;
          }
        }

        const latestCfg = getConfig();
        const now = Date.now();

        // 兼容手机触屏端双击（部分移动浏览器双击仅触发两次快速 click 而不派发 dblclick）
        if (latestCfg.general.dblClickRegen && now - tap.lastCenterTapAt <= 280) {
          tap.lastCenterTapAt = 0;
          e.preventDefault();
          e.stopPropagation();
          fireSlotDblRegen(wrapEl, slotImg, slotState.tag, slotState.md5Key);
          return;
        }
        tap.lastCenterTapAt = now;

        if (!latestCfg.general.clickToPreview) return;
        if (tap.clickTimer) clearTimeout(tap.clickTimer);
        const delay = latestCfg.general.dblClickRegen ? 230 : 0;
        tap.clickTimer = setTimeout(async () => {
          tap.clickTimer = null;
          if (Date.now() < suppressImgClickUntil || isPopMenuOpen()) return;
          const st = await ensureSlotState(wrapEl).catch(() => slotState);
          const cur = st?.cached;
          if (typeof onPreviewRequest === 'function') {
            onPreviewRequest({
              src: cur?.src || slotImg.currentSrc || slotImg.src || '',
              rawTag: st?.tag || wrapEl.dataset.hmTag || '',
              md5: st?.md5Key || wrapEl.dataset.hmMd5 || '',
              entry: cur?.entry || null,
              index: cur?.index ?? 0,
              total: cur?.total ?? 1,
              slotEl: wrapEl,
            });
          }
        }, delay);
        return;
      }

      // 6) 独立老图（未包在 .hm-slot-wrap 内的 Markdown / 旧版插件图片）
      if (isStandaloneChatImage(target)) {
        if (Date.now() < suppressImgClickUntil) return;
        if (isPopMenuOpen()) {
          closeActiveImageMenu();
          return;
        }
        const latestCfg = getConfig();
        if (!latestCfg.general.clickToPreview) return;
        e.stopPropagation();
        const tap = getImgTapState(target);
        if (tap.clickTimer) clearTimeout(tap.clickTimer);
        const delay = latestCfg.general.dblClickRegen ? 230 : 0;
        tap.clickTimer = setTimeout(async () => {
          tap.clickTimer = null;
          if (Date.now() < suppressImgClickUntil || isPopMenuOpen()) return;
          const currentSrc = target.currentSrc || target.src || '';
          const hit = await findCachedEntryBySrc(currentSrc).catch(() => null);
          const fallbackTag =
            hit?.rawTag ||
            target.dataset.tag ||
            target.getAttribute('data-tag') ||
            target.getAttribute('data-prompt') ||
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
      }
    },
    false
  );

  doc.addEventListener(
    'dblclick',
    async (e) => {
      const target = e.target && e.target.nodeType === 1 ? e.target : e.target?.parentElement;
      if (!target || typeof target.closest !== 'function') return;

      // 1) 绘梦槽位内图片双击重画（左右 20% 多图翻页区跳过）
      const slotImg = target.closest('.hm-slot-wrap .hm-img-frame img');
      if (slotImg) {
        if (Date.now() < suppressImgClickUntil || isPopMenuOpen()) return;
        const wrapEl = slotImg.closest('.hm-slot-wrap');
        if (!wrapEl) return;
        const slotState = getOrBuildSlotStateSync(wrapEl);
        if (!slotState) return;
        const hasMultiPages =
          (slotState.cached && slotState.cached.total > 1) ||
          Boolean(slotState.pageBadgeEl);
        if (hasMultiPages) {
          const zone = getEdgeZone(slotImg, e.clientX);
          if (zone === 'left' || zone === 'right') {
            e.preventDefault();
            e.stopPropagation();
            return;
          }
        }
        const latestCfg = getConfig();
        if (!latestCfg.general.dblClickRegen) return;
        e.preventDefault();
        e.stopPropagation();
        const tap = getImgTapState(slotImg);
        tap.lastCenterTapAt = 0;
        fireSlotDblRegen(wrapEl, slotImg, slotState.tag, slotState.md5Key);
        return;
      }

      // 2) 独立老图双击重画
      if (isStandaloneChatImage(target)) {
        if (Date.now() < suppressImgClickUntil || isPopMenuOpen()) return;
        const latestCfg = getConfig();
        if (!latestCfg.general.dblClickRegen) return;
        e.preventDefault();
        e.stopPropagation();
        const tap = getImgTapState(target);
        if (tap.clickTimer) {
          clearTimeout(tap.clickTimer);
          tap.clickTimer = null;
        }
        const currentSrc = target.currentSrc || target.src || '';
        const hit = await findCachedEntryBySrc(currentSrc).catch(() => null);
        const foundTag =
          hit?.rawTag ||
          target.dataset.tag ||
          target.getAttribute('data-tag') ||
          target.getAttribute('data-prompt') ||
          '';
        if (!foundTag) {
          notify('这张老图没有关联到生图 Tag，请单击打开控制台查看原图参数后再重画', 'info');
          return;
        }
        try {
          notify('正在按原 Tag 重新绘制...', 'info');
          const mesText = (target.closest('.mes_text')?.innerText || '').trim();
          const res = await generateImageWithNovelAI(foundTag, { messageText: mesText });
          if (res?.src) {
            target.src = res.src;
            notify(`重绘完成（耗时 ${res.durationSec} 秒）`, 'success');
          }
        } catch (err) {
          notify(err?.message || '重绘失败', 'error');
        }
      }
    },
    false
  );
}

function renderSlotContent(wrapEl, tag, md5Key, cached, options = {}) {
  const doc = wrapEl.ownerDocument || document;
  ensureDocEventDelegation(doc);
  const cfg = getConfig();
  applyDisplayPrefsToSlot(wrapEl, cfg);

  const card = wrapEl.querySelector('.hm-slot-card');
  if (!card) return;
  card.innerHTML = '';

  const isLoading = Boolean(options.loading) || isTagGenerating(tag);
  const errorText = options.error || '';

  // 无缓存图：绝不裸露原始代码，按状态渲染为紧凑高度稳定的状态胶囊 / 失败重试条 / 点击生成按钮
  if (!cached || !cached.src) {
    slotStateByWrap.delete(wrapEl);

    if (isLoading) {
      const statusBar = doc.createElement('div');
      statusBar.className = 'hm-slot-status is-loading';
      statusBar.setAttribute('role', 'status');
      statusBar.setAttribute('aria-live', 'polite');

      const dot = doc.createElement('span');
      dot.className = 'hm-slot-dot';
      dot.setAttribute('aria-hidden', 'true');

      const label = doc.createElement('span');
      label.className = 'hm-slot-status-text';
      label.textContent = '绘梦生图中…';

      statusBar.append(dot, label);
      card.appendChild(statusBar);
      return;
    }

    if (errorText) {
      const errBar = doc.createElement('div');
      errBar.className = 'hm-slot-status is-error';

      const msgSpan = doc.createElement('span');
      msgSpan.className = 'hm-slot-err-inline';
      msgSpan.textContent = `生图失败：${errorText}`;
      msgSpan.title = errorText;

      const retryBtn = doc.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'hm-slot-retry-btn';
      retryBtn.dataset.hmAction = 'slot-gen';
      retryBtn.textContent = '点击重试';

      errBar.append(msgSpan, retryBtn);
      card.appendChild(errBar);
      return;
    }

    const genBtn = doc.createElement('button');
    genBtn.type = 'button';
    genBtn.className = 'hm-slot-gen-btn';
    genBtn.dataset.hmAction = 'slot-gen';
    genBtn.title = '点击生成插图';

    const iconSpan = doc.createElement('span');
    iconSpan.className = 'hm-slot-gen-icon';
    iconSpan.setAttribute('aria-hidden', 'true');
    iconSpan.innerHTML = MINI_ICONS.palette;

    const textSpan = doc.createElement('span');
    textSpan.textContent = '点击生成插图';

    genBtn.append(iconSpan, textSpan);
    card.appendChild(genBtn);
    return;
  }

  // 折叠态：仅显示一条精致的折叠小条，点击即展开（由文档级事件委托处理）
  const collapsed = wrapEl.dataset.hmCollapsed === 'true';
  if (collapsed) {
    slotStateByWrap.delete(wrapEl);
    const pill = doc.createElement('button');
    pill.type = 'button';
    pill.className = 'hm-collapse-pill';
    pill.textContent =
      cached.total > 1 ? `已折叠图片（${cached.total} 张）· 点击展开` : '已折叠图片 · 点击展开';
    card.appendChild(pill);
    return;
  }

  // 展开态：干净图片本体 + 右上角悬浮 ⋮ 按钮（交互全部走文档级事件委托，DOM 重写也绝不失灵）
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
    flipSeq: 0,
  };
  slotStateByWrap.set(wrapEl, slotState);

  if (cached.total > 1) {
    setTimeout(() => prewarmAdjacentPages(cached.images, cached.index), 60);
  }

  const kebabBtn = doc.createElement('button');
  kebabBtn.type = 'button';
  kebabBtn.className = 'hm-img-kebab';
  kebabBtn.title = '图片操作';
  kebabBtn.setAttribute('aria-label', '图片快捷操作栏');
  kebabBtn.textContent = '⋮';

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

function safeAttrVal(val) {
  const s = String(val ?? '');
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(s)
    : s.replace(/["\\]/g, '\\$&');
}

function collectSlotsByMd5(md5Key) {
  const results = [];
  if (!md5Key || typeof document === 'undefined') return results;
  const sel = `.hm-slot-wrap[data-hm-md5="${safeAttrVal(md5Key)}"]`;
  document.querySelectorAll(sel).forEach((el) => results.push(el));
  if (getConfig().general?.scanIframes) {
    document.querySelectorAll('iframe').forEach((iframe) => {
      try {
        const doc = iframe.contentDocument;
        if (doc) doc.querySelectorAll(sel).forEach((el) => results.push(el));
      } catch {
        // 忽略跨域 iframe
      }
    });
  }
  return results;
}

async function refreshSlotsByMd5(md5Key, { error = '', loading = false } = {}) {
  const slots = collectSlotsByMd5(md5Key);
  if (slots.length === 0) return 0;
  const cached = await getCachedImageByTag(md5Key).catch(() => null);
  const collapseDefault = getConfig().general.collapseByDefault;
  for (const wrapEl of slots) {
    if (!wrapEl.isConnected) continue;
    const tag = wrapEl.dataset.hmTag || '';
    wrapEl.dataset.hmHydrated = '1';
    if (cached && cached.src && wrapEl.dataset.hmCollapsed === undefined) {
      wrapEl.dataset.hmCollapsed = collapseDefault ? 'true' : 'false';
    }
    renderSlotContent(wrapEl, tag, md5Key, cached, { loading, error });
  }
  return slots.length;
}

async function triggerSlotGenerate(wrapEl, tag, md5Key) {
  // 优先用内存里的现有缓存立刻渲染“正在重绘...”反馈（无缓存时原地切换为稳定高度的“绘梦生图中…”胶囊）
  const memExisting =
    slotStateByWrap.get(wrapEl)?.cached ||
    (md5Key ? await getCachedImageByTag(md5Key).catch(() => null) : null);
  if (memExisting) {
    renderSlotContent(wrapEl, tag, md5Key, memExisting, { loading: true });
  } else {
    renderSlotContent(wrapEl, tag, md5Key, null, { loading: true });
  }

  try {
    const messageText = getMessageContextText(wrapEl);
    const res = await generateImageWithNovelAI(tag, { messageText });
    if (!getConfig().general.collapseByDefault) {
      wrapEl.dataset.hmCollapsed = 'false';
    }
    wrapEl.dataset.hmHydrated = '1';
    const latest = await getCachedImageByTag(md5Key);
    const finalCached = latest || res;
    if (wrapEl.isConnected) {
      renderSlotContent(wrapEl, tag, md5Key, finalCached);
    }
    // 同步刷新页面上同 Tag 的其他槽位
    collectSlotsByMd5(md5Key).forEach((other) => {
      if (other !== wrapEl && other.isConnected) {
        other.dataset.hmHydrated = '1';
        renderSlotContent(other, other.dataset.hmTag || tag, md5Key, finalCached);
      }
    });
    notify(`出图完成（耗时 ${res.durationSec} 秒）`, 'success');
  } catch (err) {
    const after = (await getCachedImageByTag(md5Key).catch(() => null)) || memExisting;
    const msg = err?.message || '生图失败';
    wrapEl.dataset.hmHydrated = '1';
    if (wrapEl.isConnected) {
      renderSlotContent(wrapEl, tag, md5Key, after, { error: msg });
    }
    notify(msg, 'error');
  }
}

export async function refreshSlotByElement(wrapEl) {
  if (!wrapEl) return;
  const tag = wrapEl.dataset.hmTag || '';
  const md5Key = wrapEl.dataset.hmMd5 || computeTagMd5(tag);
  const cached = await getCachedImageByTag(md5Key);
  wrapEl.dataset.hmCollapsed = 'false';
  wrapEl.dataset.hmHydrated = '1';
  renderSlotContent(wrapEl, tag, md5Key, cached);
}

async function hydrateSlot(wrapEl, { allowAutoGenerate = false } = {}) {
  const tag = wrapEl.dataset.hmTag || '';
  const md5Key = wrapEl.dataset.hmMd5 || computeTagMd5(tag);
  const cfg = getConfig();

  const cached = await getCachedImageByTag(md5Key);
  wrapEl.dataset.hmHydrated = '1';
  if (cached && cached.src) {
    if (wrapEl.dataset.hmCollapsed === undefined) {
      wrapEl.dataset.hmCollapsed = cfg.general.collapseByDefault ? 'true' : 'false';
    }
    renderSlotContent(wrapEl, tag, md5Key, cached);
    return;
  }

  // 无缓存图：绝不销毁槽位；仅在显式允许自动生图（最新 AI 回复且未开启纯净模式）时才自动开画，否则安静展示「点击生成插图」或「绘梦生图中…」
  const shouldAutoGen =
    allowAutoGenerate &&
    cfg.general.autoGenerate &&
    !cfg.general.pureMode &&
    !autoGenTriggeredMd5.has(md5Key) &&
    !isTagGenerating(tag);

  renderSlotContent(wrapEl, tag, md5Key, null, { loading: shouldAutoGen || isTagGenerating(tag) });
  if (shouldAutoGen) {
    triggerBackgroundAutoGenerate(tag, md5Key, wrapEl.closest('.mes_text') || wrapEl);
  }
}

/**
 * 后台静默自动生图（仅在刚收到最新 AI 回复完成且开启 autoGenerate 时触发；完成后无缝刷新槽位为图片）
 */
function triggerBackgroundAutoGenerate(normalizedTag, md5Key, rootElement) {
  if (autoGenTriggeredMd5.has(md5Key) || isTagGenerating(normalizedTag)) return;
  autoGenTriggeredMd5.add(md5Key);

  let messageText = '';
  try {
    messageText = (rootElement?.innerText || rootElement?.textContent || '').trim();
  } catch {
    messageText = '';
  }

  generateImageWithNovelAI(normalizedTag, { messageText })
    .then(async (res) => {
      if (res?.durationSec !== undefined) {
        notify(`出图完成（耗时 ${res.durationSec} 秒）`, 'success');
      }
      if (!isStreamingNow()) {
        const updated = await refreshSlotsByMd5(md5Key);
        if (updated === 0 && rootElement?.isConnected) {
          scanSingleMessageElement(rootElement, { forceRehydrate: true, allowAutoGenerate: false }).catch(() => {});
        }
      }
    })
    .catch((err) => {
      autoGenTriggeredMd5.delete(md5Key);
      const msg = err?.message || '生图失败';
      notify(msg, 'error');
      if (!isStreamingNow()) {
        refreshSlotsByMd5(md5Key, { error: msg }).catch(() => {});
      }
    });
}

/**
 * 识别 Markdown（Showdown / Marked）将独立成行的 ### 转成的纯井号标题节点：
 * - Showdown: "\n###\n" -> <h2>#</h2>（H2 + 1 个 '#' = 3 个 '#'）
 * - Marked / CommonMark: "\n###\n" -> <h3></h3>（H3 + 0 个 '#' = 3 个 '#'）
 */
function getPureHashHeadingCount(el) {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return 0;
  const m = /^H([1-6])$/.exec(el.tagName);
  if (!m) return 0;
  if (el.querySelector && el.querySelector('.hm-slot-wrap, img, video, iframe, button')) return 0;
  const txt = (el.textContent || '').trim();
  if (txt === '') {
    return Number(m[1]);
  }
  if (/^#{1,6}$/.test(txt)) {
    return Number(m[1]) + txt.length;
  }
  return 0;
}

function isMarkdownHashHeadingNode(node) {
  if (!node) return false;
  const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  if (!el) return false;
  const heading = el.closest?.('h1, h2, h3, h4, h5, h6');
  return getPureHashHeadingCount(heading) > 0;
}

function buildDomTextMap(rootElement, doc, cfg = getConfig()) {
  const protectedTagSet = buildProtectedDomTagSet(cfg);
  const isInsideProtectedDom = (el) => {
    let cur = el;
    while (cur && cur !== rootElement && cur.nodeType === Node.ELEMENT_NODE) {
      if (protectedTagSet.has(cur.tagName)) return true;
      cur = cur.parentElement;
    }
    return false;
  };

  const walker = doc.createTreeWalker(rootElement, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode(node) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (CODE_TAGS.has(node.tagName) || protectedTagSet.has(node.tagName)) {
          return NodeFilter.FILTER_REJECT;
        }
        if (
          node.classList &&
          (node.classList.contains('hm-slot-wrap') ||
            node.classList.contains('hm-ext-bar') ||
            node.classList.contains('image-tag-button') ||
            node.classList.contains('st-chatu8-image-span'))
        ) {
          return NodeFilter.FILTER_REJECT;
        }
        const cls = typeof node.className === 'string' ? node.className : '';
        if (cls && CODE_CLASSES.some((c) => cls.includes(c))) {
          return NodeFilter.FILTER_REJECT;
        }
        if (node.tagName === 'BR') {
          return NodeFilter.FILTER_ACCEPT;
        }
        // 将独立成行被转成 <h2>#</h2> / <h3></h3> 的闭/开标签原地还原为真实 ### 文本映射并整体接管该节点
        if (getPureHashHeadingCount(node) > 0) {
          return NodeFilter.FILTER_ACCEPT;
        }
        return NodeFilter.FILTER_SKIP;
      }

      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (CODE_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
      if (getPureHashHeadingCount(parent) > 0 || getPureHashHeadingCount(parent.closest?.('h1, h2, h3, h4, h5, h6')) > 0) {
        return NodeFilter.FILTER_REJECT;
      }
      if (isInsideProtectedDom(parent)) {
        return NodeFilter.FILTER_REJECT;
      }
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
    let text = '\n';
    if (node.nodeType === Node.TEXT_NODE) {
      text = node.textContent;
    } else if (node.tagName !== 'BR') {
      const hashCount = getPureHashHeadingCount(node);
      if (hashCount > 0) {
        text = `\n${'#'.repeat(hashCount)}\n`;
      }
    }
    logicalText += text;
    nodeInfos.push({ node, start, end: logicalText.length });
  }
  return { nodeInfos, logicalText };
}

/**
 * 构建忽略空白与 Markdown 修饰符（* _ ~ `）的规范化字符串及原索引映射，
 * 用于在 Showdown 把 ### 变成 <h2>#</h2> 或把 _ 吃成 <em> 后仍能精准定位 DOM 中的原始 Tag 区间
 */
function buildNormalizedIndexMap(text) {
  const chars = [];
  const origIndices = [];
  for (let i = 0; i < text.length; i++) {
    let ch = text[i];
    if (/\s/.test(ch)) continue;
    if (ch === '*' || ch === '_' || ch === '~' || ch === '`') continue;
    if (ch === '，') ch = ',';
    else if (ch === '；') ch = ';';
    else if (ch === '：') ch = ':';
    else if (ch === '《') ch = '<';
    else if (ch === '》') ch = '>';
    else if (ch === '“' || ch === '”') ch = '"';
    else if (ch === '‘' || ch === '’') ch = "'";
    chars.push(ch);
    origIndices.push(i);
  }
  return { norm: chars.join(''), origIndices };
}

function cleanupEmptyAncestorBlocks(candidates, stopRoot) {
  const seen = new Set();
  for (const el of candidates) {
    let cur = el;
    while (cur && cur !== stopRoot && cur.nodeType === Node.ELEMENT_NODE) {
      if (seen.has(cur)) break;
      seen.add(cur);
      const tag = cur.tagName;
      if (!/^(P|H1|H2|H3|H4|H5|H6|SPAN|EM|STRONG|DIV)$/.test(tag)) break;
      if (cur.classList?.contains('hm-slot-wrap') || cur.querySelector?.('.hm-slot-wrap, img, video, iframe')) {
        break;
      }
      const hasText = Boolean((cur.textContent || '').trim());
      if (!hasText) {
        const nextParent = cur.parentElement;
        cur.remove();
        cur = nextParent;
      } else {
        break;
      }
    }
  }
}

function insertSlotAtLogicalRange(
  doc,
  rootElement,
  nodeInfos,
  startIndex,
  endIndex,
  normalizedTag,
  md5Key,
  cached,
  cfg,
  renderOptions = {}
) {
  const touched = nodeInfos.filter((n) => startIndex < n.end && endIndex > n.start);
  if (touched.length === 0) return false;

  const first = touched[0];
  const last = touched[touched.length - 1];
  if (!first.node.isConnected || !last.node.isConnected) return false;

  const parentCandidates = [first.node.parentElement, last.node.parentElement].filter(Boolean);
  const range = doc.createRange();

  try {
    if (first.node.nodeType === Node.TEXT_NODE) {
      const sOff = startIndex - first.start;
      if (sOff < 0 || sOff > first.node.textContent.length) return false;
      range.setStart(first.node, sOff);
    } else {
      range.setStartBefore(first.node);
    }

    if (last.node.nodeType === Node.TEXT_NODE) {
      const eOff = endIndex - last.start;
      if (eOff < 0 || eOff > last.node.textContent.length) return false;
      range.setEnd(last.node, eOff);
    } else {
      range.setEndAfter(last.node);
    }
  } catch {
    return false;
  }

  // 安全铁律：任何标签替换区间绝不允许跨越或吞掉已渲染的插图槽位
  try {
    const fragCheck = range.cloneContents();
    if (fragCheck.querySelector && fragCheck.querySelector('.hm-slot-wrap')) {
      return false;
    }
  } catch {
    // 忽略克隆检查异常
  }

  range.deleteContents();

  const wrap = doc.createElement('div');
  wrap.className = 'hm-slot-wrap';
  wrap.dataset.hmTag = normalizedTag;
  wrap.dataset.hmMd5 = md5Key;
  wrap.dataset.hmHydrated = '1';
  wrap.dataset.hmCollapsed = cfg.general.collapseByDefault ? 'true' : 'false';
  applyDisplayPrefsToSlot(wrap, cfg);

  const card = doc.createElement('div');
  card.className = 'hm-slot-card';
  card.dataset.scale = String(cfg.general.imageScale || '100');
  wrap.appendChild(card);

  range.insertNode(wrap);
  cleanupEmptyAncestorBlocks(parentCandidates, rootElement);
  markAdjacentDecorativeSubtitle(wrap);
  renderSlotContent(wrap, normalizedTag, md5Key, cached, renderOptions);
  return true;
}

/**
 * 若插图槽位正上方紧邻世界书可选输出的纯装饰小标题行（如 ┈┈雨夜重逢┈┈），标记为 .hm-slot-subtitle：
 * - 普通/折叠模式下保持 100% 原样显示
 * - 开启「纯净模式」时随插图一并隐藏，关闭纯净模式后无损恢复
 */
function markAdjacentDecorativeSubtitle(wrapEl) {
  if (!wrapEl || !wrapEl.parentNode) return;
  const SUBTITLE_RE = /^┈┈[^┈\r\n]{1,64}┈┈$/;
  let cur = wrapEl.previousSibling;
  while (cur) {
    if (cur.nodeType === Node.TEXT_NODE) {
      const raw = cur.textContent || '';
      const trimmed = raw.trim();
      if (!trimmed) {
        cur = cur.previousSibling;
        continue;
      }
      if (SUBTITLE_RE.test(trimmed)) {
        const doc = wrapEl.ownerDocument || document;
        const span = doc.createElement('span');
        span.className = 'hm-slot-subtitle';
        span.textContent = raw;
        cur.parentNode.replaceChild(span, cur);
      }
      break;
    }
    if (cur.nodeType === Node.ELEMENT_NODE) {
      if (cur.tagName === 'BR') {
        cur = cur.previousSibling;
        continue;
      }
      if (!cur.querySelector?.('.hm-slot-wrap, img, video, iframe')) {
        const txt = (cur.textContent || '').trim();
        if (SUBTITLE_RE.test(txt)) {
          cur.classList.add('hm-slot-subtitle');
        }
      }
      break;
    }
    break;
  }
}

function getTagScanSpecs(cfg) {
  const start = cfg.general.startTag;
  const end = cfg.general.endTag;
  const specs = [];
  const seen = new Set();
  const pushSpec = (s, e, cacheOnly) => {
    if (!s || !e) return;
    const key = `${s}\0${e}`;
    if (seen.has(key)) return;
    seen.add(key);
    specs.push({ startTag: s, endTag: e, cacheOnly });
  };
  // 若用户把开标签改成了 ###，优先尝试匹配经典 image###...### 避免旧聊天残留孤立的 "image" 字样
  if (start === '###' && end === '###') {
    pushSpec('image###', '###', false);
  }
  pushSpec(start, end, false);
  // 历史跨格式旧聊天兼容（默认关闭免除额外正则扫描，开启后仅当命中已有缓存图时才替换，绝不误触发新出图）
  if (cfg.general?.legacyCompatScan) {
    pushSpec('image###', '###', true);
    pushSpec('<image>', '</image>', true);
  }
  return specs;
}

function extractRawMessageTextForElement(rootElement) {
  const mesRoot = rootElement?.closest?.('.mes');
  const mesIdStr = mesRoot?.getAttribute?.('mesid');
  if (mesIdStr === null || mesIdStr === undefined || mesIdStr === '') return '';
  const mesId = Number(mesIdStr);
  if (!Number.isFinite(mesId)) return '';

  const ctx = getStContext();
  const msgObj = Array.isArray(ctx.chat) ? ctx.chat[mesId] : null;
  if (!msgObj) return '';
  let rawMes = typeof msgObj.mes === 'string' ? msgObj.mes : '';
  if (!rawMes && Array.isArray(msgObj.swipes) && Number.isInteger(msgObj.swipe_id)) {
    rawMes = String(msgObj.swipes[msgObj.swipe_id] || '');
  }
  return rawMes;
}

/**
 * 原文辅助兜底渲染：
 * 当酒馆 Markdown（Showdown）把独立行 ### 转成 <h2>#</h2> 或把下划线吃成 <em> 时（常见于小铅笔编辑取消后或空行 ### 场景），
 * 直接读取 ctx.chat[mesId].mes（含当前 swipe）中的原始无损 Tag，反查 DOM 中对应的文本区间并连同残留的 <h2>#</h2> 一并替换为图片槽位。
 */
async function recoverMarkdownMangledTagsFromRawMessage(
  rootElement,
  doc,
  cfg,
  { allowAutoGenerate = false } = {}
) {
  const rawMes = extractRawMessageTextForElement(rootElement);
  if (!rawMes) return 0;

  const ctx = getStContext();
  const specs = getTagScanSpecs(cfg);
  const safeRaw = stripProtectedTagBlocks(rawMes, cfg);
  let replaced = 0;

  for (const spec of specs) {
    const { startTag, endTag, cacheOnly } = spec;
    if (!safeRaw.includes(startTag)) continue;
    const foundBlocks = findSafeTagMatches(safeRaw, startTag, endTag);
    if (foundBlocks.length === 0) continue;

    // 统计本条消息内每个 md5 的预期出现总次数，支持同楼层多个相同或不同 Tag 精准对齐
    const expectedCountByMd5 = new Map();
    const rawMatches = [];
    for (const blk of foundBlocks) {
      const rawContent = blk.content || '';
      const normalizedTag = normalizeTagForKey(rawContent);
      if (!normalizedTag) continue;
      const md5Key = computeTagMd5(normalizedTag);
      expectedCountByMd5.set(md5Key, (expectedCountByMd5.get(md5Key) || 0) + 1);
      rawMatches.push({ rawContent, normalizedTag, md5Key });
    }
    if (rawMatches.length === 0) continue;

    for (const item of rawMatches) {
      const cached = await findCachedImageForTag(item.rawContent, item.normalizedTag);
      const effectiveMd5 = cached?.md5 || item.md5Key;
      const expectedTotal = Math.max(
        expectedCountByMd5.get(item.md5Key) || 1,
        expectedCountByMd5.get(effectiveMd5) || 0
      );
      const renderedCount = rootElement.querySelectorAll(
        `.hm-slot-wrap[data-hm-md5="${effectiveMd5}"], .hm-slot-wrap[data-hm-md5="${item.md5Key}"]`
      ).length;
      if (renderedCount >= expectedTotal) continue;

      const hasCachedImg = Boolean(cached && cached.src);
      // 跨格式历史兼容项（cacheOnly）仅命中已有缓存图才替换，避免误伤无关 HTML 标签
      if (!hasCachedImg && cacheOnly) {
        continue;
      }

      const { nodeInfos, logicalText } = buildDomTextMap(rootElement, doc, cfg);
      if (!logicalText.trim()) continue;

      const domMap = buildNormalizedIndexMap(logicalText);
      const substitutedRaw = ctx.substituteParams(item.rawContent);
      const tagMap = buildNormalizedIndexMap(substitutedRaw);
      if (!tagMap.norm || tagMap.norm.length < 6) continue;

      let normStart = domMap.norm.indexOf(tagMap.norm);
      let normEnd = normStart !== -1 ? normStart + tagMap.norm.length : -1;

      // 兜底：若中间有字符被 Markdown 替换，用首尾锚点严格近距定界（严禁跨段跳到同楼层另一张图的锚点）
      if (normStart === -1 && tagMap.norm.length >= 24) {
        const headLen = Math.min(32, Math.floor(tagMap.norm.length / 2));
        const tailLen = Math.min(28, Math.floor(tagMap.norm.length / 2));
        const headAnchor = tagMap.norm.slice(0, headLen);
        const tailAnchor = tagMap.norm.slice(-tailLen);
        let searchPos = 0;
        const maxSpan = Math.ceil(tagMap.norm.length * 1.18) + 28;
        while (searchPos < domMap.norm.length) {
          const hIdx = domMap.norm.indexOf(headAnchor, searchPos);
          if (hIdx === -1) break;
          const tIdx = domMap.norm.indexOf(tailAnchor, hIdx + headLen);
          if (tIdx !== -1 && tIdx + tailLen - hIdx <= maxSpan) {
            normStart = hIdx;
            normEnd = tIdx + tailLen;
            break;
          }
          searchPos = hIdx + 1;
        }
      }

      if (normStart === -1 || normEnd <= normStart) continue;

      let origStart = domMap.origIndices[normStart];
      let origEnd = domMap.origIndices[normEnd - 1] + 1;

      // 向前吞并紧邻的 startTag 文本或被 Showdown 转成 <h2>#</h2> 的开标签
      const beforeSlice = logicalText.slice(Math.max(0, origStart - startTag.length - 16), origStart);
      const trimmedBefore = beforeSlice.replace(/\s+$/, '');
      if (trimmedBefore.endsWith(startTag)) {
        const dropLen = beforeSlice.length - (trimmedBefore.length - startTag.length);
        origStart -= dropLen;
      } else if (startTag.includes('#')) {
        const firstTouchedIdx = nodeInfos.findIndex((n) => origStart < n.end && origEnd > n.start);
        for (let k = firstTouchedIdx - 1; k >= 0; k--) {
          const prev = nodeInfos[k];
          if (prev.node.nodeType === Node.TEXT_NODE && !(prev.node.textContent || '').trim()) {
            continue;
          }
          if (prev.node.nodeType === Node.ELEMENT_NODE && prev.node.tagName === 'BR') {
            continue;
          }
          if (isMarkdownHashHeadingNode(prev.node)) {
            origStart = prev.start;
          }
          break;
        }
      }

      // 向后吞并紧邻的 endTag 文本或被 Showdown 转成 <h2>#</h2> / 孤立 # 的闭标签
      const afterSlice = logicalText.slice(origEnd, Math.min(logicalText.length, origEnd + endTag.length + 16));
      const leadWsLen = (afterSlice.match(/^\s*/) || [''])[0].length;
      if (afterSlice.slice(leadWsLen).startsWith(endTag)) {
        origEnd += leadWsLen + endTag.length;
      } else if (endTag.includes('#')) {
        const lastTouchedIdx = (() => {
          let idx = -1;
          for (let k = 0; k < nodeInfos.length; k++) {
            if (origStart < nodeInfos[k].end && origEnd > nodeInfos[k].start) idx = k;
          }
          return idx;
        })();
        for (let k = lastTouchedIdx + 1; k < nodeInfos.length; k++) {
          const next = nodeInfos[k];
          if (next.node.nodeType === Node.TEXT_NODE && !(next.node.textContent || '').trim()) {
            continue;
          }
          if (next.node.nodeType === Node.ELEMENT_NODE && next.node.tagName === 'BR') {
            continue;
          }
          if (isMarkdownHashHeadingNode(next.node)) {
            origEnd = next.end;
          }
          break;
        }
      }

      const shouldAutoGen =
        !hasCachedImg &&
        !cacheOnly &&
        allowAutoGenerate &&
        cfg.general.autoGenerate &&
        !cfg.general.pureMode &&
        !autoGenTriggeredMd5.has(effectiveMd5) &&
        !isTagGenerating(item.normalizedTag);

      if (
        insertSlotAtLogicalRange(
          doc,
          rootElement,
          nodeInfos,
          origStart,
          origEnd,
          item.normalizedTag,
          effectiveMd5,
          hasCachedImg ? cached : null,
          cfg,
          { loading: !hasCachedImg && (shouldAutoGen || isTagGenerating(item.normalizedTag)) }
        )
      ) {
        replaced++;
        if (shouldAutoGen) {
          triggerBackgroundAutoGenerate(item.normalizedTag, effectiveMd5, rootElement);
        }
      }
    }
  }

  return replaced;
}

/**
 * 扫描单个容器元素内的 startTag ... endTag：
 * - 用户当前启用的标记（cacheOnly=false）：无论有无缓存图都替换为 .hm-slot-wrap（有图展图，生图中展稳定胶囊，无图展紧凑「点击生成插图」按钮）
 * - 跨格式旧聊天兼容标记（cacheOnly=true）：仅命中已有缓存图才替换，避免误伤无关 HTML 标签
 * - 严格按 allowAutoGenerate 控制自动画图（仅最新 AI 回复完成时允许，旧聊天/滚动/切页绝不误烧点数）
 */
export async function scanElementForImageTags(
  rootElement,
  { forceRehydrate = false, allowAutoGenerate = false } = {}
) {
  const cfg = getConfig();
  if (!cfg.general.enabled || !rootElement) return 0;
  const specs = getTagScanSpecs(cfg);
  if (specs.length === 0) return 0;

  const doc = rootElement.ownerDocument || document;
  injectSlotStyleToDoc(doc);
  ensureDocEventDelegation(doc);

  // 检查已有槽位：未水合则水合；强制刷新时重查无图槽位；若因酒馆重写 innerHTML 丢失内存状态则无感自愈
  const existingSlots = rootElement.querySelectorAll('.hm-slot-wrap');
  for (const slot of existingSlots) {
    const imgEl = slot.querySelector('.hm-img-frame img');
    const isCollapsed = slot.dataset.hmCollapsed === 'true';
    const tag = slot.dataset.hmTag || '';
    const showingLoading = Boolean(slot.querySelector('.hm-slot-status.is-loading'));
    const showingGenBtn = Boolean(slot.querySelector('.hm-slot-gen-btn'));
    const generatingNow = tag ? isTagGenerating(tag) : false;
    const statusDrifted =
      (showingLoading && !generatingNow) || (showingGenBtn && generatingNow);

    const needsHydrate =
      forceRehydrate
        ? !imgEl && !isCollapsed
        : (slot.dataset.hmHydrated !== '1' && !imgEl && !isCollapsed) || statusDrifted;

    if (needsHydrate && !slot.dataset.hmRefreshing) {
      slot.dataset.hmRefreshing = '1';
      hydrateSlot(slot, { allowAutoGenerate: allowAutoGenerate && !showingGenBtn })
        .finally(() => {
          delete slot.dataset.hmRefreshing;
        });
    } else if (forceRehydrate && (imgEl || isCollapsed) && !generatingNow && !slot.dataset.hmRefreshing) {
      slot.dataset.hmRefreshing = '1';
      const md5Key = slot.dataset.hmMd5 || computeTagMd5(tag);
      getCachedImageByTag(md5Key)
        .then((cached) => {
          if (!slot.isConnected) return;
          if (!cached || !cached.src) {
            slot.dataset.hmCollapsed = 'false';
            slot.dataset.hmHydrated = '1';
            renderSlotContent(slot, tag, md5Key, null, { loading: false });
            return;
          }
          const prevCached = slotStateByWrap.get(slot)?.cached;
          const prevEntry = prevCached?.entry;
          const nextEntry = cached.entry;
          const changed =
            !prevCached ||
            prevEntry?.uuid !== nextEntry?.uuid ||
            prevEntry?.path !== nextEntry?.path ||
            prevCached.total !== cached.total ||
            prevCached.index !== cached.index ||
            Boolean(imgEl && imgEl.complete && imgEl.naturalWidth === 0);
          if (changed) {
            slot.dataset.hmHydrated = '1';
            renderSlotContent(slot, tag, md5Key, cached);
          } else {
            slotStateByWrap.set(slot, { tag, md5Key, cached });
          }
        })
        .catch(() => {})
        .finally(() => {
          delete slot.dataset.hmRefreshing;
        });
    } else if (imgEl && !slotStateByWrap.has(slot)) {
      // 无感恢复内存 slotState（DOM 被酒馆克隆/重写时确保翻页、⋮ 菜单立刻可用）
      ensureSlotState(slot)
        .then((st) => {
          if (st?.cached?.src && imgEl.isConnected && imgEl.complete && imgEl.naturalWidth === 0) {
            imgEl.src = st.cached.src;
          }
        })
        .catch(() => {});
    }
  }

  let replacedCount = 0;

  // 快速子串预检：若当前 DOM 文本与原始消息均不可能包含任何起始标记，直接零 TreeWalker 退出（省去 95% 普通纯文字楼层遍历）
  const quickText = rootElement.textContent || '';
  const isMesTextRoot = Boolean(rootElement.classList?.contains('mes_text'));
  const rawMes = isMesTextRoot ? extractRawMessageTextForElement(rootElement) : '';
  const mayHaveHashHeading = Boolean(
    rootElement.querySelector &&
      specs.some((sp) => sp.startTag.includes('#')) &&
      rootElement.querySelector('h1, h2, h3, h4, h5, h6')
  );
  const domMayContainTag = mayHaveHashHeading || specs.some((sp) => quickText.includes(sp.startTag));
  const rawMayContainTag = Boolean(rawMes && specs.some((sp) => rawMes.includes(sp.startTag)));

  if (!domMayContainTag && !rawMayContainTag) {
    return 0;
  }

  // 预先提取当前消息原文中的无损 Tag 表（用于在 Showdown 把 _ 吃成 <em> 时无损找回原始下划线）
  const safeRawForLookup = rawMayContainTag ? stripProtectedTagBlocks(rawMes, cfg) : '';
  const ctx = rawMayContainTag ? getStContext() : null;

  // 路径 A：常规 DOM 内直接匹配 startTag ... endTag（惰性单次构建并复用 DOM 文本映射表，仅在实际插入槽位后失效重建）
  if (domMayContainTag) {
    let cachedTextMap = null;
    let cachedProtectedRanges = null;
    const getDomTextMap = () => {
      if (!cachedTextMap) {
        cachedTextMap = buildDomTextMap(rootElement, doc, cfg);
        cachedProtectedRanges = null;
      }
      return cachedTextMap;
    };

    for (const spec of specs) {
      const { startTag, endTag, cacheOnly } = spec;
      if (!mayHaveHashHeading && !quickText.includes(startTag)) continue;
      const { nodeInfos, logicalText } = getDomTextMap();
      if (!logicalText.includes(startTag)) continue;

      // 同层防误抓：跳过思考链与状态栏等受保护区块区间
      if (!cachedProtectedRanges) {
        cachedProtectedRanges = findProtectedTagRanges(logicalText, cfg);
      }
      const matches = findSafeTagMatches(logicalText, startTag, endTag, cachedProtectedRanges);
      if (matches.length === 0) continue;

      // 若存在酒馆消息原文，将 DOM 文本（可能被 Markdown 剥去 _ / *）精确对齐回原文无损 Tag
      let rawByNorm = null;
      if (safeRawForLookup && safeRawForLookup.includes(startTag)) {
        const rawBlocks = findSafeTagMatches(safeRawForLookup, startTag, endTag);
        if (rawBlocks.length > 0) {
          rawByNorm = new Map();
          for (const rb of rawBlocks) {
            const sub = ctx ? ctx.substituteParams(rb.content) : rb.content;
            const nm = buildNormalizedIndexMap(sub).norm;
            if (nm && !rawByNorm.has(nm)) {
              rawByNorm.set(nm, rb.content);
            }
          }
        }
      }

      // 查询每个匹配项的缓存状态（支持旧版 MD5 变体与缓存指纹反查）
      const resolvedMatches = [];
      for (const info of matches) {
        let effectiveRawContent = info.content;
        if (rawByNorm) {
          const domNorm = buildNormalizedIndexMap(info.content).norm;
          if (domNorm && rawByNorm.has(domNorm)) {
            effectiveRawContent = rawByNorm.get(domNorm);
          }
        }
        const normalizedTag = normalizeTagForKey(effectiveRawContent);
        if (!normalizedTag) continue;
        const md5Key = computeTagMd5(normalizedTag);
        const cached = await findCachedImageForTag(effectiveRawContent, normalizedTag);
        resolvedMatches.push({ info, normalizedTag, md5Key: cached?.md5 || md5Key, cached });
      }

      for (let i = resolvedMatches.length - 1; i >= 0; i--) {
        const { info, normalizedTag, md5Key, cached } = resolvedMatches[i];
        const hasCachedImg = Boolean(cached && cached.src);

        // 跨格式兼容项（cacheOnly=true）仅在命中已有缓存图时才替换，避免误伤无关 HTML 标签
        if (!hasCachedImg && cacheOnly) {
          continue;
        }

        const shouldAutoGen =
          !hasCachedImg &&
          !cacheOnly &&
          allowAutoGenerate &&
          cfg.general.autoGenerate &&
          !cfg.general.pureMode &&
          !autoGenTriggeredMd5.has(md5Key) &&
          !isTagGenerating(normalizedTag);

        if (
          insertSlotAtLogicalRange(
            doc,
            rootElement,
            nodeInfos,
            info.startIndex,
            info.endIndex,
            normalizedTag,
            md5Key,
            hasCachedImg ? cached : null,
            cfg,
            { loading: !hasCachedImg && (shouldAutoGen || isTagGenerating(normalizedTag)) }
          )
        ) {
          replacedCount++;
          cachedTextMap = null;
          cachedProtectedRanges = null;
          if (shouldAutoGen) {
            triggerBackgroundAutoGenerate(normalizedTag, md5Key, rootElement);
          }
        }
      }
    }
  }

  // 路径 B：原文辅助兜底（解决极端 Markdown 过滤器改写开闭标签本身导致 DOM 直接匹配不到的问题）
  if (isMesTextRoot && rawMayContainTag) {
    replacedCount += await recoverMarkdownMangledTagsFromRawMessage(rootElement, doc, cfg, {
      allowAutoGenerate,
    });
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

    let wrap = mesEl.querySelector(`.hm-slot-wrap[data-hm-md5="${safeAttrVal(md5Key)}"]`);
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
  ensureDocEventDelegation(doc);
  const bar = doc.createElement('div');
  bar.className = 'hm-ext-bar';

  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = 'hm-gen-btn';
  btn.textContent = '副 AI 配图';
  bar.appendChild(btn);

  mesEl.appendChild(bar);
}

/**
 * 兼容挂载旧版 st-chatu8 存于 chat[mesId].extra.images[swipeKey] 的非内联老图（仅当存在实际缓存图时才挂载）
 */
async function mountLegacyExtraImagesForMessage(mesEl) {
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
    if (mesEl.querySelector(`.hm-slot-wrap[data-hm-md5="${safeAttrVal(md5Key)}"]`)) continue;

    const cached = await getCachedImageByTag(md5Key);
    if (!cached || !cached.src) continue;

    const wrap = doc.createElement('div');
    wrap.className = 'hm-slot-wrap';
    wrap.dataset.hmTag = normalizedTag;
    wrap.dataset.hmMd5 = md5Key;
    wrap.dataset.hmLegacyExtra = '1';
    wrap.dataset.hmHydrated = '1';
    wrap.dataset.hmCollapsed = cfg.general.collapseByDefault ? 'true' : 'false';
    applyDisplayPrefsToSlot(wrap, cfg);

    const card = doc.createElement('div');
    card.className = 'hm-slot-card';
    card.dataset.scale = String(cfg.general.imageScale || '100');
    wrap.appendChild(card);

    const bar = mesEl.querySelector('.hm-ext-bar');
    if (bar) mesEl.insertBefore(wrap, bar);
    else mesEl.appendChild(wrap);

    renderSlotContent(wrap, normalizedTag, md5Key, cached);
  }
}

/**
 * 兼容接管旧聊天里直接渲染出来的 <img>（例如旧版插件残留、Markdown 图片、未包在 .hm-slot-wrap 内的老图）
 * 交互已统一收口到文档级事件委托，此处仅补全可点击光标样式
 */
function enhanceStandaloneChatImages(rootEl) {
  if (!rootEl) return;
  const doc = rootEl.ownerDocument || document;
  ensureDocEventDelegation(doc);
  const imgs = rootEl.querySelectorAll('img');
  imgs.forEach((img) => {
    if (isStandaloneChatImage(img) && img.style.cursor !== 'zoom-in') {
      img.style.cursor = 'zoom-in';
    }
  });
}

function isElementNearViewport(el, marginPx = LAZY_VIEWPORT_BUFFER_PX) {
  if (!el || !el.isConnected || typeof window === 'undefined') return false;
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return false;
  const vh = window.innerHeight || document.documentElement?.clientHeight || 800;
  return rect.bottom >= -marginPx && rect.top <= vh + marginPx;
}

function isUserMessageTextEl(mesTextEl) {
  const mesRoot = mesTextEl?.closest?.('.mes');
  return Boolean(mesRoot && mesRoot.getAttribute('is_user') === 'true');
}

function isLatestStreamingMesEl(mesTextEl) {
  if (!isStreamingNow() || !mesTextEl) return false;
  const all = document.querySelectorAll('.mes_text');
  return all.length > 0 && all[all.length - 1] === mesTextEl;
}

function recordScannedMesFingerprint(el, cfg = getConfig()) {
  if (!el) return;
  scannedMesElements.add(el);
  scannedMesMeta.set(el, {
    childCount: el.childNodes.length,
    insertMode: cfg.general?.insertMode || 'inline',
    startTag: cfg.general?.startTag || '',
    endTag: cfg.general?.endTag || '',
    legacyCompatScan: Boolean(cfg.general?.legacyCompatScan),
    rawMes: extractRawMessageTextForElement(el),
  });
}

function canSkipUnchangedScannedMes(el, cfg = getConfig()) {
  if (!el || !scannedMesElements.has(el)) return false;
  const meta = scannedMesMeta.get(el);
  if (!meta) return false;
  if (el.childNodes.length !== meta.childCount) return false;
  if ((cfg.general?.insertMode || 'inline') !== meta.insertMode) return false;
  if ((cfg.general?.startTag || '') !== meta.startTag || (cfg.general?.endTag || '') !== meta.endTag) {
    return false;
  }
  if (Boolean(cfg.general?.legacyCompatScan) !== meta.legacyCompatScan) return false;
  if (extractRawMessageTextForElement(el) !== meta.rawMes) return false;
  if (el.querySelector('.hm-slot-wrap:not([data-hm-hydrated="1"]), .hm-slot-status.is-loading')) {
    return false;
  }
  return true;
}

async function scanSingleMessageElement(
  el,
  { forceRehydrate = false, allowAutoGenerate = false } = {}
) {
  if (!el || !el.isConnected) return;
  const cfg = getConfig();
  if (!cfg.general.enabled) return;
  if (isLatestStreamingMesEl(el)) return;
  if (scanningMesElements.has(el)) return;

  scanningMesElements.add(el);
  try {
    await scanElementForImageTags(el, { forceRehydrate, allowAutoGenerate });
    await mountLegacyExtraImagesForMessage(el);
    mountExternalBarIfNeeded(el);
    enhanceStandaloneChatImages(el);
    recordScannedMesFingerprint(el, cfg);
  } catch (err) {
    console.warn('[绘梦] 扫描单条消息异常（已跳过继续）:', err);
  } finally {
    scanningMesElements.delete(el);
  }
}

function unobserveMesFromLazyScan(el) {
  if (!el) return;
  if (mesIntersectionObserver && observedMesElements.has(el)) {
    try {
      mesIntersectionObserver.unobserve(el);
    } catch {
      // 忽略异常
    }
  }
  observedMesElements.delete(el);
  pendingLazyRehydrateMes.delete(el);
}

async function drainLazyMesScanQueue() {
  if (isDrainingLazyQueue) return;
  isDrainingLazyQueue = true;
  try {
    while (lazyScanQueue.length > 0) {
      const el = lazyScanQueue.shift();
      if (!el) continue;
      lazyScanQueuedSet.delete(el);
      if (!el.isConnected || !getConfig().general.enabled) continue;
      if (isLatestStreamingMesEl(el)) continue;

      const forceRehydrate = pendingLazyRehydrateMes.has(el);
      unobserveMesFromLazyScan(el);
      // 视口懒加载扫描旧楼层时严禁触发 autoGenerate
      await scanSingleMessageElement(el, { forceRehydrate, allowAutoGenerate: false });
    }
  } finally {
    isDrainingLazyQueue = false;
  }
}

function enqueueLazyMesScan(el) {
  if (!el || !el.isConnected || lazyScanQueuedSet.has(el)) return;
  lazyScanQueuedSet.add(el);
  lazyScanQueue.push(el);
  drainLazyMesScanQueue().catch(() => {});
}

function ensureMesIntersectionObserver() {
  if (typeof window === 'undefined' || typeof IntersectionObserver === 'undefined') return null;
  if (mesIntersectionObserver) return mesIntersectionObserver;
  mesIntersectionObserver = new IntersectionObserver(
    (entries) => {
      if (!getConfig().general.enabled) return;
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const el = entry.target;
        if (!el || !el.isConnected) continue;
        if (isLatestStreamingMesEl(el)) continue;
        enqueueLazyMesScan(el);
      }
    },
    {
      root: null,
      rootMargin: LAZY_ROOT_MARGIN,
      threshold: 0,
    }
  );
  return mesIntersectionObserver;
}

function observeMesForLazyScan(el, { forceRehydrate = false } = {}) {
  if (!el || !el.isConnected) return;
  if (forceRehydrate) {
    pendingLazyRehydrateMes.add(el);
  }
  const observer = ensureMesIntersectionObserver();
  if (!observer) {
    // 无 IntersectionObserver 环境降级直接排队扫描
    enqueueLazyMesScan(el);
    return;
  }
  if (!observedMesElements.has(el)) {
    observedMesElements.add(el);
    observer.observe(el);
  }
}

function resetLazyMesObserver() {
  if (mesIntersectionObserver) {
    try {
      mesIntersectionObserver.disconnect();
    } catch {
      // 忽略异常
    }
    mesIntersectionObserver = null;
  }
  lazyScanQueue.length = 0;
  observedMesElements = new WeakSet();
  scannedMesElements = new WeakSet();
  scannedMesMeta = new WeakMap();
  pendingLazyRehydrateMes = new WeakSet();
  lazyScanQueuedSet = new WeakSet();
}

function findMesTextById(mesId) {
  if (mesId === null || mesId === undefined || mesId === '') return null;
  const num = Number(mesId);
  if (!Number.isFinite(num)) return null;
  return document.querySelector(`.mes[mesid="${num}"] .mes_text`);
}

function resolveLatestAiMessageTextEl(preferredMesId = null) {
  if (preferredMesId !== null && preferredMesId !== undefined && preferredMesId !== '') {
    const byId = findMesTextById(preferredMesId);
    if (byId && !isUserMessageTextEl(byId)) {
      return byId;
    }
  }
  const mesList = Array.from(document.querySelectorAll('.mes_text'));
  if (mesList.length === 0) return null;
  const last = mesList[mesList.length - 1];
  if (last && !isUserMessageTextEl(last)) {
    return last;
  }
  return null;
}

function mergeScanOptions(prev, next) {
  const a = prev || {};
  const b = next || {};
  return {
    forceRehydrate: Boolean(a.forceRehydrate || b.forceRehydrate),
    allowAutoGenerate: Boolean(a.allowAutoGenerate || b.allowAutoGenerate),
    scanAllLoaded: Boolean(a.scanAllLoaded || b.scanAllLoaded),
    autoGenTargetEl: b.autoGenTargetEl || a.autoGenTargetEl || null,
  };
}

/**
 * 扫描页面 .mes_text 与同源 iframe：
 * - 默认采用视口懒加载：仅立即扫描最新 3 楼 + 当前视口 ±600px 缓冲区内的楼层，其余楼层交由 IntersectionObserver 按滚动即时水合，彻底消除百楼长聊天卡顿
 * - 手动点击「立即扫描当前聊天」传入 scanAllLoaded: true 时，强制重扫当前页面全部已加载楼层（绝不自动生图）
 * - 严格锁定 autoGenerate：仅当 allowAutoGenerate=true 且命中刚回复完成的最新 AI 楼层（autoGenTargetEl）时才允许自动出图
 */
export async function scanAllMessages({
  forceRehydrate = false,
  allowAutoGenerate = false,
  scanAllLoaded = false,
  autoGenTargetEl = null,
} = {}) {
  const cfg = getConfig();
  syncPureModeDomState(cfg);
  if (!cfg.general.enabled) return;

  ensureChatObserver();

  if (isScanningMessages) {
    pendingRescanOpts = mergeScanOptions(pendingRescanOpts, {
      forceRehydrate,
      allowAutoGenerate,
      scanAllLoaded,
      autoGenTargetEl,
    });
    return;
  }

  isScanningMessages = true;
  try {
    const mesList = Array.from(document.querySelectorAll('.mes_text'));
    const skipLastStreaming = isStreamingNow() && mesList.length > 0;
    const limit = skipLastStreaming ? mesList.length - 1 : mesList.length;

    const effectiveAutoGenTarget =
      allowAutoGenerate && autoGenTargetEl && autoGenTargetEl.isConnected && !isUserMessageTextEl(autoGenTargetEl)
        ? autoGenTargetEl
        : null;

    // 倒序处理：已扫描且内容未变的楼层直接 O(1) 零重排跳过；其余优先最新楼层与视口内楼层，屏幕外楼层交由 IntersectionObserver 懒加载
    for (let i = limit - 1; i >= 0; i--) {
      const el = mesList[i];
      const isTargetEl = effectiveAutoGenTarget === el;
      if (!forceRehydrate && !scanAllLoaded && !isTargetEl && canSkipUnchangedScannedMes(el, cfg)) {
        continue;
      }
      const isLatestWindow = i >= limit - IMMEDIATE_LATEST_COUNT;
      const shouldScanNow =
        scanAllLoaded || isLatestWindow || isTargetEl || isElementNearViewport(el, LAZY_VIEWPORT_BUFFER_PX);

      if (shouldScanNow) {
        unobserveMesFromLazyScan(el);
        await scanSingleMessageElement(el, {
          forceRehydrate,
          allowAutoGenerate: isTargetEl,
        });
      } else if (forceRehydrate || !scannedMesElements.has(el)) {
        observeMesForLazyScan(el, { forceRehydrate });
      }
    }

    if (cfg.general?.scanIframes && typeof document.getElementsByTagName === 'function') {
      const iframes = document.getElementsByTagName('iframe');
      for (let i = 0; i < iframes.length; i++) {
        const iframe = iframes[i];
        try {
          const iframeDoc = iframe.contentDocument;
          if (!iframeDoc || !iframeDoc.body) continue;
          const rect = iframe.getBoundingClientRect();
          if (rect.width === 0 && rect.height === 0) continue;
          if (!scanAllLoaded && !isElementNearViewport(iframe, LAZY_VIEWPORT_BUFFER_PX)) continue;
          await scanElementForImageTags(iframeDoc.body, { forceRehydrate, allowAutoGenerate: false });
          enhanceStandaloneChatImages(iframeDoc.body);
        } catch {
          // 跨域 iframe 静默跳过
        }
      }
    }
  } finally {
    isScanningMessages = false;
    if (pendingRescanOpts) {
      const nextOpts = pendingRescanOpts;
      pendingRescanOpts = null;
      setTimeout(() => {
        if (!isStreamingNow()) {
          scanAllMessages(nextOpts).catch(() => {});
        }
      }, 150);
    }
  }
}

function clearStreamPregenThrottle() {
  if (streamThrottleTimer) {
    clearTimeout(streamThrottleTimer);
    streamThrottleTimer = null;
  }
  pendingStreamText = '';
}

function scheduleStreamingTextCheck(streamText) {
  if (typeof streamText !== 'string' || !streamText) return;
  const cfg = getConfig();
  if (!cfg.general.enabled || !cfg.general.pregenEnabled || cfg.general.pureMode) return;
  const startTag = cfg.general.startTag;
  const endTag = cfg.general.endTag;
  if (!startTag || !endTag || !streamText.includes(startTag) || !streamText.includes(endTag)) return;

  pendingStreamText = streamText;
  if (streamThrottleTimer) return;
  streamThrottleTimer = setTimeout(() => {
    streamThrottleTimer = null;
    const latest = pendingStreamText;
    pendingStreamText = '';
    if (latest) {
      handleStreamingText(latest).catch(() => {});
    }
  }, 260);
}

/**
 * 流式预生成：仅在后台静默提前出图并写入缓存，绝不改动流式输出中的原文 DOM
 */
async function handleStreamingText(streamText) {
  const cfg = getConfig();
  if (!cfg.general.enabled || !cfg.general.pregenEnabled || cfg.general.pureMode) return;
  const startTag = cfg.general.startTag;
  const endTag = cfg.general.endTag;
  if (!startTag || !endTag) return;
  if (typeof streamText !== 'string' || !streamText.includes(startTag) || !streamText.includes(endTag)) return;

  const safeText = stripProtectedTagBlocks(streamText, cfg);
  const streamMatches = findSafeTagMatches(safeText, startTag, endTag);
  for (const blk of streamMatches) {
    const tag = normalizeTagForKey(blk.content);
    if (!tag) continue;
    const md5Key = computeTagMd5(tag);
    if (pregenTriggeredMd5.has(md5Key)) continue;
    pregenTriggeredMd5.add(md5Key);

    const cached = await getCachedImageByTag(md5Key);
    if (cached) continue;
    if (isTagGenerating(tag)) continue;

    generateImageWithNovelAI(tag, { messageText: safeText })
      .then(async () => {
        // 若流式已经结束，立刻刷新已有槽位或扫描最新楼层替换成图；若仍在流式输出中，先留在缓存里等输出完再替换
        if (!isStreamingNow()) {
          const updated = await refreshSlotsByMd5(md5Key);
          if (updated === 0) {
            scanAllMessages({ forceRehydrate: true, allowAutoGenerate: false }).catch(() => {});
          }
        }
      })
      .catch((err) => {
        pregenTriggeredMd5.delete(md5Key);
        if (!isStreamingNow()) {
          refreshSlotsByMd5(md5Key, { error: err?.message || '生图失败' }).catch(() => {});
        }
      });
  }
}

async function handleExternalAutoOnMessageReceived() {
  const cfg = getConfig();
  if (
    !cfg.general.enabled ||
    cfg.general.pureMode ||
    cfg.general.insertMode !== 'external' ||
    !cfg.assistant?.autoWriteOnMessage
  ) {
    return;
  }
  const mesList = Array.from(document.querySelectorAll('.mes_text')).filter((el) => !isUserMessageTextEl(el));
  const latest = mesList[mesList.length - 1];
  if (!latest || autoExtProcessedMessages.has(latest)) return;
  if (latest.querySelector('.hm-slot-wrap')) return;
  autoExtProcessedMessages.add(latest);
  const btn = latest.querySelector('.hm-ext-bar .hm-gen-btn');
  await runExternalAssistantForMessage(latest, btn);
}

function isHuimengOwnedNode(node) {
  if (!node) return false;
  const el = node.nodeType === 1 ? node : node.parentElement;
  if (!el || typeof el.closest !== 'function') return false;
  return Boolean(
    el.closest(
      '.hm-slot-wrap, .hm-slot-gen-btn, .hm-slot-status, .hm-slot-retry-btn, .hm-collapse-pill, .hm-ext-bar, .hm-pop-menu, .hm-pop-backdrop, .hm-modal-backdrop, #huimeng-root, #huimeng-fab-btn, .hm-toast-stack'
    )
  );
}

function hasExternalChatMutation(mutations) {
  for (const m of mutations) {
    if (isHuimengOwnedNode(m.target)) continue;
    if (m.addedNodes && m.addedNodes.length > 0) {
      for (const n of m.addedNodes) {
        if (!isHuimengOwnedNode(n)) return true;
      }
      continue;
    }
    if (m.removedNodes && m.removedNodes.length > 0) {
      for (const n of m.removedNodes) {
        if (!isHuimengOwnedNode(n)) return true;
      }
      continue;
    }
  }
  return false;
}

// 严格防抖：短时间内多次消息渲染/DOM 变化合并为一次扫描（保留更强选项不丢失）
function scheduleScanGlobal(delay = 220, opts = undefined) {
  pendingScheduledScanOpts = mergeScanOptions(pendingScheduledScanOpts, opts);
  if (scanDebounceTimer) clearTimeout(scanDebounceTimer);
  scanDebounceTimer = setTimeout(() => {
    scanDebounceTimer = null;
    const runOpts = pendingScheduledScanOpts || {};
    pendingScheduledScanOpts = null;
    scanAllMessages(runOpts).catch((e) => console.warn('[绘梦] 扫描消息异常:', e));
  }, delay);
}

function scheduleSingleMessageScan(mesId, delay = 120, { forceRehydrate = true } = {}) {
  setTimeout(() => {
    if (isStreamingNow()) return;
    const el = findMesTextById(mesId);
    if (el) {
      scanSingleMessageElement(el, { forceRehydrate, allowAutoGenerate: false }).catch(() => {});
    } else {
      scheduleScanGlobal(60, { forceRehydrate, allowAutoGenerate: false });
    }
  }, delay);
}

// 自动挂载/重挂聊天容器监听器（兼容酒馆启动慢导致 #chat 延后挂载或重建）
function ensureChatObserver() {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
  const chatRoot = document.querySelector('#chat') || document.querySelector('#hm-preview-chat');
  if (!chatRoot) return;
  if (mutationObserver && observedChatRoot === chatRoot) return;
  if (mutationObserver) {
    try {
      mutationObserver.disconnect();
    } catch {
      // 忽略
    }
  }
  observedChatRoot = chatRoot;
  mutationObserver = new MutationObserver((mutations) => {
    if (!getConfig().general.enabled) return;
    // 流式输出期间完全不动 DOM，杜绝和酒馆流式渲染互相覆盖导致闪烁抖动
    if (isStreamingNow()) return;
    // 忽略绘梦自身插入/更新的节点，彻底斩断 DOM 变更反馈死循环
    if (!hasExternalChatMutation(mutations)) return;
    for (const m of mutations) {
      const targetEl = m.target?.nodeType === 1 ? m.target : m.target?.parentElement;
      const mesText = targetEl?.closest?.('.mes_text');
      if (mesText) {
        scannedMesElements.delete(mesText);
        scannedMesMeta.delete(mesText);
      }
    }
    scheduleScanGlobal(220, { allowAutoGenerate: false });
  });
  mutationObserver.observe(chatRoot, { childList: true, subtree: true });
}

export function startChatRunner() {
  const ctx = getStContext();
  const { eventSource, eventTypes } = ctx;

  if (typeof document !== 'undefined') {
    ensureDocEventDelegation(document);
    syncPureModeDomState(getConfig());
  }

  const endStreamingForFreshAiReply = (preferredMesId = null) => {
    clearStreamPregenThrottle();
    streamingUntil = 0;
    generationActiveForAutoGen = false;
    setTimeout(() => {
      if (isStreamingNow()) return;
      const latestAiEl = resolveLatestAiMessageTextEl(preferredMesId);
      scheduleScanGlobal(80, {
        allowAutoGenerate: Boolean(latestAiEl),
        autoGenTargetEl: latestAiEl,
      });
    }, 100);
  };

  if (eventSource && typeof eventSource.on === 'function') {
    if (eventTypes.GENERATION_STARTED) {
      eventSource.on(eventTypes.GENERATION_STARTED, () => {
        clearStreamPregenThrottle();
        streamingUntil = Date.now() + 8000;
        generationActiveForAutoGen = true;
      });
    }
    if (eventTypes.GENERATION_ENDED) {
      eventSource.on(eventTypes.GENERATION_ENDED, () => {
        clearStreamPregenThrottle();
        if (generationActiveForAutoGen) {
          endStreamingForFreshAiReply(null);
        } else {
          streamingUntil = 0;
          scheduleScanGlobal(160, { allowAutoGenerate: false });
        }
      });
    }
    if (eventTypes.GENERATION_STOPPED) {
      eventSource.on(eventTypes.GENERATION_STOPPED, () => {
        clearStreamPregenThrottle();
        streamingUntil = 0;
        generationActiveForAutoGen = false;
        scheduleScanGlobal(160, { allowAutoGenerate: false });
      });
    }
    eventSource.on(eventTypes.MESSAGE_RECEIVED, (mesId) => {
      endStreamingForFreshAiReply(mesId);
      setTimeout(() => {
        handleExternalAutoOnMessageReceived().catch(() => {});
      }, 360);
    });
    eventSource.on(eventTypes.MESSAGE_RENDERED, (mesId) => {
      if (isStreamingNow()) return;
      const el = findMesTextById(mesId);
      if (el) {
        if (isElementNearViewport(el, LAZY_VIEWPORT_BUFFER_PX)) {
          scanSingleMessageElement(el, { forceRehydrate: false, allowAutoGenerate: false }).catch(() => {});
        } else {
          observeMesForLazyScan(el);
        }
      } else {
        scheduleScanGlobal(180, { allowAutoGenerate: false });
      }
    });
    eventSource.on(eventTypes.MESSAGE_EDITED, (mesId) => {
      streamingUntil = 0;
      scheduleSingleMessageScan(mesId, 120, { forceRehydrate: true });
    });
    eventSource.on(eventTypes.MESSAGE_SWIPED, (mesId) => {
      streamingUntil = 0;
      scheduleSingleMessageScan(mesId, 140, { forceRehydrate: true });
    });
    const triggerReloadScans = () => {
      scheduleScanGlobal(180, { forceRehydrate: false, allowAutoGenerate: false });
      // 长聊天记录在移动端 DOM 挂载较慢时，追加一次视口懒加载补扫（已扫描楼层 O(1) 跳过，绝不误触发自动生图）
      setTimeout(() => {
        if (!isStreamingNow()) {
          scanAllMessages({ forceRehydrate: false, allowAutoGenerate: false }).catch(() => {});
        }
      }, 950);
    };
    const onChatHistoryReload = () => {
      clearStreamPregenThrottle();
      streamingUntil = 0;
      generationActiveForAutoGen = false;
      pregenTriggeredMd5.clear();
      autoGenTriggeredMd5.clear();
      closeActiveImageMenu();
      resetLazyMesObserver();
      ensureChatObserver();
      if (!getConfig().general?.legacyCompatScan || isLegacyStegoReady()) {
        triggerReloadScans();
      } else {
        loadLegacyStegoStorage()
          .then(triggerReloadScans)
          .catch(triggerReloadScans);
      }
    };
    eventSource.on(eventTypes.CHAT_CHANGED, onChatHistoryReload);
    if (eventTypes.CHAT_LOADED) {
      eventSource.on(eventTypes.CHAT_LOADED, onChatHistoryReload);
    }
    if (eventTypes.MORE_MESSAGES_LOADED) {
      eventSource.on(eventTypes.MORE_MESSAGES_LOADED, () => {
        streamingUntil = 0;
        scheduleScanGlobal(160, { forceRehydrate: false, allowAutoGenerate: false });
      });
    }
    if (eventTypes.STREAM_TOKEN_RECEIVED) {
      eventSource.on(eventTypes.STREAM_TOKEN_RECEIVED, (text) => {
        // 标记正在流式输出：期间绝不改动消息 DOM，彻底杜绝屏幕闪动/抖动
        streamingUntil = Date.now() + 2000;
        generationActiveForAutoGen = true;
        scheduleStreamingTextCheck(typeof text === 'string' ? text : text?.text || '');
      });
    }
  }

  onConfigChange((nextCfg, reason) => {
    if (
      reason === 'pure-mode' ||
      reason === 'display' ||
      reason === 'toggle' ||
      reason === 'compat' ||
      reason === 'import' ||
      reason === 'legacy-import'
    ) {
      syncPureModeDomState(nextCfg);
    }
    if (reason === 'display' || reason === 'import' || reason === 'legacy-import') {
      refreshAllRenderedSlotsDisplay();
    }
    if (
      reason === 'tags' ||
      reason === 'toggle' ||
      reason === 'insert-mode' ||
      reason === 'cleaner' ||
      reason === 'compat' ||
      reason === 'legacy-import'
    ) {
      scannedMesElements = new WeakSet();
      scannedMesMeta = new WeakMap();
      if (nextCfg?.general?.legacyCompatScan && !isLegacyStegoReady()) {
        loadLegacyStegoStorage()
          .finally(() => scheduleScanGlobal(140, { forceRehydrate: true, allowAutoGenerate: false }));
      } else {
        scheduleScanGlobal(180, { forceRehydrate: reason === 'compat' || reason === 'legacy-import', allowAutoGenerate: false });
      }
    }
  });

  // 低频兜底检查（12 秒且仅在页面可见且非流式期间运行，已扫描且未变动的楼层 O(1) 零重排跳过）
  if (!scanIntervalId) {
    scanIntervalId = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (isStreamingNow()) return;
      if (getConfig().general.enabled && !isScanningMessages) {
        scanAllMessages({ allowAutoGenerate: false }).catch(() => {});
      }
    }, 12000);
  }

  ensureChatObserver();
  scheduleScanGlobal(120, { allowAutoGenerate: false });
}
