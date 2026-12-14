/**
 * 「绘梦」极简纯图标悬浮球
 * - 纯图标、可拖拽、自动防出界并记忆位置
 * - 轻点打开/收起绘梦主面板
 */

import { getConfig, saveConfig } from '../core/config.js';

const FAB_ID = 'huimeng-fab-btn';

export function mountFab({ onTogglePanel }) {
  let btn = document.getElementById(FAB_ID);
  if (btn) return btn;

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

  const applyPosAndVisibility = () => {
    const cfg = getConfig();
    btn.style.display = cfg.general.showFab ? 'flex' : 'none';
    const right = Math.max(8, Math.min(window.innerWidth - 56, Number(cfg.general.fabPos?.right ?? 14)));
    const bottom = Math.max(8, Math.min(window.innerHeight - 56, Number(cfg.general.fabPos?.bottom ?? 76)));
    btn.style.right = `${right}px`;
    btn.style.bottom = `${bottom}px`;
  };

  applyPosAndVisibility();

  // 拖拽逻辑（区分轻点与拖拽）
  let dragging = false;
  let moved = false;
  let startX = 0;
  let startY = 0;
  let startRight = 14;
  let startBottom = 76;

  const onPointerDown = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    dragging = true;
    moved = false;
    startX = e.clientX;
    startY = e.clientY;
    const cfg = getConfig();
    startRight = Number(cfg.general.fabPos?.right ?? 14);
    startBottom = Number(cfg.general.fabPos?.bottom ?? 76);
    btn.setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (Math.abs(dx) > 5 || Math.abs(dy) > 5) moved = true;
    if (!moved) return;
    const nextRight = Math.max(8, Math.min(window.innerWidth - 56, startRight - dx));
    const nextBottom = Math.max(8, Math.min(window.innerHeight - 56, startBottom - dy));
    btn.style.right = `${nextRight}px`;
    btn.style.bottom = `${nextBottom}px`;
  };

  const onPointerUp = (e) => {
    if (!dragging) return;
    dragging = false;
    btn.releasePointerCapture?.(e.pointerId);
    if (moved) {
      const cfg = getConfig();
      cfg.general.fabPos = {
        right: parseInt(btn.style.right, 10) || 14,
        bottom: parseInt(btn.style.bottom, 10) || 76,
      };
      saveConfig('fab-pos');
    } else if (typeof onTogglePanel === 'function') {
      onTogglePanel();
    }
  };

  btn.addEventListener('pointerdown', onPointerDown);
  btn.addEventListener('pointermove', onPointerMove);
  btn.addEventListener('pointerup', onPointerUp);
  window.addEventListener('resize', applyPosAndVisibility);

  return {
    el: btn,
    refresh: applyPosAndVisibility,
  };
}
