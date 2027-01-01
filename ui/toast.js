/**
 * 「绘梦」轻量全局 Toast 与合并式缩略图撤销胶囊
 * - 独立于 6 页主面板模块，使启动期无需加载完整面板即可展示通知与快捷撤销
 */

let toastStack = null;
let undoSeq = 0;
const undoSession = {
  el: null,
  entries: [],
  timerId: null,
  busy: false,
  ttlMs: 8000,
};

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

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
  if (typeof document === 'undefined') return;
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
