/**
 * 「绘梦」Page 6：副 AI 写词 + 酒馆世界书联动 + 正文清洗引擎
 */

import { getConfig, saveConfig } from '../../core/config.js';
import {
  DEFAULT_ASSISTANT_PROMPT,
  fetchAssistantModels,
  testAssistantConnection,
  getAvailableWorldBooks,
  loadWorldBookEntries,
} from '../../core/assistant.js';
import {
  DEFAULT_STRIP_TAGS,
  getConfiguredStripTags,
  cleanTextForAssistant,
} from '../../core/cleaner.js';
import { renderHelpBtn } from '../helpTip.js';
import { bindCollapsibleSections } from '../collapsible.js';

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

let assistantKeyVisible = false;
let fetchedModels = [];
let assistantConnResult = null; // { ok, text }
let availableBooks = [];
let activeBookName = '';
let activeBookEntries = [];
let wbSearchQuery = '';
let cleanerSampleInput =
  '<thinking>这里面有 image###should_ignore### 思考内容</thinking>\n<status>体力: 95/100</status>\n夜雨敲打着咖啡馆的落地窗，林晚把伞靠在桌边，轻轻抿了一口热拿铁。';
let cleanerPreviewOutput = '';

export function renderAssistantTab(containerEl, { showToast = () => {} } = {}) {
  const cfg = getConfig();
  const aCfg = cfg.assistant;
  const wbCfg = aCfg.worldBooks || (aCfg.worldBooks = { enabled: false, selectedBooks: [], entryModes: {} });
  const clCfg = cfg.cleaner;
  const stripTags = getConfiguredStripTags(cfg);

  if (availableBooks.length === 0) {
    availableBooks = getAvailableWorldBooks();
    if (!activeBookName && availableBooks.length > 0) {
      activeBookName = wbCfg.selectedBooks[0] || availableBooks[0];
    }
  }

  containerEl.innerHTML = `
    <div class="hm-page-head">
      <h2 class="hm-page-title">副 AI 与清洗</h2>
      <p class="hm-page-desc">用独立轻量文本模型帮主 AI 写画图词、联动酒馆世界书，并在同层/非同层自动挡掉思考链与状态栏杂项。</p>
    </div>

    <!-- 模块 1：副 AI 接口配置 -->
    <section class="hm-section" data-sec-id="ai_api" data-sec-summary="${escapeHtml(aCfg.model || '未配置模型')}">
      <div class="hm-section-head">
        <h3 class="hm-section-title">
          副 AI 写词接口（OpenAI 兼容）
          ${renderHelpBtn(
            '支持任意 OpenAI 兼容中转站、DeepSeek、硅基流动、本地 Ollama 等。\n用于「非同层出图」自动读正文写英文提示词，以及「局部重绘」里把中文修改需求转成英文词。\n点数消耗：不消耗 NovelAI 点数（0 Anlas），仅消耗你这里填写的文本大模型 API 自身 Token 额度。',
            '副 AI 写词与费用说明'
          )}
        </h3>
      </div>

      <div class="hm-field">
        <label class="hm-label" for="hm-ai-url">接口地址（Base URL）</label>
        <input class="hm-input" id="hm-ai-url" value="${escapeHtml(aCfg.apiUrl)}" placeholder="https://api.openai.com/v1" />
      </div>

      <div class="hm-field">
        <label class="hm-label" for="hm-ai-key">API Key</label>
        <div class="hm-input-row">
          <input class="hm-input" id="hm-ai-key" type="${assistantKeyVisible ? 'text' : 'password'}" value="${escapeHtml(aCfg.apiKey)}" placeholder="sk-..." autocomplete="off" />
          <button type="button" class="hm-btn hm-btn-sm" id="hm-ai-toggle-key">${assistantKeyVisible ? '隐藏' : '显示'}</button>
        </div>
      </div>

      <div class="hm-field">
        <label class="hm-label" for="hm-ai-model">模型名称</label>
        <div class="hm-input-row">
          <input class="hm-input" id="hm-ai-model" value="${escapeHtml(aCfg.model)}" placeholder="如：gpt-4o-mini / deepseek-chat" />
          <button type="button" class="hm-btn hm-btn-sm" id="hm-ai-fetch-models">拉取列表</button>
        </div>
        ${
          fetchedModels.length > 0
            ? `<select class="hm-select" id="hm-ai-model-pick" style="margin-top:6px;">
                 <option value="">-- 从已拉取的 ${fetchedModels.length} 个模型中选择 --</option>
                 ${fetchedModels
                   .map((m) => `<option value="${escapeHtml(m)}"${m === aCfg.model ? ' selected' : ''}>${escapeHtml(m)}</option>`)
                   .join('')}
               </select>`
            : ''
        }
      </div>

      <div class="hm-grid-2">
        <div class="hm-field">
          <label class="hm-label" for="hm-ai-ctx">读取最近几楼上下文</label>
          <input class="hm-input" id="hm-ai-ctx" type="number" min="1" max="12" value="${aCfg.contextFloors || 3}" />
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

      <div class="hm-toggle-row" style="margin-top:10px;">
        <div class="hm-toggle-text">
          <label class="hm-toggle-title" for="hm-ai-auto">非同层模式下收到新回复自动配图</label>
          <span class="hm-toggle-desc">需在「总控」将出图模式切换为「副 AI 非同层出图」后生效</span>
        </div>
        <label class="hm-switch">
          <input type="checkbox" id="hm-ai-auto" ${aCfg.autoWriteOnMessage ? 'checked' : ''} />
          <span class="hm-switch-track"></span>
        </label>
      </div>

      <div class="hm-field" style="margin-top:10px;">
        <div class="hm-section-head" style="margin-bottom:6px;">
          <label class="hm-label" for="hm-ai-sys" style="margin:0;">写词指令模板</label>
          <button type="button" class="hm-btn hm-btn-sm" id="hm-ai-reset-sys">恢复默认模板</button>
        </div>
        <textarea class="hm-textarea" id="hm-ai-sys" rows="4">${escapeHtml(aCfg.systemPrompt || DEFAULT_ASSISTANT_PROMPT)}</textarea>
      </div>
    </section>

    <!-- 模块 2：酒馆世界书联动 -->
    <section class="hm-section" data-sec-id="ai_worldbook" data-sec-summary="${wbCfg.enabled ? '已开启' : '未开启'}">
      <div class="hm-section-head">
        <h3 class="hm-section-title">
          酒馆世界书联动
          ${renderHelpBtn(
            '勾选要给副 AI 参考的世界书和条目，帮副 AI 准确理解世界观、服装与场景设定。\n点数消耗：0 NovelAI 点数（仅随副 AI 上下文发送）。',
            '世界书联动说明'
          )}
        </h3>
        <button type="button" class="hm-btn hm-btn-sm" id="hm-wb-refresh">刷新列表</button>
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
          ? `<div class="hm-notice" style="margin-top:8px;">当前未读取到酒馆世界书（在 SillyTavern 内打开会自动列出全部世界书）。</div>`
          : `
        <div class="hm-field" style="margin-top:10px;">
          <span class="hm-label">勾选要启用的世界书</span>
          <div style="display:flex;flex-wrap:wrap;gap:8px;">
            ${availableBooks
              .map((name) => {
                const checked = (wbCfg.selectedBooks || []).includes(name);
                return `
                  <label style="display:inline-flex;align-items:center;gap:5px;font-size:12.5px;padding:4px 8px;border-radius:8px;border:1px solid var(--hm-border);background:var(--hm-surface-alt);cursor:pointer;">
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

        <div class="hm-wb-list" id="hm-wb-entries">
          <div class="hm-empty" style="padding:12px;">正在加载条目...</div>
        </div>
      `
      }
    </section>

    <!-- 模块 3：正文清洗引擎 -->
    <section class="hm-section" data-sec-id="ai_cleaner" data-sec-summary="${clCfg.enabled !== false ? '已开启' : '已关闭'}">
      <div class="hm-section-head">
        <h3 class="hm-section-title">
          正文清洗与防误抓
          ${renderHelpBtn(
            '同层出图时自动跳过思考链（<think>/<thinking>）与状态栏（<status>）防止误抓出图；非同层发给副 AI 前自动剥离 HTML 美化代码与代码块。\n点数消耗：0 点数（纯本地规则清洗）。',
            '正文清洗说明'
          )}
        </h3>
        <button type="button" class="hm-btn hm-btn-sm" id="hm-cl-reset-tags">恢复默认标签</button>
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
          <button type="button" class="hm-btn hm-btn-sm" id="hm-cl-add-tag">添加</button>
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
            <input type="checkbox" id="hm-cl-img" ${clCfg.stripExistingImageTags !== false ? 'checked' : ''} />
            <span class="hm-switch-track"></span>
          </label>
        </div>
      </div>

      <!-- 发送前词替换 -->
      <div class="hm-field" style="margin-top:12px;">
        <div class="hm-section-head" style="margin-bottom:6px;">
          <span class="hm-label" style="margin:0;">发给副 AI 前替换词</span>
          <button type="button" class="hm-btn hm-btn-sm" id="hm-cl-add-pre">+ 加一条</button>
        </div>
        <div class="hm-rep-list">
          ${
            (clCfg.preWordReplacements || []).length === 0
              ? `<div class="hm-hint">暂无规则（可用于把易触发审核的词换成温和表达）。</div>`
              : clCfg.preWordReplacements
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
          <button type="button" class="hm-btn hm-btn-sm" id="hm-cl-add-post">+ 加一条</button>
        </div>
        <div class="hm-rep-list">
          ${
            (clCfg.postWordReplacements || []).length === 0
              ? `<div class="hm-hint">暂无规则（可用于清理副 AI 爱带的废词）。</div>`
              : clCfg.postWordReplacements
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
            <button type="button" class="hm-btn hm-btn-sm" id="hm-cl-add-regex">+ 加正则</button>
          </div>
          <div class="hm-rep-list">
            ${
              (clCfg.advancedPreRegex || []).length === 0
                ? `<div class="hm-hint">点击「+ 加正则」添加高级规则，正则报错时会自动跳过不影响使用。</div>`
                : clCfg.advancedPreRegex
                    .map(
                      (r, i) => `
                  <div class="hm-rep-row" data-reg-idx="${i}">
                    <input class="hm-input hm-mono hm-reg-pat" value="${escapeHtml(r.pattern)}" placeholder="正则如 \\[.*?\\]" />
                    <span class="hm-rep-arrow">→</span>
                    <input class="hm-input hm-mono hm-reg-rep" value="${escapeHtml(r.replace)}" placeholder="替换为" />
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
          <button type="button" class="hm-btn hm-btn-sm" id="hm-cl-run-test">测试清洗效果</button>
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

  // ---------- 绑定副 AI 事件 ----------
  containerEl.querySelector('#hm-ai-url').addEventListener('change', (e) => {
    aCfg.apiUrl = e.target.value.trim();
    saveConfig('assistant');
  });
  containerEl.querySelector('#hm-ai-key').addEventListener('change', (e) => {
    aCfg.apiKey = e.target.value.trim();
    saveConfig('assistant');
  });
  containerEl.querySelector('#hm-ai-toggle-key').addEventListener('click', () => {
    assistantKeyVisible = !assistantKeyVisible;
    renderAssistantTab(containerEl, { showToast });
  });
  containerEl.querySelector('#hm-ai-model').addEventListener('change', (e) => {
    aCfg.model = e.target.value.trim();
    saveConfig('assistant');
  });
  containerEl.querySelector('#hm-ai-model-pick')?.addEventListener('change', (e) => {
    if (e.target.value) {
      aCfg.model = e.target.value;
      saveConfig('assistant');
      renderAssistantTab(containerEl, { showToast });
    }
  });
  containerEl.querySelector('#hm-ai-ctx').addEventListener('change', (e) => {
    aCfg.contextFloors = Math.min(12, Math.max(1, parseInt(e.target.value, 10) || 3));
    saveConfig('assistant');
  });
  containerEl.querySelector('#hm-ai-auto').addEventListener('change', (e) => {
    aCfg.autoWriteOnMessage = e.target.checked;
    saveConfig('assistant');
  });
  containerEl.querySelector('#hm-ai-sys').addEventListener('change', (e) => {
    aCfg.systemPrompt = e.target.value;
    saveConfig('assistant');
  });
  containerEl.querySelector('#hm-ai-reset-sys').addEventListener('click', () => {
    aCfg.systemPrompt = DEFAULT_ASSISTANT_PROMPT;
    saveConfig('assistant');
    renderAssistantTab(containerEl, { showToast });
    showToast('已恢复默认写词指令模板', 'success');
  });

  containerEl.querySelector('#hm-ai-fetch-models').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '拉取中...';
    try {
      fetchedModels = await fetchAssistantModels(cfg);
      showToast(`拉取成功，共 ${fetchedModels.length} 个模型`, 'success');
    } catch (err) {
      showToast(err?.message || '拉取模型失败', 'error');
    } finally {
      renderAssistantTab(containerEl, { showToast });
    }
  });

  containerEl.querySelector('#hm-ai-test').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '测试中...';
    try {
      const res = await testAssistantConnection(cfg);
      assistantConnResult = { ok: true, text: `连接成功（${res.model}）：${res.reply}` };
      showToast('副 AI 连接正常', 'success');
    } catch (err) {
      assistantConnResult = { ok: false, text: err?.message || '连接测试失败' };
      showToast(assistantConnResult.text, 'error');
    } finally {
      renderAssistantTab(containerEl, { showToast });
    }
  });

  // ---------- 绑定世界书事件 ----------
  const renderWorldBookEntries = async () => {
    const listBox = containerEl.querySelector('#hm-wb-entries');
    if (!listBox || !activeBookName) return;
    try {
      activeBookEntries = await loadWorldBookEntries(activeBookName);
      const q = wbSearchQuery.trim().toLowerCase();
      const filtered = q
        ? activeBookEntries.filter(
            (e) =>
              e.comment.toLowerCase().includes(q) ||
              e.keys.some((k) => k.toLowerCase().includes(q)) ||
              e.content.toLowerCase().includes(q)
          )
        : activeBookEntries;

      if (filtered.length === 0) {
        listBox.innerHTML = `<div class="hm-empty" style="padding:12px;">没有找到匹配的世界书条目</div>`;
        return;
      }

      const bookModes = wbCfg.entryModes[activeBookName] || (wbCfg.entryModes[activeBookName] = {});
      listBox.innerHTML = filtered
        .slice(0, 60)
        .map((entry) => {
          const mode = bookModes[entry.uid] || (entry.constant ? 'constant' : 'keyword');
          return `
            <div class="hm-wb-item">
              <div class="hm-wb-item-main">
                <div class="hm-wb-item-title">${escapeHtml(entry.comment)}</div>
                <div class="hm-wb-item-keys">${escapeHtml(entry.keys.join(', ') || '无关键词')}</div>
              </div>
              <select class="hm-select hm-wb-mode" data-uid="${escapeHtml(entry.uid)}" style="width:112px;min-height:30px;font-size:12px;padding:0 6px;">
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
    } catch {
      listBox.innerHTML = `<div class="hm-empty" style="padding:12px;">读取世界书条目失败</div>`;
    }
  };

  containerEl.querySelector('#hm-wb-enabled').addEventListener('change', (e) => {
    wbCfg.enabled = e.target.checked;
    saveConfig('assistant');
  });

  containerEl.querySelector('#hm-wb-refresh').addEventListener('click', () => {
    availableBooks = getAvailableWorldBooks();
    if (!activeBookName && availableBooks[0]) activeBookName = availableBooks[0];
    renderAssistantTab(containerEl, { showToast });
    showToast(`已刷新世界书（共 ${availableBooks.length} 本）`, 'success');
  });

  containerEl.querySelectorAll('.hm-wb-book-chk').forEach((chk) => {
    chk.addEventListener('change', () => {
      const set = new Set(wbCfg.selectedBooks || []);
      if (chk.checked) set.add(chk.value);
      else set.delete(chk.value);
      wbCfg.selectedBooks = Array.from(set);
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
  containerEl.querySelector('#hm-cl-enabled').addEventListener('change', (e) => {
    clCfg.enabled = e.target.checked;
    saveConfig('cleaner');
  });
  containerEl.querySelector('#hm-cl-html').addEventListener('change', (e) => {
    clCfg.stripHtml = e.target.checked;
    saveConfig('cleaner');
  });
  containerEl.querySelector('#hm-cl-code').addEventListener('change', (e) => {
    clCfg.stripCodeBlocks = e.target.checked;
    saveConfig('cleaner');
  });
  containerEl.querySelector('#hm-cl-img').addEventListener('change', (e) => {
    clCfg.stripExistingImageTags = e.target.checked;
    saveConfig('cleaner');
  });

  containerEl.querySelector('#hm-cl-reset-tags').addEventListener('click', () => {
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

  containerEl.querySelector('#hm-cl-add-tag').addEventListener('click', () => {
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
  containerEl.querySelector('#hm-cl-add-pre').addEventListener('click', () => {
    if (!Array.isArray(clCfg.preWordReplacements)) clCfg.preWordReplacements = [];
    clCfg.preWordReplacements.push({ from: '', to: '', enabled: true });
    saveConfig('cleaner');
    renderAssistantTab(containerEl, { showToast });
  });
  containerEl.querySelectorAll('[data-pre-idx]').forEach((row) => {
    const i = Number(row.dataset.preIdx);
    row.querySelector('.hm-pre-from')?.addEventListener('change', (e) => {
      clCfg.preWordReplacements[i].from = e.target.value;
      saveConfig('cleaner');
    });
    row.querySelector('.hm-pre-to')?.addEventListener('change', (e) => {
      clCfg.preWordReplacements[i].to = e.target.value;
      saveConfig('cleaner');
    });
    row.querySelector('[data-del-pre]')?.addEventListener('click', () => {
      clCfg.preWordReplacements.splice(i, 1);
      saveConfig('cleaner');
      renderAssistantTab(containerEl, { showToast });
    });
  });

  // 返回后替换表
  containerEl.querySelector('#hm-cl-add-post').addEventListener('click', () => {
    if (!Array.isArray(clCfg.postWordReplacements)) clCfg.postWordReplacements = [];
    clCfg.postWordReplacements.push({ from: '', to: '', enabled: true });
    saveConfig('cleaner');
    renderAssistantTab(containerEl, { showToast });
  });
  containerEl.querySelectorAll('[data-post-idx]').forEach((row) => {
    const i = Number(row.dataset.postIdx);
    row.querySelector('.hm-post-from')?.addEventListener('change', (e) => {
      clCfg.postWordReplacements[i].from = e.target.value;
      saveConfig('cleaner');
    });
    row.querySelector('.hm-post-to')?.addEventListener('change', (e) => {
      clCfg.postWordReplacements[i].to = e.target.value;
      saveConfig('cleaner');
    });
    row.querySelector('[data-del-post]')?.addEventListener('click', () => {
      clCfg.postWordReplacements.splice(i, 1);
      saveConfig('cleaner');
      renderAssistantTab(containerEl, { showToast });
    });
  });

  // 高级自定义正则
  containerEl.querySelector('#hm-cl-add-regex').addEventListener('click', () => {
    if (!Array.isArray(clCfg.advancedPreRegex)) clCfg.advancedPreRegex = [];
    clCfg.advancedPreRegex.push({ pattern: '', replace: '', flags: 'g', enabled: true });
    saveConfig('cleaner');
    renderAssistantTab(containerEl, { showToast });
  });
  containerEl.querySelectorAll('[data-reg-idx]').forEach((row) => {
    const i = Number(row.dataset.regIdx);
    row.querySelector('.hm-reg-pat')?.addEventListener('change', (e) => {
      clCfg.advancedPreRegex[i].pattern = e.target.value;
      saveConfig('cleaner');
    });
    row.querySelector('.hm-reg-rep')?.addEventListener('change', (e) => {
      clCfg.advancedPreRegex[i].replace = e.target.value;
      saveConfig('cleaner');
    });
    row.querySelector('[data-del-reg]')?.addEventListener('click', () => {
      clCfg.advancedPreRegex.splice(i, 1);
      saveConfig('cleaner');
      renderAssistantTab(containerEl, { showToast });
    });
  });

  // 实时清洗测试
  containerEl.querySelector('#hm-cl-sample').addEventListener('input', (e) => {
    cleanerSampleInput = e.target.value;
  });
  containerEl.querySelector('#hm-cl-run-test').addEventListener('click', () => {
    cleanerPreviewOutput = cleanTextForAssistant(cleanerSampleInput, cfg) || '（清洗后为空）';
    renderAssistantTab(containerEl, { showToast });
  });

  bindCollapsibleSections(containerEl);
}
