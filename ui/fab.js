/**
 * 「绘梦」极简纯图标悬浮球
 * - 支持不透明度调节（15%~100%）与大小调节（30px~64px）
 * - 支持贴边吸附半隐藏：松手自动吸到左/右边缘只露出一小半；第一次点击先完整滑出，再点一下才打开面板（4 秒无操作或点空白自动缩回边缘）
 * - 在原生 click 阶段触发并拦截冒泡，彻底杜绝手机端穿透误触面板内 <select> 等控件
 */

import { getConfig, saveConfig } from '../core/config.js';

const FAB_ID = 'huimeng-fab-btn';
const AUTO_RETRACT_MS = 4000;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function mountFab({ onTogglePanel }) {
  let btn = document.getElementById(FAB_ID);
  if (btn) return { el: btn, refresh: () => {} };

  btn = document.createElement('button');
  btn.id = FAB_ID;
  btn.type = 'button';
  btn.className = 'hm-fab';
  btn.setAttribute('aria-label', '打开绘梦');
  btn.title = '打开绘梦';
  btn.innerHTML = `
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M12 3a9 9 0 0 0-9 9c0 4.97 4.03 9 9 9a2.5 2.5 0 0 0 2.5-2.5c0-.64-.24-1.22-.64-1.66a1.5 1.5 0 0 1 1.12-2.5H17a4 4 0 0 0 4-4c0-4.05-3.8-7.34-9-7.34Z"/>
      <circle cx="7.5" cy="11.5" r="1" fill="currentColor" stroke="none"/>
      <circle cx="10.5" cy="7.5" r="1" fill="currentColor" stroke="none"/>
      <circle cx="15" cy="8.5" r="1" fill="currentColor" stroke="none"/>
    </svg>
  `;

  document.body.appendChild(btn);

  let peeked = false;
  let retractTimer = null;

  const clearRetractTimer = () => {
    if (retractTimer) {
      clearTimeout(retractTimer);
      retractTimer = null;
    }
  };

  const getFabMetrics = () => {
    const cfg = getConfig();
    const g = cfg.general || {};
    const size = clamp(Number(g.fabSize) || 46, 30, 64);
    const opacity = clamp(Number(g.fabOpacity ?? 0.9), 0.15, 1);
    const edgeDock = g.fabEdgeDock !== false;
    const pos = g.fabPos || { side: 'right', right: 14, bottom: 76 };
    const side = pos.side === 'left' ? 'left' : 'right';
    return { cfg, g, size, opacity, edgeDock, pos, side };
  };

  const applyPosAndVisibility = () => {
    const { g, size, opacity, edgeDock, pos, side } = getFabMetrics();

    btn.style.display = g.showFab ? 'flex' : 'none';
    btn.style.width = `${size}px`;
    btn.style.height = `${size}px`;
    btn.style.setProperty('--hm-fab-size', `${size}px`);
    btn.style.setProperty('--hm-fab-opacity', String(opacity));

    const svg = btn.querySelector('svg');
    if (svg) {
      const iconPx = Math.max(16, Math.round(size * 0.48));
      svg.setAttribute('width', String(iconPx));
      svg.setAttribute('height', String(iconPx));
    }

    const maxBottom = Math.max(12, window.innerHeight - size - 12);
    const bottom = clamp(Number(pos.bottom ?? 76), 12, maxBottom);
    btn.style.bottom = `${bottom}px`;

    btn.classList.remove('is-docked', 'is-peeked', 'is-side-left', 'is-side-right');

    if (edgeDock) {
      btn.classList.add(side === 'left' ? 'is-side-left' : 'is-side-right');
      if (side === 'left') {
        btn.style.left = peeked ? '10px' : '0px';
        btn.style.right = 'auto';
      } else {
        btn.style.right = peeked ? '10px' : '0px';
        btn.style.left = 'auto';
      }
      if (peeked) {
        btn.classList.add('is-peeked');
        btn.style.opacity = '1';
      } else {
        btn.classList.add('is-docked');
        btn.style.opacity = String(opacity);
      }
    } else {
      peeked = false;
      clearRetractTimer();
      const maxRight = Math.max(8, window.innerWidth - size - 8);
      const right = clamp(Number(pos.right ?? 14), 8, maxRight);
      btn.style.left = 'auto';
      btn.style.right = `${right}px`;
      btn.style.opacity = String(opacity);
    }
  };

  const retractToEdge = () => {
    clearRetractTimer();
    if (!peeked) return;
    peeked = false;
    applyPosAndVisibility();
  };

  const peekOut = () => {
    clearRetractTimer();
    peeked = true;
    applyPosAndVisibility();
    retractTimer = setTimeout(() => {
      retractToEdge();
    }, AUTO_RETRACT_MS);
  };

  applyPosAndVisibility();

  // 点击屏幕其他位置时自动把已滑出的悬浮球贴回边缘
  const onDocPointerDown = (e) => {
    if (!peeked) return;
    if (e.target && (e.target === btn || btn.contains(e.target))) return;
    retractToEdge();
  };
  document.addEventListener('pointerdown', onDocPointerDown, true);

  // 拖拽逻辑（区分轻点与拖拽，仅在 click 阶段触发开合以彻底防止手机幽灵点击穿透）
  let dragging = false;
  let moved = false;
  let suppressNextClick = false;
  let startX = 0;
  let startY = 0;
  let startLeft = 0;
  let startBottom = 76;

  const onPointerDown = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    e.stopPropagation();
    dragging = true;
    moved = false;
    startX = e.clientX;
    startY = e.clientY;
    const rect = btn.getBoundingClientRect();
    startLeft = rect.left;
    startBottom = window.innerHeight - rect.bottom;
    btn.setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (Math.abs(dx) > 6 || Math.abs(dy) > 6) moved = true;
    if (!moved) return;
    e.stopPropagation();
    clearRetractTimer();

    const { size } = getFabMetrics();
    btn.classList.add('is-dragging');
    btn.classList.remove('is-docked', 'is-peeked', 'is-side-left', 'is-side-right');
    btn.style.opacity = '1';

    const nextLeft = clamp(startLeft + dx, 4, Math.max(4, window.innerWidth - size - 4));
    const nextBottom = clamp(startBottom - dy, 12, Math.max(12, window.innerHeight - size - 12));
    btn.style.left = `${nextLeft}px`;
    btn.style.right = 'auto';
    btn.style.bottom = `${nextBottom}px`;
  };

  const finishDrag = (e) => {
    if (!dragging) return;
    dragging = false;
    btn.classList.remove('is-dragging');
    btn.releasePointerCapture?.(e.pointerId);
    if (moved) {
      suppressNextClick = true;
      setTimeout(() => {
        suppressNextClick = false;
      }, 360);

      const { cfg, size, edgeDock } = getFabMetrics();
      const rect = btn.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const side = centerX < window.innerWidth / 2 ? 'left' : 'right';
      const rightVal = clamp(Math.round(window.innerWidth - rect.right), 8, Math.max(8, window.innerWidth - size - 8));
      const bottomVal = clamp(Math.round(window.innerHeight - rect.bottom), 12, Math.max(12, window.innerHeight - size - 12));

      cfg.general.fabPos = {
        side,
        right: edgeDock ? (side === 'right' ? 0 : rightVal) : rightVal,
        bottom: bottomVal,
      };
      peeked = false;
      saveConfig('fab-pos');
      applyPosAndVisibility();
    }
  };

  btn.addEventListener('pointerdown', onPointerDown);
  btn.addEventListener('pointermove', onPointerMove);
  btn.addEventListener('pointerup', finishDrag);
  btn.addEventListener('pointercancel', finishDrag);

  // 原生 click 阶段触发：贴边半隐藏时第 1 次点击先滑出，第 2 次点击再打开主面板
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (suppressNextClick) {
      suppressNextClick = false;
      return;
    }
    const { edgeDock } = getFabMetrics();
    if (edgeDock && !peeked) {
      peekOut();
      return;
    }
    if (edgeDock && peeked) {
      retractToEdge();
    }
    if (typeof onTogglePanel === 'function') {
      onTogglePanel();
    }
  });

  window.addEventListener('resize', applyPosAndVisibility);

  return {
    el: btn,
    refresh: applyPosAndVisibility,
  };
}
