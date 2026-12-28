/**
 * 「绘梦」Page 6：副 AI（OpenAI 兼容 + 原生 Google AI Studio）+ 写词调试台 + 酒馆世界书联动 + 正文清洗引擎
 */

import { getConfig, saveConfig } from '../../core/config.js';
import {
  DEFAULT_ASSISTANT_PROMPT,
  DEFAULT_GEMINI_BASE_URL,
  getAssistantProvider,
  getAssistantTransport,
  getActiveAssistantModel,
  readSillyTavernActiveApi,
  normalizeWorldBooksConfig,
  fetchAssistantModels,
  testAssistantConnection,
  getAvailableWorldBooks,
  loadWorldBookEntries,
  grabLatestChatMessageText,
  generateTagWithAssistant,
} from '../../core/assistant.js';
import {
  DEFAULT_STRIP_TAGS,
  getConfiguredStripTags,
  cleanTextForAssistant,
} from '../../core/cleaner.js';
import { renderHelpBtn } from '../helpTip.js';
import { bindCollapsibleSections } from '../collapsible.js';
import { enhanceSelectDropdowns, bindScrollableMemory, preserveScrollOnRender } from '../dropdownMemory.js';

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

let assistantKeyVisible = false;
let fetchedModelsByProvider = { st_current: [], openai: [], gemini: [] };
let assistantConnResult = null; // { ok, text }

let booksLoadedOnce = false;
let availableBooks = [];
let activeBookName = '';
let activeBookEntries = [];
let wbSearchQuery = '';

let debugSampleText =
  '夜雨敲打着咖啡馆的落地窗，林晚把雨伞靠在桌边，脱下米色风衣露出里面的深蓝针织衫，轻轻抿了一口热拿铁。';
let debugRunning = false;
let debugResult = null; // { ok, data?, error? }

let cleanerSampleInput =
  '<thinking>这里面有 image###should_ignore### 思考内容</thinking>\n<status>体力: 95/100</status>\n夜雨敲打着咖啡馆的落地窗，林晚把伞靠在桌边，轻轻抿了一口热拿铁。';
let cleanerPreviewOutput = '';

function ensureCleanerLists(clCfg) {
  if (!Array.isArray(clCfg.preWordMap)) {
    clCfg.preWordMap = Array.isArray(clCfg.preWordReplacements) ? [...clCfg.preWordReplacements] : [];
  }
  if (!Array.isArray(clCfg.postWordMap)) {
    clCfg.postWordMap = Array.isArray(clCfg.postWordReplacements) ? [...clCfg.postWordReplacements] : [];
  }
  if (!Array.isArray(clCfg.regexRules)) {
    clCfg.regexRules = Array.isArray(clCfg.advancedPreRegex)
      ? clCfg.advancedPreRegex.map((r) => ({
          pattern: r.pattern || '',
          flags: r.flags || 'g',
          replacement: r.replacement ?? r.replace ?? '',
          enabled: r.enabled !== false,
        }))
      : [];
  }
}

export function renderAssistantTab(containerEl, { showToast = () => {} } = {}) {
  const scrollKey = containerEl?.dataset?.hmActiveTab === 'assistant' ? 'panel_tab:assistant' : '';
  return preserveScrollOnRender(
    containerEl,
    () => {
  const cfg = getConfig();
  const aCfg = cfg.assistant;
  const wbCfg = normalizeWorldBooksConfig(cfg);
  const clCfg = cfg.cleaner;
  ensureCleanerLists(clCfg);

  const provider = getAssistantProvider(cfg);
  const transport = getAssistantTransport(cfg);
  const isStCurrent = provider === 'st_current';
  const isGemini = provider === 'gemini';
  const activeModel = getActiveAssistantModel(cfg);
  const fetchedModels = fetchedModelsByProvider[provider] || [];
  const stripTags = getConfiguredStripTags(cfg);
  const isExternalMode = cfg.general.insertMode === 'external';
  const stApiInfo = readSillyTavernActiveApi();

  // 首次进入异步拉取世界书列表，拉完自动局部刷新，绝不阻塞或抛错
  if (!booksLoadedOnce) {
    booksLoadedOnce = true;
    getAvailableWorldBooks()
      .then((list) => {
        availableBooks = Array.isArray(list) ? list : [];
        if (!activeBookName && availableBooks.length > 0) {
          const checkedFirst = availableBooks.find((n) => wbCfg.selectedWorlds[n]);
          activeBookName = checkedFirst || availableBooks[0];
        }
        if (containerEl.isConnected && containerEl.querySelector('#hm-ai-root-marker')) {
          renderAssistantTab(containerEl, { showToast });
        }
      })
      .catch(() => {
        availableBooks = [];
      });
  }

  const providerLabel = isStCurrent
    ? '复用酒馆连接'
    : isGemini
      ? 'Google AI Studio'
      : 'OpenAI 兼容';
  const apiSummary = `${providerLabel} · ${activeModel || '未填模型'}`;

  containerEl.innerHTML = `
    <div id="hm-ai-root-marker" style="display:none;"></div>
    <div class="hm-page-head">
      <h2 class="hm-page-title">副 AI 与非同层</h2>
      <p class="hm-page-desc">用独立轻量文本模型读正文写画图词，支持直接复用酒馆当前反代通路，出图前先预判出场角色并联动世界书。</p>
    </div>

    <!-- 模块 1：非同层开关 + 副 AI 接口配置 -->
    <section class="hm-section" data-sec-id="ai_api" data-sec-summary="${escapeHtml(apiSummary)}">
      <div class="hm-section-head">
        <h3 class="hm-section-title">
          非同层模式与副 AI 接口
          ${renderHelpBtn(
            '支持三种接入方式：\n1) 复用酒馆连接：免填地址密码，直接复刻酒馆当前聊天补全来源与反向代理，走酒馆后端转发零跨域；\n2) Google AI Studio：支持本地反代与代理密码，默认走酒馆后端转发（与酒馆同一通路，解决本地反代跨域 Failed to fetch）；\n3) OpenAI 兼容：DeepSeek、硅基流动、OneAPI/NewAPI、Ollama 等，同样支持酒馆后端转发。\n\n点数消耗：副 AI 写词 0 NovelAI 点数。',
            '副 AI 接口说明'
          )}
        </h3>
        ${
          !isStCurrent
            ? `<button type="button" class="hm-btn hm-btn-xs" id="hm-ai-sync-st">读取酒馆反代</button>`
            : `<button type="button" class="hm-btn hm-btn-xs" id="hm-ai-refresh-st">刷新状态</button>`
        }
      </div>

      <div class="hm-field">
        <span class="hm-label">当前出图模式</span>
        <div class="hm-seg" id="hm-ai-insert-mode">
          <button type="button" class="hm-seg-btn${!isExternalMode ? ' is-active' : ''}" data-mode="inline">同层默认</button>
          <button type="button" class="hm-seg-btn${isExternalMode ? ' is-active' : ''}" data-mode="external">副 AI 非同层出图</button>
        </div>
      </div>

      <div class="hm-toggle-row" style="margin-bottom:10px;">
        <div class="hm-toggle-text">
          <label class="hm-toggle-title" for="hm-ai-auto">非同层模式下收到新回复自动配图</label>
          <span class="hm-toggle-desc">${isExternalMode ? '已开启非同层模式，每楼底部也会出现「副 AI 配图」按钮' : '切换到上方「副 AI 非同层出图」后生效'}</span>
        </div>
        <label class="hm-switch">
          <input type="checkbox" id="hm-ai-auto" ${aCfg.autoWriteOnMessage ? 'checked' : ''} />
          <span class="hm-switch-track"></span>
        </label>
      </div>

      <div class="hm-field">
        <span class="hm-label">副 API 接入方式</span>
        <div class="hm-seg" id="hm-ai-provider">
          <button type="button" class="hm-seg-btn${isStCurrent ? ' is-active' : ''}" data-provider="st_current">复用酒馆连接</button>
          <button type="button" class="hm-seg-btn${!isStCurrent && !isGemini ? ' is-active' : ''}" data-provider="openai">OpenAI 兼容</button>
          <button type="button" class="hm-seg-btn${isGemini ? ' is-active' : ''}" data-provider="gemini">AI Studio</button>
        </div>
      </div>

      ${
        !isStCurrent
          ? `
        <div class="hm-field">
          <span class="hm-label">
            请求通道
            ${renderHelpBtn(
              '酒馆后端转发（推荐）：与酒馆聊天走完全相同的 Node 后端通路，彻底解决本地反代（如 127.0.0.1:8080）浏览器跨域 Failed to fetch 问题。\n浏览器直连：仅在目标服务支持浏览器跨域(CORS)或官方直连时使用。',
              '副 AI 请求通道说明'
            )}
          </span>
          <div class="hm-seg" id="hm-ai-transport">
            <button type="button" class="hm-seg-btn${transport === 'st_proxy' ? ' is-active' : ''}" data-transport="st_proxy">酒馆后端转发（推荐）</button>
            <button type="button" class="hm-seg-btn${transport === 'direct' ? ' is-active' : ''}" data-transport="direct">浏览器直连</button>
          </div>
        </div>
      `
          : ''
      }

      ${
        isStCurrent
          ? `
        <div class="hm-notice" style="margin-bottom:10px;">
          ${
            stApiInfo.detected
              ? `当前酒馆连接：<strong>${escapeHtml(stApiInfo.sourceLabel)}</strong>${
                  stApiInfo.reverseProxy ? ` · 反代 <code>${escapeHtml(stApiInfo.reverseProxy)}</code>` : stApiInfo.customUrl ? ` · 地址 <code>${escapeHtml(stApiInfo.customUrl)}</code>` : ''
                }${stApiInfo.proxyPresetName ? `（${escapeHtml(stApiInfo.proxyPresetName)}）` : ''} · 模型 <strong>${escapeHtml(stApiInfo.model || '未选择')}</strong>`
              : `将在 SillyTavern 酒馆内自动读取当前聊天补全来源、反代地址、代理密码与密钥，直接复刻酒馆同一通路。`
          }
        </div>

        <div class="hm-field">
          <label class="hm-label" for="hm-ai-st-model">副 AI 专用模型（留空即沿用酒馆当前模型）</label>
          <div class="hm-input-row">
            <input class="hm-input" id="hm-ai-st-model" value="${escapeHtml(aCfg.stModelOverride || '')}" placeholder="${escapeHtml(stApiInfo.model ? `留空则用：${stApiInfo.model}` : '留空沿用当前模型，或填如 gemini-2.5-flash')}" />
            <button type="button" class="hm-btn hm-btn-xs" id="hm-ai-fetch-models">拉取列表</button>
          </div>
          ${
            fetchedModels.length > 0
              ? `<select class="hm-select" id="hm-ai-model-pick" style="margin-top:6px;">
                   <option value="">-- 从已拉取的 ${fetchedModels.length} 个模型中选择（或留空沿用当前） --</option>
                   ${fetchedModels
                     .map((m) => `<option value="${escapeHtml(m)}"${m === (aCfg.stModelOverride || stApiInfo.model) ? ' selected' : ''}>${escapeHtml(m)}</option>`)
                     .join('')}
                 </select>`
              : ''
          }
        </div>
      `
          : isGemini
            ? `
        ${
          stApiInfo.proxies.length > 0
            ? `
          <div class="hm-field">
            <label class="hm-label" for="hm-ai-st-proxy-pick">快速套用酒馆反向代理预设</label>
            <select class="hm-select" id="hm-ai-st-proxy-pick">
              <option value="">-- 从酒馆已保存的 ${stApiInfo.proxies.length} 个反代预设中一键填入 --</option>
              ${stApiInfo.proxies
                .map((p, idx) => `<option value="${idx}">${escapeHtml(p.name)}（${escapeHtml(p.url)}）</option>`)
                .join('')}
            </select>
          </div>
        `
            : ''
        }

        <div class="hm-field">
          <label class="hm-label" for="hm-ai-gemini-url">
            反代服务器 URL / 官方地址
            ${renderHelpBtn(
              '使用本地反代（如 http://127.0.0.1:8080）时请保持上方「酒馆后端转发」，地址与密码填法与酒馆里的 Google AI Studio 反向代理完全一致。\n留空或点「官方地址」则连接 generativelanguage.googleapis.com。',
              'Google AI Studio 地址说明'
            )}
          </label>
          <div class="hm-input-row">
            <input class="hm-input" id="hm-ai-gemini-url" value="${escapeHtml(aCfg.geminiApiUrl || DEFAULT_GEMINI_BASE_URL)}" placeholder="http://127.0.0.1:8080 或官方地址" />
            <button type="button" class="hm-btn hm-btn-xs" id="hm-ai-gemini-reset-url">官方地址</button>
          </div>
        </div>

        <div class="hm-field">
          <label class="hm-label" for="hm-ai-gemini-key">代理密码 / API Key（反代填代理密码，直连官方填 Key）</label>
          <div class="hm-input-row">
            <input class="hm-input" id="hm-ai-gemini-key" type="${assistantKeyVisible ? 'text' : 'password'}" value="${escapeHtml(aCfg.geminiApiKey || '')}" placeholder="代理密码或 AIza..." autocomplete="off" />
            <button type="button" class="hm-btn hm-btn-xs" id="hm-ai-toggle-key">${assistantKeyVisible ? '隐藏' : '显示'}</button>
          </div>
        </div>

        <div class="hm-field">
          <label class="hm-label" for="hm-ai-gemini-model">Gemini 模型名称</label>
          <div class="hm-input-row">
            <input class="hm-input" id="hm-ai-gemini-model" value="${escapeHtml(aCfg.geminiModel || '')}" placeholder="如：gemini-2.5-flash / gemini-4-carbon" />
            <button type="button" class="hm-btn hm-btn-xs" id="hm-ai-fetch-models">拉取列表</button>
          </div>
          ${
            fetchedModels.length > 0
              ? `<select class="hm-select" id="hm-ai-model-pick" style="margin-top:6px;">
                   <option value="">-- 从已拉取的 ${fetchedModels.length} 个模型中选择 --</option>
                   ${fetchedModels
                     .map((m) => `<option value="${escapeHtml(m)}"${m === activeModel ? ' selected' : ''}>${escapeHtml(m)}</option>`)
                     .join('')}
                 </select>`
              : ''
          }
        </div>
      `
            : `
        <div class="hm-field">
          <label class="hm-label" for="hm-ai-url">接口地址（Base URL）</label>
          <input class="hm-input" id="hm-ai-url" value="${escapeHtml(aCfg.apiUrl || '')}" placeholder="https://api.openai.com/v1 或 http://127.0.0.1:8080/v1" />
        </div>

        <div class="hm-field">
          <label class="hm-label" for="hm-ai-key">API Key / 代理密码（无鉴权可留空）</label>
          <div class="hm-input-row">
            <input class="hm-input" id="hm-ai-key" type="${assistantKeyVisible ? 'text' : 'password'}" value="${escapeHtml(aCfg.apiKey || '')}" placeholder="sk-..." autocomplete="off" />
            <button type="button" class="hm-btn hm-btn-xs" id="hm-ai-toggle-key">${assistantKeyVisible ? '隐藏' : '显示'}</button>
          </div>
        </div>

        <div class="hm-field">
          <label class="hm-label" for="hm-ai-model">模型名称</label>
          <div class="hm-input-row">
            <input class="hm-input" id="hm-ai-model" value="${escapeHtml(aCfg.model || '')}" placeholder="如：gpt-4o-mini / deepseek-chat" />
            <button type="button" class="hm-btn hm-btn-xs" id="hm-ai-fetch-models">拉取列表</button>
          </div>
          ${
            fetchedModels.length > 0
              ? `<select class="hm-select" id="hm-ai-model-pick" style="margin-top:6px;">
                   <option value="">-- 从已拉取的 ${fetchedModels.length} 个模型中选择 --</option>
                   ${fetchedModels
                     .map((m) => `<option value="${escapeHtml(m)}"${m === activeModel ? ' selected' : ''}>${escapeHtml(m)}</option>`)
                     .join('')}
                 </select>`
              : ''
          }
        </div>
      `
      }

      <div class="hm-grid-2">
        <div class="hm-field">
          <label class="hm-label" for="hm-ai-ctx">读取最近几楼上下文</label>
          <input class="hm-input" id="hm-ai-ctx" type="number" min="1" max="12" value="${aCfg.contextFloors || 3}" />
        </div>
        <div class="hm-field">
          <label class="hm-label" for="hm-ai-temp">创意度（Temperature）</label>
          <input class="hm-input" id="hm-ai-temp" type="number" min="0" max="2" step="0.1" value="${aCfg.temperature ?? 0.7}" />
        </div>
      </div>

      <div class="hm-grid-2">
        <div class="hm-field">
          <label class="hm-label" for="hm-ai-maxtok">最大输出 Token</label>
          <input class="hm-input" id="hm-ai-maxtok" type="number" min="128" max="8192" step="64" value="${aCfg.maxTokens || 1024}" />
        </div>
        <div class="hm-field" style="justify-content:flex-end;">
          <button type="button" class="hm-btn hm-btn-primary" id="hm-ai-test">一键测试连接</button>
        </div>
      </div>

      ${
        assistantConnResult
          ? `<div class="hm-conn-result ${assistantConnResult.ok ? 'is-ok' : 'is-err'}">${escapeHtml(assistantConnResult.text)}</div>`
          : ''
      }

      <div class="hm-field" style="margin-top:10px;">
        <div class="hm-section-head" style="margin-bottom:6px;">
          <label class="hm-label" for="hm-ai-sys" style="margin:0;">写词指令模板</label>
          <button type="button" class="hm-btn hm-btn-xs" id="hm-ai-reset-sys">恢复默认模板</button>
        </div>
        <textarea class="hm-textarea" id="hm-ai-sys" rows="4">${escapeHtml(aCfg.systemPrompt || DEFAULT_ASSISTANT_PROMPT)}</textarea>
      </div>
    </section>

    <!-- 模块 2：副 AI 写词实时调试台 -->
    <section class="hm-section" data-sec-id="ai_debug" data-sec-summary="试跑写词与角色预判">
      <div class="hm-section-head">
        <h3 class="hm-section-title">
          副 AI 写词调试台
          ${renderHelpBtn(
            '完整跑一遍「正文清洗 → 角色出场预判 → 世界书检索 → 副 AI 写词 → 角色暗号替换」，只写词不调用 NovelAI（0 Anlas），方便直接验证副 API 效果和角色防打架效果。',
            '副 AI 调试台说明'
          )}
        </h3>
        <button type="button" class="hm-btn hm-btn-xs" id="hm-dbg-grab">抓最新一楼</button>
      </div>

      <div class="hm-field">
        <label class="hm-label" for="hm-dbg-input">测试剧情正文</label>
        <textarea class="hm-textarea" id="hm-dbg-input" rows="3" placeholder="粘贴一段聊天正文，或点右上角「抓最新一楼」">${escapeHtml(debugSampleText)}</textarea>
      </div>

      <div class="hm-btn-group">
        <button type="button" class="hm-btn hm-btn-primary hm-btn-sm" id="hm-dbg-run"${debugRunning ? ' disabled' : ''}>
          ${debugRunning ? '正在调用副 AI 试跑...' : '运行完整试跑（只写词不出图）'}
        </button>
        ${
          debugResult?.ok && debugResult.data?.expandedPrompt
            ? `<button type="button" class="hm-btn hm-btn-sm" id="hm-dbg-copy">复制最终提示词</button>`
            : ''
        }
      </div>

      ${
        debugResult
          ? debugResult.ok
            ? `
          <div class="hm-conn-result is-ok" style="margin-top:8px;">
            试跑成功（${debugResult.data.provider === 'st_current' ? '复用酒馆连接' : debugResult.data.provider === 'gemini' ? 'Google AI Studio' : 'OpenAI 兼容'} · ${escapeHtml(debugResult.data.model)} · 耗时 ${(debugResult.data.latencyMs / 1000).toFixed(2)}s）
          </div>
          <div style="margin-top:8px;display:flex;flex-direction:column;gap:6px;">
            <div class="hm-hint" style="margin:0;">
              <strong>① 写词前预判角色：</strong>${
                debugResult.data.detectedCharacters.length > 0
                  ? debugResult.data.detectedCharacters
                      .map((c) => `${escapeHtml(c.name)}（${c.hasLockedOutfit ? `锁服装:${escapeHtml(c.outfitName)}` : '仅锁外貌/发型'}）`)
                      .join('、')
                  : '未命中已建档角色'
              } ｜ <strong>命中世界书：</strong>${debugResult.data.worldBookHitCount} 条
            </div>
            <div class="hm-log-prompt"><strong>② 副 AI 清洗后 Tag：</strong><br/>${escapeHtml(debugResult.data.tag)}</div>
            <div class="hm-log-prompt"><strong>③ 角色替换后最终提示词：</strong><br/>${escapeHtml(debugResult.data.expandedPrompt)}</div>
          </div>
        `
            : `<div class="hm-conn-result is-err" style="margin-top:8px;">试跑失败：${escapeHtml(debugResult.error)}</div>`
          : ''
      }
    </section>

    <!-- 模块 3：酒馆世界书联动 -->
    <section class="hm-section" data-sec-id="ai_worldbook" data-sec-summary="${wbCfg.enabled ? '已开启' : '未开启'}">
      <div class="hm-section-head">
        <h3 class="hm-section-title">
          酒馆世界书联动
          ${renderHelpBtn(
            '勾选要给副 AI 参考的世界书和条目，帮副 AI 准确理解世界观、服装与场景设定。\n点数消耗：0 NovelAI 点数（仅随副 AI 上下文发送）。',
            '世界书联动说明'
          )}
        </h3>
        <button type="button" class="hm-btn hm-btn-xs" id="hm-wb-refresh">刷新列表</button>
      </div>

      <div class="hm-toggle-row">
        <div class="hm-toggle-text">
          <label class="hm-toggle-title" for="hm-wb-enabled">让副 AI 参考酒馆世界书设定</label>
        </div>
        <label class="hm-switch">
          <input type="checkbox" id="hm-wb-enabled" ${wbCfg.enabled ? 'checked' : ''} />
          <span class="hm-switch-track"></span>
        </label>
      </div>

      ${
        availableBooks.length === 0
          ? `<div class="hm-notice" style="margin-top:8px;">当前未读取到酒馆世界书（在 SillyTavern 内打开并点击「刷新列表」会自动列出全部世界书）。</div>`
          : `
        <div class="hm-field" style="margin-top:10px;">
          <span class="hm-label">勾选要启用的世界书</span>
          <div style="display:flex;flex-wrap:wrap;gap:6px;">
            ${availableBooks
              .map((name) => {
                const checked = Boolean(wbCfg.selectedWorlds[name]);
                return `
                  <label class="hm-gal-check-pill">
                    <input type="checkbox" class="hm-wb-book-chk" value="${escapeHtml(name)}" ${checked ? 'checked' : ''} />
                    <span>${escapeHtml(name)}</span>
                  </label>`;
              })
              .join('')}
          </div>
        </div>

        <div class="hm-grid-2" style="margin-top:8px;">
          <div class="hm-field">
            <label class="hm-label" for="hm-wb-active">查看条目所属世界书</label>
            <select class="hm-select" id="hm-wb-active">
              ${availableBooks
                .map((n) => `<option value="${escapeHtml(n)}"${n === activeBookName ? ' selected' : ''}>${escapeHtml(n)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="hm-field">
            <label class="hm-label" for="hm-wb-search">搜索条目</label>
            <input class="hm-input" id="hm-wb-search" value="${escapeHtml(wbSearchQuery)}" placeholder="输入名称或关键词" />
          </div>
        </div>

        <div class="hm-wb-list" id="hm-wb-entries" data-hm-scroll-key="wb_entries:${escapeHtml(activeBookName)}">
          <div class="hm-empty" style="padding:12px;">正在加载条目...</div>
        </div>
      `
      }
    </section>

    <!-- 模块 4：正文清洗引擎 -->
    <section class="hm-section" data-sec-id="ai_cleaner" data-sec-summary="${clCfg.enabled !== false ? '已开启' : '已关闭'}">
      <div class="hm-section-head">
        <h3 class="hm-section-title">
          正文清洗与防误抓
          ${renderHelpBtn(
            '同层出图时自动跳过思考链（<think>/<thinking>）与状态栏（<status>）防止误抓出图；非同层发给副 AI 前自动剥离 HTML 美化代码与代码块。\n点数消耗：0 点数（纯本地规则清洗）。',
            '正文清洗说明'
          )}
        </h3>
        <button type="button" class="hm-btn hm-btn-xs" id="hm-cl-reset-tags">恢复默认标签</button>
      </div>

      <div class="hm-toggle-row">
        <div class="hm-toggle-text">
          <label class="hm-toggle-title" for="hm-cl-enabled">启用正文清洗</label>
        </div>
        <label class="hm-switch">
          <input type="checkbox" id="hm-cl-enabled" ${clCfg.enabled !== false ? 'checked' : ''} />
          <span class="hm-switch-track"></span>
        </label>
      </div>

      <div class="hm-field" style="margin-top:10px;">
        <span class="hm-label">自动剥离的区块标签（思考链 / 状态栏）</span>
        <div class="hm-chip-list">
          ${stripTags
            .map(
              (t) => `
            <span class="hm-tag-chip">
              &lt;${escapeHtml(t)}&gt;
              <button type="button" class="hm-tag-chip-del" data-del-tag="${escapeHtml(t)}" aria-label="删除 ${escapeHtml(t)}">×</button>
            </span>`
            )
            .join('')}
        </div>
        <div class="hm-input-row">
          <input class="hm-input" id="hm-cl-new-tag" placeholder="输入自定义标签名，如：memory 或 state" />
          <button type="button" class="hm-btn hm-btn-xs" id="hm-cl-add-tag">添加</button>
        </div>
      </div>

      <div style="margin-top:6px;">
        <div class="hm-toggle-row">
          <div class="hm-toggle-text">
            <label class="hm-toggle-title" for="hm-cl-html">清理 HTML / 样式标签</label>
            <span class="hm-toggle-desc">自动去掉前端美化卡片里的 div / style / script 代码</span>
          </div>
          <label class="hm-switch">
            <input type="checkbox" id="hm-cl-html" ${clCfg.stripHtml !== false ? 'checked' : ''} />
            <span class="hm-switch-track"></span>
          </label>
        </div>

        <div class="hm-toggle-row">
          <div class="hm-toggle-text">
            <label class="hm-toggle-title" for="hm-cl-code">清理 Markdown 代码块</label>
            <span class="hm-toggle-desc">发给副 AI 前剔除三反引号代码块</span>
          </div>
          <label class="hm-switch">
            <input type="checkbox" id="hm-cl-code" ${clCfg.stripCodeBlocks !== false ? 'checked' : ''} />
            <span class="hm-switch-track"></span>
          </label>
        </div>

        <div class="hm-toggle-row">
          <div class="hm-toggle-text">
            <label class="hm-toggle-title" for="hm-cl-img">忽略正文里已有的图片标记</label>
            <span class="hm-toggle-desc">避免副 AI 重复抄写旧的 image###...### 标记</span>
          </div>
          <label class="hm-switch">
            <input type="checkbox" id="hm-cl-img" ${clCfg.ignoreExistingImageTags !== false ? 'checked' : ''} />
            <span class="hm-switch-track"></span>
          </label>
        </div>
      </div>

      <!-- 发送前词替换 -->
      <div class="hm-field" style="margin-top:12px;">
        <div class="hm-section-head" style="margin-bottom:6px;">
          <span class="hm-label" style="margin:0;">发给副 AI 前替换词</span>
          <button type="button" class="hm-btn hm-btn-xs" id="hm-cl-add-pre">+ 加一条</button>
        </div>
        <div class="hm-rep-list">
          ${
            clCfg.preWordMap.length === 0
              ? `<div class="hm-hint">暂无规则（可用于把易触发审核的词换成温和表达）。</div>`
              : clCfg.preWordMap
                  .map(
                    (r, i) => `
                <div class="hm-rep-row" data-pre-idx="${i}">
                  <input class="hm-input hm-pre-from" value="${escapeHtml(r.from)}" placeholder="原词" />
                  <span class="hm-rep-arrow">→</span>
                  <input class="hm-input hm-pre-to" value="${escapeHtml(r.to)}" placeholder="换成（留空即删）" />
                  <button type="button" class="hm-rep-del" data-del-pre="${i}">×</button>
                </div>`
                  )
                  .join('')
          }
        </div>
      </div>

      <!-- 返回后词替换 -->
      <div class="hm-field" style="margin-top:12px;">
        <div class="hm-section-head" style="margin-bottom:6px;">
          <span class="hm-label" style="margin:0;">副 AI 返回后清理词</span>
          <button type="button" class="hm-btn hm-btn-xs" id="hm-cl-add-post">+ 加一条</button>
        </div>
        <div class="hm-rep-list">
          ${
            clCfg.postWordMap.length === 0
              ? `<div class="hm-hint">暂无规则（可用于清理副 AI 爱带的废词）。</div>`
              : clCfg.postWordMap
                  .map(
                    (r, i) => `
                <div class="hm-rep-row" data-post-idx="${i}">
                  <input class="hm-input hm-post-from" value="${escapeHtml(r.from)}" placeholder="原词" />
                  <span class="hm-rep-arrow">→</span>
                  <input class="hm-input hm-post-to" value="${escapeHtml(r.to)}" placeholder="换成（留空即删）" />
                  <button type="button" class="hm-rep-del" data-del-post="${i}">×</button>
                </div>`
                  )
                  .join('')
          }
        </div>
      </div>

      <!-- 高级自定义正则（默认折叠） -->
      <details class="hm-details" style="margin-top:12px;">
        <summary>高级：自定义正则表达式（一般无需设置）</summary>
        <div class="hm-field">
          <div class="hm-section-head" style="margin-bottom:6px;">
            <span class="hm-label" style="margin:0;">自定义正则替换（发给副 AI 前）</span>
            <button type="button" class="hm-btn hm-btn-xs" id="hm-cl-add-regex">+ 加正则</button>
          </div>
          <div class="hm-rep-list">
            ${
              clCfg.regexRules.length === 0
                ? `<div class="hm-hint">点击「+ 加正则」添加高级规则，正则报错时会自动跳过不影响使用。</div>`
                : clCfg.regexRules
                    .map(
                      (r, i) => `
                  <div class="hm-rep-row" data-reg-idx="${i}">
                    <input class="hm-input hm-mono hm-reg-pat" value="${escapeHtml(r.pattern)}" placeholder="正则如 \\[.*?\\]" />
                    <span class="hm-rep-arrow">→</span>
                    <input class="hm-input hm-mono hm-reg-rep" value="${escapeHtml(r.replacement ?? '')}" placeholder="替换为" />
                    <button type="button" class="hm-rep-del" data-del-reg="${i}">×</button>
                  </div>`
                    )
                    .join('')
            }
          </div>
        </div>
      </details>

      <!-- 实时清洗测试框 -->
      <div class="hm-field" style="margin-top:12px;">
        <div class="hm-section-head" style="margin-bottom:6px;">
          <span class="hm-label" style="margin:0;">清洗效果实时测试</span>
          <button type="button" class="hm-btn hm-btn-xs" id="hm-cl-run-test">测试清洗效果</button>
        </div>
        <textarea class="hm-textarea" id="hm-cl-sample" rows="3" placeholder="贴一段带思考链或状态栏的聊天文本测试">${escapeHtml(cleanerSampleInput)}</textarea>
        ${
          cleanerPreviewOutput
            ? `<div class="hm-log-prompt" style="margin-top:6px;">清洗结果：${escapeHtml(cleanerPreviewOutput)}</div>`
            : ''
        }
      </div>
    </section>
  `;

  // ---------- 绑定出图模式与接口协议切换 ----------
  containerEl.querySelectorAll('#hm-ai-insert-mode .hm-seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      cfg.general.insertMode = btn.dataset.mode;
      saveConfig('insert-mode', true);
      renderAssistantTab(containerEl, { showToast });
      showToast(
        cfg.general.insertMode === 'external'
          ? '已开启「副 AI 非同层出图」，聊天楼层底部会出现配图按钮'
          : '已切换回「同层默认」模式'
      );
    });
  });

  containerEl.querySelectorAll('#hm-ai-provider .hm-seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = btn.dataset.provider;
      aCfg.provider = p === 'gemini' || p === 'st_current' ? p : 'openai';
      assistantConnResult = null;
      saveConfig('assistant', true);
      renderAssistantTab(containerEl, { showToast });
    });
  });

  containerEl.querySelectorAll('#hm-ai-transport .hm-seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      aCfg.transport = btn.dataset.transport === 'direct' ? 'direct' : 'st_proxy';
      assistantConnResult = null;
      saveConfig('assistant', true);
      renderAssistantTab(containerEl, { showToast });
      showToast(
        aCfg.transport === 'st_proxy'
          ? '已切换为「酒馆后端转发」，彻底规避本地反代跨域'
          : '已切换为「浏览器直连」'
      );
    });
  });

  containerEl.querySelector('#hm-ai-refresh-st')?.addEventListener('click', () => {
    renderAssistantTab(containerEl, { showToast });
    showToast('已重新读取酒馆当前 API 状态', 'success');
  });

  containerEl.querySelector('#hm-ai-sync-st')?.addEventListener('click', () => {
    const info = readSillyTavernActiveApi();
    if (!info.detected) {
      showToast('未检测到酒馆当前反代配置（请在 SillyTavern 内使用）', 'info');
      return;
    }
    aCfg.transport = 'st_proxy';
    if (info.source === 'makersuite' || info.source === 'vertexai') {
      aCfg.provider = 'gemini';
      if (info.reverseProxy) aCfg.geminiApiUrl = info.reverseProxy;
      if (info.proxyPassword) aCfg.geminiApiKey = info.proxyPassword;
      if (info.model) aCfg.geminiModel = info.model;
    } else {
      aCfg.provider = 'openai';
      if (info.customUrl || info.reverseProxy) aCfg.apiUrl = info.customUrl || info.reverseProxy;
      if (info.proxyPassword) aCfg.apiKey = info.proxyPassword;
      if (info.model) aCfg.model = info.model;
    }
    assistantConnResult = null;
    saveConfig('assistant', true);
    renderAssistantTab(containerEl, { showToast });
    showToast(`已从酒馆读取 ${info.sourceLabel} 反代配置并切至酒馆后端转发`, 'success');
  });

  const isStillAssistantTab = () => {
    if (!containerEl || !containerEl.isConnected) return false;
    const active = containerEl.dataset?.hmActiveTab;
    return !active || active === 'assistant';
  };

  // ---------- 绑定接口输入框（按当前协议区分，input 实时保存防止切页/切换明文丢字） ----------
  if (isStCurrent) {
    const syncStModel = (e) => {
      aCfg.stModelOverride = e.target.value.trim();
      saveConfig('assistant');
    };
    containerEl.querySelector('#hm-ai-st-model')?.addEventListener('input', syncStModel);
    containerEl.querySelector('#hm-ai-st-model')?.addEventListener('change', syncStModel);
  } else if (isGemini) {
    containerEl.querySelector('#hm-ai-st-proxy-pick')?.addEventListener('change', (e) => {
      const idx = parseInt(e.target.value, 10);
      const picked = stApiInfo.proxies[idx];
      if (!picked) return;
      if (picked.url) aCfg.geminiApiUrl = picked.url;
      if (picked.password) aCfg.geminiApiKey = picked.password;
      aCfg.transport = 'st_proxy';
      saveConfig('assistant', true);
      renderAssistantTab(containerEl, { showToast });
      showToast(`已套用酒馆反代预设「${picked.name}」`, 'success');
    });
    const syncGeminiUrl = (e) => {
      aCfg.geminiApiUrl = e.target.value.trim() || DEFAULT_GEMINI_BASE_URL;
      saveConfig('assistant');
    };
    containerEl.querySelector('#hm-ai-gemini-url')?.addEventListener('input', syncGeminiUrl);
    containerEl.querySelector('#hm-ai-gemini-url')?.addEventListener('change', syncGeminiUrl);
    containerEl.querySelector('#hm-ai-gemini-reset-url')?.addEventListener('click', () => {
      aCfg.geminiApiUrl = DEFAULT_GEMINI_BASE_URL;
      saveConfig('assistant');
      renderAssistantTab(containerEl, { showToast });
      showToast('已恢复 Google AI Studio 官方地址');
    });
    const syncGeminiKey = (e) => {
      aCfg.geminiApiKey = e.target.value.trim();
      saveConfig('assistant');
    };
    containerEl.querySelector('#hm-ai-gemini-key')?.addEventListener('input', syncGeminiKey);
    containerEl.querySelector('#hm-ai-gemini-key')?.addEventListener('change', syncGeminiKey);
    const syncGeminiModel = (e) => {
      aCfg.geminiModel = e.target.value.trim();
      saveConfig('assistant');
    };
    containerEl.querySelector('#hm-ai-gemini-model')?.addEventListener('input', syncGeminiModel);
    containerEl.querySelector('#hm-ai-gemini-model')?.addEventListener('change', syncGeminiModel);
  } else {
    const syncOpenAiUrl = (e) => {
      aCfg.apiUrl = e.target.value.trim();
      saveConfig('assistant');
    };
    containerEl.querySelector('#hm-ai-url')?.addEventListener('input', syncOpenAiUrl);
    containerEl.querySelector('#hm-ai-url')?.addEventListener('change', syncOpenAiUrl);
    const syncOpenAiKey = (e) => {
      aCfg.apiKey = e.target.value.trim();
      saveConfig('assistant');
    };
    containerEl.querySelector('#hm-ai-key')?.addEventListener('input', syncOpenAiKey);
    containerEl.querySelector('#hm-ai-key')?.addEventListener('change', syncOpenAiKey);
    const syncOpenAiModel = (e) => {
      aCfg.model = e.target.value.trim();
      saveConfig('assistant');
    };
    containerEl.querySelector('#hm-ai-model')?.addEventListener('input', syncOpenAiModel);
    containerEl.querySelector('#hm-ai-model')?.addEventListener('change', syncOpenAiModel);
  }

  containerEl.querySelector('#hm-ai-toggle-key')?.addEventListener('click', () => {
    assistantKeyVisible = !assistantKeyVisible;
    renderAssistantTab(containerEl, { showToast });
  });

  containerEl.querySelector('#hm-ai-model-pick')?.addEventListener('change', (e) => {
    if (e.target.value) {
      if (isStCurrent) aCfg.stModelOverride = e.target.value;
      else if (isGemini) aCfg.geminiModel = e.target.value;
      else aCfg.model = e.target.value;
      saveConfig('assistant');
      renderAssistantTab(containerEl, { showToast });
    }
  });

  containerEl.querySelector('#hm-ai-ctx')?.addEventListener('change', (e) => {
    aCfg.contextFloors = Math.min(12, Math.max(1, parseInt(e.target.value, 10) || 3));
    saveConfig('assistant');
  });
  containerEl.querySelector('#hm-ai-temp')?.addEventListener('change', (e) => {
    const v = parseFloat(e.target.value);
    aCfg.temperature = Number.isFinite(v) ? Math.min(2, Math.max(0, v)) : 0.7;
    saveConfig('assistant');
  });
  containerEl.querySelector('#hm-ai-maxtok')?.addEventListener('change', (e) => {
    const v = parseInt(e.target.value, 10);
    aCfg.maxTokens = Number.isFinite(v) ? Math.min(8192, Math.max(128, v)) : 1024;
    saveConfig('assistant');
  });
  containerEl.querySelector('#hm-ai-auto')?.addEventListener('change', (e) => {
    aCfg.autoWriteOnMessage = e.target.checked;
    saveConfig('assistant');
  });
  const syncSysPrompt = (e) => {
    aCfg.systemPrompt = e.target.value;
    saveConfig('assistant');
  };
  containerEl.querySelector('#hm-ai-sys')?.addEventListener('input', syncSysPrompt);
  containerEl.querySelector('#hm-ai-sys')?.addEventListener('change', syncSysPrompt);
  containerEl.querySelector('#hm-ai-reset-sys')?.addEventListener('click', () => {
    aCfg.systemPrompt = DEFAULT_ASSISTANT_PROMPT;
    saveConfig('assistant');
    renderAssistantTab(containerEl, { showToast });
    showToast('已恢复默认写词指令模板', 'success');
  });

  // 拉取模型列表（同步先读当前输入框，防止未失焦时漏掉刚填的值）
  const syncPendingInputs = () => {
    if (isStCurrent) {
      const m = containerEl.querySelector('#hm-ai-st-model')?.value.trim();
      if (m !== undefined) aCfg.stModelOverride = m;
    } else if (isGemini) {
      const u = containerEl.querySelector('#hm-ai-gemini-url')?.value.trim();
      const k = containerEl.querySelector('#hm-ai-gemini-key')?.value.trim();
      const m = containerEl.querySelector('#hm-ai-gemini-model')?.value.trim();
      if (u !== undefined) aCfg.geminiApiUrl = u || DEFAULT_GEMINI_BASE_URL;
      if (k !== undefined) aCfg.geminiApiKey = k;
      if (m !== undefined) aCfg.geminiModel = m;
    } else {
      const u = containerEl.querySelector('#hm-ai-url')?.value.trim();
      const k = containerEl.querySelector('#hm-ai-key')?.value.trim();
      const m = containerEl.querySelector('#hm-ai-model')?.value.trim();
      if (u !== undefined) aCfg.apiUrl = u;
      if (k !== undefined) aCfg.apiKey = k;
      if (m !== undefined) aCfg.model = m;
    }
    const sysVal = containerEl.querySelector('#hm-ai-sys')?.value;
    if (sysVal !== undefined) aCfg.systemPrompt = sysVal;
    saveConfig('assistant');
  };

  containerEl.querySelector('#hm-ai-fetch-models')?.addEventListener('click', async (e) => {
    syncPendingInputs();
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '拉取中...';
    try {
      const list = await fetchAssistantModels(cfg);
      fetchedModelsByProvider[provider] = list;
      showToast(`拉取成功，共 ${list.length} 个可用模型`, 'success');
    } catch (err) {
      showToast(err?.message || '拉取模型失败', 'error');
    } finally {
      if (isStillAssistantTab()) renderAssistantTab(containerEl, { showToast });
    }
  });

  containerEl.querySelector('#hm-ai-test')?.addEventListener('click', async (e) => {
    syncPendingInputs();
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '测试中...';
    try {
      const res = await testAssistantConnection(cfg);
      const label =
        res.provider === 'st_current'
          ? '复用酒馆连接'
          : res.provider === 'gemini'
            ? 'Google AI Studio'
            : 'OpenAI 兼容';
      assistantConnResult = {
        ok: true,
        text: `连接成功（${label} · ${res.model} · ${res.latencyMs}ms）：${res.reply}`,
      };
      showToast('副 AI 连接正常', 'success');
    } catch (err) {
      assistantConnResult = { ok: false, text: err?.message || '连接测试失败' };
      showToast(assistantConnResult.text, 'error');
    } finally {
      if (isStillAssistantTab()) renderAssistantTab(containerEl, { showToast });
    }
  });

  // ---------- 绑定副 AI 调试台事件 ----------
  containerEl.querySelector('#hm-dbg-input')?.addEventListener('input', (e) => {
    debugSampleText = e.target.value;
  });

  containerEl.querySelector('#hm-dbg-grab')?.addEventListener('click', () => {
    const grabbed = grabLatestChatMessageText();
    if (!grabbed) {
      showToast('当前聊天里没有抓到可用的正文消息', 'info');
      return;
    }
    debugSampleText = grabbed;
    renderAssistantTab(containerEl, { showToast });
    showToast('已抓取最新一楼正文', 'success');
  });

  containerEl.querySelector('#hm-dbg-run')?.addEventListener('click', async () => {
    syncPendingInputs();
    const inputEl = containerEl.querySelector('#hm-dbg-input');
    debugSampleText = inputEl ? inputEl.value : debugSampleText;
    if (!debugSampleText.trim()) {
      showToast('请先输入或抓取一段测试正文', 'error');
      return;
    }
    debugRunning = true;
    debugResult = null;
    renderAssistantTab(containerEl, { showToast });
    try {
      const data = await generateTagWithAssistant(debugSampleText, null, cfg);
      debugResult = { ok: true, data };
      showToast('副 AI 调试试跑完成', 'success');
    } catch (err) {
      debugResult = { ok: false, error: err?.message || String(err) };
      showToast(debugResult.error, 'error');
    } finally {
      debugRunning = false;
      if (isStillAssistantTab()) renderAssistantTab(containerEl, { showToast });
    }
  });

  containerEl.querySelector('#hm-dbg-copy')?.addEventListener('click', async () => {
    const text = debugResult?.data?.expandedPrompt || debugResult?.data?.tag || '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      showToast('已复制最终提示词', 'success');
    } catch {
      showToast('复制失败，请检查剪贴板权限', 'error');
    }
  });

  // ---------- 绑定世界书事件 ----------
  const renderWorldBookEntries = async () => {
    const listBox = containerEl.querySelector('#hm-wb-entries');
    const requestedBook = activeBookName;
    if (!listBox || !requestedBook) return;
    try {
      const entries = await loadWorldBookEntries(requestedBook);
      if (!listBox.isConnected || requestedBook !== activeBookName) return;
      activeBookEntries = entries;
      const q = wbSearchQuery.trim().toLowerCase();
      const filtered = q
        ? activeBookEntries.filter((e) => {
            const nameStr = String(e.title || e.comment || '').toLowerCase();
            return (
              nameStr.includes(q) ||
              e.keys.some((k) => String(k).toLowerCase().includes(q)) ||
              String(e.content || '').toLowerCase().includes(q)
            );
          })
        : activeBookEntries;

      if (filtered.length === 0) {
        listBox.innerHTML = `<div class="hm-empty" style="padding:12px;">没有找到匹配的世界书条目</div>`;
        return;
      }

      const bookModes = wbCfg.selectedEntries[activeBookName] || (wbCfg.selectedEntries[activeBookName] = {});
      listBox.innerHTML = filtered
        .slice(0, 60)
        .map((entry) => {
          const mode = bookModes[entry.uid] || (entry.constant ? 'constant' : 'keyword');
          return `
            <div class="hm-wb-item">
              <div class="hm-wb-item-main">
                <div class="hm-wb-item-title">${escapeHtml(entry.title || entry.comment)}</div>
                <div class="hm-wb-item-keys">${escapeHtml(entry.keys.join(', ') || '无关键词')}</div>
              </div>
              <select class="hm-select hm-wb-mode" data-uid="${escapeHtml(entry.uid)}" style="width:104px;min-height:28px;font-size:11.5px;padding:0 6px;">
                <option value="off"${mode === 'off' ? ' selected' : ''}>关闭</option>
                <option value="keyword"${mode === 'keyword' ? ' selected' : ''}>关键词触发</option>
                <option value="constant"${mode === 'constant' ? ' selected' : ''}>常开</option>
              </select>
            </div>`;
        })
        .join('');

      listBox.querySelectorAll('.hm-wb-mode').forEach((sel) => {
        sel.addEventListener('change', (ev) => {
          bookModes[sel.dataset.uid] = ev.target.value;
          saveConfig('assistant');
        });
      });

      listBox.dataset.hmScrollKey = `wb_entries:${activeBookName}`;
      enhanceSelectDropdowns(listBox);
      bindScrollableMemory(listBox);
    } catch {
      listBox.innerHTML = `<div class="hm-empty" style="padding:12px;">读取世界书条目失败</div>`;
    }
  };

  containerEl.querySelector('#hm-wb-enabled')?.addEventListener('change', (e) => {
    wbCfg.enabled = e.target.checked;
    saveConfig('assistant');
  });

  containerEl.querySelector('#hm-wb-refresh')?.addEventListener('click', async () => {
    availableBooks = await getAvailableWorldBooks();
    if (!activeBookName && availableBooks[0]) activeBookName = availableBooks[0];
    renderAssistantTab(containerEl, { showToast });
    showToast(`已刷新世界书（共 ${availableBooks.length} 本）`, 'success');
  });

  containerEl.querySelectorAll('.hm-wb-book-chk').forEach((chk) => {
    chk.addEventListener('change', () => {
      if (chk.checked) wbCfg.selectedWorlds[chk.value] = true;
      else delete wbCfg.selectedWorlds[chk.value];
      saveConfig('assistant');
    });
  });

  containerEl.querySelector('#hm-wb-active')?.addEventListener('change', (e) => {
    activeBookName = e.target.value;
    renderWorldBookEntries();
  });

  containerEl.querySelector('#hm-wb-search')?.addEventListener('input', (e) => {
    wbSearchQuery = e.target.value;
    renderWorldBookEntries();
  });

  if (availableBooks.length > 0) {
    renderWorldBookEntries();
  }

  // ---------- 绑定正文清洗事件 ----------
  containerEl.querySelector('#hm-cl-enabled')?.addEventListener('change', (e) => {
    clCfg.enabled = e.target.checked;
    saveConfig('cleaner');
  });
  containerEl.querySelector('#hm-cl-html')?.addEventListener('change', (e) => {
    clCfg.stripHtml = e.target.checked;
    saveConfig('cleaner');
  });
  containerEl.querySelector('#hm-cl-code')?.addEventListener('change', (e) => {
    clCfg.stripCodeBlocks = e.target.checked;
    saveConfig('cleaner');
  });
  containerEl.querySelector('#hm-cl-img')?.addEventListener('change', (e) => {
    clCfg.ignoreExistingImageTags = e.target.checked;
    saveConfig('cleaner');
  });

  containerEl.querySelector('#hm-cl-reset-tags')?.addEventListener('click', () => {
    clCfg.stripTags = [...DEFAULT_STRIP_TAGS];
    saveConfig('cleaner');
    renderAssistantTab(containerEl, { showToast });
    showToast('已恢复默认思考链/状态栏剥离标签', 'success');
  });

  containerEl.querySelectorAll('[data-del-tag]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.delTag;
      clCfg.stripTags = stripTags.filter((t) => t !== target);
      saveConfig('cleaner');
      renderAssistantTab(containerEl, { showToast });
    });
  });

  containerEl.querySelector('#hm-cl-add-tag')?.addEventListener('click', () => {
    const inp = containerEl.querySelector('#hm-cl-new-tag');
    const clean = (inp.value || '').trim().replace(/^<|>$/g, '').replace(/[^a-zA-Z0-9_:-]/g, '');
    if (!clean) return showToast('请输入有效的标签名（如 think / status / memory）', 'error');
    if (!stripTags.includes(clean)) {
      clCfg.stripTags = [...stripTags, clean];
      saveConfig('cleaner');
      renderAssistantTab(containerEl, { showToast });
      showToast(`已添加剥离标签 <${clean}>`, 'success');
    }
  });

  // 发送前替换表
  containerEl.querySelector('#hm-cl-add-pre')?.addEventListener('click', () => {
    clCfg.preWordMap.push({ from: '', to: '', enabled: true });
    saveConfig('cleaner');
    renderAssistantTab(containerEl, { showToast });
  });
  containerEl.querySelectorAll('[data-pre-idx]').forEach((row) => {
    const i = Number(row.dataset.preIdx);
    const syncPreFrom = (e) => {
      if (clCfg.preWordMap[i]) {
        clCfg.preWordMap[i].from = e.target.value;
        saveConfig('cleaner');
      }
    };
    row.querySelector('.hm-pre-from')?.addEventListener('input', syncPreFrom);
    row.querySelector('.hm-pre-from')?.addEventListener('change', syncPreFrom);
    const syncPreTo = (e) => {
      if (clCfg.preWordMap[i]) {
        clCfg.preWordMap[i].to = e.target.value;
        saveConfig('cleaner');
      }
    };
    row.querySelector('.hm-pre-to')?.addEventListener('input', syncPreTo);
    row.querySelector('.hm-pre-to')?.addEventListener('change', syncPreTo);
    row.querySelector('[data-del-pre]')?.addEventListener('click', () => {
      clCfg.preWordMap.splice(i, 1);
      saveConfig('cleaner');
      renderAssistantTab(containerEl, { showToast });
    });
  });

  // 返回后替换表
  containerEl.querySelector('#hm-cl-add-post')?.addEventListener('click', () => {
    clCfg.postWordMap.push({ from: '', to: '', enabled: true });
    saveConfig('cleaner');
    renderAssistantTab(containerEl, { showToast });
  });
  containerEl.querySelectorAll('[data-post-idx]').forEach((row) => {
    const i = Number(row.dataset.postIdx);
    const syncPostFrom = (e) => {
      if (clCfg.postWordMap[i]) {
        clCfg.postWordMap[i].from = e.target.value;
        saveConfig('cleaner');
      }
    };
    row.querySelector('.hm-post-from')?.addEventListener('input', syncPostFrom);
    row.querySelector('.hm-post-from')?.addEventListener('change', syncPostFrom);
    const syncPostTo = (e) => {
      if (clCfg.postWordMap[i]) {
        clCfg.postWordMap[i].to = e.target.value;
        saveConfig('cleaner');
      }
    };
    row.querySelector('.hm-post-to')?.addEventListener('input', syncPostTo);
    row.querySelector('.hm-post-to')?.addEventListener('change', syncPostTo);
    row.querySelector('[data-del-post]')?.addEventListener('click', () => {
      clCfg.postWordMap.splice(i, 1);
      saveConfig('cleaner');
      renderAssistantTab(containerEl, { showToast });
    });
  });

  // 高级自定义正则
  containerEl.querySelector('#hm-cl-add-regex')?.addEventListener('click', () => {
    clCfg.regexEnabled = true;
    clCfg.regexRules.push({ pattern: '', replacement: '', flags: 'g', enabled: true });
    saveConfig('cleaner');
    renderAssistantTab(containerEl, { showToast });
  });
  containerEl.querySelectorAll('[data-reg-idx]').forEach((row) => {
    const i = Number(row.dataset.regIdx);
    const syncRegPat = (e) => {
      if (clCfg.regexRules[i]) {
        clCfg.regexEnabled = true;
        clCfg.regexRules[i].pattern = e.target.value;
        saveConfig('cleaner');
      }
    };
    row.querySelector('.hm-reg-pat')?.addEventListener('input', syncRegPat);
    row.querySelector('.hm-reg-pat')?.addEventListener('change', syncRegPat);
    const syncRegRep = (e) => {
      if (clCfg.regexRules[i]) {
        clCfg.regexEnabled = true;
        clCfg.regexRules[i].replacement = e.target.value;
        saveConfig('cleaner');
      }
    };
    row.querySelector('.hm-reg-rep')?.addEventListener('input', syncRegRep);
    row.querySelector('.hm-reg-rep')?.addEventListener('change', syncRegRep);
    row.querySelector('[data-del-reg]')?.addEventListener('click', () => {
      clCfg.regexRules.splice(i, 1);
      saveConfig('cleaner');
      renderAssistantTab(containerEl, { showToast });
    });
  });

  // 实时清洗测试
  containerEl.querySelector('#hm-cl-sample')?.addEventListener('input', (e) => {
    cleanerSampleInput = e.target.value;
  });
  containerEl.querySelector('#hm-cl-run-test')?.addEventListener('click', () => {
    cleanerPreviewOutput = cleanTextForAssistant(cleanerSampleInput, cfg) || '（清洗后为空）';
    renderAssistantTab(containerEl, { showToast });
  });

  bindCollapsibleSections(containerEl);
    },
    scrollKey
  );
}
