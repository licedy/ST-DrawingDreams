/**
 * 「绘梦」下拉框与可滚动展开列表的滚动位置记忆组件
 * - 解决原生 <select> 及可展开挑选面板（如 Vibe 滤镜库、画风列表、世界书列表等）每次合上或重绘后回到顶部、必须从头重翻的痛点
 * - 翻到哪里合上（无论是否点选条目），下次打开仍然停留在上次的精确滚动位置
 * - 100% 保留底层 <select> 的 value 与 change 事件，无缝兼容现有全部逻辑与 SmartTheme 主题配色
 */

import { shieldOverlayElement } from './overlayShield.js';

const SCROLL_STORAGE_KEY = 'drawing_dreams_scroll_memory_v1';

let memoryLoaded = false;
const scrollMemoryMap = new Map();
let persistTimer = null;
let activeDropdown = null; // { close: Function, portalEl: HTMLElement, triggerBtn: HTMLElement, selectEl: HTMLSelectElement }

const THEME_CSS_VARS = [
  '--hm-canvas',
  '--hm-surface',
  '--hm-surface-alt',
  '--hm-surface-hover',
  '--hm-input-bg',
  '--hm-menu-bg',
  '--hm-border',
  '--hm-border-strong',
  '--hm-text',
  '--hm-text-soft',
  '--hm-text-muted',
  '--hm-accent',
  '--hm-accent-hover',
  '--hm-accent-text',
  '--hm-accent-soft',
  '--hm-accent-border',
];

function ensureMemoryLoaded() {
  if (memoryLoaded) return;
  memoryLoaded = true;
  try {
    if (typeof sessionStorage !== 'undefined') {
      const raw = sessionStorage.getItem(SCROLL_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          for (const [k, v] of Object.entries(parsed)) {
            const num = Number(v);
            if (k && Number.isFinite(num) && num >= 0) {
              scrollMemoryMap.set(k, num);
            }
          }
        }
      }
    }
  } catch {
    // 忽略隐私模式 sessionStorage 读取异常
  }
}

function schedulePersistMemory() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try {
      if (typeof sessionStorage !== 'undefined') {
        const obj = {};
        for (const [k, v] of scrollMemoryMap.entries()) {
          obj[k] = v;
        }
        sessionStorage.setItem(SCROLL_STORAGE_KEY, JSON.stringify(obj));
      }
    } catch {
      // 忽略存储配额异常
    }
  }, 180);
}

export function hasRememberedScroll(key) {
  if (!key) return false;
  ensureMemoryLoaded();
  return scrollMemoryMap.has(String(key));
}

export function getRememberedScroll(key, fallback = 0) {
  if (!key) return fallback;
  ensureMemoryLoaded();
  const k = String(key);
  if (!scrollMemoryMap.has(k)) return fallback;
  const v = Number(scrollMemoryMap.get(k));
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

export function setRememberedScroll(key, scrollTop) {
  if (!key) return;
  ensureMemoryLoaded();
  const num = Number(scrollTop);
  if (!Number.isFinite(num)) return;
  scrollMemoryMap.set(String(key), Math.max(0, Math.round(num)));
  schedulePersistMemory();
}

/**
 * 关闭当前打开的自定义下拉菜单（若有），并在关闭前记录当前滚动位置
 */
export function closeActiveDropdown() {
  if (activeDropdown && typeof activeDropdown.close === 'function') {
    activeDropdown.close();
  }
}

/**
 * 在原地重绘可滚动容器（如 .hm-content / .hm-modal-body）时同步保持当前 scrollTop，
 * 彻底杜绝 innerHTML 替换瞬间高度归零导致的整页上下跳变与 scrollTop=0 误写入
 */
export function preserveScrollOnRender(scrollEl, renderFn, scrollKey = '') {
  if (!scrollEl || typeof renderFn !== 'function') {
    return typeof renderFn === 'function' ? renderFn() : undefined;
  }
  const hasExistingDom = scrollEl.childElementCount > 0;
  const targetTop = hasExistingDom
    ? scrollEl.scrollTop
    : scrollKey && hasRememberedScroll(scrollKey)
      ? getRememberedScroll(scrollKey, 0)
      : 0;

  scrollEl.dataset.hmSuppressScroll = '1';
  try {
    const res = renderFn();
    if (targetTop > 0) {
      scrollEl.scrollTop = targetTop;
    }
    if (scrollKey) {
      setRememberedScroll(scrollKey, scrollEl.scrollTop);
    }
    return res;
  } finally {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (scrollEl.isConnected) {
          delete scrollEl.dataset.hmSuppressScroll;
        }
      });
    } else {
      delete scrollEl.dataset.hmSuppressScroll;
    }
  }
}

/**
 * 为带 data-hm-scroll-key 的可滚动容器（如「+ 挑入滤镜」列表、世界书条目列表、画风预览整理弹窗等）
 * 自动恢复上次滚动位置并持续记忆后续滚动
 */
export function bindScrollableMemory(rootEl) {
  if (!rootEl || typeof rootEl.querySelectorAll !== 'function') return;
  const targets = [];
  if (rootEl.dataset?.hmScrollKey) {
    targets.push(rootEl);
  }
  rootEl.querySelectorAll('[data-hm-scroll-key]').forEach((el) => targets.push(el));

  targets.forEach((el) => {
    const key = el.dataset.hmScrollKey;
    if (!key) return;

    if (hasRememberedScroll(key)) {
      const targetTop = getRememberedScroll(key, 0);
      if (Math.abs(el.scrollTop - targetTop) > 1) {
        el.scrollTop = targetTop;
      }
    }

    if (el.dataset.hmScrollBound === '1') return;
    el.dataset.hmScrollBound = '1';
    el.addEventListener(
      'scroll',
      () => {
        if (el.dataset.hmSuppressScroll === '1') return;
        const curKey = el.dataset.hmScrollKey;
        if (curKey) {
          setRememberedScroll(curKey, el.scrollTop);
        }
      },
      { passive: true }
    );
  });
}

function getSelectMemoryKey(selectEl) {
  if (selectEl.dataset.ddKey) return `dd:${selectEl.dataset.ddKey}`;
  if (selectEl.id) return `dd:${selectEl.id}`;
  const uid = selectEl.dataset.uid ? `:uid_${selectEl.dataset.uid}` : '';
  const tidx = selectEl.closest('[data-tidx]')?.dataset?.tidx;
  const rowSuffix = tidx !== undefined ? `:tidx_${tidx}` : uid;
  const cls = Array.from(selectEl.classList)
    .filter((c) => c !== 'hm-select' && c !== 'hm-select-native-hidden')
    .sort()
    .join('.');
  return `dd:${cls || 'select'}${rowSuffix}`;
}

function copyThemeVarsFromHost(sourceEl, portalEl) {
  if (!sourceEl || !portalEl || typeof getComputedStyle !== 'function') return;
  const host =
    sourceEl.closest?.('#huimeng-image-viewer, .hm-modal-backdrop, #huimeng-root') ||
    document.getElementById('huimeng-root');
  if (!host) return;
  const cs = getComputedStyle(host);
  for (const prop of THEME_CSS_VARS) {
    const val = host.style.getPropertyValue(prop) || cs.getPropertyValue(prop);
    if (val && val.trim()) {
      portalEl.style.setProperty(prop, val.trim());
    }
  }
}

function getSelectedOptionLabel(selectEl) {
  const idx = selectEl.selectedIndex;
  if (idx >= 0 && selectEl.options[idx]) {
    return selectEl.options[idx].textContent || '';
  }
  if (selectEl.options.length > 0) {
    return selectEl.options[0].textContent || '';
  }
  return '';
}

function openDropdownForSelect(selectEl, triggerBtn, memKey) {
  if (typeof document === 'undefined' || !selectEl.isConnected || selectEl.disabled) return;
  if (triggerBtn.closest('.hm-backdrop.is-opening-guard')) return;

  if (activeDropdown && activeDropdown.selectEl === selectEl) {
    activeDropdown.close();
    return;
  }
  closeActiveDropdown();

  const options = Array.from(selectEl.options || []);
  if (options.length === 0) return;

  const portalEl = document.createElement('div');
  portalEl.className = 'hm-dd-portal';
  portalEl.setAttribute('role', 'presentation');
  copyThemeVarsFromHost(selectEl, portalEl);

  const showSearch = options.length >= 12;
  portalEl.innerHTML = `
    <div class="hm-dd-menu" role="dialog" aria-label="下拉选项">
      ${
        showSearch
          ? `<div class="hm-dd-search-wrap">
               <input type="text" class="hm-dd-search" placeholder="筛选选项（共 ${options.length} 项）..." autocomplete="off" />
             </div>`
          : ''
      }
      <div class="hm-dd-list" role="listbox"></div>
    </div>
  `;

  const menuEl = portalEl.querySelector('.hm-dd-menu');
  const listEl = portalEl.querySelector('.hm-dd-list');
  const searchInput = portalEl.querySelector('.hm-dd-search');
  let isFiltering = false;
  let closed = false;

  const renderOptions = (filterQuery = '') => {
    const q = filterQuery.trim().toLowerCase();
    isFiltering = q.length > 0;
    listEl.innerHTML = '';
    let visibleCount = 0;

    options.forEach((opt, idx) => {
      const label = opt.textContent || '';
      if (isFiltering && !label.toLowerCase().includes(q)) return;
      visibleCount++;

      const itemBtn = document.createElement('button');
      itemBtn.type = 'button';
      itemBtn.className = `hm-dd-option${idx === selectEl.selectedIndex ? ' is-selected' : ''}`;
      itemBtn.setAttribute('role', 'option');
      itemBtn.setAttribute('aria-selected', idx === selectEl.selectedIndex ? 'true' : 'false');
      itemBtn.dataset.optIdx = String(idx);
      if (opt.disabled) itemBtn.disabled = true;

      const textSpan = document.createElement('span');
      textSpan.className = 'hm-dd-opt-text';
      textSpan.textContent = label;
      itemBtn.appendChild(textSpan);

      if (idx === selectEl.selectedIndex) {
        const markSpan = document.createElement('span');
        markSpan.className = 'hm-dd-opt-check';
        markSpan.setAttribute('aria-hidden', 'true');
        markSpan.textContent = '✓';
        itemBtn.appendChild(markSpan);
      }

      itemBtn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (opt.disabled) return;
        if (!isFiltering) {
          setRememberedScroll(memKey, listEl.scrollTop);
        }
        const prevIndex = selectEl.selectedIndex;
        const prevValue = selectEl.value;
        selectEl.selectedIndex = idx;
        selectEl.value = opt.value;
        selectEl._hmSyncDropdown?.();
        closeMenu();
        if (prevIndex !== idx || prevValue !== opt.value) {
          selectEl.dispatchEvent(new Event('change', { bubbles: true }));
        }
      });

      listEl.appendChild(itemBtn);
    });

    if (visibleCount === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'hm-dd-empty';
      emptyEl.textContent = '无匹配项';
      listEl.appendChild(emptyEl);
    }
  };

  renderOptions('');

  const positionMenu = () => {
    if (closed || !triggerBtn.isConnected || !selectEl.isConnected) {
      closeMenu();
      return;
    }
    const rect = triggerBtn.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      closeMenu();
      return;
    }
    const vw = window.innerWidth || document.documentElement.clientWidth || 360;
    const vh = window.innerHeight || document.documentElement.clientHeight || 640;
    const margin = 8;
    const searchH = showSearch ? 42 : 0;

    const minMenuW = Math.min(vw - margin * 2, Math.max(rect.width, 150));
    const maxMenuW = Math.min(vw - margin * 2, Math.max(rect.width, 340));
    const menuW = Math.max(minMenuW, Math.min(maxMenuW, rect.width));
    const left = Math.min(Math.max(margin, rect.left), Math.max(margin, vw - menuW - margin));

    const spaceBelow = vh - rect.bottom - margin - 4;
    const spaceAbove = rect.top - margin - 4;
    const openUpward = spaceBelow < 160 && spaceAbove > spaceBelow;
    const availH = Math.max(110, openUpward ? spaceAbove : spaceBelow);
    const maxListH = Math.max(88, Math.min(256, availH - searchH - 10));

    listEl.style.maxHeight = `${maxListH}px`;
    menuEl.style.width = `${menuW}px`;
    menuEl.style.left = `${Math.round(left)}px`;

    if (openUpward) {
      menuEl.style.top = 'auto';
      menuEl.style.bottom = `${Math.round(vh - rect.top + 4)}px`;
      menuEl.classList.add('is-upward');
    } else {
      menuEl.style.bottom = 'auto';
      menuEl.style.top = `${Math.round(rect.bottom + 4)}px`;
      menuEl.classList.remove('is-upward');
    }
  };

  document.body.appendChild(portalEl);
  shieldOverlayElement(portalEl, { autoFocus: false });
  triggerBtn.classList.add('is-open');
  triggerBtn.setAttribute('aria-expanded', 'true');
  positionMenu();

  // 恢复上次合上时的滚动位置；仅在首次打开（尚无历史位置）时自动滚到当前选中项
  const applyInitialScroll = () => {
    if (closed || !listEl.isConnected) return;
    if (hasRememberedScroll(memKey)) {
      listEl.scrollTop = getRememberedScroll(memKey, 0);
    } else {
      const selBtn = listEl.querySelector('.hm-dd-option.is-selected');
      if (selBtn) {
        const target = Math.max(0, selBtn.offsetTop - Math.round((listEl.clientHeight - selBtn.offsetHeight) / 2));
        listEl.scrollTop = target;
      }
      setRememberedScroll(memKey, listEl.scrollTop);
    }
  };

  applyInitialScroll();
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      applyInitialScroll();
    });
  }

  listEl.addEventListener(
    'scroll',
    () => {
      if (!isFiltering && !closed) {
        setRememberedScroll(memKey, listEl.scrollTop);
      }
    },
    { passive: true }
  );

  // 阻止菜单内滚轮/触屏滑动向底层穿透
  menuEl.addEventListener(
    'wheel',
    (e) => {
      e.stopPropagation();
    },
    { passive: true }
  );

  if (searchInput) {
    searchInput.addEventListener('input', () => {
      renderOptions(searchInput.value);
      if (!isFiltering && hasRememberedScroll(memKey)) {
        listEl.scrollTop = getRememberedScroll(memKey, 0);
      } else {
        listEl.scrollTop = 0;
      }
    });
  }

  const onOutsidePointerDown = (e) => {
    if (menuEl.contains(e.target) || triggerBtn.contains(e.target)) return;
    closeMenu();
  };

  const onAnyScroll = (e) => {
    if (portalEl.contains(e.target)) return;
    if (!triggerBtn.isConnected || !selectEl.isConnected) {
      closeMenu();
      return;
    }
    const scrollHost = triggerBtn.closest('.hm-content, .hm-modal-body');
    if (scrollHost) {
      const hostRect = scrollHost.getBoundingClientRect();
      const btnRect = triggerBtn.getBoundingClientRect();
      if (btnRect.bottom < hostRect.top + 4 || btnRect.top > hostRect.bottom - 4) {
        closeMenu();
        return;
      }
    }
    positionMenu();
  };

  const onWindowResize = () => {
    positionMenu();
  };

  const onPortalCloseEvent = () => {
    closeMenu();
  };

  function closeMenu() {
    if (closed) return;
    if (!isFiltering && listEl.isConnected) {
      setRememberedScroll(memKey, listEl.scrollTop);
    }
    closed = true;
    window.removeEventListener('pointerdown', onOutsidePointerDown, true);
    window.removeEventListener('scroll', onAnyScroll, true);
    window.removeEventListener('resize', onWindowResize);
    portalEl.removeEventListener('hm-dd-close', onPortalCloseEvent);
    triggerBtn.classList.remove('is-open');
    triggerBtn.setAttribute('aria-expanded', 'false');
    if (portalEl.isConnected) {
      portalEl.remove();
    }
    if (activeDropdown && activeDropdown.portalEl === portalEl) {
      activeDropdown = null;
    }
  }

  portalEl.addEventListener('hm-dd-close', onPortalCloseEvent);
  window.addEventListener('pointerdown', onOutsidePointerDown, true);
  window.addEventListener('scroll', onAnyScroll, true);
  window.addEventListener('resize', onWindowResize);

  activeDropdown = {
    close: closeMenu,
    portalEl,
    triggerBtn,
    selectEl,
  };
}

/**
 * 将容器内所有 <select class="hm-select"> 升级为带滚动位置记忆的绘梦自定义下拉框
 */
export function enhanceSelectDropdowns(rootEl) {
  if (!rootEl || typeof rootEl.querySelectorAll !== 'function') return;

  // 若先前打开的下拉框所属 select 已随重绘卸载，及时安全关闭并保存其滚动位置
  if (activeDropdown && !activeDropdown.selectEl.isConnected) {
    closeActiveDropdown();
  }

  const selects = [];
  if (rootEl.tagName === 'SELECT' && rootEl.classList.contains('hm-select')) {
    selects.push(rootEl);
  }
  rootEl.querySelectorAll('select.hm-select').forEach((s) => selects.push(s));

  selects.forEach((selectEl) => {
    if (selectEl.dataset.hmDdBound === '1') {
      selectEl._hmSyncDropdown?.();
      return;
    }

    const memKey = getSelectMemoryKey(selectEl);
    const inlineCss = selectEl.getAttribute('style') || '';

    const triggerBtn = document.createElement('button');
    triggerBtn.type = 'button';
    triggerBtn.className = 'hm-select hm-dd-trigger';
    if (inlineCss) {
      triggerBtn.setAttribute('style', inlineCss);
    }
    if (selectEl.getAttribute('aria-label')) {
      triggerBtn.setAttribute('aria-label', selectEl.getAttribute('aria-label'));
    }
    if (selectEl.title) {
      triggerBtn.title = selectEl.title;
    }
    triggerBtn.setAttribute('aria-haspopup', 'listbox');
    triggerBtn.setAttribute('aria-expanded', 'false');

    const labelSpan = document.createElement('span');
    labelSpan.className = 'hm-dd-label';
    const arrowSpan = document.createElement('span');
    arrowSpan.className = 'hm-dd-arrow';
    arrowSpan.setAttribute('aria-hidden', 'true');
    arrowSpan.textContent = '▾';

    triggerBtn.appendChild(labelSpan);
    triggerBtn.appendChild(arrowSpan);

    const syncTrigger = () => {
      labelSpan.textContent = getSelectedOptionLabel(selectEl);
      triggerBtn.disabled = Boolean(selectEl.disabled);
    };

    selectEl.dataset.hmDdBound = '1';
    selectEl._hmSyncDropdown = syncTrigger;
    selectEl.classList.add('hm-select-native-hidden');
    selectEl.setAttribute('tabindex', '-1');
    selectEl.setAttribute('aria-hidden', 'true');

    syncTrigger();
    selectEl.insertAdjacentElement('afterend', triggerBtn);

    triggerBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openDropdownForSelect(selectEl, triggerBtn, memKey);
    });

    selectEl.addEventListener('change', () => {
      syncTrigger();
    });

    // 支持点击关联的 <label for="..."> 时打开下拉菜单
    if (selectEl.id) {
      const host = selectEl.getRootNode?.() || document;
      const safeFor =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(selectEl.id)
          : String(selectEl.id).replace(/["\\]/g, '\\$&');
      const assocLabel = host.querySelector?.(`label[for="${safeFor}"]`);
      if (assocLabel && assocLabel.dataset.hmDdLabelBound !== '1') {
        assocLabel.dataset.hmDdLabelBound = '1';
        assocLabel.addEventListener('click', (e) => {
          e.preventDefault();
          triggerBtn.focus();
          openDropdownForSelect(selectEl, triggerBtn, memKey);
        });
      }
    }
  });
}
