/**
 * 「绘梦」（huimeng）SillyTavern 文生图扩展入口
 * - 注册酒馆扩展菜单与选项菜单按钮「打开绘梦」
 * - 挂载极简纯图标悬浮球
 * - 启动聊天消息与同源 iframe 扫描渲染引擎
 * - 主面板、看图器、编辑 Tag 与局部重绘弹窗按需动态加载，启动期零重型 UI 解析与 DOM 构建开销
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
import { mountFab } from './ui/fab.js';
import { mountQuickReplyPureButton } from './ui/quickReplyBar.js';
import { syncHuimengTheme } from './ui/themeSync.js';
import { initGlobalHelpTips } from './ui/helpTip.js';
import { initOverlayInputShield } from './ui/overlayShield.js';
import { showToast } from './ui/toast.js';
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

function scheduleBackgroundIdleTask(fn, fallbackDelayMs = 2400) {
  if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(() => fn(), { timeout: 4000 });
  } else {
    setTimeout(() => fn(), fallbackDelayMs);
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
  let realPanelApi = null;
  let panelLoadPromise = null;
  let logsInitStarted = false;

  const ensureLogsStorageOnce = () => {
    if (logsInitStarted) return;
    logsInitStarted = true;
    initServerLogsStorage().catch(() => {});
  };

  const ensurePanel = async () => {
    ensureLogsStorageOnce();
    if (realPanelApi) return realPanelApi;
    if (!panelLoadPromise) {
      panelLoadPromise = import('./ui/panel.js')
        .then(({ createHuimengPanel }) => {
          realPanelApi = createHuimengPanel({
            mountTarget: options.mountTarget || null,
            embedded: Boolean(options.embedded),
            onFabVisibilityChange: () => fabApi?.refresh(),
          });
          return realPanelApi;
        })
        .finally(() => {
          panelLoadPromise = null;
        });
    }
    return panelLoadPromise;
  };

  const openStandaloneLightbox = async (payload = {}) => {
    if (realPanelApi) {
      return realPanelApi.openLightbox(payload);
    }
    const { openImageViewerModal } = await import('./ui/imageViewerModal.js');
    return openImageViewerModal({
      ...payload,
      quickDelete: payload.quickDelete ?? Boolean(getConfig().storage?.quickDelete),
      showToast,
    });
  };

  const panelApi = {
    get el() {
      return realPanelApi?.el || null;
    },
    openPanel: async (tab) => (await ensurePanel()).openPanel(tab),
    closePanel: () => realPanelApi?.closePanel(),
    togglePanel: async () => (await ensurePanel()).togglePanel(),
    toggleSyncMode: async () => (await ensurePanel()).toggleSyncMode(),
    setSyncMode: async (enabled, opts) => (await ensurePanel()).setSyncMode(enabled, opts),
    openLightbox: (payload) => openStandaloneLightbox(payload),
    showToast,
    refreshActivePage: () => realPanelApi?.refreshActivePage(),
  };

  // 内嵌预览台模式立即挂载完整面板，真实酒馆环境按需懒加载主面板
  if (options.embedded) {
    await ensurePanel();
  }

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
    onPreview: (payload) => openStandaloneLightbox(payload),
    onNotify: (msg, type) => showToast(msg, type),
    onEditTag: async (payload) => {
      const { openEditTagModal } = await import('./ui/editModal.js');
      openEditTagModal({ ...payload, showToast });
    },
    onInpaint: async (payload) => {
      const { openInpaintModal } = await import('./ui/inpaintModal.js');
      openInpaintModal({ ...payload, showToast });
    },
  });

  startChatRunner();

  // 第一阶段（聊天插图必需）：仅加载绘梦轻量图库索引（仅当开启旧版兼容扫描时才额外拉取旧版隐写清单），完成后水合当前聊天图片槽位
  const bootStorageTasks = [initServerGalleryStorage()];
  if (getConfig().general?.legacyCompatScan) {
    bootStorageTasks.push(loadLegacyStegoStorage());
  }
  Promise.allSettled(bootStorageTasks)
    .then(() => scanAllMessages({ forceRehydrate: true }))
    .catch(() => {});

  // 第二阶段（后台空闲低优先级）：延后错峰加载出图日志与对账配置级静态资源，不与酒馆启动争抢网络与主线程
  scheduleBackgroundIdleTask(() => {
    ensureLogsStorageOnce();
    syncConfigAssetsToServer(getConfig(), { cleanBrowserCache: true }).catch(() => {});
  });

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
