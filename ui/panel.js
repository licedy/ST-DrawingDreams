/**
 * 「绘梦」6 页紧凑自适应主面板 + 全屏灯箱 + Toast
 * 360px 窄屏无横向溢出，全部大白话中文 + 简短提示，杜绝 window.alert/confirm/prompt
 */

import {
  getConfig,
  saveConfig,
  onConfigChange,
  setPureMode,
  togglePureMode,
  createDefaultNaiProfile,
  getActiveNaiProfile,
  getActiveStylePreset,
  getStorageCompressionMode,
  normalizeStyleVibeOverride,
  STYLE_ALL_GROUP,
  STYLE_FAV_GROUP,
  ensureStyleGroups,
  getStylePresetNamesByGroup,
  getFavoriteStylePresetNames,
  toggleStyleFavorite,
  renameObjectKeyInPlace,
  renameStyleGroupInConfig,
  renameStylePresetInConfig,
  exportConfigJson,
  exportFullConfigBundleJson,
  importConfigJson,
  getLegacyChatu8Settings,
  importFromLegacyChatu8,
  clearGenLogs,
  isPresetDirty,
  commitPresetSnapshot,
  syncPresetBaselineOnly,
  revertPresetDraft,
  renamePresetBaseline,
  deletePresetBaseline,
  syncPresetAssetFieldToBaseline,
  syncStyleGroupRenameToBaseline,
} from '../core/config.js';
import {
  NAI_MODELS,
  NAI_SAMPLERS,
  NAI_SCHEDULES,
  NAI_V5_SCHEDULES,
  NAI_UCP_PRESETS,
  NAI_SIZE_PRESETS,
  testNovelAIConnection,
} from '../core/novelai.js';
import { getStContext } from '../core/stBridge.js';
import {
  listAllCachedImages,
  getStorageStats,
  resolveImageDataUrl,
  peekImageDataUrlSync,
  pruneCacheOlderThanDays,
  formatBytes,
  loadLegacyStegoStorage,
  filterItemsByCurrentCharacter,
  isAuditGalleryItem,
  deleteCachedImageWithUndo,
  deleteCachedImagesBatch,
  restoreDeletedImages,
  migrateBrowserGalleryToServer,
} from '../core/storage.js';
import { createZipBlob, base64ToUint8 } from '../core/zip.js';
import { sanitizeImageToCleanPngBlob } from '../core/sanitizer.js';
import {
  saveConfigImage,
  getConfigImage,
  peekConfigImageSync,
  deleteConfigImage,
  ensureVibeStore,
} from '../core/references.js';
import { scanAllMessages } from '../core/chatRunner.js';
import { syncHuimengTheme } from './themeSync.js';
import { openImageViewerModal } from './imageViewerModal.js';
import { openPresetAuditModal } from './presetAuditModal.js';
import { shieldOverlayElement } from './overlayShield.js';
import { renderHelpBtn } from './helpTip.js';
import { bindCollapsibleSections } from './collapsible.js';
import {
  closeActiveDropdown,
  bindScrollableMemory,
  hasRememberedScroll,
  getRememberedScroll,
  setRememberedScroll,
  preserveScrollOnRender,
} from './dropdownMemory.js';
import { renderCharactersTab } from './tabs/characters.js';
import { renderAssistantTab } from './tabs/assistant.js';
import { renderStudioExtras } from './tabs/studioExtras.js';
import { HUIMENG_VERSION } from '../core/version.js';

const TABS = [
  { id: 'general', short: '总控', full: '总控与出图' },
  { id: 'studio', short: '画室', full: '画室参数' },
  { id: 'gallery', short: '图库', full: '图库与缓存' },
  { id: 'logs', short: '记录', full: '记录与备份' },
  { id: 'characters', short: '角色', full: '角色与换装' },
  { id: 'assistant', short: '副AI', full: '副 AI 与清洗' },
];

const SYNC_MIN_VIEWPORT_WIDTH = 860;
const SYNC_MIN_DOCK_WIDTH = 340;
const SYNC_MAX_DOCK_WIDTH = 720;
const SYNC_DEFAULT_DOCK_WIDTH = 440;
const SYNC_MIN_CHAT_WIDTH = 360;

let toastStack = null;
let undoSeq = 0;
const undoSession = {
  el: null,
  entries: [],
  timerId: null,
  busy: false,
  ttlMs: 8000,
};

function ensureToastStack() {
  if (!toastStack || !toastStack.isConnected) {
    toastStack = document.createElement('div');
    toastStack.className = 'hm-toast-stack';
    const viewerStage = document.querySelector('#huimeng-image-viewer #hm-v-stage');
    if (viewerStage) {
      toastStack.classList.add('is-in-viewer-stage');
      viewerStage.appendChild(toastStack);
    } else {
      document.body.appendChild(toastStack);
    }
  }
  return toastStack;
}

function createPreviewUrlFromBytes(bytes) {
  if (!bytes || !(bytes instanceof Uint8Array) || bytes.length < 8) return '';
  let mime = 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    mime = 'image/jpeg';
  } else if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
    mime = 'image/webp';
  }
  try {
    return URL.createObjectURL(new Blob([bytes], { type: mime }));
  } catch {
    return '';
  }
}

function revokeUndoEntryUrl(entry) {
  if (entry?.previewUrl) {
    try {
      URL.revokeObjectURL(entry.previewUrl);
    } catch {
      // ignore
    }
    entry.previewUrl = '';
  }
}

function clearUndoSession() {
  if (undoSession.timerId) {
    clearTimeout(undoSession.timerId);
    undoSession.timerId = null;
  }
  for (const entry of undoSession.entries) {
    revokeUndoEntryUrl(entry);
  }
  undoSession.entries = [];
  undoSession.busy = false;
  if (undoSession.el) {
    undoSession.el.remove();
    undoSession.el = null;
  }
}

function armUndoSessionTimer(ms = undoSession.ttlMs) {
  if (undoSession.timerId) {
    clearTimeout(undoSession.timerId);
    undoSession.timerId = null;
  }
  if (undoSession.entries.length === 0 || undoSession.busy) return;
  undoSession.timerId = setTimeout(() => {
    clearUndoSession();
  }, ms);
}

function renderUndoCapsule() {
  if (undoSession.entries.length === 0) {
    clearUndoSession();
    return;
  }
  const stack = ensureToastStack();
  if (!undoSession.el || !undoSession.el.isConnected) {
    const cap = document.createElement('div');
    cap.className = 'hm-undo-capsule';
    stack.prepend(cap);
    undoSession.el = cap;
  }

  const entries = undoSession.entries;
  const totalCount = entries.reduce((sum, item) => sum + (item.count || 1), 0);
  const maxThumbs = 4;
  const hiddenCount = Math.max(0, entries.length - maxThumbs);
  const visibleEntries = entries.slice(-maxThumbs);
  const disabledAttr = undoSession.busy ? ' disabled' : '';

  const thumbsHtml = visibleEntries
    .map((entry, idx) => {
      const isLatest = idx === visibleEntries.length - 1;
      const tipParts = ['点击单独恢复此图'];
      if (entry.badge) tipParts.push(`(${entry.badge})`);
      if (entry.hint) tipParts.push(`：${entry.hint}`);
      return `
        <button
          type="button"
          class="hm-undo-thumb-btn${isLatest ? ' is-latest' : ''}"
          data-undo-id="${escapeHtml(entry.id)}"
          title="${escapeHtml(tipParts.join(''))}"
          aria-label="${escapeHtml(tipParts.join(''))}"${disabledAttr}
        >
          ${
            entry.previewUrl
              ? `<img src="${escapeHtml(entry.previewUrl)}" alt="" />`
              : `<span class="hm-undo-thumb-fallback">图</span>`
          }
          <span class="hm-undo-thumb-undo-ico" aria-hidden="true">↩</span>
          ${entry.badge ? `<span class="hm-undo-thumb-tag">${escapeHtml(entry.badge)}</span>` : ''}
        </button>
      `;
    })
    .join('');

  undoSession.el.innerHTML = `
    <div class="hm-undo-thumbs">
      ${hiddenCount > 0 ? `<span class="hm-undo-more" title="更早删除的 ${hiddenCount} 项">+${hiddenCount}</span>` : ''}
      ${thumbsHtml}
    </div>
    ${
      entries.length === 1
        ? `
          <span class="hm-undo-text">${escapeHtml(entries[0].shortText || '已删')}</span>
          <button type="button" class="hm-undo-btn is-primary" data-undo-act="latest"${disabledAttr}>${
            undoSession.busy ? '恢复中' : '撤销'
          }</button>
        `
        : `
          <button type="button" class="hm-undo-btn" data-undo-act="latest" title="恢复刚删的上一张（最右侧缩略图）"${disabledAttr}>${
            undoSession.busy ? '恢复中' : '撤上张'
          }</button>
          <button type="button" class="hm-undo-btn is-primary" data-undo-act="all" title="一次性恢复全部已删图片"${disabledAttr}>全撤(${totalCount})</button>
        `
    }
    <button type="button" class="hm-undo-close" data-undo-act="close" title="关闭提示" aria-label="关闭"${disabledAttr}>×</button>
  `;

  undoSession.el.querySelectorAll('[data-undo-id]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      restoreUndoById(btn.dataset.undoId);
    });
  });

  undoSession.el.querySelector('[data-undo-act="latest"]')?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const last = undoSession.entries[undoSession.entries.length - 1];
    if (last) restoreUndoById(last.id);
  });

  undoSession.el.querySelector('[data-undo-act="all"]')?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    restoreAllUndoEntries();
  });

  undoSession.el.querySelector('[data-undo-act="close"]')?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    clearUndoSession();
  });
}

async function restoreUndoById(targetId) {
  if (undoSession.busy || !targetId) return;
  const idx = undoSession.entries.findIndex((x) => x.id === targetId);
  if (idx === -1) return;
  const entry = undoSession.entries[idx];
  undoSession.busy = true;
  if (undoSession.timerId) {
    clearTimeout(undoSession.timerId);
    undoSession.timerId = null;
  }
  renderUndoCapsule();
  try {
    const isLastRemaining = undoSession.entries.length === 1;
    await entry.onAction({ silent: !isLastRemaining });
  } finally {
    const removeIdx = undoSession.entries.findIndex((x) => x.id === targetId);
    if (removeIdx !== -1) {
      const [removed] = undoSession.entries.splice(removeIdx, 1);
      revokeUndoEntryUrl(removed);
    }
    undoSession.busy = false;
    if (undoSession.entries.length === 0) {
      clearUndoSession();
    } else {
      renderUndoCapsule();
      armUndoSessionTimer();
    }
  }
}

async function restoreAllUndoEntries() {
  if (undoSession.busy || undoSession.entries.length === 0) return;
  undoSession.busy = true;
  if (undoSession.timerId) {
    clearTimeout(undoSession.timerId);
    undoSession.timerId = null;
  }
  renderUndoCapsule();
  const toRestore = [...undoSession.entries].reverse();
  let restoredTotal = 0;
  try {
    for (const entry of toRestore) {
      try {
        await entry.onAction({ silent: true });
        restoredTotal += entry.count || 1;
      } catch {
        // 单项失败不阻塞其余恢复
      }
    }
  } finally {
    clearUndoSession();
    if (restoredTotal > 0) {
      showToast(`已恢复 ${restoredTotal} 张图片`, 'success', { durationMs: 1700 });
    }
  }
}

export function showToast(message, type = 'info', options = {}) {
  const stack = ensureToastStack();
  const {
    actionLabel = '',
    onAction = null,
    durationMs = 0,
    undoMeta = null,
  } = options && typeof options === 'object' ? options : {};

  if (undoMeta && typeof onAction === 'function') {
    const badge = String(undoMeta.badge || '').trim();
    const rawHint = String(undoMeta.hint || '')
      .replace(/^image###|###$/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    undoSession.entries.push({
      id: `undo_${Date.now()}_${++undoSeq}`,
      previewUrl: createPreviewUrlFromBytes(undoMeta.previewBytes),
      badge,
      hint: rawHint.slice(0, 42),
      shortText: badge ? `已删 ${badge}` : '已删',
      count: Math.max(1, Number(undoMeta.count) || 1),
      onAction,
    });
    if (undoSession.entries.length > 16) {
      const dropped = undoSession.entries.shift();
      revokeUndoEntryUrl(dropped);
    }
    undoSession.ttlMs = durationMs > 0 ? durationMs : 7500;
    renderUndoCapsule();
    armUndoSessionTimer(undoSession.ttlMs);
    return;
  }

  const el = document.createElement('div');
  el.className = `hm-toast ${type === 'success' ? 'is-success' : type === 'error' ? 'is-error' : ''}${actionLabel ? ' has-action' : ''}`;

  const msgSpan = document.createElement('span');
  msgSpan.className = 'hm-toast-msg';
  msgSpan.textContent = message;
  el.appendChild(msgSpan);

  let timerId = null;
  const dismiss = () => {
    if (timerId) {
      clearTimeout(timerId);
      timerId = null;
    }
    el.remove();
  };

  if (actionLabel && typeof onAction === 'function') {
    const actionBtn = document.createElement('button');
    actionBtn.type = 'button';
    actionBtn.className = 'hm-toast-action';
    actionBtn.textContent = actionLabel;
    actionBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      actionBtn.disabled = true;
      actionBtn.textContent = '恢复中...';
      try {
        await onAction();
      } finally {
        dismiss();
      }
    });
    el.appendChild(actionBtn);
  }

  stack.appendChild(el);
  const ttl = durationMs > 0 ? durationMs : actionLabel ? 7500 : 2600;
  timerId = setTimeout(dismiss, ttl);
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatTime(ts) {
  if (!ts) return '未知时间';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function compressPreviewFile(file, maxSide = 2048) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      // 手动上传的预览图在 3MB 以内直接原样无损保留，点开高清不糊
      if (file && typeof file.size === 'number' && file.size > 0 && file.size <= 3 * 1024 * 1024) {
        return resolve(dataUrl);
      }
      const img = new Image();
      img.onload = () => {
        try {
          const w = img.naturalWidth || img.width;
          const h = img.naturalHeight || img.height;
          if (!w || !h) return resolve(dataUrl);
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
            return resolve(webp.length < dataUrl.length ? webp : dataUrl);
          }
          const jpg = canvas.toDataURL('image/jpeg', 0.98);
          resolve(jpg.length < dataUrl.length ? jpg : dataUrl);
        } catch {
          resolve(dataUrl);
        }
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

function renderStarSvg(filled = false) {
  return `<svg class="hm-star-svg${filled ? ' is-filled' : ''}" viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M12 2.4l2.92 5.91 6.53.95-4.72 4.6 1.11 6.5L12 17.29l-5.84 3.07 1.11-6.5-4.72-4.6 6.53-.95L12 2.4z"/></svg>`;
}

function getGalleryItemKey(item) {
  if (!item) return '';
  return `${item.source || 'db'}:${item.md5 || ''}:${item.uuid || item.path || item.date || ''}`;
}

export function createHuimengPanel({ mountTarget = null, embedded = false, onFabVisibilityChange = null } = {}) {
  let activeTab = 'general';
  let keyVisible = false;
  let connState = null; // { ok, text }
  let inlineMode = null; // null | 'new-profile' | 'ren-profile' | 'new-sgroup' | 'ren-sgroup' | 'new-style' | 'ren-style' | 'confirm-prune' | 'confirm-batch-delete' | 'confirm-clear-logs'
  let sgroupRenameTarget = '';
  let pendingPruneDays = null;
  let galleryItems = [];
  let galleryStats = { totalCount: 0, dbCount: 0, serverCount: 0, legacyServerCount: 0, totalBytes: 0 };
  let galleryLoading = false;
  let galleryFilter = 'all'; // 'all' | 'current'
  let gallerySourceFilter = 'all'; // 'all' | 'db' | 'server' | 'legacy-server'
  let gallerySort = 'newest'; // 'newest' | 'oldest' | 'largest'
  let gallerySearch = '';
  let galleryPage = 1;
  let galleryPageSize = 24;
  let gallerySelectMode = false;
  let galleryPacking = false;
  let galleryDeleting = false;
  let lastCustomVibeAddIdx = 0;
  let suppressContentScrollRecord = false;
  const selectedGalleryKeys = new Set();

  if (!embedded) {
    (mountTarget || document.body).querySelectorAll('#huimeng-root').forEach((el) => el.remove());
  }

  // 创建主容器
  const backdrop = document.createElement('div');
  backdrop.id = 'huimeng-root';
  backdrop.className = `hm-backdrop${embedded ? ' is-embedded is-open' : ''}`;

  backdrop.innerHTML = `
    <div class="hm-panel" role="dialog" aria-label="绘梦设置面板">
      <div class="hm-header">
        <div class="hm-brand">
          <div class="hm-brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 3a9 9 0 0 0-9 9c0 4.97 4.03 9 9 9a2.5 2.5 0 0 0 2.5-2.5c0-.64-.24-1.22-.64-1.66a1.5 1.5 0 0 1 1.12-2.5H17a4 4 0 0 0 4-4c0-4.05-3.8-7.34-9-7.34Z"/>
            </svg>
          </div>
          <span class="hm-brand-title">绘梦</span>
          <span class="hm-brand-ver" title="当前插件版本（与 manifest.json 同步）">v${HUIMENG_VERSION}</span>
        </div>
        <div class="hm-header-actions">
          <button
            type="button"
            class="hm-header-pure-btn"
            data-action="toggle-pure-mode"
            aria-pressed="false"
            title="纯净模式：一键彻底屏蔽所有插图、折叠条与生图按钮"
          >
            <svg class="hm-header-pure-icon" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7Z"/>
              <circle cx="12" cy="12" r="3"/>
            </svg>
            <span class="hm-header-pure-label">纯净模式</span>
          </button>
          ${
            embedded
              ? ''
              : `
                <button
                  type="button"
                  class="hm-icon-btn hm-sync-flip-btn"
                  data-action="flip-sync-side"
                  aria-label="切换停靠侧"
                  title="切换到右侧停靠"
                  hidden
                >
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <rect x="3" y="4" width="18" height="16" rx="2"/>
                    <line x1="14" y1="4" x2="14" y2="20"/>
                    <path d="M9 12H6m0 0 2-2m-2 2 2 2"/>
                  </svg>
                </button>
                <button
                  type="button"
                  class="hm-header-mode-btn"
                  data-action="toggle-sync-mode"
                  aria-pressed="false"
                  title="开启双栏同步分屏（边看聊天生图边调参数）"
                >
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <rect x="3" y="4" width="18" height="16" rx="2"/>
                    <line x1="10" y1="4" x2="10" y2="20"/>
                  </svg>
                  <span class="hm-header-mode-label">同步分屏</span>
                </button>
                <button type="button" class="hm-icon-btn" data-action="close-panel" aria-label="关闭面板" title="关闭面板">✕</button>
              `
          }
        </div>
      </div>
      <div class="hm-shell">
        <nav class="hm-nav" aria-label="功能分区"></nav>
        <main class="hm-content"></main>
      </div>
      ${
        embedded
          ? ''
          : `<div class="hm-dock-resizer" data-action="dock-resizer" role="separator" aria-orientation="vertical" aria-label="拖动调整同步分屏宽度（双击恢复默认）" title="拖动调整宽度（双击恢复默认）"></div>`
      }
    </div>
  `;

  (mountTarget || document.body).appendChild(backdrop);
  if (!embedded) {
    shieldOverlayElement(backdrop, { autoFocus: false });
  }
  syncHuimengTheme(backdrop);

  const navEl = backdrop.querySelector('.hm-nav');
  const contentEl = backdrop.querySelector('.hm-content');

  contentEl.addEventListener(
    'scroll',
    () => {
      if (suppressContentScrollRecord || contentEl.dataset.hmSuppressScroll === '1') return;
      setRememberedScroll(`panel_tab:${activeTab}`, contentEl.scrollTop);
    },
    { passive: true }
  );

  function runTabRenderPreservingScroll(tabId, renderFn) {
    const scrollKey = contentEl.dataset.hmActiveTab === tabId ? `panel_tab:${tabId}` : '';
    return preserveScrollOnRender(contentEl, renderFn, scrollKey);
  }

  function openLightbox(payload = {}) {
    openImageViewerModal({
      ...payload,
      quickDelete: payload.quickDelete ?? Boolean(getConfig().storage?.quickDelete),
      showToast,
      onDeleted: (deletedEntry) => {
        if (typeof payload.onDeleted === 'function') payload.onDeleted(deletedEntry);
        if (activeTab === 'gallery') {
          if (deletedEntry) {
            const delKey = getGalleryItemKey(deletedEntry);
            galleryItems = galleryItems.filter((it) => getGalleryItemKey(it) !== delKey);
            selectedGalleryKeys.delete(delKey);
            galleryStats.totalCount = Math.max(0, galleryStats.totalCount - 1);
            if (deletedEntry.source === 'db' || deletedEntry.source === 'legacy-db') {
              galleryStats.dbCount = Math.max(0, galleryStats.dbCount - 1);
            } else if (deletedEntry.source === 'server') {
              galleryStats.serverCount = Math.max(0, galleryStats.serverCount - 1);
            }
            galleryStats.totalBytes = Math.max(0, galleryStats.totalBytes - (Number(deletedEntry.size) || 0));
            renderGalleryPageShell();
          } else {
            loadGalleryAndRender();
          }
        }
      },
      onRestored: (restoredEntries) => {
        if (typeof payload.onRestored === 'function') payload.onRestored(restoredEntries);
        if (activeTab === 'gallery') {
          loadGalleryAndRender();
        }
      },
    });
  }

  const headerPureBtn = backdrop.querySelector('[data-action="toggle-pure-mode"]');
  const syncModeBtn = backdrop.querySelector('[data-action="toggle-sync-mode"]');
  const syncFlipBtn = backdrop.querySelector('[data-action="flip-sync-side"]');
  const dockResizerEl = backdrop.querySelector('[data-action="dock-resizer"]');

  function updateHeaderPureButton(cfg = getConfig()) {
    if (!headerPureBtn) return;
    const isPure = Boolean(cfg?.general?.pureMode);
    headerPureBtn.classList.toggle('is-active', isPure);
    headerPureBtn.setAttribute('aria-pressed', isPure ? 'true' : 'false');
    headerPureBtn.title = isPure
      ? '纯净模式已开启（所有插图与折叠条已屏蔽）· 点击恢复显示'
      : '纯净模式：一键彻底屏蔽所有插图、折叠条与生图按钮';
    const labelEl = headerPureBtn.querySelector('.hm-header-pure-label');
    if (labelEl) {
      labelEl.textContent = isPure ? '纯净:开' : '纯净模式';
    }
    const iconSvg = headerPureBtn.querySelector('.hm-header-pure-icon');
    if (iconSvg) {
      iconSvg.innerHTML = isPure
        ? '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/>'
        : '<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7Z"/><circle cx="12" cy="12" r="3"/>';
    }
  }

  updateHeaderPureButton();
  headerPureBtn?.addEventListener('click', () => {
    const nowPure = togglePureMode();
    showToast(
      nowPure ? '已开启纯净模式：所有插图与折叠条已彻底隐藏' : '已退出纯净模式：聊天插图显示已恢复',
      nowPure ? 'success' : 'info'
    );
  });

  function canUseSyncMode() {
    return !embedded && typeof window !== 'undefined' && window.innerWidth >= SYNC_MIN_VIEWPORT_WIDTH;
  }

  function getSyncSide(cfg = getConfig()) {
    return cfg?.general?.panelSyncSide === 'right' ? 'right' : 'left';
  }

  function clampSyncWidth(rawWidth) {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
    const maxAllowed = Math.max(
      SYNC_MIN_DOCK_WIDTH,
      Math.min(SYNC_MAX_DOCK_WIDTH, Math.round(vw * 0.62), vw - SYNC_MIN_CHAT_WIDTH)
    );
    const n = Number(rawWidth);
    const base = Number.isFinite(n) && n > 0 ? Math.round(n) : SYNC_DEFAULT_DOCK_WIDTH;
    return Math.max(SYNC_MIN_DOCK_WIDTH, Math.min(maxAllowed, base));
  }

  function clearSyncBodyClasses() {
    if (typeof document === 'undefined') return;
    document.body.classList.remove(
      'hm-sync-mode-open',
      'hm-sync-side-left',
      'hm-sync-side-right',
      'hm-sync-sheld-flow',
      'hm-sync-topbar-fixed',
      'hm-sync-resizing'
    );
    document.documentElement.style.removeProperty('--hm-dock-w');
  }

  function updateHeaderSyncButtons(isDocked, side) {
    if (syncModeBtn) {
      syncModeBtn.classList.toggle('is-active', isDocked);
      syncModeBtn.setAttribute('aria-pressed', isDocked ? 'true' : 'false');
      syncModeBtn.title = isDocked
        ? '切换回居中窗口模式'
        : '开启双栏同步分屏（边看聊天生图边调参数）';
      const labelEl = syncModeBtn.querySelector('.hm-header-mode-label');
      if (labelEl) {
        labelEl.textContent = isDocked ? '居中窗口' : '同步分屏';
      }
    }
    if (syncFlipBtn) {
      syncFlipBtn.hidden = !isDocked;
      syncFlipBtn.classList.toggle('is-side-right', side === 'right');
      syncFlipBtn.title = side === 'left' ? '切换到右侧停靠' : '切换到左侧停靠';
      syncFlipBtn.setAttribute('aria-label', side === 'left' ? '切换到右侧停靠' : '切换到左侧停靠');
    }
  }

  function applyPanelLayoutMode({ closeDropdownOnSwitch = false } = {}) {
    if (embedded || typeof document === 'undefined') return false;
    const cfg = getConfig();
    const isOpen = backdrop.classList.contains('is-open');
    const wantSync = Boolean(cfg.general.panelSyncMode);
    const side = getSyncSide(cfg);
    const wasDocked = backdrop.classList.contains('is-sync-docked');
    const isDocked = isOpen && wantSync && canUseSyncMode();

    backdrop.classList.toggle('is-sync-docked', isDocked);
    backdrop.classList.toggle('is-sync-left', isDocked && side === 'left');
    backdrop.classList.toggle('is-sync-right', isDocked && side === 'right');
    updateHeaderSyncButtons(isDocked, side);

    if (closeDropdownOnSwitch && wasDocked !== isDocked) {
      closeActiveDropdown();
    }

    if (isDocked) {
      const dockW = clampSyncWidth(cfg.general.panelSyncWidth);
      document.documentElement.style.setProperty('--hm-dock-w', `${dockW}px`);
      document.body.classList.add('hm-sync-mode-open');
      document.body.classList.toggle('hm-sync-side-left', side === 'left');
      document.body.classList.toggle('hm-sync-side-right', side === 'right');
    } else {
      clearSyncBodyClasses();
    }
    return isDocked;
  }

  function setSyncMode(enabled, { silent = false } = {}) {
    if (embedded) return;
    const cfg = getConfig();
    const next = Boolean(enabled);
    if (next && !canUseSyncMode()) {
      cfg.general.panelSyncMode = true;
      saveConfig('display');
      applyPanelLayoutMode({ closeDropdownOnSwitch: true });
      if (!silent) {
        showToast('已开启同步分屏偏好，当前窗口较窄（< 860px），宽屏电脑端将自动双栏显示');
      }
      if (activeTab === 'general') renderGeneralPage();
      return;
    }
    cfg.general.panelSyncMode = next;
    saveConfig('display');
    const docked = applyPanelLayoutMode({ closeDropdownOnSwitch: true });
    if (!silent) {
      showToast(
        docked
          ? `已切换同步分屏（${getSyncSide(cfg) === 'right' ? '右侧' : '左侧'}停靠，聊天区可直接操作）`
          : '已切换回居中窗口模式',
        'success'
      );
    }
    if (activeTab === 'general') renderGeneralPage();
  }

  function toggleSyncMode() {
    const cfg = getConfig();
    const currentlyDocked = backdrop.classList.contains('is-sync-docked');
    setSyncMode(!currentlyDocked && !cfg.general.panelSyncMode ? true : !currentlyDocked);
  }

  function flipSyncSide() {
    if (embedded) return;
    const cfg = getConfig();
    const nextSide = getSyncSide(cfg) === 'left' ? 'right' : 'left';
    cfg.general.panelSyncSide = nextSide;
    saveConfig('display');
    closeActiveDropdown();
    applyPanelLayoutMode();
    showToast(nextSide === 'right' ? '同步分屏已切至右侧停靠' : '同步分屏已切至左侧停靠');
    if (activeTab === 'general') renderGeneralPage();
  }

  if (!embedded) {
    backdrop.addEventListener('click', (e) => {
      if (!backdrop.classList.contains('is-sync-docked') && e.target === backdrop) {
        closePanel();
      }
    });
    backdrop.querySelector('[data-action="close-panel"]')?.addEventListener('click', closePanel);
    syncModeBtn?.addEventListener('click', toggleSyncMode);
    syncFlipBtn?.addEventListener('click', flipSyncSide);

    if (dockResizerEl) {
      let resizing = false;
      let activePointerId = null;
      let lastResizedWidth = SYNC_DEFAULT_DOCK_WIDTH;

      dockResizerEl.addEventListener('pointerdown', (e) => {
        if (!backdrop.classList.contains('is-sync-docked')) return;
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        e.preventDefault();
        e.stopPropagation();
        resizing = true;
        activePointerId = e.pointerId;
        lastResizedWidth = clampSyncWidth(getConfig().general.panelSyncWidth);
        document.body.classList.add('hm-sync-resizing');
        dockResizerEl.classList.add('is-resizing');
        try {
          dockResizerEl.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      });

      dockResizerEl.addEventListener('pointermove', (e) => {
        if (!resizing || e.pointerId !== activePointerId) return;
        const side = getSyncSide();
        const candidate = side === 'right' ? window.innerWidth - e.clientX : e.clientX;
        const nextW = clampSyncWidth(candidate);
        lastResizedWidth = nextW;
        document.documentElement.style.setProperty('--hm-dock-w', `${nextW}px`);
      });

      const finishResize = (e) => {
        if (!resizing || (activePointerId != null && e.pointerId !== activePointerId)) return;
        resizing = false;
        const pid = activePointerId;
        activePointerId = null;
        document.body.classList.remove('hm-sync-resizing');
        dockResizerEl.classList.remove('is-resizing');
        try {
          if (pid != null && dockResizerEl.hasPointerCapture?.(pid)) {
            dockResizerEl.releasePointerCapture(pid);
          }
        } catch {
          // ignore
        }
        const cfg = getConfig();
        cfg.general.panelSyncWidth = clampSyncWidth(lastResizedWidth);
        saveConfig('display');
      };

      dockResizerEl.addEventListener('pointerup', finishResize);
      dockResizerEl.addEventListener('pointercancel', finishResize);
      dockResizerEl.addEventListener('dblclick', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const cfg = getConfig();
        cfg.general.panelSyncWidth = SYNC_DEFAULT_DOCK_WIDTH;
        saveConfig('display');
        applyPanelLayoutMode();
        showToast(`分屏宽度已恢复默认（${SYNC_DEFAULT_DOCK_WIDTH}px）`);
      });
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('resize', () => {
        if (backdrop.classList.contains('is-open')) {
          applyPanelLayoutMode({ closeDropdownOnSwitch: true });
        }
      });
    }
  }

  function renderNav() {
    navEl.innerHTML = TABS.map(
      (t) => `
      <button type="button" class="hm-nav-btn${activeTab === t.id ? ' is-active' : ''}" data-tab="${t.id}">
        <span class="hm-nav-short">${t.short}</span>
        <span class="hm-nav-full">${t.full}</span>
      </button>
    `
    ).join('');

    navEl.querySelectorAll('.hm-nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.tab;
        if (!next || next === activeTab) return;
        closeActiveDropdown();
        setRememberedScroll(`panel_tab:${activeTab}`, contentEl.scrollTop);
        activeTab = next;
        inlineMode = null;
        renderNav();
        renderActivePage();
      });
    });
  }

  function renderToggleHtml({ id, title, desc, help, checked }) {
    const tipText = help || desc || '';
    return `
      <div class="hm-toggle-row">
        <div class="hm-toggle-text">
          <label class="hm-toggle-title" for="${id}">
            <span>${escapeHtml(title)}</span>
            ${tipText ? renderHelpBtn(tipText, title) : ''}
          </label>
        </div>
        <label class="hm-switch">
          <input type="checkbox" id="${id}" ${checked ? 'checked' : ''} />
          <span class="hm-switch-track"></span>
        </label>
      </div>
    `;
  }

  function openStylePreviewOrganizerModal() {
    let cfg = getConfig();
    const existing = document.getElementById('huimeng-style-organizer');
    if (existing) {
      try { existing._hmCleanup?.(); } catch {}
      existing.remove();
    }

    const modal = document.createElement('div');
    modal.id = 'huimeng-style-organizer';
    modal.className = 'hm-modal-backdrop';

    let modalGroupFilter = STYLE_ALL_GROUP;
    let searchKeyword = '';
    let prevStatusFilter = 'all'; // 'all' | 'missing' | 'auto' | 'manual'
    let modalGroupEditor = ''; // '' | 'new' | 'rename'
    let modalRenameGroupTarget = '';
    let renamingCardName = '';
    let pendingUploadStyleName = '';
    let thumbObserver = null;
    let activeCardMenu = null;
    let studioNeedsRefresh = false;
    const markStudioDirty = () => {
      studioNeedsRefresh = true;
    };

    const COL_OPTIONS = [
      { value: 0, label: '自动' },
      { value: 3, label: '3列' },
      { value: 4, label: '4列' },
      { value: 5, label: '5列' },
      { value: 6, label: '6列' },
      { value: 8, label: '8列' },
      { value: 10, label: '10列' },
    ];

    const closeCardMenu = () => {
      if (!activeCardMenu) return;
      const { menuEl, anchorBtn, cleanup } = activeCardMenu;
      activeCardMenu = null;
      if (anchorBtn) {
        anchorBtn.classList.remove('is-open');
        anchorBtn.setAttribute('aria-expanded', 'false');
      }
      try { cleanup?.(); } catch {}
      try { menuEl?.remove(); } catch {}
    };

    const disconnectThumbObserver = () => {
      if (thumbObserver) {
        try { thumbObserver.disconnect(); } catch {}
        thumbObserver = null;
      }
    };

    const applyGridCols = (gridEl, colsVal) => {
      if (!gridEl) return;
      const n = Number(colsVal) || 0;
      if (n > 0) {
        gridEl.classList.add('is-fixed-cols');
        gridEl.style.setProperty('--hm-so-cols', String(n));
      } else {
        gridEl.classList.remove('is-fixed-cols');
        gridEl.style.removeProperty('--hm-so-cols');
      }
    };

    const hydrateThumbBox = (box) => {
      if (!box || box.dataset.loaded === '1') return;
      const imgId = box.dataset.sprev;
      if (!imgId) return;
      box.dataset.loaded = '1';
      const badgesHtml = Array.from(box.querySelectorAll('.hm-style-active-badge, .hm-style-auto-badge'))
        .map((el) => el.outerHTML)
        .join('');
      getConfigImage(imgId)
        .then((url) => {
          if (!box.isConnected) return;
          if (url) {
            box.innerHTML = `${badgesHtml}<img src="${escapeHtml(url)}" alt="画风预览" loading="lazy" />`;
            box.style.cursor = 'zoom-in';
            box.onclick = () => {
              openLightbox({ src: url, rawTag: box.closest('.hm-style-card')?.dataset.sname || '' });
            };
          } else {
            box.innerHTML = `${badgesHtml}<span>图已丢失</span>`;
          }
        })
        .catch(() => {
          if (box.isConnected) box.innerHTML = `${badgesHtml}<span>读取失败</span>`;
        });
    };

    const initCols = Number(cfg.styles?.organizerCols) || 0;
    modal.innerHTML = `
      <div class="hm-modal-card hm-modal-card-wide" role="dialog" aria-modal="true" aria-label="整理全部画风预览图">
        <div class="hm-modal-head">
          <h3 class="hm-modal-title">
            <span id="hm-so-title-count">整理全部画风预览图</span>
            ${renderHelpBtn(
              '这里可以按分组、收藏、状态与关键词快速浏览全部画风预设，并随时点亮星星收藏、给分组或画风改名。\n收藏是虚拟筛选，不影响画风原本所属的分组（例如某画风可同时属于「Q版」分组与「收藏」）。\n开启自动配图后，仅对尚无预览图的画风在首次出图时自动配一张封面（标“自动”），配好后不再自动覆盖；随时可点「换图」或「清除」。',
              '画风预览整理说明'
            )}
          </h3>
          <div class="hm-btn-group">
            <button type="button" class="hm-btn hm-btn-sm" id="hm-so-open-scan">体检</button>
            <button type="button" class="hm-btn hm-btn-sm" id="hm-so-open-diagnose">诊断</button>
            <button type="button" class="hm-btn hm-btn-sm" id="hm-so-open-organize">整理</button>
            <button type="button" class="hm-icon-btn" data-act="close" title="关闭">✕</button>
          </div>
        </div>
        <div class="hm-so-toolbar">
          <div class="hm-so-toolbar-left">
            <input type="text" class="hm-input hm-so-search" id="hm-so-search" value="" placeholder="搜索画风名称..." />
            <div class="hm-so-filter-chips" id="hm-so-status"></div>
          </div>
          <div class="hm-so-cols-bar" id="hm-so-cols" title="切换每排显示的画风卡片数量">
            <span class="hm-so-cols-lbl">每排</span>
            ${COL_OPTIONS.map(
              (opt) =>
                `<button type="button" class="hm-so-col-btn${initCols === opt.value ? ' is-active' : ''}" data-cols="${opt.value}">${opt.label}</button>`
            ).join('')}
          </div>
        </div>
        <div class="hm-modal-body" id="hm-so-body" data-hm-scroll-key="style_organizer:${escapeHtml(modalGroupFilter)}"></div>
        <input type="file" id="hm-so-file" accept="image/*" style="display:none;" />
        <div class="hm-modal-foot">
          <button type="button" class="hm-btn hm-btn-primary" data-act="close">完成</button>
        </div>
      </div>
    `;

    const titleCountEl = modal.querySelector('#hm-so-title-count');
    const statusChipsEl = modal.querySelector('#hm-so-status');
    const colsBarEl = modal.querySelector('#hm-so-cols');
    const bodyEl = modal.querySelector('#hm-so-body');
    const searchInput = modal.querySelector('#hm-so-search');
    const fileInput = modal.querySelector('#hm-so-file');

    const renderModalInner = () => {
      cfg = getConfig();
      closeCardMenu();
      disconnectThumbObserver();
      const { groups: styleGroups } = ensureStyleGroups(cfg);
      if (
        modalGroupFilter !== STYLE_ALL_GROUP &&
        modalGroupFilter !== STYLE_FAV_GROUP &&
        !styleGroups.includes(modalGroupFilter)
      ) {
        modalGroupFilter = STYLE_ALL_GROUP;
      }
      const presets = cfg.styles.presets || {};
      const allNames = Object.keys(presets);
      const favNames = getFavoriteStylePresetNames(cfg);
      const groupNames = getStylePresetNamesByGroup(modalGroupFilter, cfg);
      const kw = searchKeyword.trim().toLowerCase();
      const names = groupNames.filter((name) => {
        if (kw && !name.toLowerCase().includes(kw)) return false;
        const p = presets[name] || {};
        const hasPrev = Boolean(p.previewImageId);
        const isAuto = hasPrev && p.previewSource === 'auto';
        if (prevStatusFilter === 'missing') return !hasPrev;
        if (prevStatusFilter === 'auto') return isAuto;
        if (prevStatusFilter === 'manual') return hasPrev && !isAuto;
        return true;
      });
      const activeName = cfg.styles.activePresetId;
      const savedCols = Number(cfg.styles.organizerCols) || 0;
      const isModalRealGroup = modalGroupFilter !== STYLE_ALL_GROUP && modalGroupFilter !== STYLE_FAV_GROUP;
      if (!modalRenameGroupTarget || !styleGroups.includes(modalRenameGroupTarget)) {
        modalRenameGroupTarget = isModalRealGroup ? modalGroupFilter : styleGroups[0] || '';
      }

      const missingCnt = groupNames.filter((n) => !presets[n]?.previewImageId).length;
      const autoCnt = groupNames.filter((n) => presets[n]?.previewImageId && presets[n]?.previewSource === 'auto').length;
      const manualCnt = groupNames.length - missingCnt - autoCnt;

      if (titleCountEl) {
        titleCountEl.textContent = `整理全部画风预览图（${names.length}/${allNames.length}）`;
      }
      if (statusChipsEl) {
        statusChipsEl.innerHTML = `
          <button type="button" class="hm-style-group-pill${prevStatusFilter === 'all' ? ' is-active' : ''}" data-pf="all">全部(${groupNames.length})</button>
          <button type="button" class="hm-style-group-pill${prevStatusFilter === 'missing' ? ' is-active' : ''}" data-pf="missing">无预览(${missingCnt})</button>
          <button type="button" class="hm-style-group-pill${prevStatusFilter === 'auto' ? ' is-active' : ''}" data-pf="auto">自动配图(${autoCnt})</button>
          <button type="button" class="hm-style-group-pill${prevStatusFilter === 'manual' ? ' is-active' : ''}" data-pf="manual">手动(${manualCnt})</button>
        `;
        statusChipsEl.querySelectorAll('.hm-style-group-pill').forEach((btn) => {
          btn.addEventListener('click', () => {
            prevStatusFilter = btn.dataset.pf || 'all';
            renderModalInner();
          });
        });
      }
      if (colsBarEl) {
        colsBarEl.querySelectorAll('.hm-so-col-btn').forEach((b) => {
          b.classList.toggle('is-active', Number(b.dataset.cols) === savedCols);
        });
      }

      const nextScrollKey = `style_organizer:${modalGroupFilter}`;
      const prevScrollKey = bodyEl?.dataset?.hmScrollKey || '';
      if (bodyEl && prevScrollKey && prevScrollKey !== nextScrollKey) {
        bodyEl.innerHTML = '';
      }
      if (bodyEl) {
        bodyEl.dataset.hmScrollKey = nextScrollKey;
      }

      preserveScrollOnRender(
        bodyEl,
        () => {
          bodyEl.innerHTML = `
            <div class="hm-style-group-pills" id="hm-so-groups">
              <button type="button" class="hm-style-group-pill${modalGroupFilter === STYLE_ALL_GROUP ? ' is-active' : ''}" data-sg="${STYLE_ALL_GROUP}">全部分组（${allNames.length}）</button>
              <button type="button" class="hm-style-group-pill is-fav-pill${modalGroupFilter === STYLE_FAV_GROUP ? ' is-active' : ''}" data-sg="${STYLE_FAV_GROUP}">★ 收藏（${favNames.length}）</button>
              ${styleGroups
                .map((g) => {
                  const cnt = getStylePresetNamesByGroup(g, cfg).length;
                  return `<button type="button" class="hm-style-group-pill${modalGroupFilter === g ? ' is-active' : ''}" data-sg="${escapeHtml(g)}">${escapeHtml(g)}（${cnt}）</button>`;
                })
                .join('')}
              <span class="hm-so-group-ops">
                <button type="button" class="hm-btn hm-btn-xs" id="hm-so-new-group">+ 建组</button>
                <button type="button" class="hm-btn hm-btn-xs" id="hm-so-ren-group">改名</button>
              </span>
            </div>
            ${
              modalGroupEditor === 'new' || modalGroupEditor === 'rename'
                ? `<div class="hm-inline-bar" id="hm-so-group-bar" style="margin-bottom:10px;">
                     ${
                       modalGroupEditor === 'rename' && !isModalRealGroup
                         ? `<select class="hm-select hm-inline-target-sel" id="hm-so-group-target" aria-label="选择要改名的分组">
                              ${styleGroups
                                .map(
                                  (g) =>
                                    `<option value="${escapeHtml(g)}"${g === modalRenameGroupTarget ? ' selected' : ''}>${escapeHtml(g)}</option>`
                                )
                                .join('')}
                            </select>`
                         : ''
                     }
                     <input class="hm-input" id="hm-so-group-input" value="${modalGroupEditor === 'rename' ? escapeHtml(isModalRealGroup ? modalGroupFilter : modalRenameGroupTarget) : ''}" placeholder="${modalGroupEditor === 'rename' ? '输入新分组名（回车保存）' : '输入分组名，如：Q版 / 厚涂'}" />
                     <button type="button" class="hm-btn hm-btn-sm hm-btn-primary" id="hm-so-group-ok">保存</button>
                     <button type="button" class="hm-btn hm-btn-sm" id="hm-so-group-cancel">取消</button>
                   </div>`
                : ''
            }
            <div class="hm-style-grid${savedCols > 0 ? ' is-fixed-cols' : ''}" id="hm-so-grid"${savedCols > 0 ? ` style="--hm-so-cols:${savedCols};"` : ''}>
              ${
                names.length === 0
                  ? `<div class="hm-notice" style="grid-column:1/-1;">${
                      modalGroupFilter === STYLE_FAV_GROUP && !kw && prevStatusFilter === 'all'
                        ? '还没有收藏的画风预设。切换到「全部分组」或任意分组，点亮画风卡片右上方的星星即可加入收藏（不影响原本分组）。'
                        : '当前筛选条件下暂无画风预设。'
                    }</div>`
                  : names
                      .map((name) => {
                        const p = presets[name] || {};
                        const isActive = name === activeName;
                        const isFav = Boolean(p.favorite);
                        const hasPrev = Boolean(p.previewImageId);
                        const isAuto = hasPrev && p.previewSource === 'auto';
                        const isRenamingCard = renamingCardName === name;
                        const syncPrevUrl = hasPrev ? peekConfigImageSync(p.previewImageId) : null;
                        return `
                          <div class="hm-style-card${isActive ? ' is-active' : ''}" data-sname="${escapeHtml(name)}">
                            <div class="hm-style-card-thumb" data-sprev="${escapeHtml(p.previewImageId || '')}"${syncPrevUrl ? ' data-loaded="1" style="cursor:zoom-in;"' : ''}>
                              ${isActive ? `<span class="hm-style-active-badge">使用中</span>` : ''}
                              ${isAuto ? `<span class="hm-style-auto-badge" title="首次出图自动配图，不会再被自动覆盖">自动</span>` : ''}
                              ${
                                syncPrevUrl
                                  ? `<img src="${escapeHtml(syncPrevUrl)}" alt="画风预览" loading="lazy" />`
                                  : `<span>${hasPrev ? '加载中...' : '未设预览图'}</span>`
                              }
                            </div>
                            <div class="hm-style-card-head">
                              <button type="button" class="hm-star-btn hm-star-btn-xs hm-so-fav${isFav ? ' is-fav' : ''}" title="${isFav ? '取消收藏' : '加入收藏'}" aria-label="${isFav ? '取消收藏' : '加入收藏'}">${renderStarSvg(isFav)}</button>
                              <div class="hm-style-card-name" title="${escapeHtml(name)}">${escapeHtml(name)}</div>
                            </div>
                            ${
                              isRenamingCard
                                ? `<div class="hm-style-card-rename">
                                     <input class="hm-input hm-so-ren-input" value="${escapeHtml(name)}" placeholder="输入新名称" />
                                     <button type="button" class="hm-btn hm-btn-xs hm-btn-primary hm-so-ren-ok">存</button>
                                     <button type="button" class="hm-btn hm-btn-xs hm-so-ren-no">× </button>
                                   </div>`
                                : ''
                            }
                            <div class="hm-style-card-actions">
                              ${
                                isActive
                                  ? `<button type="button" class="hm-btn hm-btn-xs hm-so-use is-current" disabled>当前</button>`
                                  : `<button type="button" class="hm-btn hm-btn-xs hm-so-use">使用</button>`
                              }
                              <button type="button" class="hm-btn hm-btn-xs hm-so-more" title="更多操作" aria-label="更多操作" aria-haspopup="menu" aria-expanded="false">
                                <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true">
                                  <circle cx="3" cy="8" r="1.45"></circle>
                                  <circle cx="8" cy="8" r="1.45"></circle>
                                  <circle cx="13" cy="8" r="1.45"></circle>
                                </svg>
                              </button>
                            </div>
                          </div>`;
                      })
                      .join('')
              }
            </div>
          `;
        },
        nextScrollKey
      );

      bodyEl.querySelectorAll('#hm-so-groups .hm-style-group-pill').forEach((btn) => {
        btn.addEventListener('click', () => {
          modalGroupFilter = btn.dataset.sg || STYLE_ALL_GROUP;
          if (modalGroupFilter !== STYLE_ALL_GROUP && modalGroupFilter !== STYLE_FAV_GROUP) {
            modalRenameGroupTarget = modalGroupFilter;
          }
          modalGroupEditor = '';
          renderModalInner();
        });
      });

      // 整理器内直接建组 / 改分组名
      bodyEl.querySelector('#hm-so-new-group')?.addEventListener('click', () => {
        modalGroupEditor = modalGroupEditor === 'new' ? '' : 'new';
        renamingCardName = '';
        renderModalInner();
        bodyEl.querySelector('#hm-so-group-input')?.focus();
      });
      bodyEl.querySelector('#hm-so-ren-group')?.addEventListener('click', () => {
        if (modalGroupEditor === 'rename') {
          modalGroupEditor = '';
        } else {
          modalGroupEditor = 'rename';
          modalRenameGroupTarget = isModalRealGroup ? modalGroupFilter : styleGroups[0] || '';
        }
        renamingCardName = '';
        renderModalInner();
        const inp = bodyEl.querySelector('#hm-so-group-input');
        inp?.focus();
        inp?.select();
      });
      bodyEl.querySelector('#hm-so-group-target')?.addEventListener('change', (e) => {
        modalRenameGroupTarget = e.target.value;
        const inp = bodyEl.querySelector('#hm-so-group-input');
        if (inp) {
          inp.value = modalRenameGroupTarget;
          inp.focus();
          inp.select();
        }
      });
      const submitModalGroupEdit = () => {
        const name = (bodyEl.querySelector('#hm-so-group-input')?.value || '').trim().slice(0, 20);
        if (modalGroupEditor === 'new') {
          if (!name || name === STYLE_ALL_GROUP || name === STYLE_FAV_GROUP || name === '全部分组' || name === '收藏') {
            return showToast('请输入有效的分组名称', 'error');
          }
          if (cfg.styles.groups.includes(name)) return showToast('已有同名分组', 'error');
          cfg.styles.groups.push(name);
          modalGroupFilter = name;
          modalRenameGroupTarget = name;
          modalGroupEditor = '';
          saveConfig('styles', true);
          markStudioDirty();
          renderModalInner();
          showToast(`已新建画风分组「${name}」`, 'success');
        } else if (modalGroupEditor === 'rename') {
          const oldName = isModalRealGroup
            ? modalGroupFilter
            : bodyEl.querySelector('#hm-so-group-target')?.value || modalRenameGroupTarget;
          const res = renameStyleGroupInConfig(oldName, name, cfg);
          if (!res.ok) return showToast(res.error, 'error');
          if (modalGroupFilter === oldName) modalGroupFilter = res.name;
          modalRenameGroupTarget = res.name;
          modalGroupEditor = '';
          markStudioDirty();
          renderModalInner();
          if (!res.unchanged) showToast(`分组已改名为「${res.name}」`, 'success');
        }
      };
      bodyEl.querySelector('#hm-so-group-ok')?.addEventListener('click', submitModalGroupEdit);
      bodyEl.querySelector('#hm-so-group-cancel')?.addEventListener('click', () => {
        modalGroupEditor = '';
        renderModalInner();
      });
      bodyEl.querySelector('#hm-so-group-input')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          submitModalGroupEdit();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          modalGroupEditor = '';
          renderModalInner();
        }
      });

      // IntersectionObserver 缩略图视口懒加载（已命中内存缓存的直接跳过异步，零闪图）
      const thumbBoxes = Array.from(bodyEl.querySelectorAll('[data-sprev]')).filter(
        (b) => b.dataset.sprev && b.dataset.loaded !== '1'
      );
      if (typeof IntersectionObserver !== 'undefined' && bodyEl && thumbBoxes.length > 0) {
        thumbObserver = new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (!entry.isIntersecting) continue;
              const box = entry.target;
              thumbObserver?.unobserve(box);
              hydrateThumbBox(box);
            }
          },
          { root: bodyEl, rootMargin: '400px 0px' }
        );
        thumbBoxes.forEach((b) => thumbObserver.observe(b));
      } else {
        thumbBoxes.forEach((b) => hydrateThumbBox(b));
      }

      const openCardMenu = (anchorBtn, sName) => {
        if (activeCardMenu && activeCardMenu.sName === sName && activeCardMenu.anchorBtn === anchorBtn) {
          closeCardMenu();
          return;
        }
        closeCardMenu();
        const preset = cfg.styles.presets[sName];
        if (!preset) return;
        const hasPrev = Boolean(preset.previewImageId);
        const canDelete = Object.keys(cfg.styles.presets || {}).length > 1;

        const menuEl = document.createElement('div');
        menuEl.className = 'hm-so-more-menu';
        menuEl.setAttribute('role', 'menu');
        menuEl.innerHTML = `
          <button type="button" class="hm-so-more-item" role="menuitem" data-act="rename">改名</button>
          <button type="button" class="hm-so-more-item" role="menuitem" data-act="upload">${hasPrev ? '换图' : '传图'}</button>
          ${hasPrev ? `<button type="button" class="hm-so-more-item" role="menuitem" data-act="clear">清除</button>` : ''}
          <div class="hm-so-more-sep" role="separator"></div>
          <button type="button" class="hm-so-more-item is-danger" role="menuitem" data-act="delete"${canDelete ? '' : ' disabled title="至少保留一套画风预设"'}>删除</button>
        `;

        modal.appendChild(menuEl);
        anchorBtn.classList.add('is-open');
        anchorBtn.setAttribute('aria-expanded', 'true');

        const rect = anchorBtn.getBoundingClientRect();
        const menuW = menuEl.offsetWidth || 96;
        const menuH = menuEl.offsetHeight || 136;
        const vw = window.innerWidth || 360;
        const vh = window.innerHeight || 640;
        const pad = 8;
        let left = rect.right - menuW;
        if (left < pad) left = Math.min(rect.left, vw - menuW - pad);
        left = Math.max(pad, Math.min(left, vw - menuW - pad));
        let top = rect.bottom + 4;
        if (top + menuH > vh - pad && rect.top - menuH - 4 >= pad) {
          top = rect.top - menuH - 4;
        } else {
          top = Math.max(pad, Math.min(top, vh - menuH - pad));
        }
        menuEl.style.left = `${Math.round(left)}px`;
        menuEl.style.top = `${Math.round(top)}px`;

        const onOutsidePointerDown = (e) => {
          if (menuEl.contains(e.target) || anchorBtn.contains(e.target)) return;
          closeCardMenu();
        };
        const onKeyDown = (e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            closeCardMenu();
          }
        };
        const onDismissScrollOrResize = () => closeCardMenu();

        document.addEventListener('pointerdown', onOutsidePointerDown, true);
        document.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('resize', onDismissScrollOrResize);
        bodyEl?.addEventListener('scroll', onDismissScrollOrResize, { passive: true });

        activeCardMenu = {
          sName,
          anchorBtn,
          menuEl,
          cleanup: () => {
            document.removeEventListener('pointerdown', onOutsidePointerDown, true);
            document.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('resize', onDismissScrollOrResize);
            bodyEl?.removeEventListener('scroll', onDismissScrollOrResize);
          },
        };

        let confirmingDelete = false;
        menuEl.addEventListener('click', async (e) => {
          const item = e.target.closest('.hm-so-more-item');
          if (!item || item.disabled) return;
          e.stopPropagation();
          const act = item.dataset.act;

          if (act === 'rename') {
            closeCardMenu();
            renamingCardName = renamingCardName === sName ? '' : sName;
            modalGroupEditor = '';
            renderModalInner();
            const safeName =
              typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
                ? CSS.escape(sName)
                : String(sName).replace(/["\\]/g, '\\$&');
            const inp = bodyEl.querySelector(`.hm-style-card[data-sname="${safeName}"] .hm-so-ren-input`);
            inp?.focus();
            inp?.select();
            return;
          }

          if (act === 'upload') {
            closeCardMenu();
            pendingUploadStyleName = sName;
            fileInput.click();
            return;
          }

          if (act === 'clear') {
            closeCardMenu();
            const p = cfg.styles.presets[sName];
            if (p?.previewImageId) {
              await deleteConfigImage(p.previewImageId);
              p.previewImageId = '';
              p.previewSource = '';
              syncPresetAssetFieldToBaseline('style', sName, 'previewImageId', '', cfg);
              syncPresetAssetFieldToBaseline('style', sName, 'previewSource', '', cfg);
              saveConfig('styles-preview', true);
              markStudioDirty();
              renderModalInner();
              showToast(`已清除「${sName}」的预览图`);
            }
            return;
          }

          if (act === 'delete') {
            if (!confirmingDelete) {
              confirmingDelete = true;
              item.textContent = '确认删除？';
              item.classList.add('is-confirming');
              return;
            }
            closeCardMenu();
            const keys = Object.keys(cfg.styles.presets || {});
            if (keys.length <= 1) {
              showToast('至少需要保留一套画风预设', 'error');
              return;
            }
            if (cfg.styles.presets[sName]?.previewImageId) {
              await deleteConfigImage(cfg.styles.presets[sName].previewImageId);
            }
            delete cfg.styles.presets[sName];
            deletePresetBaseline('style', sName, cfg);
            const fallbackStyle = Object.keys(cfg.styles.presets)[0];
            if (cfg.styles.activePresetId === sName) {
              cfg.styles.activePresetId = fallbackStyle;
            }
            if (Array.isArray(cfg.triggers?.rules)) {
              cfg.triggers.rules.forEach((rule) => {
                if (rule && (rule.action === 'switch_style' || !rule.action) && rule.value === sName) {
                  rule.value = fallbackStyle;
                }
              });
            }
            if (renamingCardName === sName) renamingCardName = '';
            saveConfig('styles', true);
            markStudioDirty();
            renderModalInner();
            showToast(`已删除画风「${sName}」`);
          }
        });
      };

      bodyEl.querySelectorAll('.hm-style-card').forEach((card) => {
        const sName = card.dataset.sname;
        const thumbBox = card.querySelector('.hm-style-card-thumb');
        if (thumbBox && thumbBox.dataset.loaded === '1') {
          const imgEl = thumbBox.querySelector('img');
          if (imgEl?.src) {
            thumbBox.onclick = () => {
              openLightbox({ src: imgEl.src, rawTag: sName });
            };
          }
        }

        card.querySelector('.hm-so-fav')?.addEventListener('click', (e) => {
          e.stopPropagation();
          const nowFav = toggleStyleFavorite(sName, cfg);
          markStudioDirty();
          if (modalGroupFilter === STYLE_FAV_GROUP) {
            renderModalInner();
          } else {
            const favBtn = e.currentTarget;
            favBtn.classList.toggle('is-fav', nowFav);
            favBtn.title = nowFav ? '取消收藏' : '加入收藏';
            favBtn.setAttribute('aria-label', nowFav ? '取消收藏' : '加入收藏');
            favBtn.innerHTML = renderStarSvg(nowFav);
            const favPill = bodyEl.querySelector('#hm-so-groups .is-fav-pill');
            if (favPill) {
              favPill.textContent = `★ 收藏（${getFavoriteStylePresetNames(cfg).length}）`;
            }
          }
          showToast(nowFav ? `已收藏画风「${sName}」` : `已取消收藏「${sName}」`, nowFav ? 'success' : 'info');
        });

        card.querySelector('.hm-so-use')?.addEventListener('click', (e) => {
          if (cfg.styles.activePresetId === sName) return;
          cfg.styles.activePresetId = sName;
          saveConfig('styles', true);
          markStudioDirty();
          // 原地 0ms 切换当前卡片状态，零 DOM 重建零闪屏
          bodyEl.querySelectorAll('.hm-style-card.is-active').forEach((prevCard) => {
            prevCard.classList.remove('is-active');
            prevCard.querySelector('.hm-style-active-badge')?.remove();
            const prevUseBtn = prevCard.querySelector('.hm-so-use');
            if (prevUseBtn) {
              prevUseBtn.classList.remove('is-current');
              prevUseBtn.disabled = false;
              prevUseBtn.textContent = '使用';
            }
          });
          card.classList.add('is-active');
          const curThumb = card.querySelector('.hm-style-card-thumb');
          if (curThumb && !curThumb.querySelector('.hm-style-active-badge')) {
            const badge = document.createElement('span');
            badge.className = 'hm-style-active-badge';
            badge.textContent = '使用中';
            curThumb.prepend(badge);
          }
          const curUseBtn = e.currentTarget;
          curUseBtn.classList.add('is-current');
          curUseBtn.disabled = true;
          curUseBtn.textContent = '当前';
          showToast(`已切换画风为「${sName}」`, 'success');
        });

        card.querySelector('.hm-so-more')?.addEventListener('click', (e) => {
          e.stopPropagation();
          openCardMenu(e.currentTarget, sName);
        });
        const submitCardRename = () => {
          const inp = card.querySelector('.hm-so-ren-input');
          const nextName = (inp?.value || '').trim();
          const res = renameStylePresetInConfig(sName, nextName, cfg);
          if (!res.ok) return showToast(res.error, 'error');
          renamingCardName = '';
          markStudioDirty();
          renderModalInner();
          if (!res.unchanged) showToast(`画风已改名为「${res.name}」`, 'success');
        };
        card.querySelector('.hm-so-ren-ok')?.addEventListener('click', submitCardRename);
        card.querySelector('.hm-so-ren-no')?.addEventListener('click', () => {
          renamingCardName = '';
          renderModalInner();
        });
        card.querySelector('.hm-so-ren-input')?.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            submitCardRename();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            renamingCardName = '';
            renderModalInner();
          }
        });
      });

      bindScrollableMemory(modal);
    };

    const closeOrganizerModal = ({ flushStudio = true } = {}) => {
      pendingUploadStyleName = '';
      try { unsubOrganizerCfg(); } catch {}
      closeCardMenu();
      disconnectThumbObserver();
      closeActiveDropdown();
      modal.remove();
      if (flushStudio && studioNeedsRefresh && activeTab === 'studio') {
        studioNeedsRefresh = false;
        renderStudioPage();
      }
    };

    const openAuditFromOrganizer = (initialTab) => {
      let auditDirtied = studioNeedsRefresh;
      studioNeedsRefresh = false;
      closeOrganizerModal({ flushStudio: false });
      openPresetAuditModal({
        focusStyleName: cfg.styles.activePresetId,
        initialTab,
        showToast,
        openLightbox,
        onAppliedToDraft: () => {
          auditDirtied = false;
          if (activeTab === 'studio') renderStudioPage();
        },
        onSwitchStyle: () => {
          auditDirtied = false;
          if (activeTab === 'studio') renderStudioPage();
        },
        onDataChanged: () => {
          auditDirtied = true;
        },
        onClose: () => {
          if (auditDirtied && activeTab === 'studio') {
            auditDirtied = false;
            renderStudioPage();
          }
        },
      });
    };

    modal.querySelector('#hm-so-open-scan')?.addEventListener('click', () => openAuditFromOrganizer('scan'));
    modal.querySelector('#hm-so-open-diagnose')?.addEventListener('click', () => openAuditFromOrganizer('diagnose'));
    modal.querySelector('#hm-so-open-organize')?.addEventListener('click', () => openAuditFromOrganizer('organize'));

    // 列数切换：直接原地改 CSS Grid 列数，零重绘零闪图！
    colsBarEl?.querySelectorAll('.hm-so-col-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const colsVal = Number(btn.dataset.cols) || 0;
        cfg.styles.organizerCols = colsVal;
        saveConfig('styles', false);
        applyGridCols(bodyEl?.querySelector('#hm-so-grid'), colsVal);
        colsBarEl.querySelectorAll('.hm-so-col-btn').forEach((b) => {
          b.classList.toggle('is-active', Number(b.dataset.cols) === colsVal);
        });
      });
    });

    // 搜索过滤（输入框常驻不销毁，零焦点抖动）
    let searchTimer = null;
    searchInput?.addEventListener('input', (e) => {
      searchKeyword = e.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        renderModalInner();
      }, 110);
    });

    fileInput?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      const targetStyleName = pendingUploadStyleName;
      if (!file || !targetStyleName) {
        pendingUploadStyleName = '';
        return;
      }
      const targetPreset = cfg.styles.presets[targetStyleName];
      if (!targetPreset) {
        pendingUploadStyleName = '';
        return;
      }
      try {
        const thumbUrl = await compressPreviewFile(file, 2048);
        const id = await saveConfigImage(thumbUrl, targetPreset.previewImageId || '');
        targetPreset.previewImageId = id;
        targetPreset.previewSource = 'manual';
        syncPresetAssetFieldToBaseline('style', targetStyleName, 'previewImageId', id, cfg);
        syncPresetAssetFieldToBaseline('style', targetStyleName, 'previewSource', 'manual', cfg);
        pendingUploadStyleName = '';
        saveConfig('styles-preview', true);
        markStudioDirty();
        renderModalInner();
        showToast(`已更新「${targetStyleName}」的预览图`, 'success');
      } catch (err) {
        showToast(err?.message || '上传预览图失败', 'error');
      } finally {
        fileInput.value = '';
        pendingUploadStyleName = '';
      }
    });

    const unsubOrganizerCfg = onConfigChange((_nextCfg, reason) => {
      if (!modal.isConnected) {
        unsubOrganizerCfg();
        return;
      }
      if (pendingUploadStyleName) return;
      if (
        reason === 'styles-autopreview' ||
        reason === 'styles-preview' ||
        reason === 'import' ||
        reason === 'legacy-import'
      ) {
        renderModalInner();
      }
    });

    modal._hmCleanup = () => closeOrganizerModal({ flushStudio: false });

    modal.addEventListener('click', (e) => {
      if (e.target === modal || e.target.closest('[data-act="close"]')) {
        closeOrganizerModal();
      }
    });

    renderModalInner();
    document.body.appendChild(modal);
    shieldOverlayElement(modal);
    syncHuimengTheme(modal);
  }

  /* ==================== Page 1: 总控与出图 ==================== */
  function renderGeneralPage() {
    return runTabRenderPreservingScroll('general', () => {
    const cfg = getConfig();
    const g = cfg.general;

    contentEl.innerHTML = `
      <div class="hm-page-head">
        <h2 class="hm-page-title">总控与出图</h2>
        <p class="hm-page-desc">管理绘梦开关、识别标记与图片在聊天里的展示方式。</p>
      </div>

      <section class="hm-section">
        ${renderToggleHtml({
          id: 'hm-g-enabled',
          title: '启用绘梦',
          desc: '打开后会自动扫描聊天消息里的画图标记并显示插图',
          checked: g.enabled,
        })}

        <div class="hm-field" style="margin-top:10px;">
          <span class="hm-label">
            <span>
              出图模式
              ${renderHelpBtn(
                '同层默认：直接识别主 AI 回复里写的画图标记（如 image###...###）。\n副 AI 非同层出图：无需主 AI 写标记，由「副 AI」页的小模型读正文写词再出图。',
                '出图模式说明'
              )}
            </span>
          </span>
          <div class="hm-seg" id="hm-g-insertMode">
            <button type="button" class="hm-seg-btn${g.insertMode !== 'external' ? ' is-active' : ''}" data-mode="inline">同层默认</button>
            <button type="button" class="hm-seg-btn${g.insertMode === 'external' ? ' is-active' : ''}" data-mode="external">副 AI 非同层出图</button>
          </div>
        </div>
      </section>

      <section class="hm-section" data-sec-id="general_tags" data-sec-summary="${escapeHtml(g.startTag)}...${escapeHtml(g.endTag)}">
        <div class="hm-section-head">
          <h3 class="hm-section-title">
            生图标记设置
            ${renderHelpBtn(
              '沿用旧版 st-chatu8 默认格式（image###提示词###），老聊天记录可直接读取旧缓存图。如需兼容其他正则格式，可自定义开始与结束标记。',
              '生图标记说明'
            )}
          </h3>
          <button type="button" class="hm-btn hm-btn-sm" id="hm-g-reset-tags">恢复默认</button>
        </div>
        <div class="hm-grid-2">
          <div class="hm-field">
            <label class="hm-label" for="hm-g-startTag">开始标记</label>
            <input class="hm-input" id="hm-g-startTag" value="${escapeHtml(g.startTag)}" placeholder="image###" />
          </div>
          <div class="hm-field">
            <label class="hm-label" for="hm-g-endTag">结束标记</label>
            <input class="hm-input" id="hm-g-endTag" value="${escapeHtml(g.endTag)}" placeholder="###" />
          </div>
        </div>
      </section>

      <section class="hm-section" data-sec-id="general_pacing" data-sec-summary="${g.autoGenerate ? '自动画' : '手动画'} · ${g.genIntervalMs}ms">
        <div class="hm-section-head">
          <h3 class="hm-section-title">
            出图节奏
            ${renderHelpBtn(
              '控制何时自动触发画图、是否流式提前开画以及连续出图的间隔。\n点数提示：普通自动/手动出图在 Opus 订阅常规尺寸（≤1024×1024 且 ≤28 步）时为 0 点数（免费）；大尺寸、超步数或非 Opus 订阅消耗付费/订阅点数（Anlas）。关闭自动出图可避免非 Opus 误耗点数。',
              '出图节奏与点数说明'
            )}
          </h3>
        </div>
        ${renderToggleHtml({
          id: 'hm-g-autoGen',
          title: '未缓存时自动开始画',
          help: '开启时仅在刚收到最新 AI 回复完成后自动出图（浏览旧聊天、翻页或点立即扫描绝不误触扣点）；关闭后未画过的标记会显示紧凑的「点击生成插图」按钮，手动点哪张画哪张。',
          checked: g.autoGenerate,
        })}
        ${renderToggleHtml({
          id: 'hm-g-pregen',
          title: '流式预生成',
          help: 'AI 还没说完话时，只要画图标记一闭合就提前开画，减少等待（自动跳过思考链内标记）。',
          checked: g.pregenEnabled,
        })}
        ${renderToggleHtml({
          id: 'hm-g-aiRes',
          title: 'AI 自主横竖图',
          help: '提示词里带有 1216x832、横图、竖图 等字样时自动切换画布方向。',
          checked: g.aiAutoResolution,
        })}
        <div class="hm-field" style="margin-top:10px;">
          <label class="hm-label" for="hm-g-interval">
            <span>
              连续出图间隔（毫秒）
              ${renderHelpBtn('多张图排队时每张之间停顿的时间，建议 500～1500 毫秒防止触发官方限流。', '连续出图间隔')}
            </span>
            <span style="font-variant-numeric:tabular-nums;color:var(--hm-text-muted);">${g.genIntervalMs} ms</span>
          </label>
          <input class="hm-input" id="hm-g-interval" type="number" min="0" max="15000" step="100" value="${g.genIntervalMs}" />
        </div>
      </section>

      <section class="hm-section" data-sec-id="general_display" data-sec-summary="${g.pureMode ? '纯净模式:开 · ' : g.collapseByDefault ? '默认折叠 · ' : ''}${g.imageScale}% · ${g.imageAlign === 'left' ? '靠左' : g.imageAlign === 'right' ? '靠右' : '居中'}">
        <div class="hm-section-head">
          <h3 class="hm-section-title">
            图片显示与手势
            ${renderHelpBtn(
              '自定义插图在聊天里的对齐方式、缩放比例与点击/双击手势。\n偶尔需要看图可开启「默认折叠图片」（留折叠小条点开即看）；完全不想看任何插图或折叠条时可一键开启「纯净模式」彻底屏蔽。',
              '图片显示与手势说明'
            )}
          </h3>
        </div>

        <div class="hm-field">
          <span class="hm-label">对齐方式</span>
          <div class="hm-seg" id="hm-g-align">
            ${[
              ['left', '靠左'],
              ['center', '居中'],
              ['right', '靠右'],
            ]
              .map(
                ([val, text]) =>
                  `<button type="button" class="hm-seg-btn${g.imageAlign === val ? ' is-active' : ''}" data-val="${val}">${text}</button>`
              )
              .join('')}
          </div>
        </div>

        <div class="hm-field">
          <span class="hm-label">显示大小</span>
          <div class="hm-seg" id="hm-g-scale">
            ${['100', '75', '50', '25']
              .map(
                (val) =>
                  `<button type="button" class="hm-seg-btn${String(g.imageScale) === val ? ' is-active' : ''}" data-val="${val}">${val}%</button>`
              )
              .join('')}
          </div>
        </div>

        ${renderToggleHtml({
          id: 'hm-g-collapse',
          title: '默认折叠图片（偶尔点开看）',
          desc: '默认展开显示干净图片与右上角 ⋮ 快捷栏；开启后先显示折叠小条，想看哪张点哪张展开',
          checked: g.collapseByDefault,
        })}
        ${renderToggleHtml({
          id: 'hm-g-pureMode',
          title: '纯净模式（彻底屏蔽所有插图与折叠条）',
          desc: '完全不想看图时开启：一键把已出图、折叠小条、生图按钮与配图栏全部隐藏并暂停自动出图，关闭后立即原样恢复',
          checked: Boolean(g.pureMode),
        })}
        ${renderToggleHtml({
          id: 'hm-g-clickPreview',
          title: '单击图片打开单张控制台',
          desc: '点一下图片中间区域打开单张控制台，可查看参数或下载原图',
          checked: g.clickToPreview,
        })}
        ${renderToggleHtml({
          id: 'hm-g-dblRegen',
          title: '双击图片直接重画',
          desc: '不满意时双击图片中间区域直接再画一张新版本，旧图会保留可翻页',
          checked: g.dblClickRegen,
        })}
      </section>

      <section class="hm-section" data-sec-id="general_entry" data-sec-summary="${g.showPureModeQr !== false ? '快回纯净开关 · ' : ''}${g.panelSyncMode ? `同步分屏(${g.panelSyncSide === 'right' ? '右' : '左'}) · ` : ''}${g.showFab ? `悬浮球 ${Number(g.fabSize) || 46}px · ${Math.round((g.fabOpacity ?? 0.9) * 100)}%` : '悬浮球已关'}">
        <div class="hm-section-head">
          <h3 class="hm-section-title">面板显示与快捷入口</h3>
        </div>
        ${renderToggleHtml({
          id: 'hm-g-pureQr',
          title: '在快速回复中启用「纯净模式」按钮',
          desc: '自动注册为酒馆原生快速回复集「绘梦」（随快速回复抽屉一起收起/展开、继承酒馆主题样式，也可在酒馆「扩展 → 快速回复」中自由排序或收进子菜单；亦支持命令 /绘梦纯净）',
          checked: g.showPureModeQr !== false,
        })}
        ${renderToggleHtml({
          id: 'hm-g-syncMode',
          title: '电脑端同步分屏模式（双栏操作）',
          desc: '宽屏电脑（窗口宽度 ≥ 860px）上将绘梦停靠在左/右侧形成双栏，可一边在聊天区看图、重画或打字，一边实时调整画风与预设；手机端仍自动使用常规全屏窗口',
          checked: Boolean(g.panelSyncMode),
        })}
        ${
          g.panelSyncMode
            ? `
          <div class="hm-field" style="margin-top:6px;">
            <span class="hm-label">分屏停靠方向</span>
            <div class="hm-seg" id="hm-g-syncSide">
              <button type="button" class="hm-seg-btn${g.panelSyncSide !== 'right' ? ' is-active' : ''}" data-side="left">左侧停靠</button>
              <button type="button" class="hm-seg-btn${g.panelSyncSide === 'right' ? ' is-active' : ''}" data-side="right">右侧停靠</button>
            </div>
            <div class="hm-hint">也可以直接在面板右上角一键切换分屏 / 停靠侧，并拖动内侧边缘调整分屏宽度（双击恢复默认）。</div>
          </div>
        `
            : ''
        }
        ${renderToggleHtml({
          id: 'hm-g-fab',
          title: '显示悬浮球',
          desc: '屏幕边缘保留一个小画板图标，拖到顺手位置随时呼出绘梦',
          checked: g.showFab,
        })}
        ${renderToggleHtml({
          id: 'hm-g-fab-dock',
          title: '贴边吸附半隐藏',
          desc: '松手自动贴到左/右边缘只露出一部分节省视野，点击直接打开面板',
          checked: g.fabEdgeDock !== false,
        })}
        <div class="hm-grid-2" style="margin-top:8px;">
          <div class="hm-field">
            <div class="hm-range-head">
              <label class="hm-label" for="hm-g-fab-size">悬浮球大小</label>
              <span class="hm-range-val" id="hm-g-fab-size-val">${Number(g.fabSize) || 46}px</span>
            </div>
            <input class="hm-range" id="hm-g-fab-size" type="range" min="30" max="64" step="2" value="${Number(g.fabSize) || 46}" />
          </div>
          <div class="hm-field">
            <div class="hm-range-head">
              <label class="hm-label" for="hm-g-fab-opacity">不透明度</label>
              <span class="hm-range-val" id="hm-g-fab-opacity-val">${Math.round((g.fabOpacity ?? 0.9) * 100)}%</span>
            </div>
            <input class="hm-range" id="hm-g-fab-opacity" type="range" min="15" max="100" step="5" value="${Math.round((g.fabOpacity ?? 0.9) * 100)}" />
          </div>
        </div>
        <div class="hm-btn-group" style="margin-top:8px;align-items:center;">
          <button type="button" class="hm-btn hm-btn-sm" id="hm-g-scan-now">立即扫描当前聊天</button>
          ${renderHelpBtn(
            '手动强制重扫当前页面已加载的全部楼层并自愈异常槽位（有缓存显图、无缓存显「点击生成插图」按钮，绝不会自动扣点生图）。',
            '立即扫描当前聊天说明'
          )}
        </div>
        <div class="hm-hint" style="margin-top:5px;">用于手动刷新已加载楼层与修复槽位，不会自动扣点生图。</div>
      </section>
    `;

    // 绑定事件
    contentEl.querySelector('#hm-g-enabled').addEventListener('change', (e) => {
      cfg.general.enabled = e.target.checked;
      saveConfig('toggle');
      showToast(cfg.general.enabled ? '已启用绘梦' : '已暂停绘梦');
    });

    contentEl.querySelectorAll('#hm-g-insertMode .hm-seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        cfg.general.insertMode = btn.dataset.mode;
        saveConfig('insert-mode');
        renderGeneralPage();
        showToast(
          cfg.general.insertMode === 'external'
            ? '已切换为「副 AI 非同层出图」，楼层下方会出现配图按钮'
            : '已切换为「同层默认」模式'
        );
      });
    });

    const syncStartTag = (e) => {
      cfg.general.startTag = e.target.value || 'image###';
      saveConfig('tags');
    };
    contentEl.querySelector('#hm-g-startTag').addEventListener('input', syncStartTag);
    contentEl.querySelector('#hm-g-startTag').addEventListener('change', syncStartTag);

    const syncEndTag = (e) => {
      cfg.general.endTag = e.target.value || '###';
      saveConfig('tags');
    };
    contentEl.querySelector('#hm-g-endTag').addEventListener('input', syncEndTag);
    contentEl.querySelector('#hm-g-endTag').addEventListener('change', syncEndTag);

    contentEl.querySelector('#hm-g-reset-tags').addEventListener('click', () => {
      cfg.general.startTag = 'image###';
      cfg.general.endTag = '###';
      saveConfig('tags', true);
      renderGeneralPage();
      showToast('已恢复默认标记 image### ... ###', 'success');
    });

    contentEl.querySelector('#hm-g-autoGen').addEventListener('change', (e) => {
      cfg.general.autoGenerate = e.target.checked;
      saveConfig('general');
    });

    contentEl.querySelector('#hm-g-pregen').addEventListener('change', (e) => {
      cfg.general.pregenEnabled = e.target.checked;
      saveConfig('general');
    });

    contentEl.querySelector('#hm-g-aiRes').addEventListener('change', (e) => {
      cfg.general.aiAutoResolution = e.target.checked;
      saveConfig('general');
    });

    contentEl.querySelector('#hm-g-interval').addEventListener('change', (e) => {
      cfg.general.genIntervalMs = Math.max(0, parseInt(e.target.value, 10) || 0);
      saveConfig('general');
      renderGeneralPage();
    });

    contentEl.querySelectorAll('#hm-g-align .hm-seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        cfg.general.imageAlign = btn.dataset.val;
        saveConfig('display');
        renderGeneralPage();
      });
    });

    contentEl.querySelectorAll('#hm-g-scale .hm-seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        cfg.general.imageScale = btn.dataset.val;
        saveConfig('display');
        renderGeneralPage();
      });
    });

    contentEl.querySelector('#hm-g-collapse').addEventListener('change', (e) => {
      cfg.general.collapseByDefault = e.target.checked;
      saveConfig('display');
    });

    contentEl.querySelector('#hm-g-pureMode')?.addEventListener('change', (e) => {
      const nowPure = setPureMode(e.target.checked, cfg);
      showToast(
        nowPure ? '已开启纯净模式：所有插图与折叠条已彻底隐藏' : '已退出纯净模式：聊天插图显示已恢复',
        nowPure ? 'success' : 'info'
      );
    });

    contentEl.querySelector('#hm-g-clickPreview').addEventListener('change', (e) => {
      cfg.general.clickToPreview = e.target.checked;
      saveConfig('display');
    });

    contentEl.querySelector('#hm-g-dblRegen').addEventListener('change', (e) => {
      cfg.general.dblClickRegen = e.target.checked;
      saveConfig('display');
    });

    contentEl.querySelector('#hm-g-pureQr')?.addEventListener('change', (e) => {
      cfg.general.showPureModeQr = e.target.checked;
      saveConfig('qr', true);
      renderGeneralPage();
      showToast(
        cfg.general.showPureModeQr
          ? '已在快速回复栏显示「纯净模式」快捷按钮'
          : '已从快速回复栏隐藏「纯净模式」按钮'
      );
    });

    contentEl.querySelector('#hm-g-syncMode')?.addEventListener('change', (e) => {
      setSyncMode(e.target.checked);
    });

    contentEl.querySelectorAll('#hm-g-syncSide .hm-seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextSide = btn.dataset.side === 'right' ? 'right' : 'left';
        if (cfg.general.panelSyncSide === nextSide) return;
        cfg.general.panelSyncSide = nextSide;
        saveConfig('display');
        applyPanelLayoutMode();
        renderGeneralPage();
        showToast(nextSide === 'right' ? '同步分屏已切至右侧停靠' : '同步分屏已切至左侧停靠');
      });
    });

    contentEl.querySelector('#hm-g-fab').addEventListener('change', (e) => {
      cfg.general.showFab = e.target.checked;
      saveConfig('fab');
      if (typeof onFabVisibilityChange === 'function') onFabVisibilityChange();
    });

    contentEl.querySelector('#hm-g-fab-dock').addEventListener('change', (e) => {
      cfg.general.fabEdgeDock = e.target.checked;
      saveConfig('fab');
      if (typeof onFabVisibilityChange === 'function') onFabVisibilityChange();
    });

    const fabSizeInput = contentEl.querySelector('#hm-g-fab-size');
    const fabSizeVal = contentEl.querySelector('#hm-g-fab-size-val');
    fabSizeInput.addEventListener('input', (e) => {
      const sz = Math.max(30, Math.min(64, parseInt(e.target.value, 10) || 46));
      cfg.general.fabSize = sz;
      if (fabSizeVal) fabSizeVal.textContent = `${sz}px`;
      if (typeof onFabVisibilityChange === 'function') onFabVisibilityChange();
    });
    fabSizeInput.addEventListener('change', () => saveConfig('fab'));

    const fabOpacityInput = contentEl.querySelector('#hm-g-fab-opacity');
    const fabOpacityVal = contentEl.querySelector('#hm-g-fab-opacity-val');
    fabOpacityInput.addEventListener('input', (e) => {
      const pct = Math.max(15, Math.min(100, parseInt(e.target.value, 10) || 90));
      cfg.general.fabOpacity = Number((pct / 100).toFixed(2));
      if (fabOpacityVal) fabOpacityVal.textContent = `${pct}%`;
      if (typeof onFabVisibilityChange === 'function') onFabVisibilityChange();
    });
    fabOpacityInput.addEventListener('change', () => saveConfig('fab'));

    contentEl.querySelector('#hm-g-scan-now').addEventListener('click', async () => {
      await scanAllMessages({
        forceRehydrate: true,
        allowAutoGenerate: false,
        scanAllLoaded: true,
      });
      showToast('已重扫当前页面全部已加载楼层（未触发自动生图）', 'success');
    });

    bindCollapsibleSections(contentEl);
    });
  }

  /* ==================== Page 2: 画室参数 ==================== */
  function renderStudioPage() {
    return runTabRenderPreservingScroll('studio', () => {
    const cfg = getConfig();
    const profile = getActiveNaiProfile(cfg);
    const { groups: styleGroups, activeGroup: styleActiveGroup } = ensureStyleGroups(cfg);
    const { id: styleId, preset: stylePreset } = getActiveStylePreset(cfg);
    const modelId = profile.model || 'nai-diffusion-4-5-full';
    const isV3 = modelId === 'nai-diffusion-3';
    const isV5 = modelId.includes('nai-diffusion-5');
    const isV5Full = modelId === 'nai-diffusion-5-full';
    const isMedium = isV5Full && profile.v5Effort === 'medium';

    const profileNames = Object.keys(cfg.novelai.profiles);
    const allStyleNames = Object.keys(cfg.styles.presets);
    const favStyleNames = getFavoriteStylePresetNames(cfg);
    const filteredStyleNames = getStylePresetNamesByGroup(styleActiveGroup, cfg);
    const visibleStyleNames = filteredStyleNames.includes(styleId)
      ? filteredStyleNames
      : [styleId, ...filteredStyleNames];
    const isRealActiveGroup = styleActiveGroup !== STYLE_ALL_GROUP && styleActiveGroup !== STYLE_FAV_GROUP;
    const defaultStyleGroup = styleGroups[0] || '默认分组';
    if (!sgroupRenameTarget || !styleGroups.includes(sgroupRenameTarget)) {
      sgroupRenameTarget = isRealActiveGroup
        ? styleActiveGroup
        : styleGroups.includes(stylePreset.group)
          ? stylePreset.group
          : defaultStyleGroup;
    }

    const modelShort =
      NAI_MODELS.find((m) => m.id === modelId)?.label?.split('（')[0] || modelId;
    const activeProfileId = cfg.novelai.activeProfileId;
    const profileDirty = isPresetDirty('profile', activeProfileId, cfg);
    const styleDirty = isPresetDirty('style', styleId, cfg);

    contentEl.innerHTML = `
      <div class="hm-page-head">
        <h2 class="hm-page-title">画室参数</h2>
        <p class="hm-page-desc">点击各板块标题可折叠收纳不常用的设置，下次打开自动记住状态。</p>
      </div>

      <section class="hm-section" data-sec-id="studio_account" data-sec-summary="${cfg.novelai.client === 'browser' ? '浏览器直连' : '酒馆代理'}${cfg.novelai.apiKey ? ' · 已填Key' : ' · 未填Key'}">
        <div class="hm-section-head">
          <h3 class="hm-section-title">
            账号与连接
            ${renderHelpBtn(
              '在 NovelAI 官网 Account → Get Persistent API Token 获取以 pst- 开头的持久令牌。\n浏览器直连支持完整 V4/V5 特性；若手机直连跨域受限，可切到「酒馆后端代理」。\n点「一键测试连接」可实时查看订阅档位与剩余点数（Anlas），测试本身 0 点数。',
              '账号与连接说明'
            )}
          </h3>
        </div>

        <div class="hm-field">
          <label class="hm-label" for="hm-s-key">NovelAI API Key</label>
          <div class="hm-input-row">
            <input class="hm-input" id="hm-s-key" type="${keyVisible ? 'text' : 'password'}" value="${escapeHtml(cfg.novelai.apiKey)}" placeholder="粘贴 pst-... 持久令牌" autocomplete="off" />
            <button type="button" class="hm-btn hm-btn-sm" id="hm-s-toggle-key">${keyVisible ? '隐藏' : '显示'}</button>
          </div>
        </div>

        <div class="hm-field">
          <span class="hm-label">出图通道</span>
          <div class="hm-seg" id="hm-s-client">
            <button type="button" class="hm-seg-btn${cfg.novelai.client === 'browser' ? ' is-active' : ''}" data-val="browser">浏览器直连（推荐）</button>
            <button type="button" class="hm-seg-btn${cfg.novelai.client === 'jiuguan' ? ' is-active' : ''}" data-val="jiuguan">酒馆后端代理</button>
          </div>
        </div>

        ${
          cfg.novelai.client === 'browser'
            ? `
        <div class="hm-field">
          <label class="hm-label" for="hm-s-siteMode">服务站点</label>
          <select class="hm-select" id="hm-s-siteMode">
            <option value="official"${cfg.novelai.siteMode === 'official' ? ' selected' : ''}>官方直连（image.novelai.net）</option>
            <option value="custom"${cfg.novelai.siteMode === 'custom' ? ' selected' : ''}>自定义反代地址</option>
          </select>
        </div>
        ${
          cfg.novelai.siteMode === 'custom'
            ? `<div class="hm-field">
                 <label class="hm-label" for="hm-s-customUrl">反代地址</label>
                 <input class="hm-input" id="hm-s-customUrl" value="${escapeHtml(cfg.novelai.customSiteUrl)}" placeholder="https://你的反代域名" />
               </div>`
            : ''
        }
        `
            : ''
        }

        <div class="hm-btn-group" style="margin-top:10px;">
          <button type="button" class="hm-btn hm-btn-primary hm-btn-sm" id="hm-s-test-conn">一键测试连接</button>
        </div>

        ${
          connState
            ? `<div class="hm-conn-result ${connState.ok ? 'is-ok' : 'is-err'}">${escapeHtml(connState.text)}</div>`
            : ''
        }
      </section>

      <section class="hm-section" data-sec-id="studio_model" data-sec-summary="${escapeHtml(modelShort)} · ${profile.width}×${profile.height}">
        <div class="hm-section-head">
          <h3 class="hm-section-title">
            模型与基础参数
            ${renderHelpBtn(
              '这里配置生图模型、画布尺寸、步数、服从度与采样器，支持存成多套参数档案一键切换。\n点数消耗（NovelAI Anlas）：\n· Opus 订阅：常规尺寸（总像素 ≤ 1024×1024，如 832×1216 / 1216×832 / 1024×1024）且步数 ≤ 28 步，普通出图 0 点数（免费）。\n· 大尺寸（如 1024×1536）、步数 > 28 步，或非 Opus（Tablet / Scroll / 免费档）：每次出图消耗付费/订阅点数（Anlas），具体按官方尺寸与步数公式计费。\n· V5 省流快速（14 步）：官方降低单张点数消耗。',
              '模型参数与点数消耗说明'
            )}
          </h3>
        </div>

        <div class="hm-field">
          <label class="hm-label" for="hm-s-profile">参数档案</label>
          <div class="hm-draft-bar is-top is-dirty" id="hm-s-profile-draft-bar"${profileDirty ? '' : ' hidden'}>
            <span class="hm-draft-status" id="hm-s-profile-draft-text">参数档案有修改</span>
            <div class="hm-btn-group">
              <button type="button" class="hm-btn hm-btn-xs" id="hm-s-revert-profile-bar">还原</button>
              <button type="button" class="hm-btn hm-btn-xs hm-btn-primary" id="hm-s-save-profile-bar">保存档案</button>
            </div>
          </div>
          <div class="hm-input-row">
            <select class="hm-select" id="hm-s-profile">
              ${profileNames
                .map(
                  (name) =>
                    `<option value="${escapeHtml(name)}"${name === cfg.novelai.activeProfileId ? ' selected' : ''}>${escapeHtml(name)}</option>`
                )
                .join('')}
            </select>
            <button type="button" class="hm-btn hm-btn-sm" id="hm-s-new-profile">新建</button>
            <button type="button" class="hm-btn hm-btn-sm" id="hm-s-ren-profile">改名</button>
            ${
              profileNames.length > 1
                ? `<button type="button" class="hm-btn hm-btn-sm hm-btn-danger" id="hm-s-del-profile">删除</button>`
                : ''
            }
          </div>
          ${
            inlineMode === 'new-profile' || inlineMode === 'ren-profile'
              ? `<div class="hm-inline-bar">
                   <input class="hm-input" id="hm-s-profile-input" value="${inlineMode === 'ren-profile' ? escapeHtml(cfg.novelai.activeProfileId) : ''}" placeholder="${inlineMode === 'ren-profile' ? '输入新的档案名称' : '输入新档案名，如：V5 竖图'}" />
                   <button type="button" class="hm-btn hm-btn-sm hm-btn-primary" id="hm-s-profile-ok">保存</button>
                   <button type="button" class="hm-btn hm-btn-sm" id="hm-s-inline-cancel">取消</button>
                 </div>`
              : ''
          }
        </div>

        <div class="hm-field">
          <label class="hm-label" for="hm-s-model">绘画模型</label>
          <select class="hm-select" id="hm-s-model">
            ${NAI_MODELS.map(
              (m) => `<option value="${m.id}"${m.id === modelId ? ' selected' : ''}>${m.label}</option>`
            ).join('')}
          </select>
        </div>

        ${
          isV5Full
            ? `<div class="hm-field">
                 <span class="hm-label">V5 算力档位</span>
                 <div class="hm-seg" id="hm-s-v5effort">
                   <button type="button" class="hm-seg-btn${profile.v5Effort !== 'medium' ? ' is-active' : ''}" data-val="high">标准高画质</button>
                   <button type="button" class="hm-seg-btn${profile.v5Effort === 'medium' ? ' is-active' : ''}" data-val="medium">省流快速（14步）</button>
                 </div>
               </div>`
            : ''
        }

        <div class="hm-field">
          <span class="hm-label">画布尺寸（64 的倍数）</span>
          <div class="hm-quick-sizes">
            ${NAI_SIZE_PRESETS.map(
              (p) =>
                `<button type="button" class="hm-quick-size-btn${Number(profile.width) === p.w && Number(profile.height) === p.h ? ' is-active' : ''}" data-w="${p.w}" data-h="${p.h}">${p.label}</button>`
            ).join('')}
          </div>
          <div class="hm-grid-2">
            <div class="hm-field">
              <label class="hm-label" for="hm-s-width">宽度</label>
              <input class="hm-input" id="hm-s-width" type="number" step="64" min="64" max="2048" value="${profile.width}" />
            </div>
            <div class="hm-field">
              <label class="hm-label" for="hm-s-height">高度</label>
              <input class="hm-input" id="hm-s-height" type="number" step="64" min="64" max="2048" value="${profile.height}" />
            </div>
          </div>
        </div>

        <div class="hm-grid-2" style="margin-top:12px;">
          <div class="hm-field">
            <label class="hm-label" for="hm-s-steps">步数（Steps）</label>
            <input class="hm-input" id="hm-s-steps" type="number" min="1" max="50" value="${isMedium ? 14 : profile.steps}" ${isMedium ? 'disabled' : ''} />
          </div>
          <div class="hm-field">
            <label class="hm-label" for="hm-s-scale">提示词服从度</label>
            <input class="hm-input" id="hm-s-scale" type="number" step="0.5" min="0" max="20" value="${profile.scale}" />
          </div>
        </div>

        <div class="hm-grid-2" style="margin-top:12px;">
          <div class="hm-field">
            <label class="hm-label" for="hm-s-rescale">色彩平衡（Rescale）</label>
            <input class="hm-input" id="hm-s-rescale" type="number" step="0.02" min="0" max="1" value="${profile.cfgRescale}" ${isMedium ? 'disabled' : ''} />
          </div>
          <div class="hm-field">
            <label class="hm-label" for="hm-s-seed">种子（0 为随机）</label>
            <input class="hm-input" id="hm-s-seed" type="number" min="0" value="${profile.seed}" />
          </div>
        </div>

        <div class="hm-grid-2" style="margin-top:12px;">
          <div class="hm-field">
            <label class="hm-label" for="hm-s-sampler">采样器</label>
            <select class="hm-select" id="hm-s-sampler" ${isMedium ? 'disabled' : ''}>
              ${NAI_SAMPLERS.map(
                (s) => `<option value="${s.id}"${s.id === profile.sampler ? ' selected' : ''}>${s.label}</option>`
              ).join('')}
            </select>
          </div>
          <div class="hm-field">
            <label class="hm-label" for="hm-s-schedule">${isV5 ? 'V5 噪点表' : '噪点表'}</label>
            <select class="hm-select" id="hm-s-schedule">
              ${(isV5 ? NAI_V5_SCHEDULES : NAI_SCHEDULES)
                .map((sc) => {
                  const current = isV5 ? profile.v5Schedule : profile.noiseSchedule;
                  return `<option value="${sc.id}"${sc.id === current ? ' selected' : ''}>${sc.label}</option>`;
                })
                .join('')}
            </select>
          </div>
        </div>

        <div class="hm-field" style="margin-top:12px;">
          <label class="hm-label" for="hm-s-ucp">内置防崩负面词（UCP）</label>
          <select class="hm-select" id="hm-s-ucp">
            ${NAI_UCP_PRESETS.map(
              (u) => `<option value="${u.id}"${u.id === profile.ucpPreset ? ' selected' : ''}>${u.label}</option>`
            ).join('')}
          </select>
        </div>

        <div style="margin-top:8px;">
          ${renderToggleHtml({
            id: 'hm-s-aqt',
            title: '自动加画质词（AQT）',
            desc: '按当前模型自动在末尾补上官方推荐画质词',
            checked: profile.aqtEnabled,
          })}
          ${
            isV3
              ? renderToggleHtml({
                  id: 'hm-s-sm',
                  title: 'SMEA 细节增强（仅 V3）',
                  desc: '提升大图构图稳定性',
                  checked: profile.sm,
                }) +
                renderToggleHtml({
                  id: 'hm-s-smdyn',
                  title: 'SMEA DYN 动态增强',
                  desc: '开启 SMEA 时柔化线条防止过曝',
                  checked: profile.smDyn,
                }) +
                renderToggleHtml({
                  id: 'hm-s-decrisper',
                  title: '防爆锐化（Decrisper）',
                  desc: '高服从度时抑制色彩过饱和',
                  checked: profile.decrisper,
                })
              : ''
          }
          ${
            !isV5
              ? renderToggleHtml({
                  id: 'hm-s-variety',
                  title: '构图多样性增强（Variety+）',
                  desc: '减少脸盲与雷同构图，适合 V3/V4/V4.5',
                  checked: profile.variety,
                })
              : ''
          }
          ${
            !isV3
              ? renderToggleHtml({
                  id: 'hm-s-aiCoords',
                  title: 'AI 自动安排人物站位',
                  desc: '分角色提示词下让模型自己决定人物位置，更自然',
                  checked: profile.aiDefaultCoords,
                })
              : ''
          }
          ${
            isV5
              ? renderToggleHtml({
                  id: 'hm-s-straightAlpha',
                  title: '直通透明通道（V5 透明底）',
                  desc: '适合画角色立绘或贴纸素材（straight_alpha）',
                  checked: profile.straightAlpha,
                })
              : ''
          }
          ${renderToggleHtml({
            id: 'hm-s-furry',
            title: '开启兽人画风前缀（fur dataset）',
            desc: '画福瑞/兽人题材时打开',
            checked: profile.addFurryDataset,
          })}
        </div>
      </section>

      <section class="hm-section" data-sec-id="studio_styles" data-sec-summary="${escapeHtml(styleId)}">
        <div class="hm-section-head">
          <h3 class="hm-section-title">
            画风预设
            ${renderHelpBtn(
              '保存多套常用画师串、前置词、后置词与负面词，支持按分组整理与随机抽取。\n可点击右上角「体检 / 诊断 / 整理 / 预览」分别进入快速体检、单套预设诊断与对比试画、全库整理助手或画风预览管理。\n点数消耗：0 点数（纯提示词组合）。',
              '画风预设与分组说明'
            )}
          </h3>
          <div class="hm-btn-group hm-style-head-ops">
            <button type="button" class="hm-btn hm-btn-sm" id="hm-s-open-style-scan">体检</button>
            <button type="button" class="hm-btn hm-btn-sm" id="hm-s-open-style-diagnose">诊断</button>
            <button type="button" class="hm-btn hm-btn-sm" id="hm-s-open-style-organize">整理</button>
            <button type="button" class="hm-btn hm-btn-sm" id="hm-s-open-style-org">预览</button>
          </div>
        </div>

        <!-- 画风分组筛选栏 -->
        <div class="hm-field">
          <label class="hm-label" for="hm-s-style-group">画风分组</label>
          <div class="hm-input-row">
            <select class="hm-select" id="hm-s-style-group">
              <option value="${STYLE_ALL_GROUP}"${styleActiveGroup === STYLE_ALL_GROUP ? ' selected' : ''}>全部分组（${allStyleNames.length}）</option>
              <option value="${STYLE_FAV_GROUP}"${styleActiveGroup === STYLE_FAV_GROUP ? ' selected' : ''}>★ 收藏（${favStyleNames.length}）</option>
              ${styleGroups
                .map((g) => {
                  const cnt = getStylePresetNamesByGroup(g, cfg).length;
                  return `<option value="${escapeHtml(g)}"${g === styleActiveGroup ? ' selected' : ''}>${escapeHtml(g)}（${cnt}）</option>`;
                })
                .join('')}
            </select>
            <button type="button" class="hm-btn hm-btn-sm" id="hm-s-new-sgroup">建组</button>
            <button type="button" class="hm-btn hm-btn-sm" id="hm-s-ren-sgroup">改名</button>
            ${
              isRealActiveGroup && styleGroups.length > 1
                ? `<button type="button" class="hm-btn hm-btn-sm hm-btn-danger" id="hm-s-del-sgroup">删组</button>`
                : ''
            }
          </div>
          ${
            inlineMode === 'new-sgroup' || inlineMode === 'ren-sgroup'
              ? `<div class="hm-inline-bar">
                   ${
                     inlineMode === 'ren-sgroup' && !isRealActiveGroup
                       ? `<select class="hm-select hm-inline-target-sel" id="hm-s-sgroup-target" aria-label="选择要改名的分组">
                            ${styleGroups
                              .map(
                                (g) =>
                                  `<option value="${escapeHtml(g)}"${g === sgroupRenameTarget ? ' selected' : ''}>${escapeHtml(g)}</option>`
                              )
                              .join('')}
                          </select>`
                       : ''
                   }
                   <input class="hm-input" id="hm-s-sgroup-input" value="${inlineMode === 'ren-sgroup' ? escapeHtml(isRealActiveGroup ? styleActiveGroup : sgroupRenameTarget) : ''}" placeholder="${inlineMode === 'ren-sgroup' ? '输入新分组名（回车保存）' : '输入分组名，如：Q版 / 厚涂'}" />
                   <button type="button" class="hm-btn hm-btn-sm hm-btn-primary" id="hm-s-sgroup-ok">保存</button>
                   <button type="button" class="hm-btn hm-btn-sm" id="hm-s-inline-cancel">取消</button>
                 </div>`
              : ''
          }
        </div>

        <div class="hm-field">
          <label class="hm-label" for="hm-s-style">当前画风</label>
          <div class="hm-draft-bar is-top is-dirty" id="hm-s-style-draft-bar"${styleDirty ? '' : ' hidden'}>
            <span class="hm-draft-status" id="hm-s-style-draft-text">画风预设有修改</span>
            <div class="hm-btn-group">
              <button type="button" class="hm-btn hm-btn-xs" id="hm-s-revert-style-bar">还原</button>
              <button type="button" class="hm-btn hm-btn-xs hm-btn-primary" id="hm-s-save-style-bar">保存画风</button>
            </div>
          </div>
          <div class="hm-input-row">
            <select class="hm-select" id="hm-s-style">
              ${visibleStyleNames
                .map((name) => {
                  const isFavOpt = Boolean(cfg.styles.presets[name]?.favorite);
                  return `<option value="${escapeHtml(name)}"${name === styleId ? ' selected' : ''}>${isFavOpt ? '★ ' : ''}${escapeHtml(name)}</option>`;
                })
                .join('')}
            </select>
            <button type="button" class="hm-btn hm-btn-sm" id="hm-s-new-style">新建</button>
            <button type="button" class="hm-btn hm-btn-sm" id="hm-s-ren-style">改名</button>
            ${
              allStyleNames.length > 1
                ? `<button type="button" class="hm-btn hm-btn-sm hm-btn-danger" id="hm-s-del-style">删除</button>`
                : ''
            }
          </div>
          ${
            styleActiveGroup === STYLE_FAV_GROUP && favStyleNames.length === 0
              ? `<div class="hm-hint" style="margin-top:4px;">当前尚未收藏画风，点亮下方画风名称前的星星即可加入收藏（不影响原本分组）。</div>`
              : ''
          }
          ${
            inlineMode === 'new-style' || inlineMode === 'ren-style'
              ? `<div class="hm-inline-bar">
                   <input class="hm-input" id="hm-s-style-input" value="${inlineMode === 'ren-style' ? escapeHtml(styleId) : ''}" placeholder="${inlineMode === 'ren-style' ? '输入新的画风名称（回车保存）' : '输入画风名，如：厚涂油画'}" />
                   <button type="button" class="hm-btn hm-btn-sm hm-btn-primary" id="hm-s-style-ok">保存</button>
                   <button type="button" class="hm-btn hm-btn-sm" id="hm-s-inline-cancel">取消</button>
                 </div>`
              : ''
          }
        </div>

        <!-- 当前画风预览图与所属分组条 -->
        ${(() => {
          const syncStylePrevUrl = stylePreset.previewImageId ? peekConfigImageSync(stylePreset.previewImageId) : null;
          const autoBadgeHtml =
            stylePreset.previewImageId && stylePreset.previewSource === 'auto'
              ? `<span class="hm-style-auto-badge" title="首次出图自动配图，不会再被自动覆盖">自动</span>`
              : '';
          const innerHtml = syncStylePrevUrl
            ? `<img src="${escapeHtml(syncStylePrevUrl)}" alt="画风预览" />`
            : `<span>${stylePreset.previewImageId ? '加载中' : '暂无预览'}</span>`;
          return `
        <div class="hm-style-preview-row">
          <div class="hm-style-preview-box${stylePreset.previewImageId ? ' has-img' : ''}" id="hm-style-preview-box"${syncStylePrevUrl ? ' data-sync-loaded="1" style="cursor:zoom-in;"' : ''}>
            ${autoBadgeHtml}
            ${innerHtml}
          </div>`;
        })()}
          <div class="hm-style-preview-ops">
            <div class="hm-style-preview-name-row">
              <button type="button" class="hm-star-btn${stylePreset.favorite ? ' is-fav' : ''}" id="hm-s-fav-style" title="${stylePreset.favorite ? '已收藏（点击取消收藏，不影响原分组）' : '点击收藏该画风（不影响原分组）'}" aria-label="${stylePreset.favorite ? '取消收藏' : '加入收藏'}">${renderStarSvg(Boolean(stylePreset.favorite))}</button>
              <div class="hm-style-preview-name" title="${escapeHtml(styleId)}">${escapeHtml(styleId)}</div>
            </div>
            <div class="hm-input-row">
              <span class="hm-hint" style="white-space:nowrap;">所属分组</span>
              <select class="hm-select" id="hm-s-style-assign-group" style="min-height:30px;font-size:12px;padding:2px 8px;">
                ${styleGroups
                  .map(
                    (g) =>
                      `<option value="${escapeHtml(g)}"${(stylePreset.group || defaultStyleGroup) === g ? ' selected' : ''}>${escapeHtml(g)}</option>`
                  )
                  .join('')}
              </select>
            </div>
            <div class="hm-btn-group hm-style-prev-btns">
              <button type="button" class="hm-btn hm-btn-sm" id="hm-s-upload-style-prev">${stylePreset.previewImageId ? '换图' : '传图'}</button>
              ${stylePreset.previewImageId ? `<button type="button" class="hm-btn hm-btn-sm hm-btn-danger" id="hm-s-clear-style-prev">清除</button>` : ''}
              <input type="file" id="hm-s-style-prev-file" accept="image/*" style="display:none;" />
            </div>
            <div class="hm-hint" id="hm-style-preview-hint" style="margin-top:0;">${
              stylePreset.previewImageId
                ? stylePreset.previewSource === 'auto'
                  ? '自动配图 · 已有封面不再覆盖'
                  : '手动封面 · 点左侧图可放大'
                : cfg.styles.autoPreviewFromGen !== false
                  ? '暂无预览 · 首次出图自动配图'
                  : '传图后按原图清晰度保存'
            }</div>
            ${(() => {
              const curIdx = Math.max(0, visibleStyleNames.indexOf(styleId));
              const canStep = visibleStyleNames.length > 1;
              return `
                <div class="hm-style-preview-pager">
                  <button type="button" class="hm-btn hm-btn-xs hm-style-pager-btn" id="hm-s-prev-style"${canStep ? '' : ' disabled'} title="上一个画风预设" aria-label="上一个画风预设"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg></button>
                  <span class="hm-style-pager-pos">${curIdx + 1} / ${visibleStyleNames.length}</span>
                  <button type="button" class="hm-btn hm-btn-xs hm-style-pager-btn" id="hm-s-next-style"${canStep ? '' : ' disabled'} title="下一个画风预设" aria-label="下一个画风预设"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg></button>
                </div>
              `;
            })()}
          </div>
        </div>

        ${renderToggleHtml({
          id: 'hm-s-randomStyle',
          title: '每次出图随机抽画风',
          help: '开启后每张图自动随机抽取一套画风预设，可进一步限定「仅在收藏画风中随机」。',
          checked: cfg.styles.randomEnabled,
        })}

        ${
          cfg.styles.randomEnabled
            ? `<div class="hm-sub-toggle">
                ${renderToggleHtml({
                  id: 'hm-s-randomFavOnly',
                  title: '仅在收藏画风中随机',
                  desc:
                    favStyleNames.length >= 2
                      ? `当前已收藏 ${favStyleNames.length} 套画风，将在收藏内随机轮换`
                      : favStyleNames.length === 1
                        ? '当前仅收藏 1 套画风（再点亮 1 颗星即可随机轮换）'
                        : '尚未收藏任何画风（暂无收藏时将暂用当前画风）',
                  checked: Boolean(cfg.styles.randomFavoritesOnly),
                })}
              </div>`
            : ''
        }

        ${renderToggleHtml({
          id: 'hm-s-autoPreviewFromGen',
          title: '无预览图时自动配首张出图为封面',
          help: '仅对「尚无预览图」的画风生效：首次使用该画风出图时自动压成轻量缩略图作为封面；一旦已有预览图便不再自动覆写，不堆积旧图、无多余读写。如需更换可点「换图」或「清除」后重新自动配图。',
          checked: cfg.styles.autoPreviewFromGen !== false,
        })}

        <div class="hm-field" style="margin-top:8px;">
          <label class="hm-label" for="hm-s-fixedPre">固定前置画风词</label>
          <textarea class="hm-textarea" id="hm-s-fixedPre" placeholder="加在提示词最前面，例如画师串、色彩风格">${escapeHtml(stylePreset.fixedPrompt)}</textarea>
        </div>
        <div class="hm-field">
          <label class="hm-label" for="hm-s-fixedEnd">固定后置补充词</label>
          <textarea class="hm-textarea" id="hm-s-fixedEnd" placeholder="加在提示词后面，例如光影、镜头氛围">${escapeHtml(stylePreset.fixedPromptEnd)}</textarea>
        </div>
        <div class="hm-field">
          <label class="hm-label" for="hm-s-fixedNeg">固定负面词</label>
          <textarea class="hm-textarea" id="hm-s-fixedNeg" placeholder="不想出现的画面元素，会与内置防崩词合并">${escapeHtml(stylePreset.negativePrompt)}</textarea>
        </div>

        ${(() => {
          const svOv = normalizeStyleVibeOverride(stylePreset.vibeOverride);
          const { library: vibeLib, groups: vibeGrps, libMap: vibeLibMap } = ensureVibeStore(cfg);
          const vibeGroupNames = Object.keys(vibeGrps);
          const selectedGroupId = vibeGrps[svOv.groupId] ? svOv.groupId : vibeGroupNames[0] || '';
          const addedIds = new Set(svOv.items.map((it) => it.vibeId));
          const addableVibes = vibeLib.filter((f) => !addedIds.has(f.id));
          const selGrpItems = selectedGroupId && vibeGrps[selectedGroupId]?.items ? vibeGrps[selectedGroupId].items : [];
          const selGrpNames = selGrpItems
            .filter((it) => it.enabled !== false)
            .map((it) => vibeLibMap.get(it.vibeId)?.name)
            .filter(Boolean);

          return `
            <div class="hm-style-vibe-wrap">
              <label class="hm-style-vibe-check" for="hm-s-style-vibe-en">
                <input type="checkbox" id="hm-s-style-vibe-en" ${svOv.enabled ? 'checked' : ''} />
                <span>单独设置本画风 Vibe</span>
                ${renderHelpBtn(
                  '默认不勾选：出图时跟随下方「画风参考（Vibe）」的全局设置。\n勾选后：仅在使用当前画风预设出图时，改用这里指定的 Vibe 搭配（可直接复用已有分组、为本画风自定义专属组合与强度，或本画风关闭 Vibe）。\n只保存轻量的滤镜引用与强度数值，不复制文件、不影响性能。',
                  '画风专属 Vibe 说明'
                )}
              </label>
              ${
                svOv.enabled
                  ? `
                <div class="hm-style-vibe-box">
                  <div class="hm-seg" id="hm-s-svibe-mode">
                    <button type="button" class="hm-seg-btn${svOv.mode === 'group' ? ' is-active' : ''}" data-val="group">复用已有分组</button>
                    <button type="button" class="hm-seg-btn${svOv.mode === 'custom' ? ' is-active' : ''}" data-val="custom">专属自定义</button>
                    <button type="button" class="hm-seg-btn${svOv.mode === 'off' ? ' is-active' : ''}" data-val="off">本画风不用</button>
                  </div>

                  ${
                    svOv.mode === 'group'
                      ? `
                    <div class="hm-field" style="margin-top:8px;">
                      <label class="hm-label" for="hm-s-svibe-group">选择 Vibe 方案分组</label>
                      <select class="hm-select" id="hm-s-svibe-group">
                        ${
                          vibeGroupNames.length === 0
                            ? `<option value="">暂无可用分组</option>`
                            : vibeGroupNames
                                .map((gn) => {
                                  const cnt = (vibeGrps[gn]?.items || []).filter((x) => x.enabled !== false).length;
                                  return `<option value="${escapeHtml(gn)}"${gn === selectedGroupId ? ' selected' : ''}>${escapeHtml(gn)}（${cnt} 条启用）</option>`;
                                })
                                .join('')
                        }
                      </select>
                      <div class="hm-hint" style="margin-top:4px;">${
                        selGrpNames.length > 0
                          ? `包含：${escapeHtml(selGrpNames.join('、'))}`
                          : '该分组里暂无启用的 Vibe，请先到下方「画风参考」里加入滤镜。'
                      }</div>
                    </div>
                    <label class="hm-style-vibe-subcheck">
                      <input type="checkbox" id="hm-s-svibe-norm" ${svOv.normalizeStrength ? 'checked' : ''} />
                      <span>多张 Vibe 强度自动归一化（NAI 4.5+ 推荐）</span>
                    </label>
                  `
                      : svOv.mode === 'custom'
                        ? `
                    <div class="hm-field" style="margin-top:8px;">
                      <span class="hm-label">从 Vibe 滤镜库选入本画风专属搭配</span>
                      ${
                        vibeLib.length === 0
                          ? `<div class="hm-hint">Vibe 滤镜库还是空的，请先到下方「画风参考（Vibe）」导入 .naiv4vibe 或参考图。</div>`
                          : addableVibes.length === 0
                            ? `<div class="hm-hint">滤镜库中的 Vibe 已全部加入本画风。</div>`
                            : `
                          <div class="hm-input-row">
                            <select class="hm-select" id="hm-s-svibe-add-sel">
                              ${(() => {
                                const defIdx = Math.min(
                                  Math.max(0, lastCustomVibeAddIdx),
                                  Math.max(0, addableVibes.length - 1)
                                );
                                return addableVibes
                                  .map(
                                    (f, idx) =>
                                      `<option value="${escapeHtml(f.id)}"${idx === defIdx ? ' selected' : ''}>${escapeHtml(f.name || '未命名 Vibe')}</option>`
                                  )
                                  .join('');
                              })()}
                            </select>
                            <button type="button" class="hm-btn hm-btn-sm hm-btn-primary" id="hm-s-svibe-add-btn">+ 加入</button>
                          </div>
                        `
                      }
                    </div>
                    ${
                      svOv.items.length === 0
                        ? `<div class="hm-hint" style="margin-top:4px;">尚未加入任何 Vibe，请选好滤镜后点右侧「+ 加入」（未加入时本画风出图不附加 Vibe，不会回退全局）。</div>`
                        : `
                      <div class="hm-svibe-list" id="hm-s-svibe-list">
                        ${svOv.items
                          .map((it, idx) => {
                            const f = vibeLibMap.get(it.vibeId);
                            if (!f) return '';
                            const rawStr = Number(it.strength);
                            const sVal = Number.isFinite(rawStr) ? Math.min(1, Math.max(0.05, rawStr)) : 0.6;
                            return `
                              <div class="hm-svibe-row" data-svidx="${idx}" data-vibe-id="${escapeHtml(it.vibeId)}">
                                <div class="hm-svibe-row-top">
                                  <label class="hm-svibe-name-wrap">
                                    <input type="checkbox" class="hm-svibe-en" ${it.enabled !== false ? 'checked' : ''} />
                                    <span class="hm-svibe-name" title="${escapeHtml(f.name || 'Vibe')}">${escapeHtml(f.name || '未命名 Vibe')}</span>
                                  </label>
                                  <span class="hm-svibe-val">${sVal.toFixed(2)}</span>
                                  <button type="button" class="hm-rep-del hm-svibe-del" title="从本画风移除" aria-label="移除">×</button>
                                </div>
                                <input type="range" class="hm-range hm-svibe-range" min="0.05" max="1" step="0.05" value="${sVal}" />
                              </div>
                            `;
                          })
                          .join('')}
                      </div>
                      <label class="hm-style-vibe-subcheck" style="margin-top:6px;">
                        <input type="checkbox" id="hm-s-svibe-norm" ${svOv.normalizeStrength ? 'checked' : ''} />
                        <span>多张 Vibe 强度自动归一化（NAI 4.5+ 推荐）</span>
                      </label>
                    `
                    }
                  `
                        : `
                    <div class="hm-hint" style="margin-top:6px;">使用本画风预设出图时，将不附加任何 Vibe 参考（即使全局 Vibe 开关处于开启状态）。</div>
                  `
                  }
                </div>
              `
                  : ''
              }
            </div>
          `;
        })()}
      </section>

      <section class="hm-section" data-sec-id="studio_replacements" data-sec-summary="${cfg.styles.replacements.length} 条">
        <div class="hm-section-head">
          <h3 class="hm-section-title">
            词替换表
            ${renderHelpBtn(
              '把聊天提示词里常出现的词自动替换成 NovelAI 更懂的英文词（目标词留空表示删除原词）。\n点数消耗：0 点数（纯本地替换）。',
              '词替换表说明'
            )}
          </h3>
          <button type="button" class="hm-btn hm-btn-sm" id="hm-s-add-rep">加一条</button>
        </div>
        <div class="hm-rep-list" id="hm-s-rep-list">
          ${
            cfg.styles.replacements.length === 0
              ? `<div class="hm-notice">还没有替换规则，点右上角「加一条替换」即可添加。</div>`
              : cfg.styles.replacements
                  .map(
                    (r, idx) => `
                  <div class="hm-rep-row" data-idx="${idx}">
                    <input class="hm-input hm-rep-from" value="${escapeHtml(r.from)}" placeholder="原词" />
                    <span class="hm-rep-arrow">→</span>
                    <input class="hm-input hm-rep-to" value="${escapeHtml(r.to)}" placeholder="画图词" />
                    <button type="button" class="hm-rep-del" data-del-rep="${idx}" title="删除这条规则" aria-label="删除">×</button>
                  </div>`
                  )
                  .join('')
          }
        </div>
      </section>

      <div id="hm-studio-extras"></div>
    `;

    // 账号与连接事件
    const syncNaiKey = (e) => {
      cfg.novelai.apiKey = e.target.value.trim();
      saveConfig('novelai-key');
    };
    contentEl.querySelector('#hm-s-key').addEventListener('input', syncNaiKey);
    contentEl.querySelector('#hm-s-key').addEventListener('change', syncNaiKey);
    contentEl.querySelector('#hm-s-toggle-key').addEventListener('click', () => {
      keyVisible = !keyVisible;
      renderStudioPage();
    });
    contentEl.querySelectorAll('#hm-s-client .hm-seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        cfg.novelai.client = btn.dataset.val;
        saveConfig('novelai-client');
        renderStudioPage();
      });
    });
    contentEl.querySelector('#hm-s-siteMode')?.addEventListener('change', (e) => {
      cfg.novelai.siteMode = e.target.value;
      saveConfig('novelai-site');
      renderStudioPage();
    });
    const syncCustomSiteUrl = (e) => {
      cfg.novelai.customSiteUrl = e.target.value.trim();
      saveConfig('novelai-site');
    };
    contentEl.querySelector('#hm-s-customUrl')?.addEventListener('input', syncCustomSiteUrl);
    contentEl.querySelector('#hm-s-customUrl')?.addEventListener('change', syncCustomSiteUrl);

    contentEl.querySelector('#hm-s-test-conn').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = '正在测试...';
      try {
        const res = await testNovelAIConnection(cfg);
        const v5Info = res.v5Percent !== null ? ` · V5 额度 ${res.v5Percent}%` : '';
        connState = {
          ok: true,
          text: `连接成功 · ${res.tierLabel}（${res.active ? '有效' : '已过期'}）· 剩余点数 ${res.anlas}${v5Info}`,
        };
        showToast('NovelAI 连接正常', 'success');
      } catch (err) {
        connState = { ok: false, text: err?.message || '连接测试失败' };
        showToast(connState.text, 'error');
      } finally {
        if (activeTab === 'studio') renderStudioPage();
      }
    });

    // 参数档案：有改动时在顶部按需弹出保存/还原提示条
    const updateProfileDraftUi = () => {
      const dirty = isPresetDirty('profile', activeProfileId, cfg);
      const bar = contentEl.querySelector('#hm-s-profile-draft-bar');
      if (bar) bar.hidden = !dirty;
    };

    const handleSaveProfile = () => {
      const wasDirty = isPresetDirty('profile', activeProfileId, cfg);
      commitPresetSnapshot('profile', activeProfileId, cfg);
      updateProfileDraftUi();
      showToast(
        wasDirty ? `已保存参数档案「${activeProfileId}」` : `参数档案「${activeProfileId}」已是最新保存状态`,
        'success'
      );
    };

    const handleRevertProfile = () => {
      if (!isPresetDirty('profile', activeProfileId, cfg)) return;
      revertPresetDraft('profile', activeProfileId, cfg);
      renderStudioPage();
      showToast(`已还原参数档案「${activeProfileId}」到上次保存状态`);
    };

    contentEl.querySelector('#hm-s-save-profile-bar')?.addEventListener('click', handleSaveProfile);
    contentEl.querySelector('#hm-s-revert-profile-bar')?.addEventListener('click', handleRevertProfile);

    contentEl.querySelector('#hm-s-profile').addEventListener('change', (e) => {
      cfg.novelai.activeProfileId = e.target.value;
      saveConfig('novelai-profile');
      renderStudioPage();
    });
    contentEl.querySelector('#hm-s-new-profile').addEventListener('click', () => {
      inlineMode = inlineMode === 'new-profile' ? null : 'new-profile';
      renderStudioPage();
      contentEl.querySelector('#hm-s-profile-input')?.focus();
    });
    contentEl.querySelector('#hm-s-ren-profile')?.addEventListener('click', () => {
      inlineMode = inlineMode === 'ren-profile' ? null : 'ren-profile';
      renderStudioPage();
      const inp = contentEl.querySelector('#hm-s-profile-input');
      inp?.focus();
      inp?.select();
    });
    const submitProfileInline = () => {
      const name = (contentEl.querySelector('#hm-s-profile-input')?.value || '').trim();
      if (!name) return showToast('请先输入档案名称', 'error');
      if (inlineMode === 'ren-profile') {
        const oldName = cfg.novelai.activeProfileId;
        if (name === oldName) {
          inlineMode = null;
          renderStudioPage();
          return;
        }
        if (Object.prototype.hasOwnProperty.call(cfg.novelai.profiles, name)) {
          return showToast('已有同名档案，请换个名字', 'error');
        }
        renameObjectKeyInPlace(cfg.novelai.profiles, oldName, name);
        renamePresetBaseline('profile', oldName, name, cfg);
        cfg.novelai.activeProfileId = name;
        inlineMode = null;
        saveConfig('novelai-profile', true);
        renderStudioPage();
        showToast(`档案已改名为「${name}」`, 'success');
      } else {
        if (Object.prototype.hasOwnProperty.call(cfg.novelai.profiles, name)) {
          return showToast('已有同名档案，请换个名字', 'error');
        }
        cfg.novelai.profiles[name] = { ...createDefaultNaiProfile(), ...profile };
        syncPresetBaselineOnly('profile', name, cfg);
        cfg.novelai.activeProfileId = name;
        inlineMode = null;
        saveConfig('novelai-profile', true);
        renderStudioPage();
        showToast(`已新建档案「${name}」`, 'success');
      }
    };
    contentEl.querySelector('#hm-s-profile-ok')?.addEventListener('click', submitProfileInline);
    contentEl.querySelector('#hm-s-profile-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitProfileInline();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        inlineMode = null;
        renderStudioPage();
      }
    });
    contentEl.querySelector('#hm-s-del-profile')?.addEventListener('click', () => {
      const keys = Object.keys(cfg.novelai.profiles);
      if (keys.length <= 1) return;
      const cur = cfg.novelai.activeProfileId;
      delete cfg.novelai.profiles[cur];
      deletePresetBaseline('profile', cur, cfg);
      cfg.novelai.activeProfileId = Object.keys(cfg.novelai.profiles)[0];
      saveConfig('novelai-profile', true);
      renderStudioPage();
      showToast(`已删除档案「${cur}」`);
    });
    contentEl.querySelector('#hm-s-inline-cancel')?.addEventListener('click', () => {
      inlineMode = null;
      renderStudioPage();
    });

    // 模型与参数（实时生效于内存试画，不自动覆盖持久化，点「保存」后写入）
    contentEl.querySelector('#hm-s-model').addEventListener('change', (e) => {
      profile.model = e.target.value;
      renderStudioPage();
    });
    contentEl.querySelectorAll('#hm-s-v5effort .hm-seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        profile.v5Effort = btn.dataset.val;
        renderStudioPage();
      });
    });
    contentEl.querySelectorAll('.hm-quick-size-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        profile.width = Number(btn.dataset.w);
        profile.height = Number(btn.dataset.h);
        renderStudioPage();
      });
    });
    contentEl.querySelector('#hm-s-width').addEventListener('change', (e) => {
      profile.width = Math.min(2048, Math.max(64, Math.round((Number(e.target.value) || 832) / 64) * 64));
      renderStudioPage();
    });
    contentEl.querySelector('#hm-s-height').addEventListener('change', (e) => {
      profile.height = Math.min(2048, Math.max(64, Math.round((Number(e.target.value) || 1216) / 64) * 64));
      renderStudioPage();
    });
    const stepsInput = contentEl.querySelector('#hm-s-steps');
    stepsInput.addEventListener('input', (e) => {
      const v = parseInt(e.target.value, 10);
      if (Number.isFinite(v) && v >= 1 && v <= 50) {
        profile.steps = v;
        updateProfileDraftUi();
      }
    });
    stepsInput.addEventListener('change', (e) => {
      profile.steps = Math.min(50, Math.max(1, parseInt(e.target.value, 10) || 28));
      e.target.value = String(profile.steps);
      updateProfileDraftUi();
    });

    const scaleInput = contentEl.querySelector('#hm-s-scale');
    scaleInput.addEventListener('input', (e) => {
      const raw = String(e.target.value ?? '').trim();
      const parsed = raw === '' ? NaN : Number(raw);
      if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 20) {
        profile.scale = parsed;
        updateProfileDraftUi();
      }
    });
    scaleInput.addEventListener('change', (e) => {
      const raw = String(e.target.value ?? '').trim();
      const parsed = raw === '' ? NaN : Number(raw);
      profile.scale = Number.isFinite(parsed) ? Math.min(20, Math.max(0, parsed)) : 5;
      e.target.value = String(profile.scale);
      updateProfileDraftUi();
    });

    const rescaleInput = contentEl.querySelector('#hm-s-rescale');
    rescaleInput.addEventListener('input', (e) => {
      const raw = String(e.target.value ?? '').trim();
      const parsed = raw === '' ? NaN : Number(raw);
      if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) {
        profile.cfgRescale = parsed;
        updateProfileDraftUi();
      }
    });
    rescaleInput.addEventListener('change', (e) => {
      profile.cfgRescale = Math.min(1, Math.max(0, Number(e.target.value) || 0));
      e.target.value = String(profile.cfgRescale);
      updateProfileDraftUi();
    });

    const seedInput = contentEl.querySelector('#hm-s-seed');
    seedInput.addEventListener('input', (e) => {
      const v = parseInt(e.target.value, 10);
      if (Number.isFinite(v) && v >= 0) {
        profile.seed = v;
        updateProfileDraftUi();
      }
    });
    seedInput.addEventListener('change', (e) => {
      profile.seed = Math.max(0, parseInt(e.target.value, 10) || 0);
      e.target.value = String(profile.seed);
      updateProfileDraftUi();
    });

    contentEl.querySelector('#hm-s-sampler').addEventListener('change', (e) => {
      profile.sampler = e.target.value;
      updateProfileDraftUi();
    });
    contentEl.querySelector('#hm-s-schedule').addEventListener('change', (e) => {
      if (isV5) profile.v5Schedule = e.target.value;
      else profile.noiseSchedule = e.target.value;
      updateProfileDraftUi();
    });
    contentEl.querySelector('#hm-s-ucp').addEventListener('change', (e) => {
      profile.ucpPreset = e.target.value;
      updateProfileDraftUi();
    });

    const bindCheck = (sel, key) => {
      contentEl.querySelector(sel)?.addEventListener('change', (e) => {
        profile[key] = e.target.checked;
        updateProfileDraftUi();
      });
    };
    bindCheck('#hm-s-aqt', 'aqtEnabled');
    bindCheck('#hm-s-sm', 'sm');
    bindCheck('#hm-s-smdyn', 'smDyn');
    bindCheck('#hm-s-decrisper', 'decrisper');
    bindCheck('#hm-s-variety', 'variety');
    bindCheck('#hm-s-aiCoords', 'aiDefaultCoords');
    bindCheck('#hm-s-straightAlpha', 'straightAlpha');
    bindCheck('#hm-s-furry', 'addFurryDataset');

    // 画风预设：有改动时在顶部按需弹出保存/还原提示条
    const updateStyleDraftUi = () => {
      const dirty = isPresetDirty('style', styleId, cfg);
      const bar = contentEl.querySelector('#hm-s-style-draft-bar');
      if (bar) bar.hidden = !dirty;
    };

    const handleSaveStyle = () => {
      const wasDirty = isPresetDirty('style', styleId, cfg);
      commitPresetSnapshot('style', styleId, cfg);
      updateStyleDraftUi();
      showToast(
        wasDirty ? `已保存画风预设「${styleId}」` : `画风预设「${styleId}」已是最新保存状态`,
        'success'
      );
    };

    const handleRevertStyle = () => {
      if (!isPresetDirty('style', styleId, cfg)) return;
      revertPresetDraft('style', styleId, cfg);
      renderStudioPage();
      showToast(`已还原画风预设「${styleId}」到上次保存状态`);
    };

    contentEl.querySelector('#hm-s-save-style-bar')?.addEventListener('click', handleSaveStyle);
    contentEl.querySelector('#hm-s-revert-style-bar')?.addEventListener('click', handleRevertStyle);

    const stylePrevBox = contentEl.querySelector('#hm-style-preview-box');
    if (stylePrevBox && stylePreset.previewImageId) {
      const syncLoadedUrl =
        stylePrevBox.dataset.syncLoaded === '1' ? peekConfigImageSync(stylePreset.previewImageId) : null;
      if (syncLoadedUrl) {
        stylePrevBox.onclick = () => {
          openLightbox({ src: syncLoadedUrl, rawTag: styleId });
        };
      } else {
        const autoBadge = stylePreset.previewSource === 'auto' ? `<span class="hm-style-auto-badge" title="首次出图自动配图，不会再被自动覆盖">自动</span>` : '';
        getConfigImage(stylePreset.previewImageId)
          .then((url) => {
            if (!stylePrevBox.isConnected) return;
            if (url) {
              stylePrevBox.innerHTML = `${autoBadge}<img src="${escapeHtml(url)}" alt="画风预览" />`;
              stylePrevBox.style.cursor = 'zoom-in';
              stylePrevBox.onclick = () => {
                openLightbox({ src: url, rawTag: styleId });
              };
            } else {
              stylePrevBox.innerHTML = `${autoBadge}<span>图已丢失</span>`;
            }
          })
          .catch(() => {
            if (stylePrevBox.isConnected) stylePrevBox.innerHTML = `${autoBadge}<span>读取失败</span>`;
          });
      }
    }

    const openStyleAuditTab = (initialTab) => {
      let studioAuditDirty = false;
      openPresetAuditModal({
        focusStyleName: styleId,
        initialTab,
        showToast,
        openLightbox,
        onAppliedToDraft: () => {
          studioAuditDirty = false;
          renderStudioPage();
        },
        onSwitchStyle: () => {
          studioAuditDirty = false;
          renderStudioPage();
        },
        onDataChanged: () => {
          studioAuditDirty = true;
        },
        onClose: () => {
          if (studioAuditDirty && activeTab === 'studio') {
            studioAuditDirty = false;
            renderStudioPage();
          }
        },
      });
    };

    contentEl.querySelector('#hm-s-open-style-scan')?.addEventListener('click', () => openStyleAuditTab('scan'));
    contentEl.querySelector('#hm-s-open-style-diagnose')?.addEventListener('click', () => openStyleAuditTab('diagnose'));
    contentEl.querySelector('#hm-s-open-style-organize')?.addEventListener('click', () => openStyleAuditTab('organize'));

    contentEl.querySelector('#hm-s-open-style-org')?.addEventListener('click', () => {
      openStylePreviewOrganizerModal();
    });

    const stylePrevFile = contentEl.querySelector('#hm-s-style-prev-file');
    contentEl.querySelector('#hm-s-upload-style-prev')?.addEventListener('click', () => stylePrevFile?.click());
    stylePrevFile?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const thumbUrl = await compressPreviewFile(file, 2048);
        const imgId = await saveConfigImage(thumbUrl, stylePreset.previewImageId || '');
        stylePreset.previewImageId = imgId;
        stylePreset.previewSource = 'manual';
        syncPresetAssetFieldToBaseline('style', styleId, 'previewImageId', imgId, cfg);
        syncPresetAssetFieldToBaseline('style', styleId, 'previewSource', 'manual', cfg);
        saveConfig('styles-preview', true);
        renderStudioPage();
        showToast(`已更新画风「${styleId}」的预览图`, 'success');
      } catch (err) {
        showToast(err?.message || '上传预览图失败', 'error');
      } finally {
        stylePrevFile.value = '';
      }
    });

    contentEl.querySelector('#hm-s-clear-style-prev')?.addEventListener('click', async () => {
      if (stylePreset.previewImageId) {
        await deleteConfigImage(stylePreset.previewImageId);
        stylePreset.previewImageId = '';
        stylePreset.previewSource = '';
        syncPresetAssetFieldToBaseline('style', styleId, 'previewImageId', '', cfg);
        syncPresetAssetFieldToBaseline('style', styleId, 'previewSource', '', cfg);
        saveConfig('styles-preview', true);
        renderStudioPage();
        showToast(`已清除画风「${styleId}」的预览图`);
      }
    });

    // 画风分组管理事件
    contentEl.querySelector('#hm-s-style-group')?.addEventListener('change', (e) => {
      cfg.styles.activeGroup = e.target.value;
      const inGroup = getStylePresetNamesByGroup(cfg.styles.activeGroup, cfg);
      if (inGroup.length > 0 && !inGroup.includes(cfg.styles.activePresetId)) {
        cfg.styles.activePresetId = inGroup[0];
      }
      if (cfg.styles.activeGroup !== STYLE_ALL_GROUP && cfg.styles.activeGroup !== STYLE_FAV_GROUP) {
        sgroupRenameTarget = cfg.styles.activeGroup;
      }
      inlineMode = null;
      saveConfig('styles');
      renderStudioPage();
    });

    contentEl.querySelector('#hm-s-new-sgroup')?.addEventListener('click', () => {
      inlineMode = inlineMode === 'new-sgroup' ? null : 'new-sgroup';
      renderStudioPage();
      contentEl.querySelector('#hm-s-sgroup-input')?.focus();
    });

    contentEl.querySelector('#hm-s-ren-sgroup')?.addEventListener('click', () => {
      if (inlineMode === 'ren-sgroup') {
        inlineMode = null;
      } else {
        inlineMode = 'ren-sgroup';
        sgroupRenameTarget = isRealActiveGroup
          ? styleActiveGroup
          : styleGroups.includes(stylePreset.group)
            ? stylePreset.group
            : defaultStyleGroup;
      }
      renderStudioPage();
      const inp = contentEl.querySelector('#hm-s-sgroup-input');
      inp?.focus();
      inp?.select();
    });

    contentEl.querySelector('#hm-s-sgroup-target')?.addEventListener('change', (e) => {
      sgroupRenameTarget = e.target.value;
      const inp = contentEl.querySelector('#hm-s-sgroup-input');
      if (inp) {
        inp.value = sgroupRenameTarget;
        inp.focus();
        inp.select();
      }
    });

    const submitSgroupInline = () => {
      const name = (contentEl.querySelector('#hm-s-sgroup-input')?.value || '').trim().slice(0, 20);
      if (inlineMode === 'new-sgroup') {
        if (!name || name === STYLE_ALL_GROUP || name === STYLE_FAV_GROUP || name === '全部分组' || name === '收藏') {
          return showToast('请输入有效的分组名称（不可与内置视图重名）', 'error');
        }
        if (cfg.styles.groups.includes(name)) return showToast('已有同名分组', 'error');
        cfg.styles.groups.push(name);
        cfg.styles.activeGroup = name;
        sgroupRenameTarget = name;
        inlineMode = null;
        saveConfig('styles', true);
        renderStudioPage();
        showToast(`已新建画风分组「${name}」`, 'success');
      } else if (inlineMode === 'ren-sgroup') {
        const oldName = isRealActiveGroup
          ? styleActiveGroup
          : contentEl.querySelector('#hm-s-sgroup-target')?.value || sgroupRenameTarget;
        const res = renameStyleGroupInConfig(oldName, name, cfg);
        if (!res.ok) return showToast(res.error, 'error');
        sgroupRenameTarget = res.name;
        inlineMode = null;
        renderStudioPage();
        if (!res.unchanged) showToast(`分组已改名为「${res.name}」`, 'success');
      }
    };
    contentEl.querySelector('#hm-s-sgroup-ok')?.addEventListener('click', submitSgroupInline);
    contentEl.querySelector('#hm-s-sgroup-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitSgroupInline();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        inlineMode = null;
        renderStudioPage();
      }
    });

    contentEl.querySelector('#hm-s-del-sgroup')?.addEventListener('click', () => {
      const oldName = styleActiveGroup;
      if (!isRealActiveGroup || cfg.styles.groups.length <= 1) return;
      cfg.styles.groups = cfg.styles.groups.filter((g) => g !== oldName);
      const nextFallback = cfg.styles.groups[0] || '默认分组';
      Object.values(cfg.styles.presets).forEach((p) => {
        if (p && p.group === oldName) p.group = nextFallback;
      });
      syncStyleGroupRenameToBaseline(oldName, nextFallback, cfg);
      cfg.styles.activeGroup = STYLE_ALL_GROUP;
      inlineMode = null;
      saveConfig('styles', true);
      renderStudioPage();
      showToast(`已删除分组「${oldName}」（预设已归入「${nextFallback}」）`);
    });

    contentEl.querySelector('#hm-s-style-assign-group')?.addEventListener('change', (e) => {
      stylePreset.group = e.target.value || defaultStyleGroup;
      syncPresetAssetFieldToBaseline('style', styleId, 'group', stylePreset.group, cfg);
      saveConfig('styles', true);
      renderStudioPage();
      showToast(`已将「${styleId}」移入分组「${stylePreset.group}」`, 'success');
    });

    contentEl.querySelector('#hm-s-style').addEventListener('change', (e) => {
      cfg.styles.activePresetId = e.target.value;
      saveConfig('styles');
      renderStudioPage();
    });
    contentEl.querySelector('#hm-s-fav-style')?.addEventListener('click', () => {
      const nowFav = toggleStyleFavorite(styleId, cfg);
      renderStudioPage();
      showToast(nowFav ? `已收藏画风「${styleId}」` : `已取消收藏「${styleId}」`, nowFav ? 'success' : 'info');
    });
    const stepVisibleStyle = (delta) => {
      if (visibleStyleNames.length <= 1) return;
      const curIdx = Math.max(0, visibleStyleNames.indexOf(styleId));
      const nextIdx = (curIdx + delta + visibleStyleNames.length) % visibleStyleNames.length;
      cfg.styles.activePresetId = visibleStyleNames[nextIdx];
      inlineMode = null;
      saveConfig('styles');
      renderStudioPage();
    };
    contentEl.querySelector('#hm-s-prev-style')?.addEventListener('click', () => stepVisibleStyle(-1));
    contentEl.querySelector('#hm-s-next-style')?.addEventListener('click', () => stepVisibleStyle(1));
    contentEl.querySelector('#hm-s-new-style').addEventListener('click', () => {
      inlineMode = inlineMode === 'new-style' ? null : 'new-style';
      renderStudioPage();
      contentEl.querySelector('#hm-s-style-input')?.focus();
    });
    contentEl.querySelector('#hm-s-ren-style')?.addEventListener('click', () => {
      inlineMode = inlineMode === 'ren-style' ? null : 'ren-style';
      renderStudioPage();
      const inp = contentEl.querySelector('#hm-s-style-input');
      inp?.focus();
      inp?.select();
    });
    const submitStyleInline = () => {
      const name = (contentEl.querySelector('#hm-s-style-input')?.value || '').trim();
      if (!name) return showToast('请先输入画风名称', 'error');
      if (inlineMode === 'ren-style') {
        const res = renameStylePresetInConfig(styleId, name, cfg);
        if (!res.ok) return showToast(res.error, 'error');
        inlineMode = null;
        renderStudioPage();
        if (!res.unchanged) showToast(`画风已改名为「${res.name}」`, 'success');
      } else {
        if (Object.prototype.hasOwnProperty.call(cfg.styles.presets, name)) {
          return showToast('已有同名画风，请换个名字', 'error');
        }
        const targetGroup = isRealActiveGroup ? styleActiveGroup : defaultStyleGroup;
        cfg.styles.presets[name] = {
          fixedPrompt: '',
          fixedPromptEnd: '',
          negativePrompt: '',
          previewImageId: '',
          group: targetGroup,
          favorite: styleActiveGroup === STYLE_FAV_GROUP,
        };
        syncPresetBaselineOnly('style', name, cfg);
        cfg.styles.activePresetId = name;
        inlineMode = null;
        saveConfig('styles', true);
        renderStudioPage();
        showToast(
          styleActiveGroup === STYLE_FAV_GROUP ? `已新建并收藏画风「${name}」` : `已新建画风「${name}」`,
          'success'
        );
      }
    };
    contentEl.querySelector('#hm-s-style-ok')?.addEventListener('click', submitStyleInline);
    contentEl.querySelector('#hm-s-style-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitStyleInline();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        inlineMode = null;
        renderStudioPage();
      }
    });
    contentEl.querySelector('#hm-s-del-style')?.addEventListener('click', async () => {
      const keys = Object.keys(cfg.styles.presets);
      if (keys.length <= 1) return;
      const cur = cfg.styles.activePresetId;
      if (cfg.styles.presets[cur]?.previewImageId) {
        await deleteConfigImage(cfg.styles.presets[cur].previewImageId);
      }
      delete cfg.styles.presets[cur];
      deletePresetBaseline('style', cur, cfg);
      const fallbackStyle = Object.keys(cfg.styles.presets)[0];
      cfg.styles.activePresetId = fallbackStyle;
      if (Array.isArray(cfg.triggers?.rules)) {
        cfg.triggers.rules.forEach((rule) => {
          if (rule && (rule.action === 'switch_style' || !rule.action) && rule.value === cur) {
            rule.value = fallbackStyle;
          }
        });
      }
      saveConfig('styles', true);
      if (activeTab === 'studio') renderStudioPage();
      showToast(`已删除画风「${cur}」`);
    });
    contentEl.querySelector('#hm-s-randomStyle').addEventListener('change', (e) => {
      cfg.styles.randomEnabled = e.target.checked;
      saveConfig('styles', true);
      renderStudioPage();
    });
    contentEl.querySelector('#hm-s-randomFavOnly')?.addEventListener('change', (e) => {
      cfg.styles.randomFavoritesOnly = e.target.checked;
      saveConfig('styles', true);
      renderStudioPage();
    });
    contentEl.querySelector('#hm-s-autoPreviewFromGen')?.addEventListener('change', (e) => {
      cfg.styles.autoPreviewFromGen = e.target.checked;
      saveConfig('styles');
      const hintEl = contentEl.querySelector('#hm-style-preview-hint');
      if (hintEl && !stylePreset.previewImageId) {
        hintEl.textContent = e.target.checked
          ? '暂无预览 · 首次出图自动配图'
          : '传图后按原图清晰度保存';
      }
    });
    const syncFixedPre = (e) => {
      stylePreset.fixedPrompt = e.target.value;
      updateStyleDraftUi();
    };
    contentEl.querySelector('#hm-s-fixedPre').addEventListener('input', syncFixedPre);
    contentEl.querySelector('#hm-s-fixedPre').addEventListener('change', syncFixedPre);

    const syncFixedEnd = (e) => {
      stylePreset.fixedPromptEnd = e.target.value;
      updateStyleDraftUi();
    };
    contentEl.querySelector('#hm-s-fixedEnd').addEventListener('input', syncFixedEnd);
    contentEl.querySelector('#hm-s-fixedEnd').addEventListener('change', syncFixedEnd);

    const syncFixedNeg = (e) => {
      stylePreset.negativePrompt = e.target.value;
      updateStyleDraftUi();
    };
    contentEl.querySelector('#hm-s-fixedNeg').addEventListener('input', syncFixedNeg);
    contentEl.querySelector('#hm-s-fixedNeg').addEventListener('change', syncFixedNeg);

    // 画风预设专属 Vibe 覆写事件（默认不勾选，仅在勾选后展开配置；所有改动先作用于试画草稿，点「保存」才落盘）
    // 注意：必须就地复用同一个 stylePreset.vibeOverride 对象与 items 数组，严禁每次调用克隆覆盖，否则会令前面各行绑定的闭包引用脱节导致强度改动丢失！
    const ensureStyleVibeObj = () => {
      if (
        !stylePreset.vibeOverride ||
        typeof stylePreset.vibeOverride !== 'object' ||
        !Array.isArray(stylePreset.vibeOverride.items)
      ) {
        stylePreset.vibeOverride = normalizeStyleVibeOverride(stylePreset.vibeOverride);
      }
      const ov = stylePreset.vibeOverride;
      if (ov.mode !== 'custom' && ov.mode !== 'off' && ov.mode !== 'group') {
        ov.mode = 'group';
      }
      if (typeof ov.normalizeStrength !== 'boolean') {
        ov.normalizeStrength = ov.normalizeStrength !== false;
      }
      const { groups: vibeGrps } = ensureVibeStore(cfg);
      const groupNames = Object.keys(vibeGrps);
      if (!ov.groupId || !vibeGrps[ov.groupId]) {
        ov.groupId = groupNames[0] || '';
      }
      return ov;
    };

    contentEl.querySelector('#hm-s-style-vibe-en')?.addEventListener('change', (e) => {
      const ov = ensureStyleVibeObj();
      ov.enabled = e.target.checked;
      renderStudioPage();
    });

    contentEl.querySelectorAll('#hm-s-svibe-mode .hm-seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ov = ensureStyleVibeObj();
        ov.mode = btn.dataset.val;
        renderStudioPage();
      });
    });

    contentEl.querySelector('#hm-s-svibe-group')?.addEventListener('change', (e) => {
      const ov = ensureStyleVibeObj();
      ov.groupId = e.target.value;
      renderStudioPage();
    });

    contentEl.querySelector('#hm-s-svibe-norm')?.addEventListener('change', (e) => {
      const ov = ensureStyleVibeObj();
      ov.normalizeStrength = e.target.checked;
      updateStyleDraftUi();
    });

    contentEl.querySelector('#hm-s-svibe-add-btn')?.addEventListener('click', () => {
      const selEl = contentEl.querySelector('#hm-s-svibe-add-sel');
      const selId = selEl?.value;
      if (!selId) return;
      if (selEl && selEl.selectedIndex >= 0) {
        lastCustomVibeAddIdx = selEl.selectedIndex;
      }
      const { libMap } = ensureVibeStore(cfg);
      const filter = libMap.get(selId);
      if (!filter) return;
      const ov = ensureStyleVibeObj();
      if (ov.items.some((it) => it.vibeId === selId)) return;
      const defStr = Number(filter.defaultStrength);
      ov.items.push({
        vibeId: selId,
        enabled: true,
        strength: Math.min(1, Math.max(0.05, Number.isFinite(defStr) && defStr > 0 ? defStr : 0.6)),
      });
      renderStudioPage();
    });

    contentEl.querySelectorAll('#hm-s-svibe-list .hm-svibe-row').forEach((row) => {
      const idx = Number(row.dataset.svidx);
      const vibeId = row.dataset.vibeId || '';
      const resolveRowItem = () => {
        const ov = ensureStyleVibeObj();
        if (vibeId) {
          const byId = ov.items.find((it) => it && it.vibeId === vibeId);
          if (byId) return byId;
        }
        return ov.items[idx] || null;
      };

      row.querySelector('.hm-svibe-en')?.addEventListener('change', (e) => {
        const target = resolveRowItem();
        if (target) {
          target.enabled = e.target.checked;
          updateStyleDraftUi();
        }
      });

      const valEl = row.querySelector('.hm-svibe-val');
      const parseSliderVal = (rawVal) => {
        const num = Number(rawVal);
        return Number.isFinite(num) ? Math.min(1, Math.max(0.05, Number(num.toFixed(2)))) : 0.6;
      };

      row.querySelector('.hm-svibe-range')?.addEventListener('input', (e) => {
        const v = parseSliderVal(e.target.value);
        if (valEl) valEl.textContent = v.toFixed(2);
        const target = resolveRowItem();
        if (target) {
          target.strength = v;
          updateStyleDraftUi();
        }
      });

      row.querySelector('.hm-svibe-range')?.addEventListener('change', (e) => {
        const v = parseSliderVal(e.target.value);
        if (valEl) valEl.textContent = v.toFixed(2);
        const target = resolveRowItem();
        if (target) {
          target.strength = v;
          updateStyleDraftUi();
        }
      });

      row.querySelector('.hm-svibe-del')?.addEventListener('click', () => {
        const ov = ensureStyleVibeObj();
        const delIdx = vibeId ? ov.items.findIndex((it) => it && it.vibeId === vibeId) : idx;
        if (delIdx >= 0 && delIdx < ov.items.length) {
          ov.items.splice(delIdx, 1);
          renderStudioPage();
        }
      });
    });

    // 词替换表
    contentEl.querySelector('#hm-s-add-rep').addEventListener('click', () => {
      cfg.styles.replacements.push({ from: '', to: '', enabled: true });
      saveConfig('styles');
      renderStudioPage();
    });
    contentEl.querySelectorAll('.hm-rep-row').forEach((row) => {
      const idx = Number(row.dataset.idx);
      const syncRepFrom = (e) => {
        if (cfg.styles.replacements[idx]) {
          cfg.styles.replacements[idx].from = e.target.value;
          saveConfig('styles');
        }
      };
      row.querySelector('.hm-rep-from')?.addEventListener('input', syncRepFrom);
      row.querySelector('.hm-rep-from')?.addEventListener('change', syncRepFrom);

      const syncRepTo = (e) => {
        if (cfg.styles.replacements[idx]) {
          cfg.styles.replacements[idx].to = e.target.value;
          saveConfig('styles');
        }
      };
      row.querySelector('.hm-rep-to')?.addEventListener('input', syncRepTo);
      row.querySelector('.hm-rep-to')?.addEventListener('change', syncRepTo);
      row.querySelector('[data-del-rep]')?.addEventListener('click', () => {
        cfg.styles.replacements.splice(idx, 1);
        saveConfig('styles');
        renderStudioPage();
      });
    });

    // 渲染场景自动换画风（触发器）与画风参考（Vibe）
    const extrasBox = contentEl.querySelector('#hm-studio-extras');
    if (extrasBox) {
      renderStudioExtras(extrasBox, {
        showToast,
        skipBindCollapsible: true,
        onVibeMutated: () => {
          if (activeTab === 'studio') renderStudioPage();
        },
      });
    }

    bindCollapsibleSections(contentEl);
    });
  }

  /* ==================== Page 3: 图库与缓存 ==================== */
  async function loadGalleryAndRender() {
    galleryLoading = true;
    renderGalleryPageShell();
    try {
      // 自动同步读取旧版 st-chatu8 酒馆服务端隐写缓存列表，确保历史老图全部可见
      await loadLegacyStegoStorage(true).catch(() => {});
      const [stats, items] = await Promise.all([getStorageStats(), listAllCachedImages()]);
      galleryStats = stats;
      galleryItems = items;
      // 清理已不存在的选中键
      const validKeys = new Set(items.map(getGalleryItemKey));
      for (const k of Array.from(selectedGalleryKeys)) {
        if (!validKeys.has(k)) selectedGalleryKeys.delete(k);
      }
    } catch (err) {
      showToast(err?.message || '读取图库失败', 'error');
    } finally {
      galleryLoading = false;
      if (activeTab === 'gallery') renderGalleryPageShell();
    }
  }

  async function readImageItemAsZipEntry(item, idx, cleanMetadata) {
    const src = await resolveImageDataUrl(item, false);
    if (!src) return null;

    let bytes = null;
    let ext = 'png';
    if (cleanMetadata) {
      const cleanBlob = await sanitizeImageToCleanPngBlob(src);
      bytes = new Uint8Array(await cleanBlob.arrayBuffer());
      ext = 'png';
    } else if (src.startsWith('data:')) {
      const commaIdx = src.indexOf(',');
      if (commaIdx === -1) return null;
      const header = src.slice(0, commaIdx).toLowerCase();
      const body = src.slice(commaIdx + 1);
      if (header.includes('jpeg') || header.includes('jpg')) ext = 'jpg';
      else if (header.includes('webp')) ext = 'webp';
      else if (header.includes('gif')) ext = 'gif';
      bytes = base64ToUint8(body);
    } else {
      const resp = await fetch(src);
      if (!resp.ok) return null;
      const blob = await resp.blob();
      const mime = (blob.type || '').toLowerCase();
      if (mime.includes('jpeg') || mime.includes('jpg')) ext = 'jpg';
      else if (mime.includes('webp')) ext = 'webp';
      else if (mime.includes('gif')) ext = 'gif';
      bytes = new Uint8Array(await blob.arrayBuffer());
    }

    if (!bytes || bytes.length === 0) return null;
    const seq = String(idx + 1).padStart(3, '0');
    const shortMd5 = String(item.md5 || 'img').slice(0, 8);
    const d = item.date ? new Date(item.date) : new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
    return { name: `${seq}_${stamp}_${shortMd5}.${ext}`, bytes };
  }

  async function packAndDownloadSelected(items, { cleanMetadata = false, btnEl = null } = {}) {
    if (galleryPacking || !items || items.length === 0) return;
    galleryPacking = true;
    const origText = btnEl?.textContent || '';
    if (btnEl) btnEl.disabled = true;
    try {
      const zipEntries = [];
      let skipped = 0;
      for (let i = 0; i < items.length; i++) {
        if (btnEl) btnEl.textContent = `打包 ${i + 1}/${items.length}...`;
        try {
          const entry = await readImageItemAsZipEntry(items[i], i, cleanMetadata);
          if (entry) zipEntries.push(entry);
          else skipped++;
        } catch {
          skipped++;
        }
      }
      if (zipEntries.length === 0) {
        showToast('未能读取到可打包的图片文件', 'error');
        return;
      }
      if (btnEl) btnEl.textContent = '生成 ZIP...';
      const zipBlob = createZipBlob(zipEntries);
      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement('a');
      a.href = url;
      const suffix = cleanMetadata ? 'clean' : 'raw';
      a.download = `drawing_dreams_${suffix}_${zipEntries.length}imgs_${Date.now()}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2500);
      showToast(
        skipped > 0
          ? `已打包下载 ${zipEntries.length} 张（跳过 ${skipped} 张无法读取）`
          : `已打包下载 ${zipEntries.length} 张图片（${cleanMetadata ? '纯净无元数据' : '保留原始元数据'}）`,
        'success'
      );
    } catch (err) {
      showToast(err?.message || '打包下载失败', 'error');
    } finally {
      galleryPacking = false;
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = origText;
      }
    }
  }

  function renderGalleryPageShell() {
    return runTabRenderPreservingScroll('gallery', () => {
    const cfg = getConfig();
    const quickDelete = Boolean(cfg.storage?.quickDelete);
    const packClean = Boolean(cfg.storage?.packClean);
    const currentCharName = getStContext().currentCharacterName?.() || '';
    const normalGalleryItems = galleryItems.filter((it) => !isAuditGalleryItem(it));
    const auditGalleryItems = galleryItems.filter((it) => isAuditGalleryItem(it));
    const currentCharItems = filterItemsByCurrentCharacter(normalGalleryItems);
    let filteredItems =
      galleryFilter === 'audit'
        ? [...auditGalleryItems]
        : galleryFilter === 'current'
          ? [...currentCharItems]
          : [...normalGalleryItems];

    if (gallerySourceFilter !== 'all') {
      if (gallerySourceFilter === 'db') {
        filteredItems = filteredItems.filter((it) => (it.source || 'db') === 'db' || it.source === 'legacy-db');
      } else {
        filteredItems = filteredItems.filter((it) => (it.source || 'db') === gallerySourceFilter);
      }
    }

    const q = gallerySearch.trim().toLowerCase();
    if (q) {
      filteredItems = filteredItems.filter((it) => {
        const hay = [
          it.genParams?.displayPrompt || '',
          it.genParams?.auditLabel || '',
          it.rawTag || '',
          it.genParams?.styleName || '',
          it.genParams?.model || '',
          it.md5 || '',
        ]
          .join(' ')
          .toLowerCase();
        return hay.includes(q);
      });
    }

    if (gallerySort === 'oldest') {
      filteredItems.sort((a, b) => (Number(a.date) || 0) - (Number(b.date) || 0));
    } else if (gallerySort === 'largest') {
      filteredItems.sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0));
    } else {
      filteredItems.sort((a, b) => (Number(b.date) || 0) - (Number(a.date) || 0));
    }

    const totalFiltered = filteredItems.length;
    const totalPages = Math.max(1, Math.ceil(totalFiltered / galleryPageSize));
    if (galleryPage > totalPages) galleryPage = totalPages;
    if (galleryPage < 1) galleryPage = 1;

    const startIdx = (galleryPage - 1) * galleryPageSize;
    const pageSlice = filteredItems.slice(startIdx, startIdx + galleryPageSize);

    const selectedItems = galleryItems.filter((it) => selectedGalleryKeys.has(getGalleryItemKey(it)));
    const deletableSelected = selectedItems.filter((it) => it.source !== 'legacy-server');

    const renderPagerHtml = (posId) => `
      <div class="hm-gal-pager" data-pager="${posId}">
        <div class="hm-gal-pager-nav">
          <button type="button" class="hm-btn hm-btn-xs" data-gpage="1"${galleryPage <= 1 ? ' disabled' : ''}>首页</button>
          <button type="button" class="hm-btn hm-btn-xs" data-gpage="${galleryPage - 1}"${galleryPage <= 1 ? ' disabled' : ''}>上页</button>
          <span class="hm-gal-page-info">${galleryPage} / ${totalPages}</span>
          <button type="button" class="hm-btn hm-btn-xs" data-gpage="${galleryPage + 1}"${galleryPage >= totalPages ? ' disabled' : ''}>下页</button>
          <button type="button" class="hm-btn hm-btn-xs" data-gpage="${totalPages}"${galleryPage >= totalPages ? ' disabled' : ''}>末页</button>
        </div>
        <select class="hm-select hm-gal-pagesize" aria-label="每页张数" style="width:auto;min-height:26px;font-size:11.5px;padding:0 20px 0 7px;">
          ${[24, 48, 96]
            .map((sz) => `<option value="${sz}"${galleryPageSize === sz ? ' selected' : ''}>${sz}/页</option>`)
            .join('')}
        </select>
      </div>
    `;

    contentEl.innerHTML = `
      <div class="hm-page-head">
        <h2 class="hm-page-title">图库与缓存</h2>
        <p class="hm-page-desc">全量整理所有插图：点开任意图即可连续翻阅全部图库，支持多选打包下载 ZIP 与批量删除。</p>
      </div>

      <section class="hm-section" data-sec-id="gallery_storage" data-sec-summary="共 ${galleryStats.totalCount} 张 · ${formatBytes(galleryStats.totalBytes)}">
        <div class="hm-section-head">
          <h3 class="hm-section-title">
            缓存概览与存储设置
            ${renderHelpBtn(
              '浏览器缓存（IndexedDB drawing_dreams_gallery）加载最快、不占酒馆硬盘；存到酒馆服务端可在手机与电脑间同步查看。\n若浏览器中已存在历史旧库 chatu8_gallery 或酒馆服务端存在图片缓存列表.png，历史老图会自动合并载入浏览，绝不丢失。\n点数消耗：图库浏览、打包下载、迁入服务端、设为画风预览与本地删除全部 0 点数（免费）。',
              '图库与缓存说明'
            )}
          </h3>
        </div>
        <div class="hm-stats-line">
          <span>共 <strong class="hm-stats-num">${galleryStats.totalCount}</strong> 张</span>
          <span class="hm-stats-sep">·</span>
          <span>浏览器 <strong class="hm-stats-num">${galleryStats.dbCount}</strong></span>
          <span class="hm-stats-sep">·</span>
          <span>酒馆 <strong class="hm-stats-num">${galleryStats.serverCount + galleryStats.legacyServerCount}</strong></span>
          <span class="hm-stats-sep">·</span>
          <span>约占 <strong class="hm-stats-num">${formatBytes(galleryStats.totalBytes)}</strong></span>
        </div>

        <div class="hm-field" style="margin-top:10px;">
          <span class="hm-label">新图保存位置</span>
          <div class="hm-seg" id="hm-gal-target">
            <button type="button" class="hm-seg-btn${cfg.storage.target === 'browser' ? ' is-active' : ''}" data-val="browser">存到浏览器</button>
            <button type="button" class="hm-seg-btn${cfg.storage.target === 'server' ? ' is-active' : ''}" data-val="server">存到酒馆服务端</button>
          </div>
        </div>

        <div class="hm-field" style="margin-top:8px;">
          <label class="hm-label" for="hm-gal-compress">
            新图保存画质与压缩
            ${renderHelpBtn(
              '1）不压缩（原始无损 PNG）：原封不动保存 NovelAI 返回的 PNG。\n2）100% 无损 PNG 精简压缩：纯二进制重编码最优行滤镜并剥离冗余隐写透明通道，每个像素 RGB 100% 一致，完整保留元数据，体积减小约 20%~35%。\n3）极高画质 WebP：高码率 0.98 轻度压缩，肉眼几乎看不出差别，体积减小约 40%~60%。\n说明：该设置在新图生成并入库保存时生效，不影响已保存老图。',
              '三档画质压缩说明'
            )}
          </label>
          <select class="hm-select" id="hm-gal-compress">
            ${(() => {
              const cm = getStorageCompressionMode(cfg);
              return `
                <option value="none"${cm === 'none' ? ' selected' : ''}>不压缩 · 原始无损 PNG（原汁原味）</option>
                <option value="lossless_png"${cm === 'lossless_png' ? ' selected' : ''}>100% 无损 PNG 精简压缩（零损，省约 20%~35%）</option>
                <option value="webp_hq"${cm === 'webp_hq' ? ' selected' : ''}>极高画质 WebP（肉眼几乎无损，省约 40%~60%）</option>
              `;
            })()}
          </select>
          <div class="hm-hint" style="margin-top:4px;">在新图生成并存入缓存时生效，不会改动已保存的老图。</div>
        </div>

        <div class="hm-btn-group" style="margin-top:8px;">
          <button type="button" class="hm-btn hm-btn-sm" id="hm-gal-refresh">刷新图库</button>
          ${
            galleryStats.dbCount > 0
              ? `<button type="button" class="hm-btn hm-btn-sm" id="hm-gal-migrate-server">迁入服务端（${galleryStats.dbCount}）</button>`
              : ''
          }
          <button type="button" class="hm-btn hm-btn-sm" data-prune="7">清理 7 天前</button>
          <button type="button" class="hm-btn hm-btn-sm" data-prune="30">清理 30 天前</button>
          <button type="button" class="hm-btn hm-btn-sm hm-btn-danger" data-prune="0">清空缓存</button>
        </div>

        ${
          inlineMode === 'confirm-prune'
            ? `<div class="hm-inline-bar">
                 <span style="font-size:12px;color:#fca5a5;">${pendingPruneDays === 0 ? '确认清空所有浏览器与绘梦缓存图？旧版酒馆原图不会被删。' : `确认清理 ${pendingPruneDays} 天前的缓存图？`}</span>
                 <button type="button" class="hm-btn hm-btn-xs hm-btn-danger" id="hm-gal-prune-confirm">确认清理</button>
                 <button type="button" class="hm-btn hm-btn-xs" id="hm-gal-prune-cancel">取消</button>
               </div>`
            : ''
        }
      </section>

      <section class="hm-section">
        <div class="hm-section-head">
          <h3 class="hm-section-title">
            ${galleryFilter === 'audit' ? `诊断对比专区（${totalFiltered} 张）` : `全部插图（${totalFiltered} 张）`}
            ${renderHelpBtn(
              '· 单击图片打开全图库预览控制台，左右翻页会按当前筛选顺序连续翻阅当前分区内的所有图片。\n· 「全部图片 / 仅当前角色」仅展示正常聊天插图；在「画风预设体检」里生成的对比试画图会自动归入独立的「诊断对比」专区，互不混杂。\n· 勾选「删除免确认」后，卡片右上角会出现快捷删除 ×，且预览/批量删除均无需二次确认直接删。\n· 点击「多选管理」可批量勾选图片，一键打包下载为 .zip（可选保留原图元数据或去元数据纯净图）或批量删除。',
              '图库整理功能说明'
            )}
          </h3>
          <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
            <label class="hm-gal-check-pill" title="勾选后删除图片不再二次确认，直接删掉">
              <input type="checkbox" id="hm-gal-quick-del" ${quickDelete ? 'checked' : ''} />
              <span>删除免确认</span>
            </label>
            <button type="button" class="hm-btn hm-btn-sm ${gallerySelectMode ? 'hm-btn-primary' : ''}" id="hm-gal-toggle-select">
              ${gallerySelectMode ? '退出多选' : '多选管理'}
            </button>
          </div>
        </div>

        <!-- 范围筛选：全部插图 vs 仅当前角色 vs 诊断对比专区 -->
        <div class="hm-seg" id="hm-gal-filter" style="margin-bottom:8px;">
          <button type="button" class="hm-seg-btn${galleryFilter === 'all' ? ' is-active' : ''}" data-filter="all">全部图片（${normalGalleryItems.length}）</button>
          <button type="button" class="hm-seg-btn${galleryFilter === 'current' ? ' is-active' : ''}" data-filter="current">仅当前角色${currentCharName ? `·${escapeHtml(currentCharName.slice(0, 6))}` : ''}（${currentCharItems.length}）</button>
          <button type="button" class="hm-seg-btn${galleryFilter === 'audit' ? ' is-active' : ''}" data-filter="audit">诊断对比（${auditGalleryItems.length}）</button>
        </div>

        <!-- 搜索 + 来源 + 排序 -->
        <div class="hm-gal-filter-row">
          <input class="hm-input" id="hm-gal-search" style="flex:1;min-width:110px;min-height:30px;font-size:12px;" value="${escapeHtml(gallerySearch)}" placeholder="搜提示词/画风/模型..." />
          <select class="hm-select" id="hm-gal-source" style="width:auto;min-height:30px;font-size:11.5px;padding:0 20px 0 7px;">
            <option value="all"${gallerySourceFilter === 'all' ? ' selected' : ''}>全部来源</option>
            <option value="db"${gallerySourceFilter === 'db' ? ' selected' : ''}>浏览器</option>
            <option value="legacy-db"${gallerySourceFilter === 'legacy-db' ? ' selected' : ''}>旧版浏览器</option>
            <option value="server"${gallerySourceFilter === 'server' ? ' selected' : ''}>酒馆</option>
            <option value="legacy-server"${gallerySourceFilter === 'legacy-server' ? ' selected' : ''}>旧版老图</option>
          </select>
          <select class="hm-select" id="hm-gal-sort" style="width:auto;min-height:30px;font-size:11.5px;padding:0 20px 0 7px;">
            <option value="newest"${gallerySort === 'newest' ? ' selected' : ''}>最新</option>
            <option value="oldest"${gallerySort === 'oldest' ? ' selected' : ''}>最早</option>
            <option value="largest"${gallerySort === 'largest' ? ' selected' : ''}>最大</option>
          </select>
        </div>

        ${
          gallerySelectMode
            ? `
          <div class="hm-gal-toolbar">
            <div class="hm-btn-group">
              <button type="button" class="hm-btn hm-btn-xs" id="hm-gal-select-page">全选本页</button>
              <button type="button" class="hm-btn hm-btn-xs" id="hm-gal-invert-page">反选本页</button>
              <button type="button" class="hm-btn hm-btn-xs" id="hm-gal-select-all">全选结果(${totalFiltered})</button>
              <button type="button" class="hm-btn hm-btn-xs" id="hm-gal-select-clear">清空(${selectedItems.length})</button>
            </div>
            <div class="hm-btn-group" style="margin-top:6px;align-items:center;">
              <button type="button" class="hm-btn hm-btn-sm hm-btn-primary" id="hm-gal-batch-zip"${selectedItems.length === 0 ? ' disabled' : ''}>
                打包下载 ZIP（${selectedItems.length}）
              </button>
              <label class="hm-gal-check-pill" title="勾选后打包下载的 ZIP 内全部为剥离元数据与隐写的纯净 PNG">
                <input type="checkbox" id="hm-gal-pack-clean" ${packClean ? 'checked' : ''} />
                <span>去元数据</span>
              </label>
              <button type="button" class="hm-btn hm-btn-sm hm-btn-danger" id="hm-gal-batch-del"${deletableSelected.length === 0 || galleryDeleting ? ' disabled' : ''}>
                ${
                  galleryDeleting
                    ? '删除中...'
                    : quickDelete
                      ? `直接删除（${deletableSelected.length}）`
                      : inlineMode === 'confirm-batch-delete'
                        ? `再点确认删除（${deletableSelected.length}）`
                        : `批量删除（${deletableSelected.length}）`
                }
              </button>
            </div>
            <div class="hm-hint" id="hm-gal-legacy-sel-hint" style="margin-top:4px;${selectedItems.length > deletableSelected.length ? '' : 'display:none;'}">已选 ${selectedItems.length} 张，其中 ${selectedItems.length - deletableSelected.length} 张旧版服务端老图可打包下载但删除时自动跳过。</div>
            ${
              !quickDelete && inlineMode === 'confirm-batch-delete'
                ? `<div class="hm-inline-bar" id="hm-gal-batch-confirm-bar" style="margin-top:7px;">
                     <span style="font-size:12px;color:#fca5a5;">确认永久删除已选中的 ${deletableSelected.length} 张缓存图？</span>
                     <button type="button" class="hm-btn hm-btn-xs hm-btn-danger" id="hm-gal-batch-confirm">确认删除</button>
                     <button type="button" class="hm-btn hm-btn-xs" id="hm-gal-batch-cancel">取消</button>
                   </div>`
                : ''
            }
          </div>`
            : ''
        }

        ${
          galleryLoading
            ? `<div class="hm-empty">正在读取图库缓存...</div>`
            : totalFiltered === 0
              ? `<div class="hm-empty">${
                  q
                    ? '没有找到匹配关键词的图片，换个关键词试试。'
                    : galleryFilter === 'audit'
                      ? '还没有诊断对比图。<br/>在「画风预设体检」里生成左右对比测试图后，会自动归档到这里，不与正常聊天插图混在一起。'
                      : galleryFilter === 'current'
                        ? '当前角色聊天里还没有匹配到缓存图片。<br/>可以切换到「全部图片」查看所有角色的历史插图。'
                        : '图库里还没有缓存图片。<br/>去聊天里生成一张，或点「刷新图库」读取已有缓存。'
                }</div>`
              : `${renderPagerHtml('top')}
                 <div class="hm-gallery-grid" id="hm-gal-grid"></div>
                 ${totalPages > 1 ? renderPagerHtml('bottom') : ''}`
        }
      </section>
    `;

    contentEl.querySelectorAll('#hm-gal-target .hm-seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        cfg.storage.target = btn.dataset.val;
        saveConfig('storage');
        renderGalleryPageShell();
      });
    });

    contentEl.querySelector('#hm-gal-compress')?.addEventListener('change', (e) => {
      const mode = e.target.value;
      cfg.storage.compressionMode = mode;
      cfg.storage.convertToJpeg = mode === 'webp_hq';
      saveConfig('storage');
      const labelMap = {
        none: '已切为：不压缩（原始无损 PNG）',
        lossless_png: '已切为：100% 无损 PNG 精简压缩',
        webp_hq: '已切为：极高画质 WebP 压缩',
      };
      showToast(labelMap[mode] || '已更新保存压缩模式', 'success');
    });

    contentEl.querySelector('#hm-gal-quick-del')?.addEventListener('change', (e) => {
      cfg.storage.quickDelete = e.target.checked;
      if (e.target.checked && inlineMode === 'confirm-batch-delete') inlineMode = null;
      saveConfig('storage');
      renderGalleryPageShell();
    });

    contentEl.querySelector('#hm-gal-pack-clean')?.addEventListener('change', (e) => {
      cfg.storage.packClean = e.target.checked;
      saveConfig('storage');
    });

    contentEl.querySelector('#hm-gal-refresh').addEventListener('click', () => {
      loadGalleryAndRender();
    });

    contentEl.querySelector('#hm-gal-migrate-server')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      const origText = btn.textContent;
      try {
        const res = await migrateBrowserGalleryToServer({
          cleanBrowserCache: true,
          onProgress: ({ current, total }) => {
            btn.textContent = `迁入中 ${current}/${total}...`;
          },
        });
        showToast(
          res.migratedCount > 0
            ? `已迁入服务端 ${res.migratedCount} 张（释放浏览器 ${formatBytes(res.freedBytes)}）`
            : '没有需要迁移的浏览器缓存图片',
          'success'
        );
        await loadGalleryAndRender();
        scanAllMessages({ forceRehydrate: true }).catch(() => {});
      } catch (err) {
        showToast(err?.message || '迁入服务端失败', 'error');
        btn.disabled = false;
        btn.textContent = origText;
      }
    });

    contentEl.querySelectorAll('[data-prune]').forEach((btn) => {
      btn.addEventListener('click', () => {
        pendingPruneDays = Number(btn.dataset.prune);
        inlineMode = 'confirm-prune';
        renderGalleryPageShell();
      });
    });

    contentEl.querySelector('#hm-gal-prune-cancel')?.addEventListener('click', () => {
      inlineMode = null;
      pendingPruneDays = null;
      renderGalleryPageShell();
    });

    contentEl.querySelector('#hm-gal-prune-confirm')?.addEventListener('click', async () => {
      const days = pendingPruneDays;
      inlineMode = null;
      pendingPruneDays = null;
      try {
        const removed = await pruneCacheOlderThanDays(days);
        showToast(`已清理 ${removed} 张缓存图`, 'success');
      } catch (err) {
        showToast(err?.message || '清理失败', 'error');
      }
      await loadGalleryAndRender();
      scanAllMessages({ forceRehydrate: true, allowAutoGenerate: false }).catch(() => {});
    });

    // 全部 / 仅当前角色 筛选切换
    contentEl.querySelectorAll('#hm-gal-filter .hm-seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        galleryFilter = btn.dataset.filter;
        galleryPage = 1;
        inlineMode = null;
        renderGalleryPageShell();
      });
    });

    // 搜索 / 来源 / 排序事件
    let searchTimer = null;
    const searchInput = contentEl.querySelector('#hm-gal-search');
    searchInput?.addEventListener('input', (e) => {
      gallerySearch = e.target.value;
      galleryPage = 1;
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        const pos = searchInput.selectionStart;
        renderGalleryPageShell();
        const nextInp = contentEl.querySelector('#hm-gal-search');
        if (nextInp) {
          nextInp.focus();
          if (typeof pos === 'number') nextInp.setSelectionRange(pos, pos);
        }
      }, 220);
    });
    contentEl.querySelector('#hm-gal-source')?.addEventListener('change', (e) => {
      gallerySourceFilter = e.target.value;
      galleryPage = 1;
      renderGalleryPageShell();
    });
    contentEl.querySelector('#hm-gal-sort')?.addEventListener('change', (e) => {
      gallerySort = e.target.value;
      galleryPage = 1;
      renderGalleryPageShell();
    });

    // 多选管理事件
    contentEl.querySelector('#hm-gal-toggle-select')?.addEventListener('click', () => {
      gallerySelectMode = !gallerySelectMode;
      if (!gallerySelectMode) {
        selectedGalleryKeys.clear();
        if (inlineMode === 'confirm-batch-delete') inlineMode = null;
      }
      renderGalleryPageShell();
    });

    const getLiveSelectedItems = () => galleryItems.filter((it) => selectedGalleryKeys.has(getGalleryItemKey(it)));
    const getLiveDeletableSelected = () => getLiveSelectedItems().filter((it) => it.source !== 'legacy-server');

    const syncGallerySelectionUiInPlace = () => {
      if (inlineMode === 'confirm-batch-delete') {
        inlineMode = null;
        contentEl.querySelector('#hm-gal-batch-confirm-bar')?.remove();
      }
      const liveSel = getLiveSelectedItems();
      const liveDel = liveSel.filter((it) => it.source !== 'legacy-server');
      contentEl.querySelectorAll('#hm-gal-grid .hm-thumb-card[data-gkey]').forEach((cardEl) => {
        const k = cardEl.dataset.gkey || '';
        const sel = selectedGalleryKeys.has(k);
        cardEl.classList.toggle('is-selected', sel);
        const chk = cardEl.querySelector('.hm-thumb-check');
        if (chk) {
          chk.classList.toggle('is-checked', sel);
          chk.textContent = sel ? '✓' : '';
        }
      });
      const clearBtn = contentEl.querySelector('#hm-gal-select-clear');
      if (clearBtn) clearBtn.textContent = `清空(${liveSel.length})`;
      const zipBtn = contentEl.querySelector('#hm-gal-batch-zip');
      if (zipBtn) {
        zipBtn.disabled = liveSel.length === 0;
        zipBtn.textContent = `打包下载 ZIP（${liveSel.length}）`;
      }
      const delBtn = contentEl.querySelector('#hm-gal-batch-del');
      if (delBtn) {
        delBtn.disabled = liveDel.length === 0 || galleryDeleting;
        delBtn.textContent = galleryDeleting
          ? '删除中...'
          : quickDelete
            ? `直接删除（${liveDel.length}）`
            : `批量删除（${liveDel.length}）`;
      }
      const hintEl = contentEl.querySelector('#hm-gal-legacy-sel-hint');
      if (hintEl) {
        const skippedCnt = liveSel.length - liveDel.length;
        if (skippedCnt > 0) {
          hintEl.style.display = '';
          hintEl.textContent = `已选 ${liveSel.length} 张，其中 ${skippedCnt} 张旧版服务端老图可打包下载但删除时自动跳过。`;
        } else {
          hintEl.style.display = 'none';
        }
      }
    };

    contentEl.querySelector('#hm-gal-select-page')?.addEventListener('click', () => {
      pageSlice.forEach((it) => selectedGalleryKeys.add(getGalleryItemKey(it)));
      syncGallerySelectionUiInPlace();
    });

    contentEl.querySelector('#hm-gal-invert-page')?.addEventListener('click', () => {
      pageSlice.forEach((it) => {
        const k = getGalleryItemKey(it);
        if (selectedGalleryKeys.has(k)) selectedGalleryKeys.delete(k);
        else selectedGalleryKeys.add(k);
      });
      syncGallerySelectionUiInPlace();
    });

    contentEl.querySelector('#hm-gal-select-all')?.addEventListener('click', () => {
      filteredItems.forEach((it) => selectedGalleryKeys.add(getGalleryItemKey(it)));
      syncGallerySelectionUiInPlace();
    });

    contentEl.querySelector('#hm-gal-select-clear')?.addEventListener('click', () => {
      selectedGalleryKeys.clear();
      syncGallerySelectionUiInPlace();
    });

    contentEl.querySelector('#hm-gal-batch-zip')?.addEventListener('click', (e) => {
      packAndDownloadSelected(getLiveSelectedItems(), {
        cleanMetadata: Boolean(cfg.storage?.packClean),
        btnEl: e.currentTarget,
      });
    });

    const syncGalleryDataSilently = async () => {
      try {
        const [stats, items] = await Promise.all([getStorageStats(), listAllCachedImages()]);
        galleryStats = stats;
        galleryItems = items;
        const validKeys = new Set(items.map(getGalleryItemKey));
        for (const k of Array.from(selectedGalleryKeys)) {
          if (!validKeys.has(k)) selectedGalleryKeys.delete(k);
        }
        if (activeTab === 'gallery') renderGalleryPageShell();
      } catch {
        // 静默对账失败时不打断已有乐观 UI
      }
    };

    const executeBatchDelete = async () => {
      if (galleryDeleting) return;
      const toDelete = [...getLiveDeletableSelected()];
      if (toDelete.length === 0) return;
      galleryDeleting = true;
      inlineMode = null;

      // 立即乐观移除已选图片并重绘当前页，零等待即时反馈
      const deletedKeys = new Set(toDelete.map(getGalleryItemKey));
      for (const it of toDelete) {
        const k = getGalleryItemKey(it);
        selectedGalleryKeys.delete(k);
        galleryStats.totalCount = Math.max(0, galleryStats.totalCount - 1);
        if (it.source === 'db' || it.source === 'legacy-db') {
          galleryStats.dbCount = Math.max(0, galleryStats.dbCount - 1);
        } else if (it.source === 'server') {
          galleryStats.serverCount = Math.max(0, galleryStats.serverCount - 1);
        }
        galleryStats.totalBytes = Math.max(0, galleryStats.totalBytes - (Number(it.size) || 0));
      }
      galleryItems = galleryItems.filter((it) => !deletedKeys.has(getGalleryItemKey(it)));
      if (activeTab === 'gallery') renderGalleryPageShell();

      try {
        const res = await deleteCachedImagesBatch(toDelete, { captureUndo: Boolean(quickDelete) });
        const msg =
          res.skippedLegacyCount > 0
            ? `已批量删除 ${res.deletedCount} 张（跳过 ${res.skippedLegacyCount} 张只读老图）`
            : `已批量删除 ${res.deletedCount} 张图片`;
        if (quickDelete && Array.isArray(res.undoRecords) && res.undoRecords.length > 0) {
          const snaps = res.undoRecords;
          showToast(msg, 'success', {
            actionLabel: '撤销',
            durationMs: 8500,
            undoMeta: {
              previewBytes: snaps[0]?.thumbBytes || snaps[0]?.fullBytes || null,
              badge: `${snaps.length}张`,
              hint: msg,
              count: snaps.length,
            },
            onAction: async ({ silent = false } = {}) => {
              try {
                const restored = await restoreDeletedImages(snaps);
                if (restored.restoredCount > 0) {
                  await syncGalleryDataSilently();
                  scanAllMessages({ forceRehydrate: true, allowAutoGenerate: false }).catch(() => {});
                  if (!silent) {
                    showToast(`已恢复 ${restored.restoredCount} 张图片`, 'success', { durationMs: 1700 });
                  }
                }
              } catch (restoreErr) {
                showToast(restoreErr?.message || '撤销恢复失败', 'error');
              }
            },
          });
        } else {
          showToast(msg, 'success');
        }
      } catch (err) {
        showToast(err?.message || '批量删除失败', 'error');
      } finally {
        galleryDeleting = false;
        await syncGalleryDataSilently();
        scanAllMessages({ forceRehydrate: true, allowAutoGenerate: false }).catch(() => {});
      }
    };

    contentEl.querySelector('#hm-gal-batch-del')?.addEventListener('click', () => {
      const liveDel = getLiveDeletableSelected();
      if (liveDel.length === 0 || galleryDeleting) return;
      if (quickDelete || inlineMode === 'confirm-batch-delete') {
        executeBatchDelete();
        return;
      }
      inlineMode = 'confirm-batch-delete';
      renderGalleryPageShell();
      contentEl.querySelector('#hm-gal-batch-confirm-bar')?.scrollIntoView({ block: 'nearest' });
    });

    contentEl.querySelector('#hm-gal-batch-cancel')?.addEventListener('click', () => {
      inlineMode = null;
      renderGalleryPageShell();
    });

    contentEl.querySelector('#hm-gal-batch-confirm')?.addEventListener('click', executeBatchDelete);

    // 分页导航事件
    contentEl.querySelectorAll('[data-gpage]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = Number(btn.dataset.gpage);
        if (!Number.isFinite(target) || target < 1 || target > totalPages || target === galleryPage) return;
        galleryPage = target;
        renderGalleryPageShell();
        contentEl.scrollTop = 0;
      });
    });

    contentEl.querySelectorAll('.hm-gal-pagesize').forEach((sel) => {
      sel.addEventListener('change', (e) => {
        galleryPageSize = Number(e.target.value) || 24;
        galleryPage = 1;
        renderGalleryPageShell();
      });
    });

    // 异步填充当前页缩略图（全量分页 + 预览时按全部筛选结果连续翻页）
    const gridEl = contentEl.querySelector('#hm-gal-grid');
    if (gridEl && pageSlice.length > 0) {
      pageSlice.forEach((item, sliceIdx) => {
        const key = getGalleryItemKey(item);
        const isSelected = selectedGalleryKeys.has(key);
        const canQuickDel = quickDelete && !gallerySelectMode && item.source !== 'legacy-server';
        const syncThumbSrc = peekImageDataUrlSync(item, true);
        const card = document.createElement('div');
        card.className = `hm-thumb-card${isSelected ? ' is-selected' : ''}`;
        card.dataset.gkey = key;
        card.innerHTML = `
          <div class="hm-thumb-media">
            ${
              gallerySelectMode
                ? `<span class="hm-thumb-check${isSelected ? ' is-checked' : ''}">${isSelected ? '✓' : ''}</span>`
                : ''
            }
            ${
              canQuickDel
                ? `<button type="button" class="hm-thumb-qdel" title="直接删除（免确认）" aria-label="直接删除">×</button>`
                : ''
            }
            ${
              syncThumbSrc
                ? `<img src="${escapeHtml(syncThumbSrc)}" alt="缓存缩略图" loading="lazy" referrerpolicy="no-referrer" />`
                : `<span class="hm-thumb-loading" style="font-size:11px;color:var(--hm-text-muted);">加载中...</span>`
            }
          </div>
          <div class="hm-thumb-meta">
            <span class="hm-thumb-prompt">${escapeHtml(
              isAuditGalleryItem(item)
                ? `[${item.genParams?.auditLabel || item.genParams?.styleName || '诊断'}] ${item.genParams?.displayPrompt || ''}`.trim()
                : item.rawTag || item.md5.slice(0, 10)
            )}</span>
            <span>${formatTime(item.date).slice(0, 11)} · ${item.size ? formatBytes(item.size) : item.source === 'legacy-server' ? '旧版图' : '图'}</span>
          </div>
        `;
        gridEl.appendChild(card);

        if (!syncThumbSrc) {
          resolveImageDataUrl(item, true).then((thumbSrc) => {
            const media = card.querySelector('.hm-thumb-media');
            if (!media) return;
            const loader = media.querySelector('.hm-thumb-loading');
            if (thumbSrc) {
              const img = document.createElement('img');
              img.src = thumbSrc;
              img.alt = '缓存缩略图';
              img.loading = 'lazy';
              img.referrerPolicy = 'no-referrer';
              if (loader) loader.replaceWith(img);
              else media.appendChild(img);
            } else if (loader) {
              loader.textContent = '无法加载';
            }
          });
        }

        card.querySelector('.hm-thumb-qdel')?.addEventListener('click', async (e) => {
          e.preventDefault();
          e.stopPropagation();
          try {
            const delRes = await deleteCachedImageWithUndo(item, { captureUndo: true });
            galleryItems = galleryItems.filter((it) => getGalleryItemKey(it) !== key);
            selectedGalleryKeys.delete(key);
            galleryStats.totalCount = Math.max(0, galleryStats.totalCount - 1);
            if (item.source === 'db' || item.source === 'legacy-db') {
              galleryStats.dbCount = Math.max(0, galleryStats.dbCount - 1);
            } else if (item.source === 'server') {
              galleryStats.serverCount = Math.max(0, galleryStats.serverCount - 1);
            }
            galleryStats.totalBytes = Math.max(0, galleryStats.totalBytes - (Number(item.size) || 0));
            renderGalleryPageShell();
            scanAllMessages({ forceRehydrate: true, allowAutoGenerate: false }).catch(() => {});
            if (delRes?.undoRecord) {
              const undoSnap = delRes.undoRecord;
              const galOrdinal = (galleryPage - 1) * galleryPageSize + sliceIdx + 1;
              showToast(`已删 #${galOrdinal}`, 'success', {
                actionLabel: '撤销',
                durationMs: 7500,
                undoMeta: {
                  previewBytes: undoSnap.thumbBytes || undoSnap.fullBytes || null,
                  badge: `#${galOrdinal}`,
                  hint: item.rawTag || '',
                  count: 1,
                },
                onAction: async ({ silent = false } = {}) => {
                  try {
                    const restored = await restoreDeletedImages([undoSnap]);
                    if (restored.restoredCount > 0) {
                      await syncGalleryDataSilently();
                      scanAllMessages({ forceRehydrate: true, allowAutoGenerate: false }).catch(() => {});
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
              showToast('已直接删除', 'success');
            }
          } catch (err) {
            showToast(err?.message || '删除失败', 'error');
          }
        });

        card.addEventListener('click', async () => {
          if (gallerySelectMode) {
            if (selectedGalleryKeys.has(key)) selectedGalleryKeys.delete(key);
            else selectedGalleryKeys.add(key);
            syncGallerySelectionUiInPlace();
            return;
          }
          const fullSrc = await resolveImageDataUrl(item, false);
          if (!fullSrc) return showToast('读取原图失败', 'error');
          openLightbox({
            src: fullSrc,
            rawTag: item.rawTag,
            md5: item.md5,
            entry: item,
            galleryList: filteredItems,
            galleryIndex: startIdx + sliceIdx,
            quickDelete,
          });
        });
      });
    }
    bindCollapsibleSections(contentEl);
    });
  }

  /* ==================== Page 4: 记录与备份 ==================== */
  function renderLogsPage() {
    return runTabRenderPreservingScroll('logs', () => {
    const cfg = getConfig();
    const legacy = getLegacyChatu8Settings();
    const logs = cfg.logs || [];

    contentEl.innerHTML = `
      <div class="hm-page-head">
        <h2 class="hm-page-title">记录与备份</h2>
        <p class="hm-page-desc">查看最近 50 次出图详情、导入旧版设置，或随时导出备份配置。</p>
      </div>

      <section class="hm-section" data-sec-id="logs_legacy" data-sec-summary="${legacy ? '已检测到旧版' : '未检测到'}">
        <div class="hm-section-head">
          <h3 class="hm-section-title">
            从旧版 st-chatu8 一键导入
            ${renderHelpBtn(
              '一键复制旧版的 NovelAI Key、模型参数档案、画风预设、Vibe 分组方案、角色预设、标记与替换词到绘梦。\n全程只读，绝不修改或删除旧版插件的任何数据。',
              '旧版一键导入说明'
            )}
          </h3>
        </div>
        <div class="hm-notice">
          <div class="hm-notice-title">${legacy ? '已检测到旧版 st-chatu8 配置' : '当前环境暂未检测到旧版配置'}</div>
          <div class="hm-btn-group" style="margin-top:8px;">
            <button type="button" class="hm-btn hm-btn-primary hm-btn-sm" id="hm-l-import-legacy">从旧版 st-chatu8 一键导入设置</button>
          </div>
        </div>
      </section>

      <section class="hm-section" data-sec-id="logs_backup">
        <div class="hm-section-head">
          <h3 class="hm-section-title">
            配置 JSON 备份与恢复
            ${renderHelpBtn(
              '导出文件包含画室参数、画风预设、词替换表、角色、触发器与总控设置，方便换设备或重装酒馆时一键恢复。',
              '配置备份说明'
            )}
          </h3>
        </div>
        <div class="hm-btn-group">
          <button type="button" class="hm-btn hm-btn-sm" id="hm-l-export">导出配置 JSON</button>
          <button type="button" class="hm-btn hm-btn-sm" id="hm-l-import">导入配置 JSON</button>
          <input type="file" id="hm-l-import-file" accept=".json,application/json" style="display:none;" />
        </div>
      </section>

      <section class="hm-section">
        <div class="hm-section-head">
          <h3 class="hm-section-title">最近出图记录（${logs.length}/50）</h3>
          ${
            logs.length > 0
              ? `<button type="button" class="hm-btn hm-btn-sm hm-btn-danger" id="hm-l-clear">清空记录</button>`
              : ''
          }
        </div>

        ${
          inlineMode === 'confirm-clear-logs'
            ? `<div class="hm-inline-bar" style="margin-bottom:10px;">
                 <span style="font-size:12.5px;color:#fca5a5;">确认清空全部生图日志？（不会删除图片）</span>
                 <button type="button" class="hm-btn hm-btn-sm hm-btn-danger" id="hm-l-clear-ok">确认清空</button>
                 <button type="button" class="hm-btn hm-btn-sm" id="hm-l-clear-cancel">取消</button>
               </div>`
            : ''
        }

        ${
          logs.length === 0
            ? `<div class="hm-empty">暂无生图记录。生成一张图片后，这里会记录发给 NovelAI 的完整提示词、耗时与报错详情。</div>`
            : `<div class="hm-log-list">
                ${logs
                  .map(
                    (log, idx) => `
                  <div class="hm-log-item">
                    <div class="hm-log-meta">
                      <span class="${log.status === 'error' ? 'hm-log-status-err' : 'hm-log-status-ok'}">${log.status === 'error' ? '失败' : '成功'}</span>
                      <span>·</span>
                      <span>${formatTime(log.time)}</span>
                      ${log.model ? `<span>·</span><span>${escapeHtml(log.model)}</span>` : ''}
                      ${log.size ? `<span>·</span><span>${escapeHtml(log.size)}</span>` : ''}
                      ${log.durationSec != null ? `<span>·</span><span>${log.durationSec}秒</span>` : ''}
                      ${log.styleName ? `<span>·</span><span>画风：${escapeHtml(log.styleName)}</span>` : ''}
                    </div>
                    ${log.notes ? `<div class="hm-hint" style="margin:2px 0;">命中：${escapeHtml(log.notes)}</div>` : ''}
                    ${log.error ? `<div class="hm-log-error">报错：${escapeHtml(log.error)}</div>` : ''}
                    ${
                      log.finalPrompt
                        ? `<div class="hm-log-prompt">${escapeHtml(log.finalPrompt)}</div>
                           <div><button type="button" class="hm-btn hm-btn-sm" data-copy-log="${idx}">复制发给 NAI 的词</button></div>`
                        : ''
                    }
                  </div>`
                  )
                  .join('')}
              </div>`
        }
      </section>
    `;

    contentEl.querySelector('#hm-l-import-legacy').addEventListener('click', () => {
      try {
        const res = importFromLegacyChatu8();
        showToast(`导入成功：${res.importedSummary}`, 'success');
        renderLogsPage();
      } catch (err) {
        showToast(err?.message || '导入失败', 'error');
      }
    });

    contentEl.querySelector('#hm-l-export').addEventListener('click', async () => {
      try {
        const json = await exportFullConfigBundleJson();
        const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `drawing-dreams-config-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        showToast('已导出绘梦完整配置（含滤镜与预览图）', 'success');
      } catch (err) {
        showToast(err?.message || '导出失败', 'error');
      }
    });

    const fileInput = contentEl.querySelector('#hm-l-import-file');
    contentEl.querySelector('#hm-l-import').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        await importConfigJson(text);
        showToast('配置已导入并同步完成', 'success');
        renderLogsPage();
      } catch (err) {
        showToast(err?.message || '导入失败', 'error');
      } finally {
        fileInput.value = '';
      }
    });

    contentEl.querySelector('#hm-l-clear')?.addEventListener('click', () => {
      inlineMode = 'confirm-clear-logs';
      renderLogsPage();
    });
    contentEl.querySelector('#hm-l-clear-cancel')?.addEventListener('click', () => {
      inlineMode = null;
      renderLogsPage();
    });
    contentEl.querySelector('#hm-l-clear-ok')?.addEventListener('click', () => {
      clearGenLogs();
      inlineMode = null;
      renderLogsPage();
      showToast('已清空生图日志');
    });

    contentEl.querySelectorAll('[data-copy-log]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idx = Number(btn.dataset.copyLog);
        const text = logs[idx]?.finalPrompt || '';
        try {
          await navigator.clipboard.writeText(text);
          showToast('提示词已复制', 'success');
        } catch {
          showToast('复制失败', 'error');
        }
      });
    });

    bindCollapsibleSections(contentEl);
    });
  }

  /* ==================== Page 5: 角色与换装 ==================== */
  function renderCharactersPage() {
    renderCharactersTab(contentEl, { showToast });
  }

  /* ==================== Page 6: 副 AI 与清洗 ==================== */
  function renderAssistantPage() {
    renderAssistantTab(contentEl, { showToast });
  }

  function renderActivePage() {
    closeActiveDropdown();
    const switchingTab = contentEl.dataset.hmActiveTab !== activeTab;
    if (switchingTab) {
      contentEl.innerHTML = '';
    }
    contentEl.dataset.hmActiveTab = activeTab;
    suppressContentScrollRecord = true;
    const tabScrollKey = `panel_tab:${activeTab}`;
    const savedScrollTop = hasRememberedScroll(tabScrollKey) ? getRememberedScroll(tabScrollKey, 0) : 0;

    switch (activeTab) {
      case 'general':
        renderGeneralPage();
        break;
      case 'studio':
        renderStudioPage();
        break;
      case 'gallery':
        loadGalleryAndRender();
        break;
      case 'logs':
        renderLogsPage();
        break;
      case 'characters':
        renderCharactersPage();
        break;
      case 'assistant':
        renderAssistantPage();
        break;
    }

    contentEl.scrollTop = savedScrollTop;
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (contentEl.isConnected) {
          contentEl.scrollTop = savedScrollTop;
        }
        suppressContentScrollRecord = false;
      });
    } else {
      suppressContentScrollRecord = false;
    }
  }

  let openGuardTimer = null;

  function openPanel(tabId) {
    if (tabId && TABS.some((t) => t.id === tabId)) activeTab = tabId;
    syncHuimengTheme(backdrop);
    // 防穿透保护：面板刚弹出瞬间 240ms 内阻断残留幽灵点击落入面板内 <select>/按钮
    backdrop.classList.add('is-opening-guard');
    if (openGuardTimer) clearTimeout(openGuardTimer);
    openGuardTimer = setTimeout(() => {
      backdrop.classList.remove('is-opening-guard');
      openGuardTimer = null;
    }, 240);
    backdrop.classList.add('is-open');
    if (!embedded) {
      document.body.classList.add('hm-panel-open');
      const isDocked = applyPanelLayoutMode();
      shieldOverlayElement(backdrop, { autoFocus: !isDocked });
    }
    renderNav();
    renderActivePage();
  }

  function closePanel() {
    if (embedded) return;
    closeActiveDropdown();
    setRememberedScroll(`panel_tab:${activeTab}`, contentEl.scrollTop);
    if (openGuardTimer) {
      clearTimeout(openGuardTimer);
      openGuardTimer = null;
    }
    backdrop.classList.remove('is-opening-guard');
    backdrop.classList.remove('is-open', 'is-sync-docked', 'is-sync-left', 'is-sync-right');
    document.body.classList.remove('hm-panel-open');
    clearSyncBodyClasses();
    updateHeaderSyncButtons(false, getSyncSide());
  }

  function togglePanel() {
    if (backdrop.classList.contains('is-open')) {
      closePanel();
    } else {
      openPanel();
    }
  }

  // 监听外部配置变化（如快速回复栏一键切换纯净模式、或后台自动更新画风预览图）原地同步面板控件
  onConfigChange((nextCfg, reason) => {
    if (reason === 'pure-mode' || reason === 'import' || reason === 'legacy-import') {
      updateHeaderPureButton(nextCfg);
      if ((backdrop.classList.contains('is-open') || embedded) && activeTab === 'general') {
        const pureChk = contentEl.querySelector('#hm-g-pureMode');
        if (pureChk) {
          pureChk.checked = Boolean(nextCfg?.general?.pureMode);
        }
        const dispSec = contentEl.querySelector('[data-sec-id="general_display"]');
        if (dispSec) {
          const ng = nextCfg?.general || {};
          const summary = `${ng.pureMode ? '纯净模式:开 · ' : ng.collapseByDefault ? '默认折叠 · ' : ''}${ng.imageScale || 100}% · ${ng.imageAlign === 'left' ? '靠左' : ng.imageAlign === 'right' ? '靠右' : '居中'}`;
          dispSec.setAttribute('data-sec-summary', summary);
          const sumSpan = dispSec.querySelector('.hm-sec-summary');
          if (sumSpan) sumSpan.textContent = summary;
        }
      }
    }
    if (reason !== 'styles-autopreview' && reason !== 'styles-preview') return;
    if (!backdrop.classList.contains('is-open') && !embedded) return;
    if (activeTab !== 'studio') return;
    const prevBox = contentEl.querySelector('#hm-style-preview-box');
    if (!prevBox) return;
    const curStyleId = nextCfg?.styles?.activePresetId;
    const curPreset = curStyleId ? nextCfg?.styles?.presets?.[curStyleId] : null;
    const uploadBtn = contentEl.querySelector('#hm-s-upload-style-prev');
    const hintEl = contentEl.querySelector('#hm-style-preview-hint');
    if (!curPreset?.previewImageId) {
      prevBox.classList.remove('has-img');
      prevBox.innerHTML = '<span>暂无预览</span>';
      prevBox.style.cursor = '';
      prevBox.onclick = null;
      if (uploadBtn) uploadBtn.textContent = '传图';
      contentEl.querySelector('#hm-s-clear-style-prev')?.remove();
      if (hintEl) {
        hintEl.textContent =
          nextCfg?.styles?.autoPreviewFromGen !== false
            ? '暂无预览 · 首次出图自动配图'
            : '传图后按原图清晰度保存';
      }
      return;
    }
    if (uploadBtn) uploadBtn.textContent = '换图';
    const badgeHtml =
      curPreset.previewSource === 'auto'
        ? `<span class="hm-style-auto-badge" title="首次出图自动配图，不会再被自动覆盖">自动</span>`
        : '';
    getConfigImage(curPreset.previewImageId)
      .then((url) => {
        if (!url || !prevBox.isConnected) return;
        prevBox.classList.add('has-img');
        prevBox.innerHTML = `${badgeHtml}<img src="${escapeHtml(url)}" alt="画风预览" />`;
        prevBox.style.cursor = 'zoom-in';
        prevBox.onclick = () => openLightbox({ src: url, rawTag: curStyleId });
        if (hintEl) {
          hintEl.textContent =
            curPreset.previewSource === 'auto'
              ? '自动配图 · 已有封面不再覆盖'
              : '手动封面 · 点左侧图可放大';
        }
      })
      .catch(() => {});
  });

  renderNav();
  if (embedded) {
    renderActivePage();
  }

  return {
    el: backdrop,
    openPanel,
    closePanel,
    togglePanel,
    toggleSyncMode,
    setSyncMode,
    openLightbox,
    showToast,
    refreshActivePage: renderActivePage,
  };
}
