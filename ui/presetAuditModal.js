/**
 * 「绘梦」画风预设串体检与 AI 整理助手弹窗
 * - 标签页 1「全库快速体检」（纯本地 0 消耗，毫秒级扫描全库 160+ 套预设）：
 *   - 检测语法错误（括号不闭合 / 奇数 :: 权重 / 全角标点 / 多余逗号）、单条重复、正反冲突、专属 Vibe 断链
 *   - 检测跨预设完全重复组与高度相似预设对，支持一键查看切换、删除多余副本、单套或批量本地安全清洗
 * - 标签页 2「AI 预设整理助手」（复用「副 AI 与清洗」已配好的酒馆当前 API / Gemini / OpenAI）：
 *   - 单套画风深度纠错、去重、剥离混入人物/服装污染词，展示修改前后对比，一键「填入草稿试画」（不直接覆盖原预设）
 *   - 全库整理问答：结合体检报告向 AI 询问归类分组或合并精简建议
 */

import {
  getConfig,
  saveConfig,
  deletePresetBaseline,
  commitPresetSnapshot,
} from '../core/config.js';
import { deleteConfigImage } from '../core/references.js';
import {
  auditAllStylePresets,
  localCleanStylePreset,
  analyzeStylePresetWithAI,
  askPresetLibraryAssistantWithAI,
} from '../core/presetAuditor.js';
import { getAssistantProvider, getActiveAssistantModel } from '../core/assistant.js';
import { showToast } from './toast.js';
import { syncHuimengTheme } from './themeSync.js';
import { shieldOverlayElement } from './overlayShield.js';
import { enhanceDropdowns, bindScrollableMemory, closeActiveDropdown } from './dropdownMemory.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getProviderLabel(provider) {
  if (provider === 'st_current') return '复用酒馆当前 API';
  if (provider === 'gemini') return 'Google AI Studio';
  return 'OpenAI 兼容';
}

export function openPresetAuditModal({
  focusStyleName = '',
  onAppliedToDraft = null,
  onSwitchStyle = null,
  onDataChanged = null,
} = {}) {
  const existing = document.getElementById('huimeng-preset-audit-modal');
  if (existing) existing.remove();

  const cfg = getConfig();
  const modal = document.createElement('div');
  modal.id = 'huimeng-preset-audit-modal';
  modal.className = 'hm-modal-backdrop';

  let activeTab = 'scan'; // 'scan' | 'ai'
  let scanFilter = 'all'; // 'all' | 'errors' | 'dupes' | 'similar' | 'empty'
  let selectedAiStyle =
    focusStyleName && cfg.styles?.presets?.[focusStyleName]
      ? focusStyleName
      : cfg.styles?.activePresetId || Object.keys(cfg.styles?.presets || {})[0] || '';
  let aiGoalText = '';
  let aiSingleLoading = false;
  let aiSingleResult = null; // { styleName, summary, issues, fixedPrompt, fixedPromptEnd, negativePrompt, provider, model }
  let aiSingleError = '';
  let aiAskText = '';
  let aiAskLoading = false;
  let aiAskReply = '';
  let aiAskError = '';
  let pendingDeleteName = '';

  const renderInner = () => {
    const curCfg = getConfig();
    const presets = curCfg.styles?.presets || {};
    const allNames = Object.keys(presets);
    if (!presets[selectedAiStyle] && allNames.length > 0) {
      selectedAiStyle = allNames[0];
    }

    const report = auditAllStylePresets(curCfg);
    const providerLabel = getProviderLabel(getAssistantProvider(curCfg));
    const activeModel = getActiveAssistantModel(curCfg) || '未选择模型';

    const scanBodyHtml = (() => {
      const statsHtml = `
        <div class="hm-audit-stats">
          <div class="hm-audit-stat">
            <span class="hm-audit-stat-num">${report.totalCount}</span>
            <span class="hm-audit-stat-lbl">画风总数</span>
          </div>
          <div class="hm-audit-stat${report.issuePresets.length > 0 ? ' is-warn' : ' is-ok'}">
            <span class="hm-audit-stat-num">${report.issuePresets.length}</span>
            <span class="hm-audit-stat-lbl">含问题预设</span>
          </div>
          <div class="hm-audit-stat${report.exactDuplicateGroups.length > 0 ? ' is-warn' : ''}">
            <span class="hm-audit-stat-num">${report.exactDuplicateGroups.length}</span>
            <span class="hm-audit-stat-lbl">完全重复组</span>
          </div>
          <div class="hm-audit-stat${report.similarPairs.length > 0 ? ' is-warn' : ''}">
            <span class="hm-audit-stat-num">${report.similarPairs.length}</span>
            <span class="hm-audit-stat-lbl">高度相似对</span>
          </div>
          <div class="hm-audit-stat">
            <span class="hm-audit-stat-num">${report.missingPreviewCount}</span>
            <span class="hm-audit-stat-lbl">暂无预览图</span>
          </div>
        </div>
      `;

      const toolbarHtml = `
        <div class="hm-audit-toolbar">
          <div class="hm-style-group-pills" style="margin-bottom:0;">
            <button type="button" class="hm-style-group-pill${scanFilter === 'all' ? ' is-active' : ''}" data-sf="all">全部发现</button>
            <button type="button" class="hm-style-group-pill${scanFilter === 'errors' ? ' is-active' : ''}" data-sf="errors">语法/重复/冲突（${report.issuePresets.length}）</button>
            <button type="button" class="hm-style-group-pill${scanFilter === 'dupes' ? ' is-active' : ''}" data-sf="dupes">完全重复（${report.exactDuplicateGroups.length}）</button>
            <button type="button" class="hm-style-group-pill${scanFilter === 'similar' ? ' is-active' : ''}" data-sf="similar">高度相似（${report.similarPairs.length}）</button>
            <button type="button" class="hm-style-group-pill${scanFilter === 'empty' ? ' is-active' : ''}" data-sf="empty">空预设（${report.emptyPresets.length}）</button>
          </div>
          <div class="hm-btn-group">
            ${
              report.autoFixablePresets.length > 0
                ? `<button type="button" class="hm-btn hm-btn-sm hm-btn-primary" id="hm-pa-clean-all" title="对全部存在重复标签、全角标点或多余空逗号的画风执行本地无损清洗并保存">一键本地清洗全部（${report.autoFixablePresets.length}）</button>`
                : ''
            }
          </div>
        </div>
      `;

      const blocks = [];

      // 1. 完全重复组
      if (scanFilter === 'all' || scanFilter === 'dupes') {
        if (report.exactDuplicateGroups.length > 0) {
          blocks.push(`
            <div class="hm-audit-section">
              <div class="hm-audit-sec-title">完全重复的画风预设（正/后/负面词完全一致）</div>
              <div class="hm-audit-list">
                ${report.exactDuplicateGroups
                  .map(
                    (grp) => `
                    <div class="hm-audit-item">
                      <div class="hm-audit-item-head">
                        <span class="hm-audit-badge is-warn">完全相同 × ${grp.length}</span>
                        <span class="hm-audit-item-title">${grp.map((n) => `「${escapeHtml(n)}」`).join(' = ')}</span>
                      </div>
                      <div class="hm-audit-chip-ops">
                        ${grp
                          .map((n, idx) => {
                            const isActive = n === curCfg.styles.activePresetId;
                            const isConfirmDel = pendingDeleteName === n;
                            return `
                              <div class="hm-audit-dup-row">
                                <span class="hm-audit-dup-name" title="${escapeHtml(n)}">${escapeHtml(n)}${isActive ? '（当前）' : ''}${idx === 0 ? ' · 建议保留' : ''}</span>
                                <div class="hm-btn-group">
                                  <button type="button" class="hm-btn hm-btn-xs hm-pa-goto" data-sname="${escapeHtml(n)}">切换查看</button>
                                  ${
                                    allNames.length > 1
                                      ? isConfirmDel
                                        ? `<button type="button" class="hm-btn hm-btn-xs hm-btn-danger hm-pa-del-confirm" data-sname="${escapeHtml(n)}">确认删除</button>
                                           <button type="button" class="hm-btn hm-btn-xs hm-pa-del-cancel">取消</button>`
                                        : `<button type="button" class="hm-btn hm-btn-xs hm-btn-danger hm-pa-del-ask" data-sname="${escapeHtml(n)}">删除</button>`
                                      : ''
                                  }
                                </div>
                              </div>`;
                          })
                          .join('')}
                      </div>
                    </div>`
                  )
                  .join('')}
              </div>
            </div>
          `);
        } else if (scanFilter === 'dupes') {
          blocks.push(`<div class="hm-notice">太棒了，当前没有完全重复的画风预设。</div>`);
        }
      }

      // 2. 高度相似预设对
      if (scanFilter === 'all' || scanFilter === 'similar') {
        if (report.similarPairs.length > 0) {
          blocks.push(`
            <div class="hm-audit-section">
              <div class="hm-audit-sec-title">高度相似预设对（正面标签重合度 ≥ 78%）</div>
              <div class="hm-audit-list">
                ${report.similarPairs
                  .map(
                    (pair) => `
                    <div class="hm-audit-item">
                      <div class="hm-audit-item-head">
                        <span class="hm-audit-badge is-info">重合 ${pair.similarity}%</span>
                        <span class="hm-audit-item-title">「${escapeHtml(pair.a)}」 ≈ 「${escapeHtml(pair.b)}」</span>
                        <div class="hm-btn-group" style="margin-left:auto;">
                          <button type="button" class="hm-btn hm-btn-xs hm-pa-goto" data-sname="${escapeHtml(pair.a)}">看前者</button>
                          <button type="button" class="hm-btn hm-btn-xs hm-pa-goto" data-sname="${escapeHtml(pair.b)}">看后者</button>
                        </div>
                      </div>
                      <div class="hm-audit-diff-line">
                        ${pair.onlyA.length ? `<span>仅「${escapeHtml(pair.a)}」有：${escapeHtml(pair.onlyA.join(', '))}</span>` : ''}
                        ${pair.onlyB.length ? `<span>仅「${escapeHtml(pair.b)}」有：${escapeHtml(pair.onlyB.join(', '))}</span>` : ''}
                      </div>
                    </div>`
                  )
                  .join('')}
              </div>
            </div>
          `);
        } else if (scanFilter === 'similar') {
          blocks.push(`<div class="hm-notice">未发现重合度 ≥ 78% 的高度相似画风预设。</div>`);
        }
      }

      // 3. 单条语法 / 重复 / 冲突 / 断链问题
      if (scanFilter === 'all' || scanFilter === 'errors') {
        const list = report.issuePresets.filter((it) =>
          scanFilter === 'errors' ? true : !it.isEmpty || it.issues.some((x) => x.code !== 'empty_preset')
        );
        if (list.length > 0) {
          blocks.push(`
            <div class="hm-audit-section">
              <div class="hm-audit-sec-title">语法错误、重复词与冲突明细（${list.length} 套）</div>
              <div class="hm-audit-list">
                ${list
                  .map(
                    (it) => `
                    <div class="hm-audit-item">
                      <div class="hm-audit-item-head">
                        <span class="hm-audit-badge ${it.errorCount > 0 ? 'is-err' : it.warnCount > 0 ? 'is-warn' : 'is-info'}">
                          ${it.errorCount > 0 ? `${it.errorCount} 错误` : it.warnCount > 0 ? `${it.warnCount} 警告` : `${it.infoCount} 提示`}
                        </span>
                        <span class="hm-audit-item-title">${escapeHtml(it.name)}</span>
                        <span class="hm-hint">[${escapeHtml(it.group)}]</span>
                        <div class="hm-btn-group" style="margin-left:auto;">
                          ${
                            it.hasAutoFixable
                              ? `<button type="button" class="hm-btn hm-btn-xs hm-btn-primary hm-pa-clean-one" data-sname="${escapeHtml(it.name)}">本地清洗</button>`
                              : ''
                          }
                          <button type="button" class="hm-btn hm-btn-xs hm-pa-send-ai" data-sname="${escapeHtml(it.name)}">AI 整理</button>
                          <button type="button" class="hm-btn hm-btn-xs hm-pa-goto" data-sname="${escapeHtml(it.name)}">定位编辑</button>
                        </div>
                      </div>
                      <ul class="hm-audit-issue-ul">
                        ${it.issues
                          .map(
                            (iss) => `
                            <li class="is-${iss.severity}">
                              <strong>[${escapeHtml(iss.fieldLabel)}]</strong> ${escapeHtml(iss.detail)}
                            </li>`
                          )
                          .join('')}
                      </ul>
                    </div>`
                  )
                  .join('')}
              </div>
            </div>
          `);
        } else if (scanFilter === 'errors') {
          blocks.push(`<div class="hm-notice">太棒了，本地规则未扫描到括号、权重、重复或正反冲突问题。</div>`);
        }
      }

      // 4. 空预设
      if (scanFilter === 'empty' || (scanFilter === 'all' && report.emptyPresets.length > 0)) {
        if (report.emptyPresets.length > 0) {
          blocks.push(`
            <div class="hm-audit-section">
              <div class="hm-audit-sec-title">空白画风预设（无任何词条且未开专属 Vibe，共 ${report.emptyPresets.length} 套）</div>
              <div class="hm-audit-list">
                ${report.emptyPresets
                  .map((n) => {
                    const isConfirmDel = pendingDeleteName === n;
                    return `
                      <div class="hm-audit-item hm-audit-item-compact">
                        <span class="hm-audit-item-title">${escapeHtml(n)}</span>
                        <div class="hm-btn-group" style="margin-left:auto;">
                          <button type="button" class="hm-btn hm-btn-xs hm-pa-goto" data-sname="${escapeHtml(n)}">切换编辑</button>
                          ${
                            allNames.length > 1
                              ? isConfirmDel
                                ? `<button type="button" class="hm-btn hm-btn-xs hm-btn-danger hm-pa-del-confirm" data-sname="${escapeHtml(n)}">确认删除</button>
                                   <button type="button" class="hm-btn hm-btn-xs hm-pa-del-cancel">取消</button>`
                                : `<button type="button" class="hm-btn hm-btn-xs hm-btn-danger hm-pa-del-ask" data-sname="${escapeHtml(n)}">删除</button>`
                              : ''
                          }
                        </div>
                      </div>`;
                  })
                  .join('')}
              </div>
            </div>
          `);
        } else if (scanFilter === 'empty') {
          blocks.push(`<div class="hm-notice">没有发现空白画风预设。</div>`);
        }
      }

      if (blocks.length === 0) {
        blocks.push(
          `<div class="hm-notice">全库 ${report.totalCount} 套画风预设体检非常干净！未发现语法错误、重复预设或正反冲突。如需更深度的画师词去重或剥离人物污染词，可切到上方「AI 预设整理助手」。</div>`
        );
      }

      return `${statsHtml}${toolbarHtml}${blocks.join('')}`;
    })();

    const aiBodyHtml = (() => {
      const targetPreset = presets[selectedAiStyle] || {};
      const resultMatchesTarget = aiSingleResult && aiSingleResult.styleName === selectedAiStyle;

      return `
        <div class="hm-notice" style="margin-bottom:10px;">
          直接复用「副 AI 与清洗」页已配置模型：<strong>${escapeHtml(providerLabel)}</strong> · <code>${escapeHtml(activeModel)}</code>。
          AI 整理结果会先展示前后对比，点击「填入草稿试画」仅写入实时草稿，不直接覆盖原配置，满意再点「保存」。
        </div>

        <div class="hm-audit-section">
          <div class="hm-audit-sec-title">1. 单套画风 AI 深度纠错与整理</div>
          <div class="hm-field">
            <label class="hm-label" for="hm-pa-ai-style">选择要整理的画风预设</label>
            <div class="hm-input-row">
              <select class="hm-select" id="hm-pa-ai-style">
                ${allNames
                  .map(
                    (n) =>
                      `<option value="${escapeHtml(n)}"${n === selectedAiStyle ? ' selected' : ''}>${escapeHtml(n)}</option>`
                  )
                  .join('')}
              </select>
              <button type="button" class="hm-btn hm-btn-sm hm-btn-primary" id="hm-pa-ai-run" ${aiSingleLoading ? 'disabled' : ''}>
                ${aiSingleLoading ? 'AI 诊断中...' : '让 AI 排查整理'}
              </button>
            </div>
          </div>
          <div class="hm-field">
            <label class="hm-label" for="hm-pa-ai-goal">额外要求（可选）</label>
            <input class="hm-input" id="hm-pa-ai-goal" value="${escapeHtml(aiGoalText)}" placeholder="例如：去掉混入的 1girl/发色/服装词，只保留纯画风；检查画师权重是否过重" />
          </div>
          ${aiSingleError ? `<div class="hm-notice hm-notice-err">${escapeHtml(aiSingleError)}</div>` : ''}
          ${
            resultMatchesTarget
              ? `
              <div class="hm-audit-ai-card">
                <div class="hm-audit-ai-summary">${escapeHtml(aiSingleResult.summary)}</div>
                ${
                  aiSingleResult.issues.length > 0
                    ? `<ul class="hm-audit-issue-ul" style="margin:6px 0 10px;">
                         ${aiSingleResult.issues
                           .map(
                             (iss) =>
                               `<li class="is-${iss.severity}"><strong>[${escapeHtml(iss.field)}]</strong> ${escapeHtml(iss.detail)}</li>`
                           )
                           .join('')}
                       </ul>`
                    : ''
                }
                <div class="hm-audit-diff-grid">
                  <div>
                    <div class="hm-audit-diff-lbl">原前置词</div>
                    <pre class="hm-audit-code">${escapeHtml(targetPreset.fixedPrompt || '(空)')}</pre>
                  </div>
                  <div>
                    <div class="hm-audit-diff-lbl">AI 整理后前置词</div>
                    <pre class="hm-audit-code is-new">${escapeHtml(aiSingleResult.fixedPrompt || '(空)')}</pre>
                  </div>
                  ${
                    (targetPreset.fixedPromptEnd || '') !== (aiSingleResult.fixedPromptEnd || '')
                      ? `
                      <div>
                        <div class="hm-audit-diff-lbl">原后置词</div>
                        <pre class="hm-audit-code">${escapeHtml(targetPreset.fixedPromptEnd || '(空)')}</pre>
                      </div>
                      <div>
                        <div class="hm-audit-diff-lbl">AI 整理后后置词</div>
                        <pre class="hm-audit-code is-new">${escapeHtml(aiSingleResult.fixedPromptEnd || '(空)')}</pre>
                      </div>`
                      : ''
                  }
                  ${
                    (targetPreset.negativePrompt || '') !== (aiSingleResult.negativePrompt || '')
                      ? `
                      <div>
                        <div class="hm-audit-diff-lbl">原负面词</div>
                        <pre class="hm-audit-code">${escapeHtml(targetPreset.negativePrompt || '(空)')}</pre>
                      </div>
                      <div>
                        <div class="hm-audit-diff-lbl">AI 整理后负面词</div>
                        <pre class="hm-audit-code is-new">${escapeHtml(aiSingleResult.negativePrompt || '(空)')}</pre>
                      </div>`
                      : ''
                  }
                </div>
                <div class="hm-btn-group" style="margin-top:10px;justify-content:flex-end;">
                  <button type="button" class="hm-btn hm-btn-sm hm-btn-primary" id="hm-pa-ai-apply-draft">填入草稿试画（不直接保存）</button>
                </div>
              </div>`
              : ''
          }
        </div>

        <div class="hm-audit-section" style="margin-top:14px;">
          <div class="hm-audit-sec-title">2. 全库整理顾问（结合 ${report.totalCount} 套画风摘要提问）</div>
          <div class="hm-field">
            <textarea class="hm-textarea" id="hm-pa-ask-input" style="min-height:66px;" placeholder="例如：帮我把这批画风按风格给出分组建议；或者告诉我哪些重复/相似的画风可以优先删掉？">${escapeHtml(aiAskText)}</textarea>
          </div>
          <div class="hm-btn-group" style="justify-content:space-between;align-items:center;">
            <div class="hm-btn-group">
              <button type="button" class="hm-btn hm-btn-xs hm-pa-quick-q" data-q="请帮我把当前全部画风预设按风格类型给出清晰的分组规划建议（如厚涂、平涂赛璐璐、韩漫、水彩等），并列出每个分组建议放哪些画风。">规划分组</button>
              <button type="button" class="hm-btn hm-btn-xs hm-pa-quick-q" data-q="请结合体检报告里的完全重复与高度相似画风，帮我整理一份可安全删除或合并精简的优先清单。">精简去重</button>
              <button type="button" class="hm-btn hm-btn-xs hm-pa-quick-q" data-q="请帮我排查当前画风库里最容易导致画面过拟合、崩坏或冲突的问题预设，按优先级告诉我怎么改。">排雷优先项</button>
            </div>
            <button type="button" class="hm-btn hm-btn-sm hm-btn-primary" id="hm-pa-ask-run" ${aiAskLoading ? 'disabled' : ''}>
              ${aiAskLoading ? 'AI 思考中...' : '发送给 AI 顾问'}
            </button>
          </div>
          ${aiAskError ? `<div class="hm-notice hm-notice-err" style="margin-top:8px;">${escapeHtml(aiAskError)}</div>` : ''}
          ${
            aiAskReply
              ? `<div class="hm-audit-ai-reply">${escapeHtml(aiAskReply)}</div>`
              : ''
          }
        </div>
      `;
    })();

    modal.innerHTML = `
      <div class="hm-modal-card hm-modal-card-audit" role="dialog" aria-modal="true" aria-label="画风预设体检与 AI 整理助手">
        <div class="hm-modal-head">
          <h3 class="hm-modal-title">画风预设体检与 AI 整理助手</h3>
          <button type="button" class="hm-icon-btn" data-act="close" title="关闭">✕</button>
        </div>
        <div class="hm-audit-tabs">
          <button type="button" class="hm-audit-tab${activeTab === 'scan' ? ' is-active' : ''}" data-atab="scan">
            全库快速体检（本地 0 消耗）
          </button>
          <button type="button" class="hm-audit-tab${activeTab === 'ai' ? ' is-active' : ''}" data-atab="ai">
            AI 预设整理助手
          </button>
        </div>
        <div class="hm-modal-body" data-hm-scroll-key="preset_audit:${activeTab}">
          ${activeTab === 'scan' ? scanBodyHtml : aiBodyHtml}
        </div>
        <div class="hm-modal-foot">
          <button type="button" class="hm-btn hm-btn-primary" data-act="close">关闭</button>
        </div>
      </div>
    `;

    // 切页签
    modal.querySelectorAll('[data-atab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.atab === 'ai' ? 'ai' : 'scan';
        pendingDeleteName = '';
        renderInner();
      });
    });

    // 本地筛选
    modal.querySelectorAll('[data-sf]').forEach((btn) => {
      btn.addEventListener('click', () => {
        scanFilter = btn.dataset.sf || 'all';
        pendingDeleteName = '';
        renderInner();
      });
    });

    // 一键本地清洗全部可自动修复预设
    modal.querySelector('#hm-pa-clean-all')?.addEventListener('click', () => {
      let fixedCount = 0;
      for (const it of report.autoFixablePresets) {
        const p = curCfg.styles.presets[it.name];
        if (!p) continue;
        const cleaned = localCleanStylePreset(p);
        if (!cleaned.changed) continue;
        p.fixedPrompt = cleaned.fixedPrompt;
        p.fixedPromptEnd = cleaned.fixedPromptEnd;
        p.negativePrompt = cleaned.negativePrompt;
        commitPresetSnapshot('style', it.name, curCfg);
        fixedCount++;
      }
      if (fixedCount > 0) {
        onDataChanged?.();
        renderInner();
        showToast(`已完成 ${fixedCount} 套画风的本地无损清洗（去重/标点规范）并保存`, 'success');
      } else {
        showToast('没有需要本地清洗的画风');
      }
    });

    // 单套本地清洗（填入草稿或直接提交？这里单套直接清洗并填入草稿或提示）
    modal.querySelectorAll('.hm-pa-clean-one').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sName = btn.dataset.sname;
        const p = curCfg.styles.presets[sName];
        if (!p) return;
        const cleaned = localCleanStylePreset(p);
        if (!cleaned.changed) {
          showToast('该画风已干净，无需清洗');
          return;
        }
        p.fixedPrompt = cleaned.fixedPrompt;
        p.fixedPromptEnd = cleaned.fixedPromptEnd;
        p.negativePrompt = cleaned.negativePrompt;
        commitPresetSnapshot('style', sName, curCfg);
        onDataChanged?.();
        renderInner();
        showToast(`已清洗画风「${sName}」：${cleaned.changes.join('、')}`, 'success');
      });
    });

    // 跳转到该画风编辑
    modal.querySelectorAll('.hm-pa-goto').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sName = btn.dataset.sname;
        if (!sName || !curCfg.styles.presets[sName]) return;
        curCfg.styles.activePresetId = sName;
        saveConfig('styles', true);
        onSwitchStyle?.(sName);
        closeActiveDropdown();
        modal.remove();
        showToast(`已切换至画风「${sName}」`);
      });
    });

    // 送入 AI 整理页签
    modal.querySelectorAll('.hm-pa-send-ai').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sName = btn.dataset.sname;
        if (!sName || !curCfg.styles.presets[sName]) return;
        selectedAiStyle = sName;
        activeTab = 'ai';
        aiSingleError = '';
        renderInner();
      });
    });

    // 删除多余重复/空预设（二次内联确认，无 window.confirm）
    modal.querySelectorAll('.hm-pa-del-ask').forEach((btn) => {
      btn.addEventListener('click', () => {
        pendingDeleteName = btn.dataset.sname || '';
        renderInner();
      });
    });
    modal.querySelectorAll('.hm-pa-del-cancel').forEach((btn) => {
      btn.addEventListener('click', () => {
        pendingDeleteName = '';
        renderInner();
      });
    });
    modal.querySelectorAll('.hm-pa-del-confirm').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const sName = btn.dataset.sname;
        if (!sName || !curCfg.styles.presets[sName]) return;
        if (Object.keys(curCfg.styles.presets).length <= 1) {
          showToast('至少需要保留一套画风预设', 'error');
          return;
        }
        const prevId = curCfg.styles.presets[sName].previewImageId;
        if (prevId) {
          await deleteConfigImage(prevId).catch(() => {});
        }
        delete curCfg.styles.presets[sName];
        deletePresetBaseline('style', sName, curCfg);
        // 同步清理触发器中的已删除画风引用
        if (Array.isArray(curCfg.triggers?.rules)) {
          curCfg.triggers.rules.forEach((r) => {
            if (r && r.action === 'switch_style' && r.value === sName) {
              r.value = Object.keys(curCfg.styles.presets)[0] || '默认';
            }
          });
        }
        if (curCfg.styles.activePresetId === sName) {
          curCfg.styles.activePresetId = Object.keys(curCfg.styles.presets)[0] || '默认';
        }
        pendingDeleteName = '';
        saveConfig('styles', true);
        onDataChanged?.();
        renderInner();
        showToast(`已删除画风预设「${sName}」`);
      });
    });

    // AI Tab 控件
    const aiStyleSel = modal.querySelector('#hm-pa-ai-style');
    aiStyleSel?.addEventListener('change', (e) => {
      selectedAiStyle = e.target.value;
      aiSingleError = '';
      renderInner();
    });

    const aiGoalInput = modal.querySelector('#hm-pa-ai-goal');
    aiGoalInput?.addEventListener('input', (e) => {
      aiGoalText = e.target.value;
    });

    modal.querySelector('#hm-pa-ai-run')?.addEventListener('click', async () => {
      if (aiSingleLoading || !selectedAiStyle || !curCfg.styles.presets[selectedAiStyle]) return;
      aiSingleLoading = true;
      aiSingleError = '';
      renderInner();
      try {
        const res = await analyzeStylePresetWithAI(
          selectedAiStyle,
          curCfg.styles.presets[selectedAiStyle],
          aiGoalText,
          curCfg
        );
        aiSingleResult = { styleName: selectedAiStyle, ...res };
      } catch (err) {
        aiSingleError = err?.message || 'AI 诊断失败，请检查「副 AI 与清洗」页的模型配置';
      } finally {
        aiSingleLoading = false;
        if (modal.isConnected) renderInner();
      }
    });

    modal.querySelector('#hm-pa-ai-apply-draft')?.addEventListener('click', () => {
      if (!aiSingleResult || !curCfg.styles.presets[aiSingleResult.styleName]) return;
      const targetName = aiSingleResult.styleName;
      const p = curCfg.styles.presets[targetName];
      p.fixedPrompt = aiSingleResult.fixedPrompt;
      p.fixedPromptEnd = aiSingleResult.fixedPromptEnd;
      p.negativePrompt = aiSingleResult.negativePrompt;
      curCfg.styles.activePresetId = targetName;
      // 注意：故意不调用 commitPresetSnapshot，让它以「未保存草稿」形态立即试画，满意再点保存、不满意可一键还原！
      onAppliedToDraft?.(targetName);
      closeActiveDropdown();
      modal.remove();
      showToast(`已将 AI 整理结果填入「${targetName}」草稿，可直接试画，满意再点保存`, 'success');
    });

    const aiAskInput = modal.querySelector('#hm-pa-ask-input');
    aiAskInput?.addEventListener('input', (e) => {
      aiAskText = e.target.value;
    });

    modal.querySelectorAll('.hm-pa-quick-q').forEach((btn) => {
      btn.addEventListener('click', () => {
        aiAskText = btn.dataset.q || '';
        if (aiAskInput) aiAskInput.value = aiAskText;
      });
    });

    modal.querySelector('#hm-pa-ask-run')?.addEventListener('click', async () => {
      if (aiAskLoading) return;
      if (!String(aiAskText || '').trim()) {
        showToast('请先输入你的整理需求或点左侧快捷问题', 'error');
        return;
      }
      aiAskLoading = true;
      aiAskError = '';
      renderInner();
      try {
        const res = await askPresetLibraryAssistantWithAI(aiAskText, report, curCfg);
        aiAskReply = res.reply;
      } catch (err) {
        aiAskError = err?.message || 'AI 顾问请求失败，请检查「副 AI 与清洗」页模型配置';
      } finally {
        aiAskLoading = false;
        if (modal.isConnected) renderInner();
      }
    });

    enhanceDropdowns(modal);
    bindScrollableMemory(modal);
  };

  modal.addEventListener('click', (e) => {
    if (e.target === modal || e.target.closest('[data-act="close"]')) {
      closeActiveDropdown();
      modal.remove();
    }
  });

  renderInner();
  document.body.appendChild(modal);
  shieldOverlayElement(modal);
  syncHuimengTheme(modal);
}
