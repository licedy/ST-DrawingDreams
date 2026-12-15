/**
 * 「绘梦」极简调色盘悬浮球
 * - 悬浮态：精致圆形小调色盘图标，支持大小（30px~64px）与不透明度（15%~100%）调节
 * - 贴边吸附态：紧凑半圆形弧边紧贴屏幕左/右边缘节省视野，单次点击直接开合面板（无两段滑出与多余动画）
 * - 在原生 click 阶段触发并拦截冒泡，彻底杜绝手机端穿透误触面板内 <select> 等控件
 */

import { getConfig, saveConfig } from '../core/config.js';

const FAB_ID = 'huimeng-fab-btn';

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function mountFab({ onTogglePanel }) {
  let btn = document.getElementById(FAB_ID);
  if (btn) return { el: btn, refresh: () => {} };

  btn = document.createElement('div');
  btn.id = FAB_ID;
  btn.className = 'hm-fab';
  btn.setAttribute('role', 'button');
  btn.setAttribute('tabindex', '0');
  btn.setAttribute('aria-label', '打开绘梦');
  btn.title = '打开绘梦';
  btn.innerHTML = `
    <svg class="hm-fab-slime-bg" viewBox="0 0 36 96" preserveAspectRatio="none" aria-hidden="true">
      <path class="hm-fab-slime-fill" d="M 36 0 C 36 19, 3 25, 3 48 C 3 71, 36 77, 36 96 Z" />
      <path class="hm-fab-slime-shine" d="M 34.2 8 C 32 21.5, 6 27, 6 48 C 6 69, 32 74.5, 34.2 88" />
      <path class="hm-fab-slime-stroke" d="M 36 0.5 C 36 19, 3 25, 3 48 C 3 71, 36 77, 36 95.5" />
    </svg>
    <svg class="hm-fab-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M12 3a9 9 0 0 0-9 9c0 4.97 4.03 9 9 9a2.5 2.5 0 0 0 2.5-2.5c0-.64-.24-1.22-.64-1.66a1.5 1.5 0 0 1 1.12-2.5H17a4 4 0 0 0 4-4c0-4.05-3.8-7.34-9-7.34Z"/>
      <circle cx="7.5" cy="11.5" r="1" fill="currentColor" stroke="none"/>
      <circle cx="10.5" cy="7.5" r="1" fill="currentColor" stroke="none"/>
      <circle cx="15" cy="8.5" r="1" fill="currentColor" stroke="none"/>
    </svg>
  `;

  document.body.appendChild(btn);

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
    btn.style.opacity = String(opacity);

    btn.classList.remove('is-docked', 'is-side-left', 'is-side-right');

    const iconSvg = btn.querySelector('.hm-fab-icon');
    if (edgeDock) {
      // 史莱姆液滴流线吸附态：上下内凹弯液面平滑融进屏幕边缘，中部圆润饱满鼓起托住调色盘图标
      const dockedWidth = clamp(Math.round(size * 0.68), 24, 40);
      const dockedHeight = clamp(Math.round(size * 1.92), 68, 114);
      btn.style.width = `${dockedWidth}px`;
      btn.style.height = `${dockedHeight}px`;

      const maxBottom = Math.max(8, window.innerHeight - dockedHeight - 8);
      const bottom = clamp(Number(pos.bottom ?? 76), 8, maxBottom);
      btn.style.bottom = `${bottom}px`;

      btn.classList.add('is-docked', side === 'left' ? 'is-side-left' : 'is-side-right');
      if (side === 'left') {
        btn.style.left = '0px';
        btn.style.right = 'auto';
      } else {
        btn.style.right = '0px';
        btn.style.left = 'auto';
      }
      if (iconSvg) {
        const iconPx = clamp(Math.round(size * 0.37), 14, 20);
        iconSvg.setAttribute('width', String(iconPx));
        iconSvg.setAttribute('height', String(iconPx));
      }
    } else {
      btn.style.width = `${size}px`;
      btn.style.height = `${size}px`;

      const maxBottom = Math.max(12, window.innerHeight - size - 12);
      const bottom = clamp(Number(pos.bottom ?? 76), 12, maxBottom);
      btn.style.bottom = `${bottom}px`;

      const maxRight = Math.max(8, window.innerWidth - size - 8);
      const right = clamp(Number(pos.right ?? 14), 8, maxRight);
      btn.style.left = 'auto';
      btn.style.right = `${right}px`;
      if (iconSvg) {
        const iconPx = Math.max(16, Math.round(size * 0.46));
        iconSvg.setAttribute('width', String(iconPx));
        iconSvg.setAttribute('height', String(iconPx));
      }
    }
  };

  applyPosAndVisibility();

  // 拖拽逻辑（区分轻点与拖拽，仅在 click 阶段触发开合以防止手机幽灵点击穿透）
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

    const { size } = getFabMetrics();
    btn.classList.add('is-dragging');
    btn.classList.remove('is-docked', 'is-side-left', 'is-side-right');
    btn.style.width = `${size}px`;
    btn.style.height = `${size}px`;
    const iconSvg = btn.querySelector('.hm-fab-icon');
    if (iconSvg) {
      const iconPx = Math.max(16, Math.round(size * 0.46));
      iconSvg.setAttribute('width', String(iconPx));
      iconSvg.setAttribute('height', String(iconPx));
    }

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
      }, 320);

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
      saveConfig('fab-pos');
      applyPosAndVisibility();
      btn.blur?.();
    }
  };

  btn.addEventListener('pointerdown', onPointerDown);
  btn.addEventListener('pointermove', onPointerMove);
  btn.addEventListener('pointerup', finishDrag);
  btn.addEventListener('pointercancel', finishDrag);

  // 原生 click 阶段触发：无论是否贴边半隐藏，单次点击直接开合主面板
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (suppressNextClick) {
      suppressNextClick = false;
      return;
    }
    if (typeof onTogglePanel === 'function') {
      onTogglePanel();
    }
  });

  btn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      if (typeof onTogglePanel === 'function') {
        onTogglePanel();
      }
    }
  });

  window.addEventListener('resize', applyPosAndVisibility, { passive: true });

  return {
    el: btn,
    refresh: applyPosAndVisibility,
  };
}
