/**
 * 「绘梦」（huimeng）SillyTavern 文生图扩展入口
 * - 注册酒馆扩展菜单与选项菜单按钮「打开绘梦」
 * - 挂载极简纯图标悬浮球
 * - 启动聊天消息与同源 iframe 扫描渲染引擎
 */

import { initStBridge } from './core/stBridge.js';
import {
  getConfig,
  importFromLegacyChatu8,
  initServerLogsStorage,
  setPureMode,
  togglePureMode,
} from './core/config.js';
import { loadLegacyStegoStorage, initServerGalleryStorage } from './core/storage.js';
import { syncConfigAssetsToServer } from './core/references.js';
import { startChatRunner, scanAllMessages, setChatRunnerCallbacks } from './core/chatRunner.js';
import { createHuimengPanel, showToast } from './ui/panel.js';
import { mountFab } from './ui/fab.js';
import { mountQuickReplyPureButton } from './ui/quickReplyBar.js';
import { syncHuimengTheme } from './ui/themeSync.js';
import { openEditTagModal } from './ui/editModal.js';
import { openInpaintModal } from './ui/inpaintModal.js';
import { initGlobalHelpTips } from './ui/helpTip.js';
import { initOverlayInputShield } from './ui/overlayShield.js';
import { HUIMENG_VERSION } from './core/version.js';

const STYLE_LINK_ID = 'huimeng-main-stylesheet';

function ensureStylesheetLoaded() {
  if (document.getElementById(STYLE_LINK_ID)) return;
  const targetHref = new URL('./style.css', import.meta.url).href;
  const hasExisting = Array.from(document.querySelectorAll('link[rel="stylesheet"]')).some((l) => {
    if (l.href === targetHref) return true;
    const attr = l.getAttribute('href');
    if (!attr) return false;
    try {
      return new URL(attr, document.baseURI).href === targetHref;
    } catch {
      return false;
    }
  });
  if (hasExisting) return;

  const link = document.createElement('link');
  link.id = STYLE_LINK_ID;
  link.rel = 'stylesheet';
  link.href = targetHref;
  document.head.appendChild(link);
}

function registerSillyTavernMenuButtons(openPanel) {
  // 1) 酒馆扩展菜单（魔杖按钮下拉 #extensionsMenu）
  const extMenu = document.getElementById('extensionsMenu');
  if (extMenu && !document.getElementById('huimeng-ext-menu-item')) {
    const item = document.createElement('div');
    item.id = 'huimeng-ext-menu-item';
    item.className = 'list-group-item flex-container flexGap5 interactable';
    item.setAttribute('tabindex', '0');
    item.innerHTML = `<i class="fa-solid fa-palette"></i><span>打开绘梦</span>`;
    item.addEventListener('click', () => openPanel());
    extMenu.appendChild(item);
  }

  // 2) 酒馆左下角选项菜单（参考原版插入到 #option_toggle_AN 之后）
  const anToggle = document.getElementById('option_toggle_AN');
  if (anToggle && anToggle.parentNode && !document.getElementById('huimeng-option-menu-item')) {
    const link = document.createElement('a');
    link.id = 'huimeng-option-menu-item';
    link.innerHTML = `<i class="fa-lg fa-solid fa-palette"></i><span>打开绘梦</span>`;
    link.addEventListener('click', () => openPanel());
    anToggle.parentNode.insertBefore(link, anToggle.nextSibling);
  }
}

export async function bootstrapHuimeng(options = {}) {
  await initStBridge();
  getConfig();
  ensureStylesheetLoaded();
  syncHuimengTheme();
  initOverlayInputShield();
  initGlobalHelpTips();

  let fabApi = null;
  const panelApi = createHuimengPanel({
    mountTarget: options.mountTarget || null,
    embedded: Boolean(options.embedded),
    onFabVisibilityChange: () => fabApi?.refresh(),
  });

  if (options.mountFab !== false) {
    fabApi = mountFab({
      onTogglePanel: () => {
        if (options.onFabClick) {
          options.onFabClick(panelApi);
        } else {
          panelApi.togglePanel();
        }
      },
    });
  }

  const qrApi = mountQuickReplyPureButton({ showToast });

  setChatRunnerCallbacks({
    onPreview: (payload) => panelApi.openLightbox(payload),
    onNotify: (msg, type) => showToast(msg, type),
    onEditTag: (payload) => openEditTagModal({ ...payload, showToast }),
    onInpaint: (payload) => openInpaintModal({ ...payload, showToast }),
  });

  startChatRunner();

  // 启动时静默预载外置日志/服务端图库索引、将配置级资源（Vibe 预览图/编码/封面/角色参考图）同步落盘至酒馆目录，并读取旧版隐写缓存后补扫正文
  Promise.allSettled([
    initServerLogsStorage(),
    initServerGalleryStorage(),
    syncConfigAssetsToServer(getConfig(), { cleanBrowserCache: true }),
    loadLegacyStegoStorage(),
  ])
    .then(() => scanAllMessages({ forceRehydrate: true }))
    .catch(() => {});

  // 注册酒馆菜单按钮（带延迟重试，等待酒馆 UI 挂载完成）
  registerSillyTavernMenuButtons(() => panelApi.openPanel());
  setTimeout(() => registerSillyTavernMenuButtons(() => panelApi.openPanel()), 1800);

  const api = {
    version: HUIMENG_VERSION,
    openPanel: (tab) => panelApi.openPanel(tab),
    closePanel: () => panelApi.closePanel(),
    togglePanel: () => panelApi.togglePanel(),
    refreshPanel: () => panelApi.refreshActivePage(),
    togglePureMode: () => togglePureMode(),
    setPureMode: (val) => setPureMode(val),
    syncTheme: () => syncHuimengTheme(),
    scanAllMessages,
    getConfig,
    importFromLegacyChatu8,
    showToast,
    panel: panelApi,
    fab: fabApi,
    qr: qrApi,
  };

  if (typeof window !== 'undefined') {
    window.Huimeng = api;
  }

  return api;
}

// 在真实 SillyTavern 环境下自动启动（预览台可通过 window.__HUIMENG_MANUAL_BOOT__ = true 自定义挂载）
if (typeof window !== 'undefined' && !window.__HUIMENG_MANUAL_BOOT__) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      bootstrapHuimeng().catch((err) => console.error('[绘梦] 初始化失败:', err));
    });
  } else {
    bootstrapHuimeng().catch((err) => console.error('[绘梦] 初始化失败:', err));
  }
}
