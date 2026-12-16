/**
 * 「绘梦」板块折叠与状态持久化工具
 * - 点击各板块标题栏可展开/折叠，不常用的配置（如账号与连接、模型与基础参数）折叠后省去大量翻页滚动
 * - 自动在 localStorage 记住每个板块上次的展开/折叠状态，下次打开面板或刷新酒馆直接恢复
 */

import { enhanceSelectDropdowns, bindScrollableMemory } from './dropdownMemory.js';

const STORAGE_KEY = 'drawing_dreams_collapsed_sections_v1';
const LEGACY_STORAGE_KEY = 'huimeng_collapsed_sections_v1';

let stateCache = null;

function loadCollapsedMap() {
  if (stateCache) return stateCache;
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          stateCache = parsed;
          return stateCache;
        }
      }
    }
  } catch {
    // 忽略存储读取失败
  }
  stateCache = {};
  return stateCache;
}

function saveCollapsedMap() {
  try {
    if (typeof localStorage !== 'undefined' && stateCache) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stateCache));
    }
  } catch {
    // 忽略存储写入失败
  }
}

export function isSectionCollapsed(secId, defaultCollapsed = false) {
  if (!secId) return false;
  const map = loadCollapsedMap();
  if (Object.prototype.hasOwnProperty.call(map, secId)) {
    return Boolean(map[secId]);
  }
  return Boolean(defaultCollapsed);
}

export function setSectionCollapsed(secId, collapsed) {
  if (!secId) return;
  const map = loadCollapsedMap();
  map[secId] = Boolean(collapsed);
  saveCollapsedMap();
}

export function toggleSectionCollapsed(secId, defaultCollapsed = false) {
  const next = !isSectionCollapsed(secId, defaultCollapsed);
  setSectionCollapsed(secId, next);
  return next;
}

/**
 * 扫描容器内所有带 data-sec-id 的 .hm-section，自动赋予可折叠交互与持久化状态恢复
 * 约定：每个可折叠 section 内第一个子元素是 .hm-section-head，其余子元素自动收纳折叠
 */
export function bindCollapsibleSections(rootEl) {
  if (!rootEl) return;
  const sections = rootEl.querySelectorAll('section.hm-section[data-sec-id]');
  sections.forEach((sec) => {
    if (sec.dataset.hmCollapseBound === '1') return;
    const secId = sec.dataset.secId;
    const head = sec.querySelector(':scope > .hm-section-head');
    if (!secId || !head) return;

    sec.dataset.hmCollapseBound = '1';
    sec.classList.add('hm-collapsible');

    // 将标题栏以外的全部兄弟节点包入 .hm-sec-body，便于干净隐藏/展开
    let body = sec.querySelector(':scope > .hm-sec-body');
    if (!body) {
      body = document.createElement('div');
      body.className = 'hm-sec-body';
      const nodes = [];
      let cur = head.nextSibling;
      while (cur) {
        nodes.push(cur);
        cur = cur.nextSibling;
      }
      nodes.forEach((n) => body.appendChild(n));
      sec.appendChild(body);
    }

    // 在标题左侧插入轻量折叠箭头
    const titleEl = head.querySelector('.hm-section-title');
    if (titleEl && !titleEl.querySelector('.hm-sec-chevron')) {
      const chev = document.createElement('span');
      chev.className = 'hm-sec-chevron';
      chev.setAttribute('aria-hidden', 'true');
      chev.textContent = '▾';
      titleEl.insertBefore(chev, titleEl.firstChild);
    }

    // 折叠态可选摘要文字（data-sec-summary）
    const summaryText = sec.dataset.secSummary || '';
    if (summaryText && titleEl && !head.querySelector('.hm-sec-summary')) {
      const sumEl = document.createElement('span');
      sumEl.className = 'hm-sec-summary';
      sumEl.textContent = summaryText;
      titleEl.appendChild(sumEl);
    }

    const defaultCollapsed = sec.dataset.secDefaultCollapsed === 'true';
    const applyState = (collapsed) => {
      sec.classList.toggle('is-collapsed', collapsed);
      head.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    };

    applyState(isSectionCollapsed(secId, defaultCollapsed));

    head.classList.add('is-collapsible-head');
    head.addEventListener('click', (e) => {
      // 点击标题栏内的操作按钮、问号帮助、下拉框、输入框等不触发折叠
      if (e.target.closest('button, a, input, select, textarea, label, .hm-help-btn')) return;
      const next = toggleSectionCollapsed(secId, defaultCollapsed);
      applyState(next);
    });
  });

  enhanceSelectDropdowns(rootEl);
  bindScrollableMemory(rootEl);
}
