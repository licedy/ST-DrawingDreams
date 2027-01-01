/**
 * 「绘梦」全局浮层输入与手势防穿透护盾
 * - 当看图器 (#huimeng-image-viewer)、主面板 (#huimeng-root.is-open)、子弹窗 (.hm-modal-backdrop)、
 *   说明气泡 (.hm-help-backdrop) 或图片快捷菜单 (.hm-pop-backdrop) 处于打开状态时：
 *   1) 左右方向键、ESC 等键盘操作严格限制在当前最顶层绘梦界面内生效，绝不穿透触发酒馆正文消息左右翻页（Swipe）或快捷键
 *   2) 触屏滑动（touchstart/touchmove/touchend 与酒馆 swiped-left/swiped-right）严格拦截在绘梦浮层边界内，绝不带动底层聊天翻页
 *   3) 绘梦内部输入框（input / textarea / select / range）正常支持打字、光标左右移动与快捷键，冒泡至浮层根节点即止
 */

const BUBBLE_SHIELD_EVENTS = [
  'keydown',
  'keyup',
  'keypress',
  'touchstart',
  'touchmove',
  'touchend',
  'touchcancel',
  'swiped',
  'swiped-left',
  'swiped-right',
  'swiped-up',
  'swiped-down',
];

const shieldedElements = new WeakSet();
const trackedOverlayElements = new Set();
let globalShieldInstalled = false;
let activeViewerKeyHandler = null;

/**
 * 由看图器注册当前激活的键盘处理器（ArrowLeft / ArrowRight / Escape）
 */
export function setActiveViewerKeyHandler(fn) {
  activeViewerKeyHandler = typeof fn === 'function' ? fn : null;
}

/**
 * 为任意绘梦浮层根节点挂载冒泡边界护盾，并在打开时安全移出底层酒馆焦点（如 #send_textarea / .mes）
 */
export function shieldOverlayElement(el, { autoFocus = true } = {}) {
  if (!el || typeof el.addEventListener !== 'function') return;
  trackedOverlayElements.add(el);
  if (!shieldedElements.has(el)) {
    shieldedElements.add(el);
    const stopAtBoundary = (e) => {
      e.stopPropagation();
    };
    for (const evtName of BUBBLE_SHIELD_EVENTS) {
      el.addEventListener(evtName, stopAtBoundary, false);
    }
  }

  if (autoFocus && typeof document !== 'undefined') {
    const active = document.activeElement;
    if (active && active !== document.body && !el.contains(active)) {
      try {
        active.blur?.();
      } catch {
        // 忽略跨域 iframe 焦点异常
      }
    }
    if (!el.hasAttribute('tabindex')) {
      el.setAttribute('tabindex', '-1');
    }
    try {
      el.focus({ preventScroll: true });
    } catch {
      // 忽略老浏览器不支持 preventScroll
    }
  }
}

function hasAnyPossibleOpenOverlay() {
  const body = document.body;
  if (body) {
    const cls = body.classList;
    if (
      cls?.contains?.('hm-panel-open') ||
      cls?.contains?.('hm-viewer-open') ||
      cls?.contains?.('hm-pop-open')
    ) {
      return true;
    }
  }
  if (trackedOverlayElements.size === 0) return false;
  for (const el of trackedOverlayElements) {
    if (!el || !el.isConnected) {
      trackedOverlayElements.delete(el);
      continue;
    }
    if (el.id === 'huimeng-root') {
      if (
        el.classList.contains('is-open') &&
        !el.classList.contains('is-embedded') &&
        !el.classList.contains('is-sync-docked')
      ) {
        return true;
      }
      continue;
    }
    return true;
  }
  return false;
}

/**
 * 按视觉层级（z-index 从高到低）获取当前最顶层打开的绘梦浮层
 * - 无任何绘梦浮层打开时 O(1) 零 DOM 查询直接返回，彻底消除酒馆打字按键捕获开销
 */
export function getTopOpenHuimengOverlay() {
  if (typeof document === 'undefined') return null;
  if (!hasAnyPossibleOpenOverlay()) return null;

  // 0. 自定义记忆滚动下拉菜单 (.hm-dd-portal, z-index: 100010)
  const ddEl = document.querySelector('.hm-dd-portal');
  if (ddEl && ddEl.isConnected) {
    return { kind: 'dropdown', el: ddEl };
  }

  // 1. 「?」功能说明气泡 (z-index: 100005)
  const helpEl = document.querySelector('.hm-help-backdrop');
  if (helpEl && helpEl.isConnected) {
    return { kind: 'help', el: helpEl };
  }

  // 2. 单张图片全屏查看器 (z-index: 100000)
  const viewerEl = document.getElementById('huimeng-image-viewer');
  if (viewerEl && viewerEl.isConnected) {
    return { kind: 'viewer', el: viewerEl };
  }

  // 3. 子模态框：编辑 Tag / 局部重绘 / 画风预览整理 (z-index: 99995)
  const modals = document.querySelectorAll('.hm-modal-backdrop');
  if (modals.length > 0) {
    const lastModal = modals[modals.length - 1];
    if (lastModal && lastModal.isConnected) {
      return { kind: 'modal', el: lastModal };
    }
  }

  // 4. 聊天图片右上角 ⋮ 快捷操作栏遮罩 (z-index: 99991)
  const popEl = document.querySelector('.hm-pop-backdrop');
  if (popEl && popEl.isConnected) {
    return { kind: 'pop', el: popEl };
  }

  // 5. 绘梦 6 页主面板（排除本地预览台内嵌模式 is-embedded 与电脑端同步分屏停靠模式 is-sync-docked）(z-index: 99985)
  const panelEl = document.getElementById('huimeng-root');
  if (
    panelEl &&
    panelEl.isConnected &&
    panelEl.classList.contains('is-open') &&
    !panelEl.classList.contains('is-embedded') &&
    !panelEl.classList.contains('is-sync-docked')
  ) {
    return { kind: 'panel', el: panelEl };
  }

  return null;
}

/**
 * 判断事件目标是否位于当前浮层内部的可编辑/可交互表单控件中
 */
function isEditableOrRangeControl(target, overlayEl) {
  if (!target || typeof target.closest !== 'function' || !overlayEl) return false;
  if (!overlayEl.contains(target)) return false;
  const ctrl = target.closest('input, textarea, select, [contenteditable="true"]');
  if (!ctrl || !overlayEl.contains(ctrl)) return false;
  if (ctrl.tagName === 'INPUT') {
    const type = String(ctrl.type || 'text').toLowerCase();
    if (['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image'].includes(type)) {
      return false;
    }
  }
  return true;
}

function blockEventCompletely(e, { preventDefault = false } = {}) {
  if (preventDefault) {
    e.preventDefault();
  }
  e.stopPropagation();
  if (typeof e.stopImmediatePropagation === 'function') {
    e.stopImmediatePropagation();
  }
}

/**
 * 在主面板「图库」页按下左右方向键时，触发图库内部分页切换（不穿透到底层聊天）
 */
function flipPanelGalleryPage(panelEl, delta) {
  if (!panelEl) return false;
  const pagerBtns = Array.from(panelEl.querySelectorAll('.hm-gal-pager [data-gpage]')).filter(
    (b) => !b.disabled
  );
  if (pagerBtns.length === 0) return false;
  // 第一个按钮是「上一页」，第二个按钮是「下一页」（顶/底各有一组 pager，取第一组即可）
  const firstPager = panelEl.querySelector('.hm-gal-pager');
  if (!firstPager) return false;
  const btns = firstPager.querySelectorAll('button[data-gpage]');
  const targetBtn = delta < 0 ? btns[0] : btns[1];
  if (targetBtn && !targetBtn.disabled) {
    targetBtn.click();
    return true;
  }
  return false;
}

/**
 * 启动全局窗口捕获期（window capture）防穿透拦截器
 */
export function initOverlayInputShield() {
  if (globalShieldInstalled || typeof window === 'undefined') return;
  globalShieldInstalled = true;

  const onWindowKeyDownCapture = (e) => {
    const top = getTopOpenHuimengOverlay();
    if (!top) return;

    // 输入法组词期间：若焦点在当前浮层内则放行给输入框（冒泡期由 shieldOverlayElement 拦住），否则直接阻断
    if (e.isComposing || e.keyCode === 229) {
      if (!top.el.contains(e.target)) {
        blockEventCompletely(e);
      }
      return;
    }

    // 放行浏览器级刷新/开发者工具快捷键，但仍阻止其触发酒馆页面监听
    const isBrowserDevKey = e.key === 'F5' || e.key === 'F11' || e.key === 'F12';
    if (isBrowserDevKey) return;

    const inControl = isEditableOrRangeControl(e.target, top.el);

    // ---------- 0. 自定义记忆滚动下拉菜单 (.hm-dd-portal) ----------
    if (top.kind === 'dropdown') {
      if (e.key === 'Escape') {
        blockEventCompletely(e, { preventDefault: true });
        top.el.dispatchEvent(new CustomEvent('hm-dd-close'));
        return;
      }
      if (inControl) {
        return;
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'PageUp' || e.key === 'PageDown') {
        blockEventCompletely(e, { preventDefault: true });
        const listEl = top.el.querySelector('.hm-dd-list');
        if (listEl) {
          const step = e.key === 'PageUp' || e.key === 'PageDown' ? 180 : 38;
          listEl.scrollTop += e.key === 'ArrowUp' || e.key === 'PageUp' ? -step : step;
        }
        return;
      }
      const navKey = ['ArrowLeft', 'ArrowRight', ' ', 'Backspace'].includes(e.key);
      blockEventCompletely(e, { preventDefault: navKey });
      return;
    }

    // ---------- 1. 说明气泡 (.hm-help-backdrop) ----------
    if (top.kind === 'help') {
      if (e.key === 'Escape') {
        blockEventCompletely(e, { preventDefault: true });
        top.el.querySelector('.hm-help-close')?.click();
        if (top.el.isConnected) top.el.remove();
        return;
      }
      const navKey = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' ', 'PageUp', 'PageDown', 'Backspace'].includes(e.key);
      blockEventCompletely(e, { preventDefault: navKey });
      return;
    }

    // ---------- 2. 单张图片全屏查看器 (#huimeng-image-viewer) ----------
    if (top.kind === 'viewer') {
      if (inControl) {
        if (e.key === 'Escape') {
          blockEventCompletely(e, { preventDefault: true });
          e.target.blur?.();
        }
        return;
      }
      if (e.key === 'Escape' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        blockEventCompletely(e, { preventDefault: true });
        if (activeViewerKeyHandler) {
          activeViewerKeyHandler(e);
        }
        return;
      }
      // 允许 Ctrl/Cmd+C 复制生成参数面板中选中的提示词，同时阻断事件向酒馆传播
      if ((e.ctrlKey || e.metaKey) && String(e.key || '').toLowerCase() === 'c') {
        blockEventCompletely(e, { preventDefault: false });
        return;
      }
      const isViewerButtonActivate =
        (e.key === 'Enter' || e.key === ' ') &&
        top.el.contains(e.target) &&
        Boolean(e.target?.closest?.('button, [role="button"]'));
      if (isViewerButtonActivate || e.key === 'Tab') {
        return;
      }
      const shouldPrevent = [
        'ArrowUp',
        'ArrowDown',
        ' ',
        'PageUp',
        'PageDown',
        'Home',
        'End',
        'Backspace',
        'Delete',
      ].includes(e.key);
      blockEventCompletely(e, { preventDefault: shouldPrevent });
      return;
    }

    // ---------- 3. 子模态框 (.hm-modal-backdrop) ----------
    if (top.kind === 'modal') {
      if (e.key === 'Escape') {
        blockEventCompletely(e, { preventDefault: true });
        if (inControl) {
          e.target.blur?.();
        } else {
          const closeBtn = top.el.querySelector('[data-act="close"]');
          if (closeBtn) closeBtn.click();
          else top.el.remove();
        }
        return;
      }
      if (inControl) {
        // 放行至弹窗内输入框/滑块，由浮层根节点冒泡护盾拦截在弹窗内
        return;
      }
      const isModalBtnActivate =
        (e.key === 'Enter' || e.key === ' ') &&
        top.el.contains(e.target) &&
        Boolean(e.target?.closest?.('button, [role="button"]'));
      if (isModalBtnActivate || e.key === 'Tab') {
        return;
      }
      const navKey = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' ', 'PageUp', 'PageDown', 'Backspace'].includes(e.key);
      blockEventCompletely(e, { preventDefault: navKey });
      return;
    }

    // ---------- 4. 聊天图片右上角 ⋮ 快捷操作菜单 (.hm-pop-backdrop) ----------
    if (top.kind === 'pop') {
      const popMenu = document.querySelector('.hm-pop-menu');
      if (e.key === 'Escape') {
        blockEventCompletely(e, { preventDefault: true });
        top.el.click();
        return;
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        blockEventCompletely(e, { preventDefault: true });
        const arrows = popMenu ? popMenu.querySelectorAll('.hm-mini-arrow') : [];
        if (arrows.length >= 2) {
          (e.key === 'ArrowLeft' ? arrows[0] : arrows[arrows.length - 1]).click();
        }
        return;
      }
      blockEventCompletely(e, { preventDefault: false });
      return;
    }

    // ---------- 5. 绘梦 6 页主面板 (#huimeng-root.is-open) ----------
    if (top.kind === 'panel') {
      if (e.key === 'Escape') {
        blockEventCompletely(e, { preventDefault: true });
        if (inControl) {
          e.target.blur?.();
        } else {
          top.el.querySelector('[data-action="close-panel"]')?.click();
        }
        return;
      }
      if (inControl) {
        // 放行给主面板内输入框/下拉框/滑块，冒泡至 #huimeng-root 时由 shieldOverlayElement 终止
        return;
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        blockEventCompletely(e, { preventDefault: true });
        flipPanelGalleryPage(top.el, e.key === 'ArrowLeft' ? -1 : 1);
        return;
      }
      if (
        ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'].includes(e.key) &&
        !top.el.contains(e.target)
      ) {
        blockEventCompletely(e, { preventDefault: true });
        const contentEl = top.el.querySelector('.hm-content');
        if (contentEl) {
          const step = e.key === 'PageUp' || e.key === 'PageDown' ? 260 : 64;
          contentEl.scrollTop += e.key === 'ArrowUp' || e.key === 'PageUp' ? -step : step;
        }
        return;
      }
      if (!top.el.contains(e.target)) {
        const preventBg = [' ', 'Home', 'End', 'Backspace'].includes(e.key);
        blockEventCompletely(e, { preventDefault: preventBg });
      }
    }
  };

  const onWindowKeyUpOrPressCapture = (e) => {
    const top = getTopOpenHuimengOverlay();
    if (!top) return;
    if (e.isComposing || e.keyCode === 229) {
      if (!top.el.contains(e.target)) blockEventCompletely(e);
      return;
    }
    const inControl = isEditableOrRangeControl(e.target, top.el);
    if (inControl) {
      // 交由浮层内部控件处理，并在浮层根节点冒泡阶段拦下
      return;
    }
    if (
      !top.el.contains(e.target) ||
      e.key === 'ArrowLeft' ||
      e.key === 'ArrowRight' ||
      e.key === 'Escape'
    ) {
      blockEventCompletely(e);
    }
  };

  const onWindowSwipeOrTouchCapture = (e) => {
    const top = getTopOpenHuimengOverlay();
    if (!top) return;
    const popMenu = top.kind === 'pop' ? document.querySelector('.hm-pop-menu') : null;
    const insideTop =
      top.el.contains(e.target) || Boolean(popMenu && popMenu.contains(e.target));
    if (!insideTop) {
      blockEventCompletely(e);
    }
  };

  window.addEventListener('keydown', onWindowKeyDownCapture, true);
  window.addEventListener('keyup', onWindowKeyUpOrPressCapture, true);
  window.addEventListener('keypress', onWindowKeyUpOrPressCapture, true);
  for (const swipeEvt of ['swiped', 'swiped-left', 'swiped-right', 'swiped-up', 'swiped-down']) {
    window.addEventListener(swipeEvt, onWindowSwipeOrTouchCapture, true);
  }
}
