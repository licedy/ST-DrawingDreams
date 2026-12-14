/**
 * 「绘梦」聊天消息与同源 iframe 扫描渲染引擎
 * - 参考原版 /index.js L57307-57890：扫描 .mes_text 与同源 iframe 中的 startTag ... endTag
 * - 支持流式预生成、缓存秒出、多图历史版本切换、自动/手动生成
 * - 支持对齐（左/中/右）、比例（100%/75%/50%/25%）、默认折叠展开、单击全屏预览、双击直接重画
 */

import { getStContext } from './stBridge.js';
import { getConfig, onConfigChange } from './config.js';
import {
  normalizeTagForKey,
  computeTagMd5,
  getCachedImageByTag,
  setActiveImageIndex,
} from './storage.js';
import { generateImageWithNovelAI, isTagGenerating } from './novelai.js';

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
  margin: 10px 0;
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
  min-height: 40px;
  padding: 8px 16px;
  border-radius: 10px;
  border: 1px solid rgba(255,255,255,0.14);
  background: #23262d;
  color: #f3f4f6;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.16s ease, border-color 0.16s ease, transform 0.12s ease;
}
.hm-gen-btn:hover { background: #2c303a; border-color: rgba(224,108,78,0.65); }
.hm-gen-btn:active { transform: scale(0.98); }
.hm-gen-btn[disabled] { opacity: 0.65; cursor: wait; }
.hm-collapse-bar {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  padding: 6px 12px;
  border-radius: 9px;
  border: 1px solid rgba(255,255,255,0.1);
  background: rgba(27,29,34,0.88);
  color: #d1d5db;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
  width: fit-content;
}
.hm-collapse-bar:hover { border-color: rgba(224,108,78,0.55); color: #f9fafb; }
.hm-img-frame {
  position: relative;
  border-radius: 12px;
  overflow: hidden;
  border: 1px solid rgba(255,255,255,0.08);
  background: #141519;
  line-height: 0;
}
.hm-img-frame img {
  display: block;
  width: 100%;
  height: auto;
  max-height: 78vh;
  object-fit: contain;
  cursor: zoom-in;
  user-select: none;
  -webkit-user-drag: none;
}
.hm-img-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  background: #1b1d22;
  border-top: 1px solid rgba(255,255,255,0.06);
  font-size: 12px;
  color: #9ca3af;
}
.hm-img-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.hm-mini-btn {
  min-height: 30px;
  min-width: 30px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid rgba(255,255,255,0.08);
  background: #23262d;
  color: #e5e7eb;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}
.hm-mini-btn:hover { background: #2e323c; border-color: rgba(224,108,78,0.55); }
.hm-img-ver {
  font-variant-numeric: tabular-nums;
  padding: 0 4px;
  color: #d1d5db;
}
.hm-slot-err {
  font-size: 12px;
  color: #f87171;
  line-height: 1.45;
  max-width: 100%;
  word-break: break-word;
}
`;

let scanIntervalId = null;
let mutationObserver = null;
let onPreviewRequest = null;
let onNotifyRequest = null;
const pregenTriggeredMd5 = new Set();
const autoGenTriggeredSlots = new WeakSet();

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function injectSlotStyleToDoc(doc) {
  if (!doc || !doc.head) return;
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

export function setChatRunnerCallbacks({ onPreview, onNotify } = {}) {
  onPreviewRequest = onPreview || null;
  onNotifyRequest = onNotify || null;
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

function renderSlotContent(wrapEl, tag, md5Key, cached, options = {}) {
  const doc = wrapEl.ownerDocument || document;
  const cfg = getConfig();
  applyDisplayPrefsToSlot(wrapEl, cfg);

  const card = wrapEl.querySelector('.hm-slot-card');
  if (!card) return;
  card.innerHTML = '';

  const isLoading = Boolean(options.loading) || isTagGenerating(tag);
  const errorText = options.error || '';

  // 尚未出图：显示按钮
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

  // 已有缓存图：支持折叠/展开
  const collapsed = wrapEl.dataset.hmCollapsed === 'true';

  if (cfg.general.collapseByDefault || wrapEl.dataset.hmCollapsed !== undefined) {
    const toggleBtn = doc.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'hm-collapse-bar';
    toggleBtn.textContent = collapsed
      ? `展开插图（共 ${cached.total} 张）`
      : '收起插图';
    toggleBtn.addEventListener('click', () => {
      wrapEl.dataset.hmCollapsed = collapsed ? 'false' : 'true';
      renderSlotContent(wrapEl, tag, md5Key, cached, options);
    });
    card.appendChild(toggleBtn);
  }

  if (collapsed) return;

  const frame = doc.createElement('div');
  frame.className = 'hm-img-frame';

  const img = doc.createElement('img');
  img.src = cached.src;
  img.alt = '绘梦插图';
  img.loading = 'lazy';
  img.referrerPolicy = 'no-referrer';

  // 单击全屏预览 & 双击直接重画（防冲突）
  let clickTimer = null;
  img.addEventListener('click', () => {
    const latestCfg = getConfig();
    if (!latestCfg.general.clickToPreview) return;
    if (clickTimer) clearTimeout(clickTimer);
    const delay = latestCfg.general.dblClickRegen ? 230 : 0;
    clickTimer = setTimeout(() => {
      clickTimer = null;
      if (typeof onPreviewRequest === 'function') {
        onPreviewRequest({
          src: cached.src,
          rawTag: tag,
          md5: md5Key,
          entry: cached.entry,
          index: cached.index,
          total: cached.total,
        });
      }
    }, delay);
  });

  img.addEventListener('dblclick', (e) => {
    const latestCfg = getConfig();
    if (!latestCfg.general.dblClickRegen) return;
    e.preventDefault();
    if (clickTimer) {
      clearTimeout(clickTimer);
      clickTimer = null;
    }
    triggerSlotGenerate(wrapEl, tag, md5Key);
  });

  frame.appendChild(img);

  // 底部工具条（多版本切换 + 重画按钮）
  const toolbar = doc.createElement('div');
  toolbar.className = 'hm-img-toolbar';

  const leftBox = doc.createElement('div');
  leftBox.className = 'hm-img-actions';

  if (cached.total > 1) {
    const prevBtn = doc.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'hm-mini-btn';
    prevBtn.textContent = '‹';
    prevBtn.title = '上一张历史图';
    prevBtn.addEventListener('click', async () => {
      const next = await setActiveImageIndex(md5Key, cached.index - 1);
      if (next) renderSlotContent(wrapEl, tag, md5Key, next);
    });

    const ver = doc.createElement('span');
    ver.className = 'hm-img-ver';
    ver.textContent = `${cached.index + 1}/${cached.total}`;

    const nextBtn = doc.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'hm-mini-btn';
    nextBtn.textContent = '›';
    nextBtn.title = '下一张历史图';
    nextBtn.addEventListener('click', async () => {
      const next = await setActiveImageIndex(md5Key, cached.index + 1);
      if (next) renderSlotContent(wrapEl, tag, md5Key, next);
    });

    leftBox.append(prevBtn, ver, nextBtn);
  } else {
    const hint = doc.createElement('span');
    hint.textContent = cached.entry?.source === 'legacy-server' ? '旧版缓存' : '已缓存';
    leftBox.appendChild(hint);
  }

  const rightBox = doc.createElement('div');
  rightBox.className = 'hm-img-actions';

  const regenBtn = doc.createElement('button');
  regenBtn.type = 'button';
  regenBtn.className = 'hm-mini-btn';
  regenBtn.disabled = isLoading;
  regenBtn.textContent = isLoading ? '绘制中...' : '重画';
  regenBtn.addEventListener('click', () => triggerSlotGenerate(wrapEl, tag, md5Key));
  rightBox.appendChild(regenBtn);

  toolbar.append(leftBox, rightBox);
  frame.appendChild(toolbar);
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
    const res = await generateImageWithNovelAI(tag);
    // 生成完成后自动展开展示最新图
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

async function hydrateSlot(wrapEl) {
  const tag = wrapEl.dataset.hmTag || '';
  const md5Key = wrapEl.dataset.hmMd5 || computeTagMd5(tag);
  const cfg = getConfig();

  const cached = await getCachedImageByTag(md5Key);
  if (cached) {
    if (wrapEl.dataset.hmCollapsed === undefined && cfg.general.collapseByDefault) {
      wrapEl.dataset.hmCollapsed = 'true';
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
 * 扫描单个容器元素内的 startTag ... endTag 并替换为插图槽位
 */
export async function scanElementForImageTags(rootElement) {
  const cfg = getConfig();
  if (!cfg.general.enabled || !rootElement) return 0;
  const pattern = buildTagPattern(cfg);
  if (!pattern) return 0;

  const doc = rootElement.ownerDocument || document;
  injectSlotStyleToDoc(doc);

  // 已有未出图槽位尝试再次挂载（例如流式预生成刚完成）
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
      if (parent.closest('.hm-slot-wrap, .image-tag-button, .st-chatu8-image-span')) {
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

  const matches = [];
  let m;
  while ((m = pattern.exec(logicalText)) !== null) {
    matches.push({
      content: m[1],
      startIndex: m.index,
      endIndex: m.index + m[0].length,
    });
  }
  if (matches.length === 0) return 0;

  let replacedCount = 0;

  // 倒序替换，避免偏移失效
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
 * 扫描页面所有 .mes_text 与同源 iframe
 */
export async function scanAllMessages() {
  const cfg = getConfig();
  if (!cfg.general.enabled) return;

  // 1) 主文档中的酒馆消息节点与本地预览消息节点
  const mesList = document.querySelectorAll('.mes_text');
  for (const el of mesList) {
    await scanElementForImageTags(el);
  }

  // 2) 同源 iframe（例如角色前端卡）
  const iframes = document.querySelectorAll('iframe');
  for (const iframe of iframes) {
    try {
      const iframeDoc = iframe.contentDocument;
      if (!iframeDoc || !iframeDoc.body) continue;
      const rect = iframe.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      await scanElementForImageTags(iframeDoc.body);
    } catch {
      // 跨域 iframe 静默跳过
    }
  }
}

/**
 * 流式预生成：收到新流式文本时检查是否已有闭合标记，有则提前排队生图
 */
async function handleStreamingText(streamText) {
  const cfg = getConfig();
  if (!cfg.general.enabled || !cfg.general.pregenEnabled) return;
  if (typeof streamText !== 'string' || !streamText.includes(cfg.general.startTag)) return;

  const pattern = buildTagPattern(cfg);
  if (!pattern) return;

  let m;
  while ((m = pattern.exec(streamText)) !== null) {
    const tag = normalizeTagForKey(m[1]);
    if (!tag) continue;
    const md5Key = computeTagMd5(tag);
    if (pregenTriggeredMd5.has(md5Key)) continue;
    pregenTriggeredMd5.add(md5Key);

    const cached = await getCachedImageByTag(md5Key);
    if (cached) continue;
    if (isTagGenerating(tag)) continue;

    generateImageWithNovelAI(tag)
      .then(() => scanAllMessages())
      .catch(() => {
        pregenTriggeredMd5.delete(md5Key);
      });
  }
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
    eventSource.on(eventTypes.MESSAGE_RECEIVED, scheduleScan);
    eventSource.on(eventTypes.MESSAGE_RENDERED, scheduleScan);
    eventSource.on(eventTypes.MESSAGE_EDITED, scheduleScan);
    eventSource.on(eventTypes.MESSAGE_SWIPED, scheduleScan);
    eventSource.on(eventTypes.CHAT_CHANGED, () => {
      pregenTriggeredMd5.clear();
      scheduleScan();
    });
    if (eventTypes.STREAM_TOKEN_RECEIVED) {
      eventSource.on(eventTypes.STREAM_TOKEN_RECEIVED, (text) => {
        handleStreamingText(typeof text === 'string' ? text : text?.text || '');
      });
    }
  }

  // 监听配置变化实时刷新已渲染图片样式
  onConfigChange((_cfg, reason) => {
    if (reason === 'display' || reason === 'import' || reason === 'legacy-import') {
      refreshAllRenderedSlotsDisplay();
    }
    if (reason === 'tags' || reason === 'toggle') {
      scheduleScan();
    }
  });

  // 兜底轻量轮询（应对酒馆非标准前端动态渲染）
  if (!scanIntervalId) {
    scanIntervalId = setInterval(() => {
      if (getConfig().general.enabled) {
        scanAllMessages().catch(() => {});
      }
    }, 3500);
  }

  // 监听 #chat 容器 DOM 新增
  const chatRoot = document.querySelector('#chat') || document.querySelector('#hm-preview-chat');
  if (chatRoot && typeof MutationObserver !== 'undefined' && !mutationObserver) {
    mutationObserver = new MutationObserver(() => {
      if (getConfig().general.enabled) scheduleScan();
    });
    mutationObserver.observe(chatRoot, { childList: true, subtree: true });
  }

  scheduleScan();
}
