/**
 * 「绘梦」6 页紧凑自适应主面板 + 全屏灯箱 + Toast
 * 360px 窄屏无横向溢出，全部大白话中文 + 简短提示，杜绝 window.alert/confirm/prompt
 */

import {
  getConfig,
  saveConfig,
  createDefaultNaiProfile,
  getActiveNaiProfile,
  getActiveStylePreset,
  exportConfigJson,
  importConfigJson,
  getLegacyChatu8Settings,
  importFromLegacyChatu8,
  clearGenLogs,
} from '../core/config.js';
import {
  NAI_MODELS,
  NAI_SAMPLERS,
  NAI_SCHEDULES,
  NAI_V5_SCHEDULES,
  NAI_UCP_PRESETS,
  NAI_SIZE_PRESETS,
  testNovelAIConnection,
} from '../core/novelai.js';
import {
  listAllCachedImages,
  getStorageStats,
  resolveImageDataUrl,
  deleteCachedImage,
  pruneCacheOlderThanDays,
  formatBytes,
} from '../core/storage.js';
import { scanAllMessages } from '../core/chatRunner.js';

const TABS = [
  { id: 'general', short: '总控', full: '总控与出图' },
  { id: 'studio', short: '画室', full: '画室参数' },
  { id: 'gallery', short: '图库', full: '图库与缓存' },
  { id: 'logs', short: '记录', full: '记录与备份' },
  { id: 'characters', short: '角色', full: '角色与换装' },
  { id: 'assistant', short: '副AI', full: '副 AI 与清洗' },
];

let toastStack = null;

export function showToast(message, type = 'info') {
  if (!toastStack) {
    toastStack = document.createElement('div');
    toastStack.className = 'hm-toast-stack';
    document.body.appendChild(toastStack);
  }
  const el = document.createElement('div');
  el.className = `hm-toast ${type === 'success' ? 'is-success' : type === 'error' ? 'is-error' : ''}`;
  el.textContent = message;
  toastStack.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3200);
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatTime(ts) {
  if (!ts) return '未知时间';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function createHuimengPanel({ mountTarget = null, embedded = false, onFabVisibilityChange = null } = {}) {
  let activeTab = 'general';
  let keyVisible = false;
  let connState = null; // { ok, text }
  let inlineMode = null; // null | 'new-profile' | 'new-style' | 'confirm-prune' | 'confirm-clear-logs'
  let pendingPruneDays = null;
  let galleryItems = [];
  let galleryStats = { totalCount: 0, dbCount: 0, serverCount: 0, legacyServerCount: 0, totalBytes: 0 };
  let galleryLoading = false;

  // 创建主容器
  const backdrop = document.createElement('div');
  backdrop.id = 'huimeng-root';
  backdrop.className = `hm-backdrop${embedded ? ' is-embedded is-open' : ''}`;

  backdrop.innerHTML = `
    <div class="hm-panel" role="dialog" aria-label="绘梦设置面板">
      <div class="hm-header">
        <div class="hm-brand">
          <div class="hm-brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 3a9 9 0 0 0-9 9c0 4.97 4.03 9 9 9a2.5 2.5 0 0 0 2.5-2.5c0-.64-.24-1.22-.64-1.66a1.5 1.5 0 0 1 1.12-2.5H17a4 4 0 0 0 4-4c0-4.05-3.8-7.34-9-7.34Z"/>
            </svg>
          </div>
          <span class="hm-brand-title">绘梦</span>
        </div>
        <div class="hm-header-actions">
          ${embedded ? '' : `<button type="button" class="hm-icon-btn" data-action="close-panel" aria-label="关闭面板" title="关闭面板">✕</button>`}
        </div>
      </div>
      <div class="hm-shell">
        <nav class="hm-nav" aria-label="功能分区"></nav>
        <main class="hm-content"></main>
      </div>
    </div>
  `;

  (mountTarget || document.body).appendChild(backdrop);

  const navEl = backdrop.querySelector('.hm-nav');
  const contentEl = backdrop.querySelector('.hm-content');

  // 独立全屏大图灯箱（始终挂在顶层 body，iframe 内点击也能全屏看）
  let lightboxEl = document.getElementById('huimeng-lightbox');
  if (!lightboxEl) {
    lightboxEl = document.createElement('div');
    lightboxEl.id = 'huimeng-lightbox';
    lightboxEl.className = 'hm-lightbox';
    document.body.appendChild(lightboxEl);
  }

  let lightboxDeleteArmed = false;

  function closeLightbox() {
    lightboxEl.classList.remove('is-open');
    lightboxEl.innerHTML = '';
    lightboxDeleteArmed = false;
  }

  function openLightbox({ src, rawTag = '', entry = null, onDeleted = null }) {
    lightboxDeleteArmed = false;
    const metaParts = [];
    if (entry?.genParams?.model) metaParts.push(entry.genParams.model);
    if (entry?.genParams?.width && entry?.genParams?.height) {
      metaParts.push(`${entry.genParams.width}×${entry.genParams.height}`);
    }
    if (entry?.date) metaParts.push(formatTime(entry.date));
    if (entry?.size) metaParts.push(formatBytes(entry.size));
    if (entry?.source === 'legacy-server') metaParts.push('旧版酒馆缓存');
    else if (entry?.source === 'server') metaParts.push('酒馆服务端');
    else if (entry?.source === 'db') metaParts.push('浏览器缓存');

    const promptDisplay = entry?.genParams?.resolvedPrompt || rawTag || '无记录提示词';

    lightboxEl.innerHTML = `
      <div class="hm-lightbox-bar">
        <span style="font-size:13px;color:#b8bec9;">${escapeHtml(metaParts.join(' · ') || '图片预览')}</span>
        <button type="button" class="hm-btn hm-btn-sm" data-lb="close">关闭</button>
      </div>
      <div class="hm-lightbox-stage">
        <img src="${escapeHtml(src)}" alt="绘梦大图预览" referrerPolicy="no-referrer" />
      </div>
      <div class="hm-lightbox-foot">
        <div class="hm-lightbox-prompt">${escapeHtml(promptDisplay)}</div>
        <div class="hm-btn-group">
          <button type="button" class="hm-btn hm-btn-sm" data-lb="copy">复制提示词</button>
          <button type="button" class="hm-btn hm-btn-sm" data-lb="download">下载原图</button>
          ${entry && entry.source !== 'legacy-server' ? `<button type="button" class="hm-btn hm-btn-sm hm-btn-danger" data-lb="delete">删除这张图</button>` : ''}
        </div>
      </div>
    `;

    lightboxEl.classList.add('is-open');

    lightboxEl.querySelector('[data-lb="close"]')?.addEventListener('click', closeLightbox);
    lightboxEl.querySelector('.hm-lightbox-stage')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) closeLightbox();
    });

    lightboxEl.querySelector('[data-lb="copy"]')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(promptDisplay);
        showToast('提示词已复制', 'success');
      } catch {
        showToast('复制失败，请手动选中复制', 'error');
      }
    });

    lightboxEl.querySelector('[data-lb="download"]')?.addEventListener('click', () => {
      const a = document.createElement('a');
      a.href = src;
      const ext = entry?.format === 'jpeg' ? 'jpg' : 'png';
      a.download = `huimeng_${Date.now()}.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    });

    const delBtn = lightboxEl.querySelector('[data-lb="delete"]');
    delBtn?.addEventListener('click', async () => {
      if (!lightboxDeleteArmed) {
        lightboxDeleteArmed = true;
        delBtn.textContent = '再点一次确认删除';
        return;
      }
      try {
        await deleteCachedImage(entry);
        showToast('已删除这张缓存图', 'success');
        closeLightbox();
        if (typeof onDeleted === 'function') onDeleted();
        if (activeTab === 'gallery') loadGalleryAndRender();
      } catch (err) {
        showToast(err?.message || '删除失败', 'error');
      }
    });
  }

  if (!embedded) {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closePanel();
    });
    backdrop.querySelector('[data-action="close-panel"]')?.addEventListener('click', closePanel);
  }

  function renderNav() {
    navEl.innerHTML = TABS.map(
      (t) => `
      <button type="button" class="hm-nav-btn${activeTab === t.id ? ' is-active' : ''}" data-tab="${t.id}">
        <span class="hm-nav-short">${t.short}</span>
        <span class="hm-nav-full">${t.full}</span>
      </button>
    `
    ).join('');

    navEl.querySelectorAll('.hm-nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.tab;
        if (!next || next === activeTab) return;
        activeTab = next;
        inlineMode = null;
        renderNav();
        renderActivePage();
      });
    });
  }

  function renderToggleHtml({ id, title, desc, checked }) {
    return `
      <div class="hm-toggle-row">
        <div class="hm-toggle-text">
          <label class="hm-toggle-title" for="${id}">${escapeHtml(title)}</label>
          ${desc ? `<span class="hm-toggle-desc">${escapeHtml(desc)}</span>` : ''}
        </div>
        <label class="hm-switch">
          <input type="checkbox" id="${id}" ${checked ? 'checked' : ''} />
          <span class="hm-switch-track"></span>
        </label>
      </div>
    `;
  }

  /* ==================== Page 1: 总控与出图 ==================== */
  function renderGeneralPage() {
    const cfg = getConfig();
    const g = cfg.general;

    contentEl.innerHTML = `
      <div class="hm-page-head">
        <h2 class="hm-page-title">总控与出图</h2>
        <p class="hm-page-desc">管理绘梦开关、识别标记与图片在聊天里的展示方式。</p>
      </div>

      <section class="hm-section">
        ${renderToggleHtml({
          id: 'hm-g-enabled',
          title: '启用绘梦',
          desc: '打开后会自动扫描聊天消息里的画图标记并显示插图',
          checked: g.enabled,
        })}

        <div class="hm-field" style="margin-top:10px;">
          <span class="hm-label">出图模式</span>
          <div class="hm-seg">
            <button type="button" class="hm-seg-btn is-active" data-mode="inline">同层默认</button>
            <button type="button" class="hm-seg-btn" data-mode="external" disabled title="将在积木 3 接入">非同层（积木 3 接入）</button>
          </div>
          <span class="hm-hint">同层模式会直接把消息里的画图标记替换成插图，最省心也最兼容。</span>
        </div>
      </section>

      <section class="hm-section">
        <div class="hm-section-head">
          <h3 class="hm-section-title">生图标记设置</h3>
          <button type="button" class="hm-btn hm-btn-sm" id="hm-g-reset-tags">恢复默认</button>
        </div>
        <div class="hm-grid-2">
          <div class="hm-field">
            <label class="hm-label" for="hm-g-startTag">开始标记</label>
            <input class="hm-input" id="hm-g-startTag" value="${escapeHtml(g.startTag)}" placeholder="image###" />
          </div>
          <div class="hm-field">
            <label class="hm-label" for="hm-g-endTag">结束标记</label>
            <input class="hm-input" id="hm-g-endTag" value="${escapeHtml(g.endTag)}" placeholder="###" />
          </div>
        </div>
        <p class="hm-hint" style="margin:8px 0 0;">沿用旧版 st-chatu8 默认格式（image###提示词###），老聊天记录可直接读取旧缓存图。</p>
      </section>

      <section class="hm-section">
        <div class="hm-section-head">
          <h3 class="hm-section-title">出图节奏</h3>
        </div>
        ${renderToggleHtml({
          id: 'hm-g-autoGen',
          title: '未缓存时自动开始画',
          desc: '关闭时显示「生成插图」按钮，手动点一下再画，更省点数',
          checked: g.autoGenerate,
        })}
        ${renderToggleHtml({
          id: 'hm-g-pregen',
          title: '流式预生成',
          desc: 'AI 还没说完话时，只要画图标记一闭合就提前开画，减少等待',
          checked: g.pregenEnabled,
        })}
        ${renderToggleHtml({
          id: 'hm-g-aiRes',
          title: 'AI 自主横竖图',
          desc: '提示词里带有 1216x832、横图、竖图 等字样时自动切换画布方向',
          checked: g.aiAutoResolution,
        })}
        <div class="hm-field" style="margin-top:10px;">
          <label class="hm-label" for="hm-g-interval">
            <span>连续出图间隔（毫秒）</span>
            <span style="font-variant-numeric:tabular-nums;color:#848b99;">${g.genIntervalMs} ms</span>
          </label>
          <input class="hm-input" id="hm-g-interval" type="number" min="0" max="15000" step="100" value="${g.genIntervalMs}" />
          <span class="hm-hint">多张图排队时每张之间停顿一下，建议 500～1500 毫秒防限流。</span>
        </div>
      </section>

      <section class="hm-section">
        <div class="hm-section-head">
          <h3 class="hm-section-title">图片显示与手势</h3>
        </div>

        <div class="hm-field">
          <span class="hm-label">对齐方式</span>
          <div class="hm-seg" id="hm-g-align">
            ${[
              ['left', '靠左'],
              ['center', '居中'],
              ['right', '靠右'],
            ]
              .map(
                ([val, text]) =>
                  `<button type="button" class="hm-seg-btn${g.imageAlign === val ? ' is-active' : ''}" data-val="${val}">${text}</button>`
              )
              .join('')}
          </div>
        </div>

        <div class="hm-field">
          <span class="hm-label">显示大小</span>
          <div class="hm-seg" id="hm-g-scale">
            ${['100', '75', '50', '25']
              .map(
                (val) =>
                  `<button type="button" class="hm-seg-btn${String(g.imageScale) === val ? ' is-active' : ''}" data-val="${val}">${val}%</button>`
              )
              .join('')}
          </div>
        </div>

        ${renderToggleHtml({
          id: 'hm-g-collapse',
          title: '默认折叠图片',
          desc: '公共场合防社死，先显示「展开插图」按钮，想看再点开',
          checked: g.collapseByDefault,
        })}
        ${renderToggleHtml({
          id: 'hm-g-clickPreview',
          title: '单击放大看全屏大图',
          desc: '点一下图片全屏预览，可查看提示词或下载原图',
          checked: g.clickToPreview,
        })}
        ${renderToggleHtml({
          id: 'hm-g-dblRegen',
          title: '双击图片直接重画',
          desc: '不满意时双击直接再画一张新版本，旧图会保留可切换',
          checked: g.dblClickRegen,
        })}
      </section>

      <section class="hm-section">
        <div class="hm-section-head">
          <h3 class="hm-section-title">快捷入口</h3>
        </div>
        ${renderToggleHtml({
          id: 'hm-g-fab',
          title: '显示悬浮球',
          desc: '屏幕边缘保留一个小画板图标，拖到顺手位置随时呼出绘梦',
          checked: g.showFab,
        })}
        <div class="hm-btn-group" style="margin-top:10px;">
          <button type="button" class="hm-btn" id="hm-g-scan-now">立即扫描当前聊天</button>
        </div>
      </section>
    `;

    // 绑定事件
    contentEl.querySelector('#hm-g-enabled').addEventListener('change', (e) => {
      cfg.general.enabled = e.target.checked;
      saveConfig('toggle');
      showToast(cfg.general.enabled ? '已启用绘梦' : '已暂停绘梦');
    });

    contentEl.querySelector('#hm-g-startTag').addEventListener('change', (e) => {
      cfg.general.startTag = e.target.value || 'image###';
      saveConfig('tags');
    });

    contentEl.querySelector('#hm-g-endTag').addEventListener('change', (e) => {
      cfg.general.endTag = e.target.value || '###';
      saveConfig('tags');
    });

    contentEl.querySelector('#hm-g-reset-tags').addEventListener('click', () => {
      cfg.general.startTag = 'image###';
      cfg.general.endTag = '###';
      saveConfig('tags', true);
      renderGeneralPage();
      showToast('已恢复默认标记 image### ... ###', 'success');
    });

    contentEl.querySelector('#hm-g-autoGen').addEventListener('change', (e) => {
      cfg.general.autoGenerate = e.target.checked;
      saveConfig('general');
    });

    contentEl.querySelector('#hm-g-pregen').addEventListener('change', (e) => {
      cfg.general.pregenEnabled = e.target.checked;
      saveConfig('general');
    });

    contentEl.querySelector('#hm-g-aiRes').addEventListener('change', (e) => {
      cfg.general.aiAutoResolution = e.target.checked;
      saveConfig('general');
    });

    contentEl.querySelector('#hm-g-interval').addEventListener('change', (e) => {
      cfg.general.genIntervalMs = Math.max(0, parseInt(e.target.value, 10) || 0);
      saveConfig('general');
      renderGeneralPage();
    });

    contentEl.querySelectorAll('#hm-g-align .hm-seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        cfg.general.imageAlign = btn.dataset.val;
        saveConfig('display');
        renderGeneralPage();
      });
    });

    contentEl.querySelectorAll('#hm-g-scale .hm-seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        cfg.general.imageScale = btn.dataset.val;
        saveConfig('display');
        renderGeneralPage();
      });
    });

    contentEl.querySelector('#hm-g-collapse').addEventListener('change', (e) => {
      cfg.general.collapseByDefault = e.target.checked;
      saveConfig('display');
    });

    contentEl.querySelector('#hm-g-clickPreview').addEventListener('change', (e) => {
      cfg.general.clickToPreview = e.target.checked;
      saveConfig('display');
    });

    contentEl.querySelector('#hm-g-dblRegen').addEventListener('change', (e) => {
      cfg.general.dblClickRegen = e.target.checked;
      saveConfig('display');
    });

    contentEl.querySelector('#hm-g-fab').addEventListener('change', (e) => {
      cfg.general.showFab = e.target.checked;
      saveConfig('fab');
      if (typeof onFabVisibilityChange === 'function') onFabVisibilityChange();
    });

    contentEl.querySelector('#hm-g-scan-now').addEventListener('click', async () => {
      await scanAllMessages();
      showToast('已扫描当前页面聊天消息', 'success');
    });
  }

  /* ==================== Page 2: 画室参数 ==================== */
  function renderStudioPage() {
    const cfg = getConfig();
    const profile = getActiveNaiProfile(cfg);
    const { id: styleId, preset: stylePreset } = getActiveStylePreset(cfg);
    const modelId = profile.model || 'nai-diffusion-4-5-full';
    const isV3 = modelId === 'nai-diffusion-3';
    const isV5 = modelId.includes('nai-diffusion-5');
    const isV5Full = modelId === 'nai-diffusion-5-full';
    const isMedium = isV5Full && profile.v5Effort === 'medium';

    const profileNames = Object.keys(cfg.novelai.profiles);
    const styleNames = Object.keys(cfg.styles.presets);

    contentEl.innerHTML = `
      <div class="hm-page-head">
        <h2 class="hm-page-title">画室参数</h2>
        <p class="hm-page-desc">填好 NovelAI Key、选好模型与画风预设，就能直接真实出图。</p>
      </div>

      <section class="hm-section">
        <div class="hm-section-head">
          <h3 class="hm-section-title">账号与连接</h3>
        </div>

        <div class="hm-field">
          <label class="hm-label" for="hm-s-key">NovelAI API Key</label>
          <div class="hm-input-row">
            <input class="hm-input" id="hm-s-key" type="${keyVisible ? 'text' : 'password'}" value="${escapeHtml(cfg.novelai.apiKey)}" placeholder="粘贴 pst-... 持久令牌" autocomplete="off" />
            <button type="button" class="hm-btn hm-btn-sm" id="hm-s-toggle-key">${keyVisible ? '隐藏' : '显示'}</button>
          </div>
          <span class="hm-hint">在 NovelAI 官网 Account → Get Persistent API Token 获取。</span>
        </div>

        <div class="hm-field">
          <span class="hm-label">出图通道</span>
          <div class="hm-seg" id="hm-s-client">
            <button type="button" class="hm-seg-btn${cfg.novelai.client === 'browser' ? ' is-active' : ''}" data-val="browser">浏览器直连（推荐）</button>
            <button type="button" class="hm-seg-btn${cfg.novelai.client === 'jiuguan' ? ' is-active' : ''}" data-val="jiuguan">酒馆后端代理</button>
          </div>
          <span class="hm-hint">浏览器直连支持完整 V4/V5 特性；若手机直连跨域受限可切到酒馆后端。</span>
        </div>

        ${
          cfg.novelai.client === 'browser'
            ? `
        <div class="hm-field">
          <label class="hm-label" for="hm-s-siteMode">服务站点</label>
          <select class="hm-select" id="hm-s-siteMode">
            <option value="official"${cfg.novelai.siteMode === 'official' ? ' selected' : ''}>官方直连（image.novelai.net）</option>
            <option value="custom"${cfg.novelai.siteMode === 'custom' ? ' selected' : ''}>自定义反代地址</option>
          </select>
        </div>
        ${
          cfg.novelai.siteMode === 'custom'
            ? `<div class="hm-field">
                 <label class="hm-label" for="hm-s-customUrl">反代地址</label>
                 <input class="hm-input" id="hm-s-customUrl" value="${escapeHtml(cfg.novelai.customSiteUrl)}" placeholder="https://你的反代域名" />
               </div>`
            : ''
        }
        `
            : ''
        }

        <div class="hm-btn-group" style="margin-top:12px;">
          <button type="button" class="hm-btn hm-btn-primary" id="hm-s-test-conn">一键测试连接</button>
        </div>

        ${
          connState
            ? `<div class="hm-conn-result ${connState.ok ? 'is-ok' : 'is-err'}">${escapeHtml(connState.text)}</div>`
            : ''
        }
      </section>

      <section class="hm-section">
        <div class="hm-section-head">
          <h3 class="hm-section-title">模型与基础参数</h3>
        </div>

        <div class="hm-field">
          <label class="hm-label" for="hm-s-profile">参数档案</label>
          <div class="hm-input-row">
            <select class="hm-select" id="hm-s-profile">
              ${profileNames
                .map(
                  (name) =>
                    `<option value="${escapeHtml(name)}"${name === cfg.novelai.activeProfileId ? ' selected' : ''}>${escapeHtml(name)}</option>`
                )
                .join('')}
            </select>
            <button type="button" class="hm-btn hm-btn-sm" id="hm-s-new-profile">新建</button>
            ${
              profileNames.length > 1
                ? `<button type="button" class="hm-btn hm-btn-sm hm-btn-danger" id="hm-s-del-profile">删除</button>`
                : ''
            }
          </div>
          ${
            inlineMode === 'new-profile'
              ? `<div class="hm-inline-bar">
                   <input class="hm-input" id="hm-s-new-profile-input" placeholder="输入新档案名，如：V5 竖图" />
                   <button type="button" class="hm-btn hm-btn-sm hm-btn-primary" id="hm-s-new-profile-ok">保存</button>
                   <button type="button" class="hm-btn hm-btn-sm" id="hm-s-inline-cancel">取消</button>
                 </div>`
              : ''
          }
        </div>

        <div class="hm-field">
          <label class="hm-label" for="hm-s-model">绘画模型</label>
          <select class="hm-select" id="hm-s-model">
            ${NAI_MODELS.map(
              (m) => `<option value="${m.id}"${m.id === modelId ? ' selected' : ''}>${m.label}</option>`
            ).join('')}
          </select>
        </div>

        ${
          isV5Full
            ? `<div class="hm-field">
                 <span class="hm-label">V5 算力档位</span>
                 <div class="hm-seg" id="hm-s-v5effort">
                   <button type="button" class="hm-seg-btn${profile.v5Effort !== 'medium' ? ' is-active' : ''}" data-val="high">标准高画质</button>
                   <button type="button" class="hm-seg-btn${profile.v5Effort === 'medium' ? ' is-active' : ''}" data-val="medium">省流快速（14步）</button>
                 </div>
               </div>`
            : ''
        }

        <div class="hm-field">
          <span class="hm-label">画布尺寸（64 的倍数）</span>
          <div class="hm-quick-sizes">
            ${NAI_SIZE_PRESETS.map(
              (p) =>
                `<button type="button" class="hm-quick-size-btn${Number(profile.width) === p.w && Number(profile.height) === p.h ? ' is-active' : ''}" data-w="${p.w}" data-h="${p.h}">${p.label}</button>`
            ).join('')}
          </div>
          <div class="hm-grid-2">
            <div class="hm-field">
              <label class="hm-label" for="hm-s-width">宽度</label>
              <input class="hm-input" id="hm-s-width" type="number" step="64" min="64" max="2048" value="${profile.width}" />
            </div>
            <div class="hm-field">
              <label class="hm-label" for="hm-s-height">高度</label>
              <input class="hm-input" id="hm-s-height" type="number" step="64" min="64" max="2048" value="${profile.height}" />
            </div>
          </div>
        </div>

        <div class="hm-grid-2" style="margin-top:12px;">
          <div class="hm-field">
            <label class="hm-label" for="hm-s-steps">步数（Steps）</label>
            <input class="hm-input" id="hm-s-steps" type="number" min="1" max="50" value="${isMedium ? 14 : profile.steps}" ${isMedium ? 'disabled' : ''} />
          </div>
          <div class="hm-field">
            <label class="hm-label" for="hm-s-scale">提示词服从度</label>
            <input class="hm-input" id="hm-s-scale" type="number" step="0.5" min="1" max="20" value="${profile.scale}" />
          </div>
        </div>

        <div class="hm-grid-2" style="margin-top:12px;">
          <div class="hm-field">
            <label class="hm-label" for="hm-s-rescale">色彩平衡（Rescale）</label>
            <input class="hm-input" id="hm-s-rescale" type="number" step="0.02" min="0" max="1" value="${profile.cfgRescale}" ${isMedium ? 'disabled' : ''} />
          </div>
          <div class="hm-field">
            <label class="hm-label" for="hm-s-seed">种子（0 为随机）</label>
            <input class="hm-input" id="hm-s-seed" type="number" min="0" value="${profile.seed}" />
          </div>
        </div>

        <div class="hm-grid-2" style="margin-top:12px;">
          <div class="hm-field">
            <label class="hm-label" for="hm-s-sampler">采样器</label>
            <select class="hm-select" id="hm-s-sampler" ${isMedium ? 'disabled' : ''}>
              ${NAI_SAMPLERS.map(
                (s) => `<option value="${s.id}"${s.id === profile.sampler ? ' selected' : ''}>${s.label}</option>`
              ).join('')}
            </select>
          </div>
          <div class="hm-field">
            <label class="hm-label" for="hm-s-schedule">${isV5 ? 'V5 噪点表' : '噪点表'}</label>
            <select class="hm-select" id="hm-s-schedule">
              ${(isV5 ? NAI_V5_SCHEDULES : NAI_SCHEDULES)
                .map((sc) => {
                  const current = isV5 ? profile.v5Schedule : profile.noiseSchedule;
                  return `<option value="${sc.id}"${sc.id === current ? ' selected' : ''}>${sc.label}</option>`;
                })
                .join('')}
            </select>
          </div>
        </div>

        <div class="hm-field" style="margin-top:12px;">
          <label class="hm-label" for="hm-s-ucp">内置防崩负面词（UCP）</label>
          <select class="hm-select" id="hm-s-ucp">
            ${NAI_UCP_PRESETS.map(
              (u) => `<option value="${u.id}"${u.id === profile.ucpPreset ? ' selected' : ''}>${u.label}</option>`
            ).join('')}
          </select>
        </div>

        <div style="margin-top:8px;">
          ${renderToggleHtml({
            id: 'hm-s-aqt',
            title: '自动加画质词（AQT）',
            desc: '按当前模型自动在末尾补上官方推荐画质词',
            checked: profile.aqtEnabled,
          })}
          ${
            isV3
              ? renderToggleHtml({
                  id: 'hm-s-sm',
                  title: 'SMEA 细节增强（仅 V3）',
                  desc: '提升大图构图稳定性',
                  checked: profile.sm,
                }) +
                renderToggleHtml({
                  id: 'hm-s-smdyn',
                  title: 'SMEA DYN 动态增强',
                  desc: '开启 SMEA 时柔化线条防止过曝',
                  checked: profile.smDyn,
                }) +
                renderToggleHtml({
                  id: 'hm-s-decrisper',
                  title: '防爆锐化（Decrisper）',
                  desc: '高服从度时抑制色彩过饱和',
                  checked: profile.decrisper,
                })
              : ''
          }
          ${
            !isV5
              ? renderToggleHtml({
                  id: 'hm-s-variety',
                  title: '构图多样性增强（Variety+）',
                  desc: '减少脸盲与雷同构图，适合 V3/V4/V4.5',
                  checked: profile.variety,
                })
              : ''
          }
          ${
            !isV3
              ? renderToggleHtml({
                  id: 'hm-s-aiCoords',
                  title: 'AI 自动安排人物站位',
                  desc: '分角色提示词下让模型自己决定人物位置，更自然',
                  checked: profile.aiDefaultCoords,
                })
              : ''
          }
          ${
            isV5
              ? renderToggleHtml({
                  id: 'hm-s-straightAlpha',
                  title: '直通透明通道（V5 透明底）',
                  desc: '适合画角色立绘或贴纸素材（straight_alpha）',
                  checked: profile.straightAlpha,
                })
              : ''
          }
          ${renderToggleHtml({
            id: 'hm-s-furry',
            title: '开启兽人画风前缀（fur dataset）',
            desc: '画福瑞/兽人题材时打开',
            checked: profile.addFurryDataset,
          })}
        </div>
      </section>

      <section class="hm-section">
        <div class="hm-section-head">
          <h3 class="hm-section-title">画风预设</h3>
        </div>

        <div class="hm-field">
          <label class="hm-label" for="hm-s-style">当前画风</label>
          <div class="hm-input-row">
            <select class="hm-select" id="hm-s-style">
              ${styleNames
                .map(
                  (name) =>
                    `<option value="${escapeHtml(name)}"${name === styleId ? ' selected' : ''}>${escapeHtml(name)}</option>`
                )
                .join('')}
            </select>
            <button type="button" class="hm-btn hm-btn-sm" id="hm-s-new-style">新建</button>
            ${
              styleNames.length > 1
                ? `<button type="button" class="hm-btn hm-btn-sm hm-btn-danger" id="hm-s-del-style">删除</button>`
                : ''
            }
          </div>
          ${
            inlineMode === 'new-style'
              ? `<div class="hm-inline-bar">
                   <input class="hm-input" id="hm-s-new-style-input" placeholder="输入画风名，如：厚涂油画" />
                   <button type="button" class="hm-btn hm-btn-sm hm-btn-primary" id="hm-s-new-style-ok">保存</button>
                   <button type="button" class="hm-btn hm-btn-sm" id="hm-s-inline-cancel">取消</button>
                 </div>`
              : ''
          }
        </div>

        ${renderToggleHtml({
          id: 'hm-s-randomStyle',
          title: '每次出图随机抽画风',
          desc: '有 2 套以上画风预设时，每张图随机抽一套，画面更有新鲜感',
          checked: cfg.styles.randomEnabled,
        })}

        <div class="hm-field" style="margin-top:8px;">
          <label class="hm-label" for="hm-s-fixedPre">固定前置画风词</label>
          <textarea class="hm-textarea" id="hm-s-fixedPre" placeholder="加在提示词最前面，例如画师串、色彩风格">${escapeHtml(stylePreset.fixedPrompt)}</textarea>
        </div>
        <div class="hm-field">
          <label class="hm-label" for="hm-s-fixedEnd">固定后置补充词</label>
          <textarea class="hm-textarea" id="hm-s-fixedEnd" placeholder="加在提示词后面，例如光影、镜头氛围">${escapeHtml(stylePreset.fixedPromptEnd)}</textarea>
        </div>
        <div class="hm-field">
          <label class="hm-label" for="hm-s-fixedNeg">固定负面词</label>
          <textarea class="hm-textarea" id="hm-s-fixedNeg" placeholder="不想出现的画面元素，会与内置防崩词合并">${escapeHtml(stylePreset.negativePrompt)}</textarea>
        </div>
      </section>

      <section class="hm-section">
        <div class="hm-section-head">
          <h3 class="hm-section-title">词替换表</h3>
          <button type="button" class="hm-btn hm-btn-sm" id="hm-s-add-rep">加一条替换</button>
        </div>
        <p class="hm-hint" style="margin:0 0 10px;">把聊天里常写的词自动换成 NovelAI 更懂的画图词（留空画图词表示删除该词）。</p>
        <div class="hm-rep-list" id="hm-s-rep-list">
          ${
            cfg.styles.replacements.length === 0
              ? `<div class="hm-notice">还没有替换规则，点右上角「加一条替换」即可添加。</div>`
              : cfg.styles.replacements
                  .map(
                    (r, idx) => `
                  <div class="hm-rep-row" data-idx="${idx}">
                    <input class="hm-input hm-rep-from" value="${escapeHtml(r.from)}" placeholder="原词" />
                    <span class="hm-rep-arrow">→</span>
                    <input class="hm-input hm-rep-to" value="${escapeHtml(r.to)}" placeholder="画图词" />
                    <button type="button" class="hm-rep-del" data-del-rep="${idx}" title="删除这条规则" aria-label="删除">×</button>
                  </div>`
                  )
                  .join('')
          }
        </div>
      </section>

      <section class="hm-section">
        <div class="hm-grid-2">
          <div class="hm-notice">
            <div class="hm-notice-title">场景自动换画风</div>
            <div>根据剧情关键词自动切换画风与负面词，将在「积木 4」接入。</div>
          </div>
          <div class="hm-notice">
            <div class="hm-notice-title">参考图工坊</div>
            <div>氛围转移（Vibe）、角色参考与局部重绘，将在「积木 4」接入。</div>
          </div>
        </div>
      </section>
    `;

    // 账号与连接事件
    contentEl.querySelector('#hm-s-key').addEventListener('change', (e) => {
      cfg.novelai.apiKey = e.target.value.trim();
      saveConfig('novelai-key');
    });
    contentEl.querySelector('#hm-s-toggle-key').addEventListener('click', () => {
      keyVisible = !keyVisible;
      renderStudioPage();
    });
    contentEl.querySelectorAll('#hm-s-client .hm-seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        cfg.novelai.client = btn.dataset.val;
        saveConfig('novelai-client');
        renderStudioPage();
      });
    });
    contentEl.querySelector('#hm-s-siteMode')?.addEventListener('change', (e) => {
      cfg.novelai.siteMode = e.target.value;
      saveConfig('novelai-site');
      renderStudioPage();
    });
    contentEl.querySelector('#hm-s-customUrl')?.addEventListener('change', (e) => {
      cfg.novelai.customSiteUrl = e.target.value.trim();
      saveConfig('novelai-site');
    });

    contentEl.querySelector('#hm-s-test-conn').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = '正在测试...';
      try {
        const res = await testNovelAIConnection(cfg);
        const v5Info = res.v5Percent !== null ? ` · V5 额度 ${res.v5Percent}%` : '';
        connState = {
          ok: true,
          text: `连接成功 · ${res.tierLabel}（${res.active ? '有效' : '已过期'}）· 剩余点数 ${res.anlas}${v5Info}`,
        };
        showToast('NovelAI 连接正常', 'success');
      } catch (err) {
        connState = { ok: false, text: err?.message || '连接测试失败' };
        showToast(connState.text, 'error');
      } finally {
        renderStudioPage();
      }
    });

    // 参数档案
    contentEl.querySelector('#hm-s-profile').addEventListener('change', (e) => {
      cfg.novelai.activeProfileId = e.target.value;
      saveConfig('novelai-profile');
      renderStudioPage();
    });
    contentEl.querySelector('#hm-s-new-profile').addEventListener('click', () => {
      inlineMode = inlineMode === 'new-profile' ? null : 'new-profile';
      renderStudioPage();
      contentEl.querySelector('#hm-s-new-profile-input')?.focus();
    });
    contentEl.querySelector('#hm-s-new-profile-ok')?.addEventListener('click', () => {
      const name = (contentEl.querySelector('#hm-s-new-profile-input')?.value || '').trim();
      if (!name) return showToast('请先输入档案名称', 'error');
      cfg.novelai.profiles[name] = { ...createDefaultNaiProfile(), ...profile };
      cfg.novelai.activeProfileId = name;
      inlineMode = null;
      saveConfig('novelai-profile', true);
      renderStudioPage();
      showToast(`已新建档案「${name}」`, 'success');
    });
    contentEl.querySelector('#hm-s-del-profile')?.addEventListener('click', () => {
      const keys = Object.keys(cfg.novelai.profiles);
      if (keys.length <= 1) return;
      const cur = cfg.novelai.activeProfileId;
      delete cfg.novelai.profiles[cur];
      cfg.novelai.activeProfileId = Object.keys(cfg.novelai.profiles)[0];
      saveConfig('novelai-profile', true);
      renderStudioPage();
      showToast(`已删除档案「${cur}」`);
    });
    contentEl.querySelector('#hm-s-inline-cancel')?.addEventListener('click', () => {
      inlineMode = null;
      renderStudioPage();
    });

    // 模型与参数
    contentEl.querySelector('#hm-s-model').addEventListener('change', (e) => {
      profile.model = e.target.value;
      saveConfig('novelai-params');
      renderStudioPage();
    });
    contentEl.querySelectorAll('#hm-s-v5effort .hm-seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        profile.v5Effort = btn.dataset.val;
        saveConfig('novelai-params');
        renderStudioPage();
      });
    });
    contentEl.querySelectorAll('.hm-quick-size-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        profile.width = Number(btn.dataset.w);
        profile.height = Number(btn.dataset.h);
        saveConfig('novelai-params');
        renderStudioPage();
      });
    });
    contentEl.querySelector('#hm-s-width').addEventListener('change', (e) => {
      profile.width = Math.max(64, Math.round((Number(e.target.value) || 832) / 64) * 64);
      saveConfig('novelai-params');
      renderStudioPage();
    });
    contentEl.querySelector('#hm-s-height').addEventListener('change', (e) => {
      profile.height = Math.max(64, Math.round((Number(e.target.value) || 1216) / 64) * 64);
      saveConfig('novelai-params');
      renderStudioPage();
    });
    contentEl.querySelector('#hm-s-steps').addEventListener('change', (e) => {
      profile.steps = Math.min(50, Math.max(1, parseInt(e.target.value, 10) || 28));
      saveConfig('novelai-params');
    });
    contentEl.querySelector('#hm-s-scale').addEventListener('change', (e) => {
      profile.scale = Number(e.target.value) || 5;
      saveConfig('novelai-params');
    });
    contentEl.querySelector('#hm-s-rescale').addEventListener('change', (e) => {
      profile.cfgRescale = Math.min(1, Math.max(0, Number(e.target.value) || 0));
      saveConfig('novelai-params');
    });
    contentEl.querySelector('#hm-s-seed').addEventListener('change', (e) => {
      profile.seed = Math.max(0, parseInt(e.target.value, 10) || 0);
      saveConfig('novelai-params');
    });
    contentEl.querySelector('#hm-s-sampler').addEventListener('change', (e) => {
      profile.sampler = e.target.value;
      saveConfig('novelai-params');
    });
    contentEl.querySelector('#hm-s-schedule').addEventListener('change', (e) => {
      if (isV5) profile.v5Schedule = e.target.value;
      else profile.noiseSchedule = e.target.value;
      saveConfig('novelai-params');
    });
    contentEl.querySelector('#hm-s-ucp').addEventListener('change', (e) => {
      profile.ucpPreset = e.target.value;
      saveConfig('novelai-params');
    });

    const bindCheck = (sel, key) => {
      contentEl.querySelector(sel)?.addEventListener('change', (e) => {
        profile[key] = e.target.checked;
        saveConfig('novelai-params');
      });
    };
    bindCheck('#hm-s-aqt', 'aqtEnabled');
    bindCheck('#hm-s-sm', 'sm');
    bindCheck('#hm-s-smdyn', 'smDyn');
    bindCheck('#hm-s-decrisper', 'decrisper');
    bindCheck('#hm-s-variety', 'variety');
    bindCheck('#hm-s-aiCoords', 'aiDefaultCoords');
    bindCheck('#hm-s-straightAlpha', 'straightAlpha');
    bindCheck('#hm-s-furry', 'addFurryDataset');

    // 画风预设
    contentEl.querySelector('#hm-s-style').addEventListener('change', (e) => {
      cfg.styles.activePresetId = e.target.value;
      saveConfig('styles');
      renderStudioPage();
    });
    contentEl.querySelector('#hm-s-new-style').addEventListener('click', () => {
      inlineMode = inlineMode === 'new-style' ? null : 'new-style';
      renderStudioPage();
      contentEl.querySelector('#hm-s-new-style-input')?.focus();
    });
    contentEl.querySelector('#hm-s-new-style-ok')?.addEventListener('click', () => {
      const name = (contentEl.querySelector('#hm-s-new-style-input')?.value || '').trim();
      if (!name) return showToast('请先输入画风名称', 'error');
      cfg.styles.presets[name] = { fixedPrompt: '', fixedPromptEnd: '', negativePrompt: '' };
      cfg.styles.activePresetId = name;
      inlineMode = null;
      saveConfig('styles', true);
      renderStudioPage();
      showToast(`已新建画风「${name}」`, 'success');
    });
    contentEl.querySelector('#hm-s-del-style')?.addEventListener('click', () => {
      const keys = Object.keys(cfg.styles.presets);
      if (keys.length <= 1) return;
      const cur = cfg.styles.activePresetId;
      delete cfg.styles.presets[cur];
      cfg.styles.activePresetId = Object.keys(cfg.styles.presets)[0];
      saveConfig('styles', true);
      renderStudioPage();
      showToast(`已删除画风「${cur}」`);
    });
    contentEl.querySelector('#hm-s-randomStyle').addEventListener('change', (e) => {
      cfg.styles.randomEnabled = e.target.checked;
      saveConfig('styles');
    });
    contentEl.querySelector('#hm-s-fixedPre').addEventListener('change', (e) => {
      stylePreset.fixedPrompt = e.target.value;
      saveConfig('styles');
    });
    contentEl.querySelector('#hm-s-fixedEnd').addEventListener('change', (e) => {
      stylePreset.fixedPromptEnd = e.target.value;
      saveConfig('styles');
    });
    contentEl.querySelector('#hm-s-fixedNeg').addEventListener('change', (e) => {
      stylePreset.negativePrompt = e.target.value;
      saveConfig('styles');
    });

    // 词替换表
    contentEl.querySelector('#hm-s-add-rep').addEventListener('click', () => {
      cfg.styles.replacements.push({ from: '', to: '', enabled: true });
      saveConfig('styles');
      renderStudioPage();
    });
    contentEl.querySelectorAll('.hm-rep-row').forEach((row) => {
      const idx = Number(row.dataset.idx);
      row.querySelector('.hm-rep-from')?.addEventListener('change', (e) => {
        if (cfg.styles.replacements[idx]) {
          cfg.styles.replacements[idx].from = e.target.value;
          saveConfig('styles');
        }
      });
      row.querySelector('.hm-rep-to')?.addEventListener('change', (e) => {
        if (cfg.styles.replacements[idx]) {
          cfg.styles.replacements[idx].to = e.target.value;
          saveConfig('styles');
        }
      });
      row.querySelector('[data-del-rep]')?.addEventListener('click', () => {
        cfg.styles.replacements.splice(idx, 1);
        saveConfig('styles');
        renderStudioPage();
      });
    });
  }

  /* ==================== Page 3: 图库与缓存 ==================== */
  async function loadGalleryAndRender() {
    galleryLoading = true;
    renderGalleryPageShell();
    try {
      const [stats, items] = await Promise.all([getStorageStats(), listAllCachedImages()]);
      galleryStats = stats;
      galleryItems = items;
    } catch (err) {
      showToast(err?.message || '读取图库失败', 'error');
    } finally {
      galleryLoading = false;
      if (activeTab === 'gallery') renderGalleryPageShell();
    }
  }

  function renderGalleryPageShell() {
    const cfg = getConfig();

    contentEl.innerHTML = `
      <div class="hm-page-head">
        <h2 class="hm-page-title">图库与缓存</h2>
        <p class="hm-page-desc">直连旧版 chatu8_gallery 图库与酒馆存图，老图无需迁移直接看。</p>
      </div>

      <section class="hm-section">
        <div class="hm-stats-line">
          <span>共 <strong class="hm-stats-num">${galleryStats.totalCount}</strong> 张</span>
          <span class="hm-stats-sep">·</span>
          <span>浏览器 <strong class="hm-stats-num">${galleryStats.dbCount}</strong></span>
          <span class="hm-stats-sep">·</span>
          <span>酒馆 <strong class="hm-stats-num">${galleryStats.serverCount + galleryStats.legacyServerCount}</strong></span>
          <span class="hm-stats-sep">·</span>
          <span>约占 <strong class="hm-stats-num">${formatBytes(galleryStats.totalBytes)}</strong></span>
        </div>

        <div class="hm-field" style="margin-top:12px;">
          <span class="hm-label">新图保存位置</span>
          <div class="hm-seg" id="hm-gal-target">
            <button type="button" class="hm-seg-btn${cfg.storage.target === 'browser' ? ' is-active' : ''}" data-val="browser">存到浏览器</button>
            <button type="button" class="hm-seg-btn${cfg.storage.target === 'server' ? ' is-active' : ''}" data-val="server">存到酒馆服务端</button>
          </div>
          <span class="hm-hint">浏览器缓存最快不占酒馆硬盘；存到酒馆可在手机和电脑间同步看到图。</span>
        </div>

        ${renderToggleHtml({
          id: 'hm-gal-jpeg',
          title: '转成 JPEG 压缩保存',
          desc: '单张体积减少约 65%，画质几乎无感损失，手机强烈建议开启',
          checked: cfg.storage.convertToJpeg,
        })}

        <div class="hm-btn-group" style="margin-top:10px;">
          <button type="button" class="hm-btn hm-btn-sm" id="hm-gal-refresh">刷新图库</button>
          <button type="button" class="hm-btn hm-btn-sm" data-prune="7">清理 7 天前</button>
          <button type="button" class="hm-btn hm-btn-sm" data-prune="30">清理 30 天前</button>
          <button type="button" class="hm-btn hm-btn-sm hm-btn-danger" data-prune="0">清空缓存</button>
        </div>

        ${
          inlineMode === 'confirm-prune'
            ? `<div class="hm-inline-bar">
                 <span style="font-size:12.5px;color:#fca5a5;">${pendingPruneDays === 0 ? '确认清空所有浏览器与绘梦缓存图？旧版酒馆原图不会被删。' : `确认清理 ${pendingPruneDays} 天前的缓存图？`}</span>
                 <button type="button" class="hm-btn hm-btn-sm hm-btn-danger" id="hm-gal-prune-confirm">确认清理</button>
                 <button type="button" class="hm-btn hm-btn-sm" id="hm-gal-prune-cancel">取消</button>
               </div>`
            : ''
        }
      </section>

      <section class="hm-section">
        <div class="hm-section-head">
          <h3 class="hm-section-title">已缓存插图</h3>
          <span class="hm-section-sub">点击查看大图、提示词或删除</span>
        </div>
        ${
          galleryLoading
            ? `<div class="hm-empty">正在读取图库缓存...</div>`
            : galleryItems.length === 0
              ? `<div class="hm-empty">图库里还没有缓存图片。<br/>去聊天里生成一张，或使用已有旧版缓存的酒馆浏览器打开即可立即看到。</div>`
              : `<div class="hm-gallery-grid" id="hm-gal-grid"></div>`
        }
      </section>
    `;

    contentEl.querySelectorAll('#hm-gal-target .hm-seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        cfg.storage.target = btn.dataset.val;
        saveConfig('storage');
        renderGalleryPageShell();
      });
    });

    contentEl.querySelector('#hm-gal-jpeg').addEventListener('change', (e) => {
      cfg.storage.convertToJpeg = e.target.checked;
      saveConfig('storage');
    });

    contentEl.querySelector('#hm-gal-refresh').addEventListener('click', () => {
      loadGalleryAndRender();
    });

    contentEl.querySelectorAll('[data-prune]').forEach((btn) => {
      btn.addEventListener('click', () => {
        pendingPruneDays = Number(btn.dataset.prune);
        inlineMode = 'confirm-prune';
        renderGalleryPageShell();
      });
    });

    contentEl.querySelector('#hm-gal-prune-cancel')?.addEventListener('click', () => {
      inlineMode = null;
      pendingPruneDays = null;
      renderGalleryPageShell();
    });

    contentEl.querySelector('#hm-gal-prune-confirm')?.addEventListener('click', async () => {
      const days = pendingPruneDays;
      inlineMode = null;
      pendingPruneDays = null;
      try {
        const removed = await pruneCacheOlderThanDays(days);
        showToast(`已清理 ${removed} 张缓存图`, 'success');
      } catch (err) {
        showToast(err?.message || '清理失败', 'error');
      }
      loadGalleryAndRender();
    });

    // 异步填充两列缩略图
    const gridEl = contentEl.querySelector('#hm-gal-grid');
    if (gridEl && galleryItems.length > 0) {
      const slice = galleryItems.slice(0, 60);
      slice.forEach((item) => {
        const card = document.createElement('div');
        card.className = 'hm-thumb-card';
        card.innerHTML = `
          <div class="hm-thumb-media"><span style="font-size:11px;color:#848b99;">加载中...</span></div>
          <div class="hm-thumb-meta">
            <span class="hm-thumb-prompt">${escapeHtml(item.rawTag || item.md5.slice(0, 10))}</span>
            <span>${formatTime(item.date).slice(0, 11)} · ${item.size ? formatBytes(item.size) : '图'}</span>
          </div>
        `;
        gridEl.appendChild(card);

        resolveImageDataUrl(item, true).then((thumbSrc) => {
          const media = card.querySelector('.hm-thumb-media');
          if (!media) return;
          if (thumbSrc) {
            media.innerHTML = `<img src="${escapeHtml(thumbSrc)}" alt="缓存缩略图" loading="lazy" referrerPolicy="no-referrer" />`;
          } else {
            media.innerHTML = `<span style="font-size:11px;color:#848b99;">无法加载</span>`;
          }
        });

        card.addEventListener('click', async () => {
          const fullSrc = await resolveImageDataUrl(item, false);
          if (!fullSrc) return showToast('读取原图失败', 'error');
          openLightbox({
            src: fullSrc,
            rawTag: item.rawTag,
            entry: item,
          });
        });
      });
    }
  }

  /* ==================== Page 4: 记录与备份 ==================== */
  function renderLogsPage() {
    const cfg = getConfig();
    const legacy = getLegacyChatu8Settings();
    const logs = cfg.logs || [];

    contentEl.innerHTML = `
      <div class="hm-page-head">
        <h2 class="hm-page-title">记录与备份</h2>
        <p class="hm-page-desc">查看最近 50 次出图详情、导入旧版设置，或随时导出备份配置。</p>
      </div>

      <section class="hm-section">
        <div class="hm-section-head">
          <h3 class="hm-section-title">从旧版 st-chatu8 一键导入</h3>
        </div>
        <div class="hm-notice">
          <div class="hm-notice-title">${legacy ? '已检测到旧版 st-chatu8 配置' : '当前环境暂未检测到旧版配置'}</div>
          <div>可一键复制旧版的 NovelAI Key、模型参数档案、画风预设、标记与替换词到绘梦；仅读取，绝不修改或破坏旧版设置。</div>
          <div class="hm-btn-group" style="margin-top:10px;">
            <button type="button" class="hm-btn hm-btn-primary hm-btn-sm" id="hm-l-import-legacy">从旧版 st-chatu8 一键导入设置</button>
          </div>
        </div>
      </section>

      <section class="hm-section">
        <div class="hm-section-head">
          <h3 class="hm-section-title">配置 JSON 备份与恢复</h3>
        </div>
        <div class="hm-btn-group">
          <button type="button" class="hm-btn hm-btn-sm" id="hm-l-export">导出配置 JSON</button>
          <button type="button" class="hm-btn hm-btn-sm" id="hm-l-import">导入配置 JSON</button>
          <input type="file" id="hm-l-import-file" accept=".json,application/json" style="display:none;" />
        </div>
        <p class="hm-hint" style="margin:8px 0 0;">导出文件包含画室参数、画风预设、替换表与总控设置，方便换设备或重装酒馆时恢复。</p>
      </section>

      <section class="hm-section">
        <div class="hm-section-head">
          <h3 class="hm-section-title">最近出图记录（${logs.length}/50）</h3>
          ${
            logs.length > 0
              ? `<button type="button" class="hm-btn hm-btn-sm hm-btn-danger" id="hm-l-clear">清空记录</button>`
              : ''
          }
        </div>

        ${
          inlineMode === 'confirm-clear-logs'
            ? `<div class="hm-inline-bar" style="margin-bottom:10px;">
                 <span style="font-size:12.5px;color:#fca5a5;">确认清空全部生图日志？（不会删除图片）</span>
                 <button type="button" class="hm-btn hm-btn-sm hm-btn-danger" id="hm-l-clear-ok">确认清空</button>
                 <button type="button" class="hm-btn hm-btn-sm" id="hm-l-clear-cancel">取消</button>
               </div>`
            : ''
        }

        ${
          logs.length === 0
            ? `<div class="hm-empty">暂无生图记录。生成一张图片后，这里会记录发给 NovelAI 的完整提示词、耗时与报错详情。</div>`
            : `<div class="hm-log-list">
                ${logs
                  .map(
                    (log, idx) => `
                  <div class="hm-log-item">
                    <div class="hm-log-meta">
                      <span class="${log.status === 'error' ? 'hm-log-status-err' : 'hm-log-status-ok'}">${log.status === 'error' ? '失败' : '成功'}</span>
                      <span>·</span>
                      <span>${formatTime(log.time)}</span>
                      ${log.model ? `<span>·</span><span>${escapeHtml(log.model)}</span>` : ''}
                      ${log.size ? `<span>·</span><span>${escapeHtml(log.size)}</span>` : ''}
                      ${log.durationSec != null ? `<span>·</span><span>${log.durationSec}秒</span>` : ''}
                      ${log.styleName ? `<span>·</span><span>画风：${escapeHtml(log.styleName)}</span>` : ''}
                    </div>
                    ${log.error ? `<div class="hm-log-error">报错：${escapeHtml(log.error)}</div>` : ''}
                    ${
                      log.finalPrompt
                        ? `<div class="hm-log-prompt">${escapeHtml(log.finalPrompt)}</div>
                           <div><button type="button" class="hm-btn hm-btn-sm" data-copy-log="${idx}">复制发给 NAI 的词</button></div>`
                        : ''
                    }
                  </div>`
                  )
                  .join('')}
              </div>`
        }
      </section>
    `;

    contentEl.querySelector('#hm-l-import-legacy').addEventListener('click', () => {
      try {
        const res = importFromLegacyChatu8();
        showToast(`导入成功：${res.importedSummary}`, 'success');
        renderLogsPage();
      } catch (err) {
        showToast(err?.message || '导入失败', 'error');
      }
    });

    contentEl.querySelector('#hm-l-export').addEventListener('click', () => {
      const json = exportConfigJson();
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `huimeng-config-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast('已导出绘梦配置 JSON', 'success');
    });

    const fileInput = contentEl.querySelector('#hm-l-import-file');
    contentEl.querySelector('#hm-l-import').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        importConfigJson(text);
        showToast('配置已导入并生效', 'success');
        renderLogsPage();
      } catch (err) {
        showToast(err?.message || '导入失败', 'error');
      } finally {
        fileInput.value = '';
      }
    });

    contentEl.querySelector('#hm-l-clear')?.addEventListener('click', () => {
      inlineMode = 'confirm-clear-logs';
      renderLogsPage();
    });
    contentEl.querySelector('#hm-l-clear-cancel')?.addEventListener('click', () => {
      inlineMode = null;
      renderLogsPage();
    });
    contentEl.querySelector('#hm-l-clear-ok')?.addEventListener('click', () => {
      clearGenLogs();
      inlineMode = null;
      renderLogsPage();
      showToast('已清空生图日志');
    });

    contentEl.querySelectorAll('[data-copy-log]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idx = Number(btn.dataset.copyLog);
        const text = logs[idx]?.finalPrompt || '';
        try {
          await navigator.clipboard.writeText(text);
          showToast('提示词已复制', 'success');
        } catch {
          showToast('复制失败', 'error');
        }
      });
    });
  }

  /* ==================== Page 5: 角色与换装（积木 2 接入） ==================== */
  function renderCharactersPage() {
    contentEl.innerHTML = `
      <div class="hm-page-head">
        <h2 class="hm-page-title">角色与换装</h2>
        <p class="hm-page-desc">统一管理角色外貌特征与日常换装，出图时自动保持人物脸型与发色稳定。</p>
      </div>

      <section class="hm-section">
        <div class="hm-notice">
          <div class="hm-notice-title">即将按「积木 2」顺序接入</div>
          <div>配置数据结构已在绘梦 Schema（characters 字段）提前预留完毕，后续升级可直接启用，无需重新配置现有画室参数。</div>
        </div>
        <ul class="hm-roadmap-list">
          <li><strong>角色外貌档案</strong>保存每位角色的固定发色、瞳色、体型与个人负面词，多别名自动识别。</li>
          <li><strong>多套服装一键换装</strong>给同一角色准备校服、礼服、居家服等多套穿搭，按剧情词自动替换。</li>
          <li><strong>分角色站位辅助</strong>配合 NovelAI V4/V4.5/V5 多人构图，轻松控制双人/多人画面不串色。</li>
        </ul>
      </section>
    `;
  }

  /* ==================== Page 6: 副 AI 与清洗（积木 3/5 接入） ==================== */
  function renderAssistantPage() {
    contentEl.innerHTML = `
      <div class="hm-page-head">
        <h2 class="hm-page-title">副 AI 与清洗</h2>
        <p class="hm-page-desc">让独立小模型专门写画图词、自动插入非同层正文，并清理多余标记。</p>
      </div>

      <section class="hm-section">
        <div class="hm-notice">
          <div class="hm-notice-title">即将按「积木 3 与积木 5」顺序接入</div>
          <div>当前实战 Demo 已完整支持同层标记出图；后续将把非同层插入、副 AI 写词与正文清洗正则无痛接入本页。</div>
        </div>
        <ul class="hm-roadmap-list">
          <li><strong>独立副 AI 写画图词（积木 3）</strong>单独配置轻量文本接口，不占用主对话上下文，也能自动给剧情配插图。</li>
          <li><strong>非同层前端卡插入（积木 3）</strong>把插图精准插入到指定段落位置，适配重前端美化卡。</li>
          <li><strong>正文清洗与防屏蔽（积木 5）</strong>配置发送前/后正则规则与敏感词替换档案，保持聊天上下文干净。</li>
        </ul>
      </section>
    `;
  }

  function renderActivePage() {
    contentEl.scrollTop = 0;
    switch (activeTab) {
      case 'general':
        renderGeneralPage();
        break;
      case 'studio':
        renderStudioPage();
        break;
      case 'gallery':
        loadGalleryAndRender();
        break;
      case 'logs':
        renderLogsPage();
        break;
      case 'characters':
        renderCharactersPage();
        break;
      case 'assistant':
        renderAssistantPage();
        break;
    }
  }

  function openPanel(tabId) {
    if (tabId && TABS.some((t) => t.id === tabId)) activeTab = tabId;
    backdrop.classList.add('is-open');
    renderNav();
    renderActivePage();
  }

  function closePanel() {
    if (embedded) return;
    backdrop.classList.remove('is-open');
  }

  function togglePanel() {
    if (backdrop.classList.contains('is-open')) {
      closePanel();
    } else {
      openPanel();
    }
  }

  renderNav();
  if (embedded) {
    renderActivePage();
  }

  return {
    el: backdrop,
    openPanel,
    closePanel,
    togglePanel,
    openLightbox,
    showToast,
    refreshActivePage: renderActivePage,
  };
}
