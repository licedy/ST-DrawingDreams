/**
 * SillyTavern 环境桥接层
 * - 在 SillyTavern 内优先通过 SillyTavern.getContext() 及动态导入接入原生配置、事件与请求头
 * - 在本地预览台或独立浏览器环境中自动回退到 localStorage 与内存事件总线，零报错运行
 */

const LOCAL_SETTINGS_KEY = 'drawing_dreams_local_settings_v1';
const LEGACY_LOCAL_SETTINGS_KEY = 'huimeng_local_settings_v1';
const LOCAL_LEGACY_KEY = 'drawing_dreams_mock_legacy_st_chatu8';
const LEGACY_MOCK_KEY = 'huimeng_mock_legacy_st_chatu8';

const fallbackStore = {
  extensionSettings: {},
  listeners: new Map(),
};

let stModules = null;
let initialized = false;
let saveDebounceTimer = null;

function readLocalJson(key) {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeLocalJson(key, value) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    console.warn('[绘梦] 写入 localStorage 失败:', err);
  }
}

function removeLocalKey(key) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(key);
  } catch {
    // 忽略清理异常
  }
}

export async function initStBridge() {
  if (initialized) return getStContext();
  initialized = true;

  // 尝试动态加载 SillyTavern 原生 ESM 模块（仅在酒馆目录下存在）
  const isLikelyST =
    typeof window !== 'undefined' &&
    (Boolean(window.SillyTavern) ||
      window.location.pathname.includes('/scripts/extensions/') ||
      Boolean(document.querySelector('#chat, #extensionsMenu, #option_toggle_AN')));

  if (isLikelyST && !window.SillyTavern?.getContext) {
    try {
      const extMod = await import('../../../../extensions.js');
      const scriptMod = await import('../../../../../script.js');
      stModules = {
        extensionSettings: extMod.extension_settings,
        saveSettingsDebounced: scriptMod.saveSettingsDebounced,
        eventSource: scriptMod.eventSource,
        eventTypes: scriptMod.event_types,
        substituteParams: scriptMod.substituteParams,
        getRequestHeaders: scriptMod.getRequestHeaders,
      };
    } catch {
      stModules = null;
    }
  }

  // 非酒馆环境下从 localStorage 恢复（若新键为空则自动回退读取旧版 huimeng 本地配置交由 getConfig 迁移）
  if (!isSillyTavernEnv()) {
    const saved = readLocalJson(LOCAL_SETTINGS_KEY);
    if (saved && typeof saved === 'object') {
      fallbackStore.extensionSettings['drawing_dreams'] = saved;
    } else {
      const legacySaved = readLocalJson(LEGACY_LOCAL_SETTINGS_KEY);
      if (legacySaved && typeof legacySaved === 'object') {
        fallbackStore.extensionSettings['huimeng'] = legacySaved;
      }
    }
    const mockLegacy = readLocalJson(LOCAL_LEGACY_KEY) || readLocalJson(LEGACY_MOCK_KEY);
    if (mockLegacy && typeof mockLegacy === 'object') {
      fallbackStore.extensionSettings['st-chatu8'] = mockLegacy;
    }
  }

  return getStContext();
}

export function isSillyTavernEnv() {
  if (typeof window === 'undefined') return false;
  if (window.SillyTavern && typeof window.SillyTavern.getContext === 'function') {
    return true;
  }
  if (stModules && stModules.extensionSettings) {
    return true;
  }
  return false;
}

export function getStContext() {
  const ctx = typeof window !== 'undefined' ? window.SillyTavern?.getContext?.() : null;

  const extensionSettings =
    ctx?.extensionSettings ||
    stModules?.extensionSettings ||
    fallbackStore.extensionSettings;

  const saveSettingsDebounced = () => {
    if (typeof ctx?.saveSettingsDebounced === 'function') {
      ctx.saveSettingsDebounced();
      return;
    }
    if (typeof stModules?.saveSettingsDebounced === 'function') {
      stModules.saveSettingsDebounced();
      return;
    }
    clearTimeout(saveDebounceTimer);
    saveDebounceTimer = setTimeout(() => {
      if (extensionSettings['drawing_dreams']) {
        writeLocalJson(LOCAL_SETTINGS_KEY, extensionSettings['drawing_dreams']);
        if (!extensionSettings['huimeng']) {
          removeLocalKey(LEGACY_LOCAL_SETTINGS_KEY);
        }
      }
    }, 120);
  };

  const saveSettingsImmediate = () => {
    if (typeof ctx?.saveSettingsDebounced === 'function') {
      ctx.saveSettingsDebounced();
      return;
    }
    if (typeof stModules?.saveSettingsDebounced === 'function') {
      stModules.saveSettingsDebounced();
      return;
    }
    clearTimeout(saveDebounceTimer);
    if (extensionSettings['drawing_dreams']) {
      writeLocalJson(LOCAL_SETTINGS_KEY, extensionSettings['drawing_dreams']);
      if (!extensionSettings['huimeng']) {
        removeLocalKey(LEGACY_LOCAL_SETTINGS_KEY);
      }
    }
  };

  const getRequestHeaders = (extra = {}) => {
    let base = { 'Content-Type': 'application/json' };
    try {
      if (typeof ctx?.getRequestHeaders === 'function') {
        base = { ...ctx.getRequestHeaders() };
      } else if (typeof stModules?.getRequestHeaders === 'function') {
        base = { ...stModules.getRequestHeaders() };
      } else if (typeof window !== 'undefined' && typeof window.getRequestHeaders === 'function') {
        base = { ...window.getRequestHeaders() };
      } else if (typeof window !== 'undefined' && window.token) {
        base['X-CSRF-Token'] = window.token;
      }
    } catch {
      // 保持默认请求头
    }
    return { ...base, ...extra };
  };

  const substituteParams = (text) => {
    if (typeof text !== 'string') return '';
    try {
      if (typeof ctx?.substituteParams === 'function') {
        return ctx.substituteParams(text);
      }
      if (typeof stModules?.substituteParams === 'function') {
        return stModules.substituteParams(text);
      }
    } catch {
      // 忽略宏替换异常
    }
    return text;
  };

  const eventSource = ctx?.eventSource || stModules?.eventSource || {
    on(event, fn) {
      if (!fallbackStore.listeners.has(event)) fallbackStore.listeners.set(event, new Set());
      fallbackStore.listeners.get(event).add(fn);
    },
    off(event, fn) {
      fallbackStore.listeners.get(event)?.delete(fn);
    },
    emit(event, ...args) {
      fallbackStore.listeners.get(event)?.forEach((fn) => {
        try { fn(...args); } catch (e) { console.error(e); }
      });
    },
  };

  const eventTypes = ctx?.eventTypes || ctx?.event_types || stModules?.eventTypes || {
    MESSAGE_RECEIVED: 'message_received',
    MESSAGE_RENDERED: 'character_message_rendered',
    MESSAGE_EDITED: 'message_edited',
    MESSAGE_SWIPED: 'message_swiped',
    CHAT_CHANGED: 'chat_id_changed',
    STREAM_TOKEN_RECEIVED: 'stream_token_received',
  };

  const currentCharacterName = () => {
    try {
      return ctx?.name2 || (typeof window !== 'undefined' && window.name2) || '';
    } catch {
      return '';
    }
  };

  const chat =
    (Array.isArray(ctx?.chat) && ctx.chat) ||
    (typeof window !== 'undefined' && Array.isArray(window.chat) && window.chat) ||
    [];

  const saveChat = () => {
    try {
      if (typeof ctx?.saveChat === 'function') return ctx.saveChat();
      if (typeof window !== 'undefined' && typeof window.saveChatConditional === 'function') {
        return window.saveChatConditional();
      }
    } catch {
      // 忽略存档异常
    }
    return undefined;
  };

  return {
    isST: isSillyTavernEnv(),
    extensionSettings,
    saveSettingsDebounced,
    saveSettingsImmediate,
    getRequestHeaders,
    substituteParams,
    eventSource,
    eventTypes,
    currentCharacterName,
    chat,
    saveChat,
  };
}
