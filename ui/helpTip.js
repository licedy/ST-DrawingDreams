// 绘梦 (huimeng) — 轻量级「?」说明弹窗组件（支持 360px 触屏与鼠标）

let initialized = false;
let activeBackdrop = null;

function escapeAttr(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * 渲染一个可放在小标题旁的「?」说明按钮
 * @param {string} text 说明正文（支持 \n 换行）
 * @param {string} [title='功能说明'] 弹窗标题
 */
export function renderHelpBtn(text, title = '功能说明') {
  return `<button type="button" class="hm-help-btn" data-hm-help="${escapeAttr(text)}" data-hm-help-title="${escapeAttr(title)}" aria-label="${escapeAttr(title)}" title="点击查看说明">?</button>`;
}

export function closeActiveHelpTip() {
  if (activeBackdrop) {
    activeBackdrop.remove();
    activeBackdrop = null;
  }
}

export function showHelpTip(anchorEl, title, text) {
  closeActiveHelpTip();
  if (!text) return;

  const backdrop = document.createElement('div');
  backdrop.className = 'hm-help-backdrop';

  const pop = document.createElement('div');
  pop.className = 'hm-help-pop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', title || '功能说明');

  const linesHtml = String(text)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const isCost = /点数|Anlas|免费|付费|订阅/i.test(line);
      return `<p class="hm-help-line${isCost ? ' is-cost' : ''}">${escapeHtml(line)}</p>`;
    })
    .join('');

  pop.innerHTML = `
    <div class="hm-help-head">
      <span class="hm-help-title">${escapeHtml(title || '功能说明')}</span>
      <button type="button" class="hm-help-close" aria-label="关闭说明">✕</button>
    </div>
    <div class="hm-help-body">${linesHtml}</div>
  `;

  backdrop.appendChild(pop);
  document.body.appendChild(backdrop);
  activeBackdrop = backdrop;

  // 智能定位：贴近按钮但严格限制在视口内（360px 窄屏友好）
  const vw = window.innerWidth || 360;
  const vh = window.innerHeight || 640;
  const rect = anchorEl?.getBoundingClientRect?.() || {
    left: vw / 2,
    right: vw / 2,
    top: vh / 2,
    bottom: vh / 2,
  };
  const popRect = pop.getBoundingClientRect();
  const margin = 10;

  let left = rect.left - popRect.width / 2 + (rect.width || 18) / 2;
  if (left + popRect.width > vw - margin) left = vw - popRect.width - margin;
  if (left < margin) left = margin;

  let top = rect.bottom + 8;
  if (top + popRect.height > vh - margin) {
    top = rect.top - popRect.height - 8;
  }
  if (top < margin) top = margin;

  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;

  const closeBtn = pop.querySelector('.hm-help-close');
  closeBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    closeActiveHelpTip();
  });
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeActiveHelpTip();
  });
}

export function initGlobalHelpTips() {
  if (initialized || typeof document === 'undefined') return;
  initialized = true;

  document.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('[data-hm-help]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const text = btn.getAttribute('data-hm-help') || '';
    const title = btn.getAttribute('data-hm-help-title') || '功能说明';
    showHelpTip(btn, title, text);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && activeBackdrop) {
      closeActiveHelpTip();
    }
  });
}
