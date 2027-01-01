/**
 * 「绘梦」酒馆原生快速回复（Quick Reply）集成 & 斜杠命令注册
 * - 优先通过 SillyTavern 官方 `window.quickReplyApi` 注册真正的原生快速回复集「绘梦」（命令 `/hm-pure`）：
 *   100% 融入酒馆快速回复栏（#qr--bar），自动继承用户主题胶囊样式，随快速回复抽屉一起收起/展开，
 *   并支持用户在酒馆「扩展 → 快速回复」中自由排序或收纳进任意子菜单
 * - 在无 `quickReplyApi` 的环境（如本地预览台）下，仅挂载在 `#qr--bar` 内部（绝不外溢到 `#send_form` 外部左上角）
 */

import { getStContext } from '../core/stBridge.js';
import { getConfig, saveConfig, onConfigChange, setPureMode, togglePureMode } from '../core/config.js';

export const HUIMENG_QR_SET_NAME = '绘梦';
const QR_DOM_SET_ID = 'huimeng-qr-dom-set';
const QR_BTN_ID = 'huimeng-qr-pure-btn';
const LEGACY_FALLBACK_BAR_ID = 'huimeng-qr-fallback-bar';

const LABEL_PURE_OFF = '纯净模式';
const LABEL_PURE_ON = '纯净:开';

const ICON_EYE_ON =
  '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7Z"/><circle cx="12" cy="12" r="3"/></svg>';

const ICON_EYE_OFF =
  '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';

let slashCommandRegistered = false;

function getNativeQuickReplyApi() {
  if (typeof window === 'undefined') return null;
  const api =
    window.quickReplyApi ||
    globalThis.quickReplyApi ||
    window.SillyTavern?.getContext?.()?.quickReplyApi ||
    null;
  if (api && typeof api.getSetByName === 'function' && typeof api.createQuickReply === 'function') {
    return api;
  }
  return null;
}

function isOwnedQrNode(node) {
  if (!node) return false;
  const el = node.nodeType === 1 ? node : node.parentElement;
  if (!el) return false;
  if (el.id === QR_BTN_ID || el.id === QR_DOM_SET_ID || el.id === LEGACY_FALLBACK_BAR_ID) return true;
  return Boolean(el.closest?.(`#${QR_BTN_ID}, #${QR_DOM_SET_ID}, #${LEGACY_FALLBACK_BAR_ID}`));
}

function registerPureModeSlashCommand(showToast) {
  if (typeof window === 'undefined') return;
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

  if (rawSt.SlashCommandParser?.commands?.['hm-pure']) {
    rawSt.SlashCommandParser.commands['hm-pure'].callback = execPureCommand;
    slashCommandRegistered = true;
    return;
  }
  if (slashCommandRegistered) return;

  if (rawSt.SlashCommandParser?.addCommandObject && rawSt.SlashCommand?.fromProps) {
    try {
      rawSt.SlashCommandParser.addCommandObject(
        rawSt.SlashCommand.fromProps({
          name: 'hm-pure',
          aliases: ['绘梦纯净', 'huimeng-pure'],
          callback: execPureCommand,
          helpString: '绘梦纯净模式：一键彻底隐藏或恢复聊天中所有图片、折叠条与生图按钮（可选参数 on / off）',
        })
      );
      slashCommandRegistered = true;
      return;
    } catch (err) {
      console.warn('[绘梦] SlashCommandParser 注册回退至 registerSlashCommand:', err);
    }
  }

  if (typeof rawSt.registerSlashCommand === 'function') {
    try {
      rawSt.registerSlashCommand(
        'hm-pure',
        execPureCommand,
        ['绘梦纯净', 'huimeng-pure'],
        '绘梦纯净模式：一键彻底隐藏或恢复聊天中所有图片与折叠条',
        true,
        true
      );
      slashCommandRegistered = true;
    } catch (err) {
      console.warn('[绘梦] 注册 /hm-pure 斜杠命令跳过:', err);
    }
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
  let nativeSyncBusy = false;
  let pendingNativeForceAttach = false;

  function removeLegacyAndDomButtons() {
    const legacyFb = document.getElementById(LEGACY_FALLBACK_BAR_ID);
    if (legacyFb) legacyFb.remove();
    const domSet = document.getElementById(QR_DOM_SET_ID);
    if (domSet) domSet.remove();
    const existingBtn = document.getElementById(QR_BTN_ID);
    if (existingBtn) existingBtn.remove();
    btnEl = null;
  }

  function updateDomButtonAppearance(btn, cfg = getConfig()) {
    if (!btn) return;
    const isPure = Boolean(cfg?.general?.pureMode);
    btn.classList.toggle('is-pure-on', isPure);
    btn.setAttribute('aria-pressed', isPure ? 'true' : 'false');
    btn.title = isPure
      ? '绘梦纯净模式已开启（所有插图与折叠条已屏蔽）· 点击恢复显示'
      : '开启绘梦纯净模式：一键彻底屏蔽所有插图、折叠条与生图按钮';
    btn.innerHTML = `<span class="hm-qr-pure-icon">${isPure ? ICON_EYE_OFF : ICON_EYE_ON}</span><span class="qr--button-label hm-qr-pure-text">${
      isPure ? LABEL_PURE_ON : LABEL_PURE_OFF
    }</span>`;
  }

  function ensureDomButtonElement() {
    const existing = document.getElementById(QR_BTN_ID);
    if (existing) {
      btnEl = existing;
      updateDomButtonAppearance(btnEl);
      return btnEl;
    }
    const btn = document.createElement('div');
    btn.id = QR_BTN_ID;
    btn.className = 'qr--button menu_button interactable hm-qr-pure-btn';
    btn.setAttribute('role', 'button');
    btn.setAttribute('tabindex', '0');
    const onTrigger = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const nowPure = togglePureMode();
      if (typeof showToast === 'function') {
        showToast(
          nowPure ? '已开启纯净模式：所有插图与折叠条已彻底隐藏' : '已退出纯净模式：聊天插图显示已恢复',
          nowPure ? 'success' : 'info'
        );
      }
    };
    btn.addEventListener('click', onTrigger);
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') onTrigger(e);
    });
    btnEl = btn;
    updateDomButtonAppearance(btnEl);
    return btnEl;
  }

  /**
   * 通过酒馆官方 `window.quickReplyApi` 维护原生快速回复集「绘梦」
   * 返回 true 表示已由原生 QuickReplyApi 接管；返回 false 表示当前环境无 QuickReplyApi，走 #qr--bar 内联降级
   */
  async function syncViaNativeQuickReplyApi({ forceAttachGlobal = false } = {}) {
    const qrApi = getNativeQuickReplyApi();
    if (!qrApi) return false;

    // 一旦原生 QuickReplyApi 就绪，立即清理任何 DOM 降级节点，彻底交由酒馆原生快速回复栏渲染与折叠管理
    removeLegacyAndDomButtons();
    registerPureModeSlashCommand(showToast);

    const cfg = getConfig();
    const shouldShow = Boolean(cfg?.general?.enabled && cfg?.general?.showPureModeQr !== false);

    if (!shouldShow) {
      if (typeof qrApi.listGlobalSets === 'function' && typeof qrApi.removeGlobalSet === 'function') {
        const gSets = await qrApi.listGlobalSets();
        if (Array.isArray(gSets) && gSets.includes(HUIMENG_QR_SET_NAME)) {
          await qrApi.removeGlobalSet(HUIMENG_QR_SET_NAME);
        }
      }
      return true;
    }

    let qrSet = await qrApi.getSetByName(HUIMENG_QR_SET_NAME);
    let isBrandNewSet = false;
    if (!qrSet && typeof qrApi.createSet === 'function') {
      await qrApi.createSet(HUIMENG_QR_SET_NAME, { disableSend: true });
      qrSet = await qrApi.getSetByName(HUIMENG_QR_SET_NAME);
      isBrandNewSet = true;
    }
    if (!qrSet) return false;

    const isPure = Boolean(cfg?.general?.pureMode);
    const targetLabel = isPure ? LABEL_PURE_ON : LABEL_PURE_OFF;
    const targetIcon = isPure ? 'fa-eye-slash' : 'fa-eye';
    const targetTitle = isPure
      ? '绘梦纯净模式已开启（所有插图与折叠条已屏蔽）· 点击恢复显示'
      : '开启绘梦纯净模式：一键彻底屏蔽所有插图、折叠条与生图按钮';

    const qrList = Array.isArray(qrSet.qrList) ? qrSet.qrList : [];
    let targetQr =
      qrList.find(
        (q) =>
          q &&
          (String(q.message || '').includes('/hm-pure') ||
            String(q.message || '').includes('/绘梦纯净') ||
            q.label === LABEL_PURE_OFF ||
            q.label === LABEL_PURE_ON)
      ) ||
      (typeof qrApi.getQrByLabel === 'function'
        ? (await qrApi.getQrByLabel(HUIMENG_QR_SET_NAME, LABEL_PURE_OFF)) ||
          (await qrApi.getQrByLabel(HUIMENG_QR_SET_NAME, LABEL_PURE_ON))
        : null);

    if (!targetQr) {
      await qrApi.createQuickReply(HUIMENG_QR_SET_NAME, targetLabel, {
        icon: targetIcon,
        showLabel: true,
        message: '/hm-pure',
        title: targetTitle,
        executeOnStartup: false,
        executeOnUser: false,
        executeOnAi: false,
        executeOnChatChange: false,
      });
      targetQr =
        (typeof qrApi.getQrByLabel === 'function'
          ? await qrApi.getQrByLabel(HUIMENG_QR_SET_NAME, targetLabel)
          : null) ||
        (Array.isArray(qrSet.qrList) ? qrSet.qrList.find((q) => q?.label === targetLabel) : null);

      if (targetQr && targetQr.showLabel === false) {
        if (typeof qrApi.updateQuickReply === 'function') {
          await qrApi.updateQuickReply(HUIMENG_QR_SET_NAME, targetLabel, {
            icon: targetIcon,
            showLabel: true,
            message: '/hm-pure',
            title: targetTitle,
          });
        } else {
          targetQr.showLabel = true;
          targetQr.updateUI?.();
        }
      }
    } else if (typeof qrApi.updateQuickReply === 'function') {
      const isManagedLabel = targetQr.label === LABEL_PURE_OFF || targetQr.label === LABEL_PURE_ON;
      const desiredLabel = isManagedLabel ? targetLabel : targetQr.label;
      const curMsg = String(targetQr.message || '').trim();
      if (targetQr.label !== desiredLabel || targetQr.icon !== targetIcon || !curMsg) {
        const keepShowLabel = typeof targetQr.showLabel === 'boolean' ? targetQr.showLabel : true;
        await qrApi.updateQuickReply(HUIMENG_QR_SET_NAME, targetQr.label, {
          ...(targetQr.label !== desiredLabel ? { newLabel: desiredLabel } : {}),
          icon: targetIcon,
          showLabel: keepShowLabel,
          message: curMsg || '/hm-pure',
          title: targetTitle,
        });
      }
    }

    if (
      (isBrandNewSet || forceAttachGlobal || !cfg.general.pureQrRegisteredOnce) &&
      typeof qrApi.listGlobalSets === 'function' &&
      typeof qrApi.addGlobalSet === 'function'
    ) {
      const gSets = await qrApi.listGlobalSets();
      if (Array.isArray(gSets) && !gSets.includes(HUIMENG_QR_SET_NAME)) {
        await qrApi.addGlobalSet(HUIMENG_QR_SET_NAME, true);
      }
      if (!cfg.general.pureQrRegisteredOnce) {
        cfg.general.pureQrRegisteredOnce = true;
        saveConfig('qr-init');
      }
    }

    return true;
  }

  /**
   * 无 `quickReplyApi` 环境（如预览工作台）的 DOM 降级挂载：
   * - 严禁挂载到 `#send_form` 外层，只挂载在 `#qr--bar` 内部，确保 100% 跟随 `#qr--bar` 一起收起与折叠
   */
  function syncDomFallbackInQrBar() {
    const legacyFb = document.getElementById(LEGACY_FALLBACK_BAR_ID);
    if (legacyFb) legacyFb.remove();

    const cfg = getConfig();
    if (!cfg?.general?.enabled || cfg?.general?.showPureModeQr === false) {
      removeLegacyAndDomButtons();
      return;
    }

    const qrBar = document.getElementById('qr--bar');
    if (!qrBar) return;

    const btn = ensureDomButtonElement();
    const existingGroup = Array.from(qrBar.querySelectorAll('.qr--buttons')).find(
      (g) => g.id !== QR_DOM_SET_ID
    );

    if (existingGroup) {
      const domSet = document.getElementById(QR_DOM_SET_ID);
      if (domSet && domSet !== existingGroup) domSet.remove();
      if (btn.parentElement !== existingGroup) {
        existingGroup.appendChild(btn);
      }
    } else {
      let domSet = document.getElementById(QR_DOM_SET_ID);
      if (!domSet) {
        domSet = document.createElement('div');
        domSet.id = QR_DOM_SET_ID;
        domSet.className = 'qr--buttons';
      }
      const popoutTrigger = qrBar.querySelector('#qr--popoutTrigger, .qr--popoutTrigger');
      if (domSet.parentElement !== qrBar) {
        if (popoutTrigger && popoutTrigger.parentElement === qrBar) {
          qrBar.insertBefore(domSet, popoutTrigger);
        } else {
          qrBar.appendChild(domSet);
        }
      }
      if (btn.parentElement !== domSet) {
        domSet.appendChild(btn);
      }
    }

    ensureQrBarObserver(qrBar);
  }

  function disconnectQrBarObserver() {
    if (observer) {
      try {
        observer.disconnect();
      } catch {
        // 忽略
      }
      observer = null;
    }
    observedHost = null;
  }

  async function syncMount({ forceAttachGlobal = false } = {}) {
    if (forceAttachGlobal) {
      pendingNativeForceAttach = true;
    }
    if (nativeSyncBusy) return;
    nativeSyncBusy = true;
    try {
      const attachFlag = pendingNativeForceAttach;
      pendingNativeForceAttach = false;
      const handledByNative = await syncViaNativeQuickReplyApi({ forceAttachGlobal: attachFlag });
      if (handledByNative) {
        disconnectQrBarObserver();
      } else {
        syncDomFallbackInQrBar();
      }
    } catch (err) {
      console.warn('[绘梦] 同步快速回复入口回退至 #qr--bar 内挂载:', err);
      syncDomFallbackInQrBar();
    } finally {
      nativeSyncBusy = false;
      if (pendingNativeForceAttach) {
        scheduleSync(30, { forceAttachGlobal: true });
      }
    }
  }

  function scheduleSync(delay = 50, { forceAttachGlobal = false } = {}) {
    if (forceAttachGlobal) {
      pendingNativeForceAttach = true;
    }
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      syncTimer = null;
      syncMount().catch(() => {});
    }, delay);
  }

  function ensureQrBarObserver(qrBarEl) {
    if (!qrBarEl || typeof MutationObserver === 'undefined') return;
    if (observer && observedHost === qrBarEl) return;
    disconnectQrBarObserver();
    observedHost = qrBarEl;
    observer = new MutationObserver((mutations) => {
      if (getNativeQuickReplyApi()) {
        disconnectQrBarObserver();
        scheduleSync(40);
        return;
      }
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
      }
    });
    observer.observe(qrBarEl, { childList: true, subtree: true });
  }

  const unsubConfig = onConfigChange((nextCfg, reason) => {
    if (reason === 'qr-init') return;
    if (
      reason === 'pure-mode' ||
      reason === 'qr' ||
      reason === 'toggle' ||
      reason === 'import' ||
      reason === 'legacy-import'
    ) {
      if (btnEl) updateDomButtonAppearance(btnEl, nextCfg);
      // 延后到下一轮宏任务同步 QuickReplyApi，避免在 /hm-pure 执行栈内原地改名当前 QR 实例
      scheduleSync(0, { forceAttachGlobal: reason === 'qr' && nextCfg?.general?.showPureModeQr !== false });
    }
  });

  const ctx = getStContext();
  if (ctx?.eventSource && typeof ctx.eventSource.on === 'function') {
    const onChatOrAppReady = () => {
      registerPureModeSlashCommand(showToast);
      scheduleSync(100);
    };
    if (ctx.eventTypes?.CHAT_CHANGED) {
      ctx.eventSource.on(ctx.eventTypes.CHAT_CHANGED, onChatOrAppReady);
    }
    if (ctx.eventTypes?.APP_READY) {
      ctx.eventSource.on(ctx.eventTypes.APP_READY, onChatOrAppReady);
    }
  }

  registerPureModeSlashCommand(showToast);
  syncMount().catch(() => {});
  setTimeout(() => {
    registerPureModeSlashCommand(showToast);
    syncMount().catch(() => {});
  }, 900);
  setTimeout(() => {
    registerPureModeSlashCommand(showToast);
    syncMount().catch(() => {});
  }, 2400);

  return {
    refresh: () => syncMount().catch(() => {}),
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
      removeLegacyAndDomButtons();
    },
  };
}
