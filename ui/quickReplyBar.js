/**
 * 「绘梦」快速回复栏（#qr--bar）一键「纯净模式」入口 & 斜杠命令注册
 * - 自动挂载到 SillyTavern 原生快速回复栏（#qr--bar / .qr--buttons），随 QR 集合刷新自动自愈保活
 * - 若酒馆未启用或隐藏了 #qr--bar，自动回退挂载到输入框顶部（#send_form 首行），零配置开箱即用
 * - 同步注册斜杠命令 /hm-pure（别名 /绘梦纯净），亦可在自定义快速回复脚本中直接调用
 */

import { getStContext } from '../core/stBridge.js';
import { getConfig, onConfigChange, setPureMode, togglePureMode } from '../core/config.js';

const QR_BTN_ID = 'huimeng-qr-pure-btn';
const QR_FALLBACK_BAR_ID = 'huimeng-qr-fallback-bar';

const ICON_EYE_ON =
  '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7Z"/><circle cx="12" cy="12" r="3"/></svg>';

const ICON_EYE_OFF =
  '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';

let slashCommandRegistered = false;

function isElementExplicitlyHidden(el) {
  if (!el) return true;
  if (el.hidden) return true;
  if (el.classList?.contains('displayNone') || el.classList?.contains('hidden')) return true;
  if (el.style?.display === 'none') return true;
  return false;
}

function isComputedHidden(el) {
  if (!el || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return false;
  }
  try {
    return window.getComputedStyle(el).display === 'none';
  } catch {
    return false;
  }
}

function isOwnedQrNode(node) {
  if (!node) return false;
  const el = node.nodeType === 1 ? node : node.parentElement;
  if (!el) return false;
  if (el.id === QR_BTN_ID || el.id === QR_FALLBACK_BAR_ID) return true;
  return Boolean(el.closest?.(`#${QR_BTN_ID}, #${QR_FALLBACK_BAR_ID}`));
}

function registerPureModeSlashCommand(showToast) {
  if (slashCommandRegistered || typeof window === 'undefined') return;
  const rawSt = window.SillyTavern?.getContext?.();
  if (!rawSt) return;

  const execPureCommand = (_namedArgs, rawArg) => {
    const arg = String(rawArg ?? '').trim().toLowerCase();
    let next;
    if (arg === 'on' || arg === '1' || arg === 'true' || arg === '开' || arg === '开启') {
      next = setPureMode(true);
    } else if (arg === 'off' || arg === '0' || arg === 'false' || arg === '关' || arg === '关闭') {
      next = setPureMode(false);
    } else {
      next = togglePureMode();
    }
    if (typeof showToast === 'function') {
      showToast(
        next ? '已开启纯净模式：所有插图与折叠条已彻底隐藏' : '已退出纯净模式：聊天插图显示已恢复',
        next ? 'success' : 'info'
      );
    }
    return '';
  };

  try {
    if (rawSt.SlashCommandParser?.addCommandObject && rawSt.SlashCommand?.fromProps) {
      if (rawSt.SlashCommandParser.commands?.['hm-pure']) {
        slashCommandRegistered = true;
        return;
      }
      rawSt.SlashCommandParser.addCommandObject(
        rawSt.SlashCommand.fromProps({
          name: 'hm-pure',
          aliases: ['绘梦纯净', 'huimeng-pure'],
          callback: execPureCommand,
          helpString: '绘梦纯净模式：一键彻底隐藏或恢复聊天中所有图片、折叠条与生图按钮（可选参数 on / off）',
          unnamedArgumentList: [],
        })
      );
      slashCommandRegistered = true;
      return;
    }
    if (typeof rawSt.registerSlashCommand === 'function') {
      rawSt.registerSlashCommand(
        'hm-pure',
        execPureCommand,
        ['绘梦纯净', 'huimeng-pure'],
        '绘梦纯净模式：一键彻底隐藏或恢复聊天中所有图片与折叠条',
        true,
        true
      );
      slashCommandRegistered = true;
    }
  } catch (err) {
    console.warn('[绘梦] 注册 /hm-pure 斜杠命令跳过:', err);
  }
}

export function mountQuickReplyPureButton({ showToast } = {}) {
  if (typeof document === 'undefined' || typeof document.getElementById !== 'function') {
    return { refresh() {}, destroy() {} };
  }

  let btnEl = null;
  let observer = null;
  let observedHost = null;
  let syncTimer = null;

  function updateButtonAppearance(btn, cfg = getConfig()) {
    if (!btn) return;
    const isPure = Boolean(cfg?.general?.pureMode);
    btn.classList.toggle('is-pure-on', isPure);
    btn.setAttribute('aria-pressed', isPure ? 'true' : 'false');
    btn.title = isPure
      ? '绘梦纯净模式已开启（所有插图与折叠条已屏蔽）· 点击恢复显示'
      : '开启绘梦纯净模式：一键彻底屏蔽所有插图、折叠条与生图按钮';
    btn.innerHTML = `<span class="hm-qr-pure-icon">${isPure ? ICON_EYE_OFF : ICON_EYE_ON}</span><span class="hm-qr-pure-text">${
      isPure ? '纯净:开' : '纯净模式'
    }</span>`;
  }

  function ensureButtonElement() {
    const existing = document.getElementById(QR_BTN_ID);
    if (existing) {
      btnEl = existing;
      updateButtonAppearance(btnEl);
      return btnEl;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = QR_BTN_ID;
    btn.className = 'qr--button menu_button interactable hm-qr-pure-btn';
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const nowPure = togglePureMode();
      if (typeof showToast === 'function') {
        showToast(
          nowPure ? '已开启纯净模式：所有插图与折叠条已彻底隐藏' : '已退出纯净模式：聊天插图显示已恢复',
          nowPure ? 'success' : 'info'
        );
      }
    });
    btnEl = btn;
    updateButtonAppearance(btnEl);
    return btnEl;
  }

  function removeFallbackBarIfEmpty() {
    const fb = document.getElementById(QR_FALLBACK_BAR_ID);
    if (fb && (!btnEl || !fb.contains(btnEl)) && fb.childElementCount === 0) {
      fb.remove();
    }
  }

  function removeButtonFromDom() {
    const existing = document.getElementById(QR_BTN_ID);
    if (existing) existing.remove();
    const fb = document.getElementById(QR_FALLBACK_BAR_ID);
    if (fb) fb.remove();
    btnEl = null;
  }

  function mountToFallbackSendForm(sendForm, btn) {
    if (!sendForm) return false;
    let fb = document.getElementById(QR_FALLBACK_BAR_ID);
    if (!fb) {
      fb = document.createElement('div');
      fb.id = QR_FALLBACK_BAR_ID;
      fb.className = 'hm-qr-fallback-bar flex-container flexGap5';
    }
    if (fb.parentElement !== sendForm || sendForm.firstElementChild !== fb) {
      sendForm.insertBefore(fb, sendForm.firstElementChild || null);
    }
    if (btn.parentElement !== fb) {
      fb.appendChild(btn);
    }
    return true;
  }

  function syncMount() {
    const cfg = getConfig();
    if (!cfg?.general?.enabled || cfg?.general?.showPureModeQr === false) {
      removeButtonFromDom();
      return;
    }

    const qrBar = document.getElementById('qr--bar');
    const sendForm = document.getElementById('send_form');
    if (!qrBar && !sendForm) return;

    const btn = ensureButtonElement();

    // 优先挂载进酒馆原生快速回复栏 #qr--bar（若存在其它快速回复按钮组 .qr--buttons 则并排追加在同一行）
    if (qrBar && !isElementExplicitlyHidden(qrBar)) {
      const groupList = Array.from(qrBar.querySelectorAll('.qr--buttons')).filter(
        (g) => !isElementExplicitlyHidden(g)
      );
      const nonEmptyGroup = groupList.find((g) =>
        Array.from(g.children).some((ch) => ch.id !== QR_BTN_ID)
      );
      const targetContainer = nonEmptyGroup || groupList[0] || qrBar;

      if (btn.parentElement !== targetContainer) {
        targetContainer.appendChild(btn);
      }

      // 若挂载后 #qr--bar 仍被酒馆样式强制 display:none（例如用户关闭了快速回复扩展），自动迁入 #send_form 顶部兜底栏
      if (!isComputedHidden(qrBar) && !isComputedHidden(targetContainer)) {
        removeFallbackBarIfEmpty();
        ensureHostObserver(sendForm || qrBar);
        return;
      }
    }

    if (sendForm) {
      mountToFallbackSendForm(sendForm, btn);
      ensureHostObserver(sendForm);
    }
  }

  function scheduleSync(delay = 50) {
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      syncTimer = null;
      syncMount();
    }, delay);
  }

  function ensureHostObserver(hostEl) {
    if (!hostEl || typeof MutationObserver === 'undefined') return;
    if (observer && observedHost === hostEl) return;
    if (observer) {
      try {
        observer.disconnect();
      } catch {
        // 忽略
      }
    }
    observedHost = hostEl;
    observer = new MutationObserver((mutations) => {
      let hasExternalChange = false;
      for (const m of mutations) {
        if (isOwnedQrNode(m.target)) continue;
        const changedNodes = [...Array.from(m.addedNodes || []), ...Array.from(m.removedNodes || [])];
        if (changedNodes.length === 0 || changedNodes.some((n) => !isOwnedQrNode(n))) {
          hasExternalChange = true;
          break;
        }
      }
      if (!hasExternalChange) return;
      const liveBtn = document.getElementById(QR_BTN_ID);
      if (!liveBtn || !liveBtn.isConnected) {
        scheduleSync(40);
      } else {
        scheduleSync(120);
      }
    });
    observer.observe(hostEl, { childList: true, subtree: true });
  }

  const unsubConfig = onConfigChange((nextCfg, reason) => {
    if (
      reason === 'pure-mode' ||
      reason === 'qr' ||
      reason === 'toggle' ||
      reason === 'import' ||
      reason === 'legacy-import'
    ) {
      syncMount();
      if (btnEl) updateButtonAppearance(btnEl, nextCfg);
    }
  });

  const ctx = getStContext();
  if (ctx?.eventSource && typeof ctx.eventSource.on === 'function') {
    const onChatOrAppReady = () => {
      registerPureModeSlashCommand(showToast);
      scheduleSync(120);
    };
    if (ctx.eventTypes?.CHAT_CHANGED) {
      ctx.eventSource.on(ctx.eventTypes.CHAT_CHANGED, onChatOrAppReady);
    }
    if (ctx.eventTypes?.APP_READY) {
      ctx.eventSource.on(ctx.eventTypes.APP_READY, onChatOrAppReady);
    }
  }

  registerPureModeSlashCommand(showToast);
  syncMount();
  setTimeout(() => {
    registerPureModeSlashCommand(showToast);
    syncMount();
  }, 900);
  setTimeout(() => {
    registerPureModeSlashCommand(showToast);
    syncMount();
  }, 2400);

  return {
    refresh: syncMount,
    destroy() {
      if (syncTimer) clearTimeout(syncTimer);
      if (observer) {
        try {
          observer.disconnect();
        } catch {
          // 忽略
        }
      }
      unsubConfig();
      removeButtonFromDom();
    },
  };
}
