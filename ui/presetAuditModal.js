/**
 * 「绘梦」画风预设体检、左右对比试画、全库整理助手与单套预设诊断弹窗
 * - 标签页 1「快速体检」：纯本地毫秒级扫描全部画风的正/后/负面词，排查语法、极端权重、偏置词、重复与冲突，支持展开左右异色对比与多图连测
 * - 标签页 2「整理助手」：全库整理顾问，结合全部画风摘要与体检结果给出分组规划、去重精简与排雷建议
 * - 标签页 3「预设诊断」：单套画风预设常驻提示词对照（含中英翻译）、手动微调、实时试画与多组同种子对比、AI 根因诊断与带对比图追问副 AI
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
  computeTagDiff,
  getLatestGenLogForStyle,
  analyzeStylePresetWithAI,
  askPresetLibraryAssistantWithAI,
  getLocalTagTranslation,
  translateAuditTagsWithAI,
  followUpStyleDiagnosisWithAI,
} from '../core/presetAuditor.js';
import { generateTestPreviewWithNovelAI } from '../core/novelai.js';
import { getAssistantProvider, getActiveAssistantModel } from '../core/assistant.js';
import { syncHuimengTheme } from './themeSync.js';
import { shieldOverlayElement } from './overlayShield.js';
import { enhanceSelectDropdowns, bindScrollableMemory, closeActiveDropdown } from './dropdownMemory.js';

const DEFAULT_TEST_PROMPT = '1girl, 1boy, upper body, indoor, soft sunlight, detailed face';
const BATCH_COUNT_OPTIONS = [1, 2, 3, 4];
const BATCH_INTERVAL_OPTIONS = [
  { sec: 2.5, label: '2.5 秒' },
  { sec: 3.5, label: '3.5 秒（推荐）' },
  { sec: 5, label: '5 秒' },
  { sec: 8, label: '8 秒（超稳）' },
];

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

function makeSessionSeed() {
  return Math.floor(Math.random() * 899999999) + 100000000;
}

function makeSimPairKey(a, b) {
  return `sim::${encodeURIComponent(String(a || ''))}|${encodeURIComponent(String(b || ''))}`;
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRateLimitLikeError(errMsg) {
  return /429|too many|rate.?limit|限流|频繁|concurrent|simultaneous|abuse|quota|冷却/i.test(String(errMsg || ''));
}

function normalizeInitialTab(tab) {
  if (tab === 'organize') return 'organize';
  if (tab === 'diagnose' || tab === 'ai') return 'diagnose';
  return 'scan';
}

const SYMPTOM_CHIPS = [
  {
    label: '性别/人数不对',
    text: '出图性别或人数完全不对（比如明明是男女互动却画成了两个男生或两个女生），请直接帮我排查画师串、负面词和最近一次出图词里到底是哪些标签或权重带偏了，并帮我清理修复。',
  },
  {
    label: '过拟合/崩图/画风脏',
    text: '出图容易过拟合崩坏、线条发脏或脸型变形，请帮我排查过高权重、互相打架的画师/画质词和负面词格式问题，并整理出稳定干净的版本。',
  },
  {
    label: '不听正文提示词',
    text: '画风串太强势，经常吞掉正文里写的人物外貌、服装或动作姿势，请帮我压低过激权重并移除混入的无关主体/服装/姿势词，只保留纯粹画风。',
  },
  {
    label: '去重+修格式',
    text: '请全面排查正面与负面提示词中的重复词、正反冲突、误贴标签、残留引号、冲突年份和 NAI 权重格式错误，在不改变原画风氛围的前提下帮我整理干净。',
  },
];

const FOLLOWUP_CHIPS = [
  {
    label: '画风变了/变丑了，查元凶并还原',
    text: '看对比图，整理后右图的画风和左图原版明显不一样了，还变丑了。请结合两张图和删改清单告诉我到底是哪几个改动造成了这么大的变化，并在解决我原本问题的基础上尽可能维持左图原来的画风。',
  },
  {
    label: '逐项解释哪几个改动影响最大',
    text: '请结合左右对比图和增删的标签，按影响程度从大到小告诉我具体是哪几个词导致画面差别这么明显，各自起什么作用？',
  },
  {
    label: '只做最小化修复，死守原画风',
    text: '请以左图原版为底稿做最小化修改：不要动决定画风的画师串、光影词和负面反推词，只精准剔除真正导致异常的极少数标签，给我一版最保真的方案。',
  },
  {
    label: '细节崩了/过拟合，微调权重',
    text: '右图有些过拟合/细节不自然，请结合对比图帮我微调相关权重或词条，让画面更自然且保留左图的质感。',
  },
];

const FOLLOWUP_SIM_CHIPS = [
  {
    label: '对比两张图，留哪套更好？',
    text: '请结合左右两张同种子对比图以及两套预设的差异词，告诉我这两套的画风/质感区别在哪里，分别适合什么场景，建议保留哪一套？',
  },
  {
    label: '解释两套差异词的实际效果',
    text: '请逐一解释这两套画风中不同的那些标签和画师串各自起什么作用，为什么两张图会呈现现在这样的差异？',
  },
];

/**
 * 渲染单个字段（前置词/后置词/负面词）的左右异色标签对比块（支持中英对照翻译）
 */
function renderFieldDiffBlock(
  fieldLabel,
  leftText,
  rightText,
  leftColTitle,
  rightColTitle,
  { showTrans = false, getTrans = null, showWhenEmpty = false } = {}
) {
  const lStr = String(leftText || '');
  const rStr = String(rightText || '');
  if (!showWhenEmpty && !lStr.trim() && !rStr.trim()) return '';

  const diff = computeTagDiff(lStr, rStr);
  const renderTokens = (tokens, diffClass) => {
    if (!tokens.length) return `<span class="hm-diff-empty">（空）</span>`;
    return tokens
      .map((tk) => {
        const cls = tk.status === 'diff' ? diffClass : 'is-same';
        if (showTrans && typeof getTrans === 'function') {
          const zh = getTrans(tk.raw);
          if (zh) {
            return `<span class="hm-diff-tok has-zh ${cls}"><span class="hm-diff-en">${escapeHtml(tk.raw)}</span><span class="hm-diff-zh">${escapeHtml(zh)}</span></span>`;
          }
        }
        return `<span class="hm-diff-tok ${cls}">${escapeHtml(tk.raw)}</span>`;
      })
      .join('');
  };

  const badgeHtml = diff.hasDiff
    ? `<span class="hm-diff-meta-pill is-diff">左独有/改动 ${diff.leftDiffCount} · 右独有/新增 ${diff.rightDiffCount}</span>`
    : `<span class="hm-diff-meta-pill">完全一致</span>`;

  return `
    <div class="hm-diff-field-block">
      <div class="hm-diff-field-head">
        <span class="hm-diff-field-name">${escapeHtml(fieldLabel)}</span>
        ${badgeHtml}
      </div>
      <div class="hm-ab-grid">
        <div class="hm-ab-col is-left">
          <div class="hm-ab-col-title">${escapeHtml(leftColTitle)}</div>
          <div class="hm-diff-flow">${renderTokens(diff.leftTokens, 'is-only-a')}</div>
        </div>
        <div class="hm-ab-col is-right">
          <div class="hm-ab-col-title">${escapeHtml(rightColTitle)}</div>
          <div class="hm-diff-flow">${renderTokens(diff.rightTokens, 'is-only-b')}</div>
        </div>
      </div>
    </div>
  `;
}

export function openPresetAuditModal({
  focusStyleName = '',
  initialTab = 'scan',
  showToast = () => {},
  openLightbox = null,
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

  let activeTab = normalizeInitialTab(initialTab);
  let scanFilter = 'all'; // 'all' | 'errors' | 'dupes' | 'similar' | 'empty'
  let selectedAiStyle =
    focusStyleName && cfg.styles?.presets?.[focusStyleName]
      ? focusStyleName
      : cfg.styles?.activePresetId || Object.keys(cfg.styles?.presets || {})[0] || '';
  let includeLatestLog = true;
  let aiGoalText = '';
  let aiSingleLoading = false;
  let aiSingleError = '';
  let aiAskText = '';
  let aiAskLoading = false;
  let aiAskReply = '';
  let aiAskError = '';
  let pendingDeleteName = '';
  let pendingPairDeleteKey = ''; // `${pairKey}::${targetName}`

  // 对比试画台状态（自定义测试词、多图连测组数与防限流间隔持久保存；lockedSeed=0 表示默认每轮随机新种子）
  let testPromptText = String(cfg.styles?.auditTestPrompt || DEFAULT_TEST_PROMPT);
  let lockedSeed = 0;
  let batchCount = BATCH_COUNT_OPTIONS.includes(Number(cfg.styles?.auditBatchCount))
    ? Number(cfg.styles.auditBatchCount)
    : 1;
  let batchIntervalSec = Number(cfg.styles?.auditBatchIntervalSec);
  if (!Number.isFinite(batchIntervalSec) || batchIntervalSec < 2) {
    batchIntervalSec = 3.5;
  }

  // 展开状态与内存草稿 / 试画图缓存（对比试画图同时归档至图库独立「诊断对比」专区，不混入正常插图）
  const expandedSimKeys = new Set();
  const dismissedSimKeys = new Set();
  const expandedIssueNames = new Set();
  const issueEditDrafts = new Map(); // styleName -> { fixedPrompt, fixedPromptEnd, negativePrompt }
  const diagnoseDraftMap = new Map(); // styleName -> { fixedPrompt, fixedPromptEnd, negativePrompt, source }
  const aiSingleResultMap = new Map(); // styleName -> { styleName, rootCause, summary, issues, usedLog }
  const testImgCache = new Map(); // compareKey -> { pairs: [{ seed, left, right }], running, cancelRequested, statusText, activeAttachIdx }
  const abScopeMap = new Map(); // compareKey -> 'both' | 'pos_only' | 'neg_only'

  // 提示词与画师串中英翻译缓存（优先本地 0 消耗词典秒翻，其余词条与画师风格交由副 AI 补全并缓存）
  const tagTransCache = new Map(); // rawToken -> zh
  const transEnabledKeys = new Set(); // compareKey
  const transLoadingKeys = new Set(); // compareKey

  // 带对比图多轮追问副 AI 状态 & 修订回退栈
  const followUpMap = new Map(); // compareKey -> { open, input, attachImages, loading, error, history: [] }
  const revisionUndoMap = new Map(); // compareKey -> [{ fixedPrompt, fixedPromptEnd, negativePrompt }]

  const cancelAllRunningBatches = () => {
    for (const slot of testImgCache.values()) {
      if (slot && slot.running) {
        slot.cancelRequested = true;
      }
    }
  };

  const getTagZh = (rawToken) => {
    const key = String(rawToken || '').trim();
    if (!key) return '';
    if (tagTransCache.has(key)) return tagTransCache.get(key) || '';
    const local = getLocalTagTranslation(key);
    return local.zh || '';
  };

  const collectMissingTransTokens = (leftPreset, rightPreset) => {
    const lp = leftPreset || {};
    const rp = rightPreset || {};
    const fields = [
      [lp.fixedPrompt, rp.fixedPrompt],
      [lp.fixedPromptEnd, rp.fixedPromptEnd],
      [lp.negativePrompt, rp.negativePrompt],
    ];
    const missing = [];
    const seen = new Set();
    for (const [l, r] of fields) {
      const d = computeTagDiff(l || '', r || '');
      for (const tk of [...(d.leftTokens || []), ...(d.rightTokens || [])]) {
        const raw = String(tk.raw || '').trim();
        if (!raw || seen.has(raw)) continue;
        seen.add(raw);
        if (tagTransCache.has(raw)) continue;
        const local = getLocalTagTranslation(raw);
        // 未知词或 artist: 画师串均纳入 AI 翻译，以补充画师风格说明
        if (!local.isKnown) {
          missing.push(raw);
        }
      }
    }
    return missing;
  };

  const getOrInitFollowUp = (key, { defaultOpen = false } = {}) => {
    if (!followUpMap.has(key)) {
      followUpMap.set(key, {
        open: defaultOpen,
        input: '',
        attachImages: true,
        loading: false,
        error: '',
        history: [],
      });
    }
    return followUpMap.get(key);
  };

  const getAbScope = (key) => abScopeMap.get(key) || 'both';

  const getScopeLabel = (scope, isSim = false) => {
    if (scope === 'pos_only') return isSim ? '仅比正面' : '只改正面';
    if (scope === 'neg_only') return isSim ? '仅比负面' : '只改负面';
    return isSim ? '正负全比' : '正负都改';
  };

  const buildScopedRightPreset = (leftPreset, rightPreset, scope) => {
    const l = leftPreset || {};
    const r = rightPreset || {};
    if (scope === 'pos_only') {
      return {
        ...r,
        fixedPrompt: String(r.fixedPrompt || ''),
        fixedPromptEnd: String(r.fixedPromptEnd || ''),
        negativePrompt: String(l.negativePrompt || ''),
      };
    }
    if (scope === 'neg_only') {
      return {
        ...r,
        fixedPrompt: String(l.fixedPrompt || ''),
        fixedPromptEnd: String(l.fixedPromptEnd || ''),
        negativePrompt: String(r.negativePrompt || ''),
      };
    }
    return { ...r };
  };

  const getOrInitSlot = (key) => {
    if (!testImgCache.has(key)) {
      testImgCache.set(key, {
        pairs: [],
        running: false,
        cancelRequested: false,
        statusText: '',
        activeAttachIdx: -1,
      });
    }
    return testImgCache.get(key);
  };

  const getActiveAttachPairInfo = (slot) => {
    const pairs = Array.isArray(slot?.pairs) ? slot.pairs : [];
    const validIndices = [];
    for (let i = 0; i < pairs.length; i++) {
      if (pairs[i]?.left?.dataUrl || pairs[i]?.right?.dataUrl) {
        validIndices.push(i);
      }
    }
    if (validIndices.length === 0) {
      return { pairIdx: -1, pair: null, validIndices };
    }
    let idx = Number(slot.activeAttachIdx);
    if (!validIndices.includes(idx)) {
      idx = validIndices[validIndices.length - 1];
      slot.activeAttachIdx = idx;
    }
    return { pairIdx: idx, pair: pairs[idx], validIndices };
  };

  const getOrInitIssueDraft = (name, preset) => {
    if (!issueEditDrafts.has(name)) {
      const cleaned = localCleanStylePreset(preset);
      issueEditDrafts.set(name, {
        fixedPrompt: cleaned.fixedPrompt,
        fixedPromptEnd: cleaned.fixedPromptEnd,
        negativePrompt: cleaned.negativePrompt,
      });
    }
    return issueEditDrafts.get(name);
  };

  const getOrInitDiagnoseDraft = (name, preset) => {
    if (!diagnoseDraftMap.has(name)) {
      const p = preset || {};
      diagnoseDraftMap.set(name, {
        fixedPrompt: String(p.fixedPrompt || ''),
        fixedPromptEnd: String(p.fixedPromptEnd || ''),
        negativePrompt: String(p.negativePrompt || ''),
        source: 'orig',
      });
    }
    return diagnoseDraftMap.get(name);
  };

  const isPresetDraftModified = (orig, draft) => {
    const o = orig || {};
    const d = draft || {};
    return (
      String(o.fixedPrompt || '').trim() !== String(d.fixedPrompt || '').trim() ||
      String(o.fixedPromptEnd || '').trim() !== String(d.fixedPromptEnd || '').trim() ||
      String(o.negativePrompt || '').trim() !== String(d.negativePrompt || '').trim()
    );
  };

  // 删除某套画风预设的共用逻辑
  const deleteStylePresetByName = async (sName, curCfg) => {
    if (!sName || !curCfg.styles.presets[sName]) return false;
    if (Object.keys(curCfg.styles.presets).length <= 1) {
      showToast('至少需要保留一套画风预设', 'error');
      return false;
    }
    const prevId = curCfg.styles.presets[sName].previewImageId;
    if (prevId) {
      await deleteConfigImage(prevId).catch(() => {});
    }
    delete curCfg.styles.presets[sName];
    deletePresetBaseline('style', sName, curCfg);
    issueEditDrafts.delete(sName);
    diagnoseDraftMap.delete(sName);
    aiSingleResultMap.delete(sName);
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
    saveConfig('styles', true);
    onDataChanged?.();
    return true;
  };

  const renderAbTestImageSection = (compareKey, leftLabel, rightLabel, { isSim = false } = {}) => {
    const slot = getOrInitSlot(compareKey);
    const scope = getAbScope(compareKey);
    const pairs = Array.isArray(slot.pairs) ? slot.pairs : [];
    const busy = Boolean(slot.running);

    const renderImgBox = (pair, pairIdx, side, label) => {
      const st = pair?.[side] || {};
      if (st.loading) {
        return `
          <div class="hm-ab-img-box is-loading">
            <div class="hm-ab-img-status">正在使用种子 ${escapeHtml(st.seed || '随机')} 生图中...</div>
          </div>`;
      }
      if (st.error) {
        return `
          <div class="hm-ab-img-box is-err">
            <div class="hm-ab-img-status">${escapeHtml(st.error)}</div>
          </div>`;
      }
      if (st.dataUrl) {
        const scopeTag = side === 'right' && st.scopeLabel ? `（${st.scopeLabel}）` : '';
        return `
          <div class="hm-ab-img-box has-img">
            <img src="${escapeHtml(st.dataUrl)}" alt="${escapeHtml(`${label}${scopeTag}`)}" class="hm-ab-img-preview" data-ab-zoom="${escapeHtml(compareKey)}" data-pair-idx="${pairIdx}" data-side="${side}" title="点击查看大图（支持翻看全部对比图）" />
            <div class="hm-ab-img-meta">${escapeHtml(label)}${escapeHtml(scopeTag)} · ${st.durationSec}s · 种子 ${st.seed}</div>
          </div>`;
      }
      return `
        <div class="hm-ab-img-box">
          <div class="hm-ab-img-status">尚未出图 · 点击上方按钮试画对比</div>
        </div>`;
    };

    const seedHint =
      lockedSeed > 0
        ? batchCount > 1
          ? `种子 ${lockedSeed} 起逐组 +1`
          : `固定种子 ${lockedSeed}`
        : batchCount > 1
          ? `连测 ${batchCount} 组随机同种子 · 间隔 ${batchIntervalSec}s`
          : '每轮自动随机同种子';

    const scopeOpts = isSim
      ? [
          { id: 'both', label: '正负全比' },
          { id: 'pos_only', label: '仅比正面' },
          { id: 'neg_only', label: '仅比负面' },
        ]
      : [
          { id: 'both', label: '正负都改' },
          { id: 'pos_only', label: '只改正面' },
          { id: 'neg_only', label: '只改负面' },
        ];

    const leftBtnText = batchCount > 1 ? `左侧连画 ${batchCount} 张` : '左侧试画';
    const bothBtnText = batchCount > 1 ? `同种子连测 ${batchCount} 组（${batchCount * 2}张）` : '同种子双图对比';
    const rightBtnText = batchCount > 1 ? `右侧连画 ${batchCount} 张` : '右侧试画';

    const pairsHtml =
      pairs.length === 0
        ? `
          <div class="hm-ab-grid">
            ${renderImgBox({}, 0, 'left', leftLabel)}
            ${renderImgBox({}, 0, 'right', rightLabel)}
          </div>
        `
        : `
          <div class="hm-ab-pairs-list">
            ${pairs
              .map(
                (pair, pIdx) => `
                  <div class="hm-ab-pair-row">
                    ${
                      pairs.length > 1
                        ? `<div class="hm-ab-pair-head">
                             <span class="hm-ab-pair-badge">第 ${pIdx + 1} 组</span>
                             <span class="hm-hint" style="margin:0;">种子 ${escapeHtml(pair.seed || pair.left?.seed || pair.right?.seed || '随机')}</span>
                           </div>`
                        : ''
                    }
                    <div class="hm-ab-grid">
                      ${renderImgBox(pair, pIdx, 'left', leftLabel)}
                      ${renderImgBox(pair, pIdx, 'right', rightLabel)}
                    </div>
                  </div>
                `
              )
              .join('')}
          </div>
        `;

    return `
      <div class="hm-ab-test-zone">
        <div class="hm-ab-test-actions">
          <div class="hm-ab-scope-row">
            <span class="hm-hint" style="margin:0;">对比范围：</span>
            <div class="hm-ab-scope-seg" role="group" aria-label="对比范围">
              ${scopeOpts
                .map(
                  (opt) =>
                    `<button type="button" class="hm-ab-scope-btn${scope === opt.id ? ' is-active' : ''}" data-ab-key="${escapeHtml(compareKey)}" data-scope="${opt.id}" ${busy ? 'disabled' : ''}>${opt.label}</button>`
                )
                .join('')}
            </div>
            <span class="hm-hint" style="margin:0;">· ${escapeHtml(seedHint)}</span>
          </div>
          <div class="hm-btn-group">
            ${
              busy
                ? `<button type="button" class="hm-btn hm-btn-xs hm-btn-danger hm-ab-stop-btn" data-ab-key="${escapeHtml(compareKey)}">停止连测</button>`
                : `
                  <button type="button" class="hm-btn hm-btn-xs hm-ab-gen-btn" data-ab-key="${escapeHtml(compareKey)}" data-side="left">${leftBtnText}</button>
                  <button type="button" class="hm-btn hm-btn-xs hm-btn-primary hm-ab-gen-btn" data-ab-key="${escapeHtml(compareKey)}" data-side="both">${bothBtnText}</button>
                  <button type="button" class="hm-btn hm-btn-xs hm-ab-gen-btn" data-ab-key="${escapeHtml(compareKey)}" data-side="right">${rightBtnText}</button>
                  ${
                    pairs.length > 0
                      ? `<button type="button" class="hm-btn hm-btn-xs hm-ab-clear-btn" data-ab-key="${escapeHtml(compareKey)}" title="仅清空当前对比区，不影响图库已保存记录">清空</button>`
                      : ''
                  }
                `
            }
          </div>
        </div>
        ${
          slot.statusText
            ? `<div class="hm-ab-batch-status">${escapeHtml(slot.statusText)}</div>`
            : ''
        }
        ${pairsHtml}
      </div>
    `;
  };

  const renderDiffLegendBar = (compareKey, leftDesc, rightDesc, sameDesc, leftPreset, rightPreset) => {
    const transOn = transEnabledKeys.has(compareKey);
    const transBusy = transLoadingKeys.has(compareKey);
    const missingCount = transOn ? collectMissingTransTokens(leftPreset, rightPreset).length : 0;
    return `
      <div class="hm-diff-legend">
        <span class="hm-diff-tok is-only-a">${escapeHtml(leftDesc)}</span>
        <span class="hm-diff-tok is-only-b">${escapeHtml(rightDesc)}</span>
        <span class="hm-diff-tok is-same">${escapeHtml(sameDesc)}</span>
        <div class="hm-diff-legend-ops">
          ${
            transOn && !transBusy && missingCount > 0
              ? `<button type="button" class="hm-btn hm-btn-xs hm-diff-trans-refresh" data-ab-key="${escapeHtml(compareKey)}" title="用副 AI 补全剩余英文词与画师风格说明">AI 补翻（${missingCount}）</button>`
              : ''
          }
          <button type="button" class="hm-btn hm-btn-xs ${transOn ? 'hm-btn-primary' : ''} hm-diff-trans-btn" data-ab-key="${escapeHtml(compareKey)}" ${transBusy ? 'disabled' : ''}>
            ${transBusy ? '翻译中...' : transOn ? '隐藏中文翻译' : '译 · 中文翻译'}
          </button>
        </div>
      </div>
    `;
  };

  const renderFollowUpWorkbench = (compareKey, { allowApplyPatch = true, isSim = false, defaultOpen = false } = {}) => {
    const slot = getOrInitSlot(compareKey);
    const attachInfo = getActiveAttachPairInfo(slot);
    const activePair = attachInfo.pair;
    const hasLeftImg = Boolean(activePair?.left?.dataUrl);
    const hasRightImg = Boolean(activePair?.right?.dataUrl);
    const hasAnyImg = hasLeftImg || hasRightImg;
    const fu = getOrInitFollowUp(compareKey, { defaultOpen: defaultOpen || hasAnyImg });
    if (defaultOpen && hasAnyImg && fu.history.length === 0 && !fu._userToggled) {
      fu.open = true;
    }
    const undoStack = revisionUndoMap.get(compareKey) || [];
    const chips = isSim ? FOLLOWUP_SIM_CHIPS : FOLLOWUP_CHIPS;

    if (!fu.open) {
      return `
        <div class="hm-fu-collapsed">
          <span class="hm-hint" style="margin:0;">${
            isSim
              ? '拿不准这两套对比图的差别？可带上对比图与差异词问副 AI。'
              : '觉得修改后画风变了、变丑或没解决？可带上对比图直接向副 AI 追问原因并迭代修复。'
          }</span>
          <button type="button" class="hm-btn hm-btn-xs hm-fu-toggle" data-ab-key="${escapeHtml(compareKey)}">
            ${hasAnyImg ? '带对比图追问副 AI' : '向副 AI 追问改动原因'}
          </button>
        </div>
      `;
    }

    const threadHtml =
      fu.history.length > 0
        ? `<div class="hm-fu-thread">
            ${fu.history
              .map((msg, idx) => {
                if (msg.role === 'user') {
                  const imgBadge =
                    msg.attachedLeft && msg.attachedRight
                      ? `已附带 左图 + 右图${msg.pairLabel ? `（${msg.pairLabel}）` : ''}`
                      : msg.attachedLeft
                        ? `已附带 左图${msg.pairLabel ? `（${msg.pairLabel}）` : ''}`
                        : msg.attachedRight
                          ? `已附带 右图${msg.pairLabel ? `（${msg.pairLabel}）` : ''}`
                          : '纯词条追问';
                  return `
                    <div class="hm-fu-msg is-user">
                      <div class="hm-fu-msg-head">
                        <strong>你的追问</strong>
                        <span class="hm-fu-badge">${escapeHtml(imgBadge)}</span>
                      </div>
                      <div class="hm-fu-msg-body">${escapeHtml(msg.text)}</div>
                    </div>
                  `;
                }
                const modeBadge = msg.usedImages
                  ? '已结合对比图分析'
                  : msg.fallbackTextOnly
                    ? '模型不支持识图 · 已按词条差异分析'
                    : '按词条差异分析';
                return `
                  <div class="hm-fu-msg is-ai">
                    <div class="hm-fu-msg-head">
                      <strong>副 AI 分析与建议</strong>
                      <span class="hm-fu-badge ${msg.usedImages ? 'is-vision' : ''}">${modeBadge}</span>
                    </div>
                    <div class="hm-fu-msg-body">${escapeHtml(msg.analysis)}</div>
                    ${
                      Array.isArray(msg.causeTags) && msg.causeTags.length > 0
                        ? `<div class="hm-fu-causes">
                             <span class="hm-fu-causes-lbl">关键元凶：</span>
                             ${msg.causeTags.map((t) => `<span class="hm-fu-cause-pill">${escapeHtml(t)}</span>`).join('')}
                           </div>`
                        : ''
                    }
                    ${msg.summary ? `<div class="hm-fu-summary">修订思路：${escapeHtml(msg.summary)}</div>` : ''}
                    ${
                      allowApplyPatch && msg.hasPatch
                        ? `<div class="hm-fu-patch-bar">
                             <span class="hm-hint" style="margin:0;">已生成新一轮保真修订版：</span>
                             <div class="hm-btn-group">
                               <button type="button" class="hm-btn hm-btn-xs hm-fu-apply" data-ab-key="${escapeHtml(compareKey)}" data-msg-idx="${idx}" data-mode="only">填入右侧对比</button>
                               <button type="button" class="hm-btn hm-btn-xs hm-btn-primary hm-fu-apply" data-ab-key="${escapeHtml(compareKey)}" data-msg-idx="${idx}" data-mode="and-gen">采用并立即重画对比</button>
                             </div>
                           </div>`
                        : ''
                    }
                  </div>
                `;
              })
              .join('')}
          </div>`
        : '';

    const pairPickerHtml =
      attachInfo.validIndices.length > 1
        ? `<div class="hm-fu-pair-pick">
             <span class="hm-hint" style="margin:0;">附带组：</span>
             ${attachInfo.validIndices
               .map(
                 (pIdx) =>
                   `<button type="button" class="hm-ab-scope-btn hm-fu-pair-btn${pIdx === attachInfo.pairIdx ? ' is-active' : ''}" data-ab-key="${escapeHtml(compareKey)}" data-pair-idx="${pIdx}">第 ${pIdx + 1} 组</button>`
               )
               .join('')}
           </div>`
        : '';

    return `
      <div class="hm-fu-box">
        <div class="hm-fu-head">
          <span class="hm-fu-title">${isSim ? '带对比图咨询副 AI' : '带对比图追问副 AI · 查明画风变化 & 迭代调优'}</span>
          <div class="hm-btn-group">
            ${
              allowApplyPatch && undoStack.length > 0
                ? `<button type="button" class="hm-btn hm-btn-xs hm-fu-undo" data-ab-key="${escapeHtml(compareKey)}" title="恢复到上一次应用前的右侧版本">撤回上一版（${undoStack.length}）</button>`
                : ''
            }
            <button type="button" class="hm-btn hm-btn-xs hm-fu-toggle" data-ab-key="${escapeHtml(compareKey)}">收起</button>
          </div>
        </div>
        ${threadHtml}
        <div class="hm-fu-attach-row">
          <label class="hm-fu-attach-check">
            <input type="checkbox" class="hm-fu-attach" data-ab-key="${escapeHtml(compareKey)}" ${fu.attachImages && hasAnyImg ? 'checked' : ''} ${!hasAnyImg ? 'disabled' : ''} />
            <span>${
              hasAnyImg
                ? `附带当前对比图给副 AI 识图（${attachInfo.validIndices.length > 1 ? `第 ${attachInfo.pairIdx + 1} 组 · ` : ''}${hasLeftImg && hasRightImg ? '左图 + 右图' : hasLeftImg ? '仅左图' : '仅右图'}）`
                : '暂未生成对比图（可先点上方「同种子双图对比」后再带图追问，或直接按词条差异追问）'
            }</span>
          </label>
          ${pairPickerHtml}
          ${
            hasAnyImg
              ? `<div class="hm-fu-thumbs">
                   ${hasLeftImg ? `<span class="hm-fu-thumb-pill"><img src="${escapeHtml(activePair.left.dataUrl)}" alt="左图" /><span>左图</span></span>` : ''}
                   ${hasRightImg ? `<span class="hm-fu-thumb-pill"><img src="${escapeHtml(activePair.right.dataUrl)}" alt="右图" /><span>右图</span></span>` : ''}
                 </div>`
              : ''
          }
        </div>
        <div class="hm-style-group-pills" style="margin-bottom:6px;">
          ${chips
            .map(
              (c, cIdx) =>
                `<button type="button" class="hm-style-group-pill hm-fu-chip" data-ab-key="${escapeHtml(compareKey)}" data-cidx="${cIdx}" data-sim="${isSim ? '1' : '0'}">${escapeHtml(c.label)}</button>`
            )
            .join('')}
        </div>
        <div class="hm-fu-input-row">
          <textarea class="hm-textarea hm-fu-input" data-ab-key="${escapeHtml(compareKey)}" style="min-height:54px;" placeholder="例如：整理后画风明显不一样了还变丑了，到底是哪几个词的改动造成的？怎么在去掉原问题的基础上保持左图的画风？">${escapeHtml(fu.input)}</textarea>
          <button type="button" class="hm-btn hm-btn-sm hm-btn-primary hm-fu-send" data-ab-key="${escapeHtml(compareKey)}" ${fu.loading ? 'disabled' : ''}>
            ${fu.loading ? '分析中...' : hasAnyImg && fu.attachImages ? '带图追问' : '发送追问'}
          </button>
        </div>
        ${fu.error ? `<div class="hm-notice hm-notice-err" style="margin-top:6px;">${escapeHtml(fu.error)}</div>` : ''}
      </div>
    `;
  };

  // 保存自定义试画提示词防抖
  let savePromptTimer = null;
  const persistTestPrompt = (val) => {
    testPromptText = val;
    const curCfg = getConfig();
    if (!curCfg.styles) curCfg.styles = {};
    curCfg.styles.auditTestPrompt = val;
    clearTimeout(savePromptTimer);
    savePromptTimer = setTimeout(() => {
      saveConfig('styles', false);
    }, 300);
  };

  const persistBatchSettings = () => {
    const curCfg = getConfig();
    if (!curCfg.styles) curCfg.styles = {};
    curCfg.styles.auditBatchCount = batchCount;
    curCfg.styles.auditBatchIntervalSec = batchIntervalSec;
    saveConfig('styles', false);
  };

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

    // 当前页所有可触发试画的 A/B 预设映射表（key -> { leftName, leftPreset, rightName, rightPreset }）
    const compareTargetMap = new Map();

    // 顶部共享试画测试词 + 种子 + 多图连测组数 + 防限流间隔条
    const testWorkbenchBarHtml = `
      <div class="hm-pa-testbar">
        <div class="hm-pa-testbar-prompt">
          <label class="hm-pa-testbar-lbl" for="hm-pa-test-prompt">体检试画提示词（对比图自动存至图库「诊断对比」专区）</label>
          <input type="text" class="hm-input" id="hm-pa-test-prompt" value="${escapeHtml(testPromptText)}" placeholder="输入用于测试画风的英文 Tag，例如：1girl, 1boy, upper body, indoor, soft sunlight" />
        </div>
        <div class="hm-pa-testbar-ctrl">
          <label class="hm-pa-testbar-lbl" for="hm-pa-batch-count">对比组数</label>
          <select class="hm-select hm-pa-mini-sel" id="hm-pa-batch-count" title="一次对比生成几组不同种子的对比图">
            ${BATCH_COUNT_OPTIONS.map(
              (n) => `<option value="${n}"${batchCount === n ? ' selected' : ''}>${n === 1 ? '1 组（单轮）' : `${n} 组（${n * 2}张）`}</option>`
            ).join('')}
          </select>
        </div>
        <div class="hm-pa-testbar-ctrl">
          <label class="hm-pa-testbar-lbl" for="hm-pa-batch-interval">防限流间隔</label>
          <select class="hm-select hm-pa-mini-sel" id="hm-pa-batch-interval" title="每次向 NovelAI 发图之间的安全冷却间隔，防止触发滥用/限流">
            ${BATCH_INTERVAL_OPTIONS.map(
              (opt) => `<option value="${opt.sec}"${Math.abs(batchIntervalSec - opt.sec) < 0.05 ? ' selected' : ''}>${opt.label}</option>`
            ).join('')}
          </select>
        </div>
        <div class="hm-pa-testbar-seed">
          <label class="hm-pa-testbar-lbl" for="hm-pa-test-seed">对比种子（留空=随机）</label>
          <div class="hm-input-row" style="gap:5px;">
            <input type="number" class="hm-input" id="hm-pa-test-seed" value="${lockedSeed > 0 ? escapeHtml(lockedSeed) : ''}" min="0" max="4294967295" placeholder="自动随机" style="width:118px;" />
            ${
              lockedSeed > 0
                ? `<button type="button" class="hm-btn hm-btn-sm" id="hm-pa-clear-seed" title="恢复为每轮自动随机新种子">随机</button>`
                : ''
            }
          </div>
        </div>
      </div>
    `;

    const scanBodyHtml = (() => {
      const visibleSimPairs = report.similarPairs.filter((pair) => {
        const k = makeSimPairKey(pair.a, pair.b);
        return !dismissedSimKeys.has(k);
      });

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
          <div class="hm-audit-stat${visibleSimPairs.length > 0 ? ' is-warn' : ''}">
            <span class="hm-audit-stat-num">${visibleSimPairs.length}</span>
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
            <button type="button" class="hm-style-group-pill${scanFilter === 'errors' ? ' is-active' : ''}" data-sf="errors">正/负面语法与问题（${report.issuePresets.length}）</button>
            <button type="button" class="hm-style-group-pill${scanFilter === 'dupes' ? ' is-active' : ''}" data-sf="dupes">完全重复（${report.exactDuplicateGroups.length}）</button>
            <button type="button" class="hm-style-group-pill${scanFilter === 'similar' ? ' is-active' : ''}" data-sf="similar">高度相似（${visibleSimPairs.length}）</button>
            <button type="button" class="hm-style-group-pill${scanFilter === 'empty' ? ' is-active' : ''}" data-sf="empty">空预设（${report.emptyPresets.length}）</button>
          </div>
          <div class="hm-btn-group">
            ${
              report.autoFixablePresets.length > 0
                ? `<button type="button" class="hm-btn hm-btn-sm" id="hm-pa-clean-all" title="直接对全部可无损清洗的画风执行去重/去引号/转半角并保存">直接本地清洗全部（${report.autoFixablePresets.length}）</button>`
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
        if (visibleSimPairs.length > 0) {
          blocks.push(`
            <div class="hm-audit-section">
              <div class="hm-audit-sec-title">高度相似预设对（综合比对正面与负面词，展开可左右异色标差异、同种子试画并直接决定去留）</div>
              <div class="hm-audit-list">
                ${visibleSimPairs
                  .map((pair) => {
                    const pairKey = makeSimPairKey(pair.a, pair.b);
                    const isExpanded = expandedSimKeys.has(pairKey);
                    const pA = presets[pair.a] || {};
                    const pB = presets[pair.b] || {};
                    compareTargetMap.set(pairKey, {
                      leftName: pair.a,
                      leftPreset: pA,
                      rightName: pair.b,
                      rightPreset: pB,
                      isSim: true,
                    });
                    const confirmDelB = pendingPairDeleteKey === `${pairKey}::${pair.b}`;
                    const confirmDelA = pendingPairDeleteKey === `${pairKey}::${pair.a}`;

                    return `
                      <div class="hm-audit-item${isExpanded ? ' is-expanded' : ''}">
                        <div class="hm-audit-item-head">
                          <span class="hm-audit-badge is-info">综合重合 ${pair.similarity}%</span>
                          <span class="hm-hint" style="margin:0;">正面 ${pair.posSimilarity}% · 负面 ${pair.negSimilarity}%</span>
                          <span class="hm-audit-item-title">「${escapeHtml(pair.a)}」 ≈ 「${escapeHtml(pair.b)}」</span>
                          <div class="hm-btn-group" style="margin-left:auto;">
                            <button type="button" class="hm-btn hm-btn-xs ${isExpanded ? '' : 'hm-btn-primary'} hm-sim-toggle" data-sim-key="${escapeHtml(pairKey)}">
                              ${isExpanded ? '收起对比' : '左右对比 & 试画'}
                            </button>
                          </div>
                        </div>
                        ${
                          !isExpanded
                            ? `<div class="hm-audit-diff-line">
                                 ${pair.onlyA.length ? `<span>正面仅「${escapeHtml(pair.a)}」有：${escapeHtml(pair.onlyA.join(', '))}</span>` : ''}
                                 ${pair.onlyB.length ? `<span>正面仅「${escapeHtml(pair.b)}」有：${escapeHtml(pair.onlyB.join(', '))}</span>` : ''}
                                 ${pair.negOnlyA?.length ? `<span>负面仅「${escapeHtml(pair.a)}」有：${escapeHtml(pair.negOnlyA.join(', '))}</span>` : ''}
                                 ${pair.negOnlyB?.length ? `<span>负面仅「${escapeHtml(pair.b)}」有：${escapeHtml(pair.negOnlyB.join(', '))}</span>` : ''}
                               </div>`
                            : `<div class="hm-ab-panel">
                                 ${renderDiffLegendBar(
                                   pairKey,
                                   `橙底 = 仅「${pair.a}」有`,
                                   `青底 = 仅「${pair.b}」有`,
                                   '灰底 = 两者共有',
                                   pA,
                                   pB
                                 )}
                                 ${renderFieldDiffBlock('前置画风词', pA.fixedPrompt, pB.fixedPrompt, pair.a, pair.b, { showTrans: transEnabledKeys.has(pairKey), getTrans: getTagZh })}
                                 ${renderFieldDiffBlock('后置补充词', pA.fixedPromptEnd, pB.fixedPromptEnd, pair.a, pair.b, { showTrans: transEnabledKeys.has(pairKey), getTrans: getTagZh })}
                                 ${renderFieldDiffBlock('负面提示词', pA.negativePrompt, pB.negativePrompt, pair.a, pair.b, { showTrans: transEnabledKeys.has(pairKey), getTrans: getTagZh })}
                                 ${renderAbTestImageSection(pairKey, pair.a, pair.b, { isSim: true })}
                                 ${renderFollowUpWorkbench(pairKey, { allowApplyPatch: false, isSim: true })}
                                 <div class="hm-ab-decision-bar">
                                   <span class="hm-hint" style="margin:0;">看完对比直接决定：</span>
                                   <div class="hm-btn-group">
                                     ${
                                       confirmDelB
                                         ? `<button type="button" class="hm-btn hm-btn-xs hm-btn-danger hm-sim-del-confirm" data-sim-key="${escapeHtml(pairKey)}" data-del-name="${escapeHtml(pair.b)}" data-keep-name="${escapeHtml(pair.a)}">确认删除「${escapeHtml(pair.b)}」</button>
                                            <button type="button" class="hm-btn hm-btn-xs hm-sim-del-cancel">取消</button>`
                                         : `<button type="button" class="hm-btn hm-btn-xs hm-btn-danger hm-sim-del-ask" data-del-key="${escapeHtml(`${pairKey}::${pair.b}`)}">保留「${escapeHtml(pair.a)}」· 删「${escapeHtml(pair.b)}」</button>`
                                     }
                                     ${
                                       confirmDelA
                                         ? `<button type="button" class="hm-btn hm-btn-xs hm-btn-danger hm-sim-del-confirm" data-sim-key="${escapeHtml(pairKey)}" data-del-name="${escapeHtml(pair.a)}" data-keep-name="${escapeHtml(pair.b)}">确认删除「${escapeHtml(pair.a)}」</button>
                                            <button type="button" class="hm-btn hm-btn-xs hm-sim-del-cancel">取消</button>`
                                         : `<button type="button" class="hm-btn hm-btn-xs hm-btn-danger hm-sim-del-ask" data-del-key="${escapeHtml(`${pairKey}::${pair.a}`)}">保留「${escapeHtml(pair.b)}」· 删「${escapeHtml(pair.a)}」</button>`
                                     }
                                     <button type="button" class="hm-btn hm-btn-xs hm-sim-keep-both" data-sim-key="${escapeHtml(pairKey)}">两套都留</button>
                                   </div>
                                 </div>
                               </div>`
                        }
                      </div>`;
                  })
                  .join('')}
              </div>
            </div>
          `);
        } else if (scanFilter === 'similar') {
          blocks.push(`<div class="hm-notice">未发现重合度 ≥ 78% 的高度相似画风预设。</div>`);
        }
      }

      // 3. 单条语法 / 极端权重 / 偏置词 / 负面词误排 / 重复 / 冲突明细
      if (scanFilter === 'all' || scanFilter === 'errors') {
        const list = report.issuePresets.filter((it) =>
          scanFilter === 'errors' ? true : !it.isEmpty || it.issues.some((x) => x.code !== 'empty_preset')
        );
        if (list.length > 0) {
          blocks.push(`
            <div class="hm-audit-section">
              <div class="hm-audit-sec-title">正/负面提示词语法错误、极端权重、偏置词与冲突明细（${list.length} 套）</div>
              <div class="hm-audit-list">
                ${list
                  .map((it) => {
                    const orig = presets[it.name] || {};
                    const isExpanded = expandedIssueNames.has(it.name);
                    const issueKey = `issue::${it.name}`;
                    let draft = null;
                    if (isExpanded) {
                      draft = getOrInitIssueDraft(it.name, orig);
                      compareTargetMap.set(issueKey, {
                        leftName: `${it.name}（原版）`,
                        leftPreset: orig,
                        rightName: `${it.name}（修改版）`,
                        rightPreset: { ...orig, ...draft },
                      });
                    }
                    return `
                      <div class="hm-audit-item${isExpanded ? ' is-expanded' : ''}">
                        <div class="hm-audit-item-head">
                          <span class="hm-audit-badge ${it.errorCount > 0 ? 'is-err' : it.warnCount > 0 ? 'is-warn' : 'is-info'}">
                            ${it.errorCount > 0 ? `${it.errorCount} 错误` : it.warnCount > 0 ? `${it.warnCount} 警告` : `${it.infoCount} 提示`}
                          </span>
                          <span class="hm-audit-item-title">${escapeHtml(it.name)}</span>
                          <span class="hm-hint">[${escapeHtml(it.group)}]</span>
                          <div class="hm-btn-group" style="margin-left:auto;">
                            <button type="button" class="hm-btn hm-btn-xs ${isExpanded ? '' : 'hm-btn-primary'} hm-issue-toggle" data-sname="${escapeHtml(it.name)}">
                              ${isExpanded ? '收起对比' : '对比 & 试画'}
                            </button>
                            <button type="button" class="hm-btn hm-btn-xs hm-pa-send-ai" data-sname="${escapeHtml(it.name)}">预设诊断</button>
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
                        ${
                          isExpanded && draft
                            ? `<div class="hm-ab-panel" data-issue-panel="${escapeHtml(it.name)}">
                                 ${renderDiffLegendBar(
                                   issueKey,
                                   '橙底 = 原版将被删/改动的词',
                                   '青底 = 右侧新版本保留/改后的词',
                                   '灰底 = 两侧一致',
                                   orig,
                                   draft
                                 )}
                                 <div class="hm-issue-diff-wrap" data-issue-diff="${escapeHtml(it.name)}">
                                   ${renderFieldDiffBlock('前置画风词', orig.fixedPrompt, draft.fixedPrompt, '原版（当前）', '右侧整理/修改版', { showTrans: transEnabledKeys.has(issueKey), getTrans: getTagZh })}
                                   ${renderFieldDiffBlock('后置补充词', orig.fixedPromptEnd, draft.fixedPromptEnd, '原版（当前）', '右侧整理/修改版', { showTrans: transEnabledKeys.has(issueKey), getTrans: getTagZh })}
                                   ${renderFieldDiffBlock('负面提示词', orig.negativePrompt, draft.negativePrompt, '原版（当前）', '右侧整理/修改版', { showTrans: transEnabledKeys.has(issueKey), getTrans: getTagZh })}
                                 </div>
                                 <details class="hm-ab-edit-details">
                                   <summary>手动微调右侧版本（前置 / 后置 / 负面词，改完可直接出图对比）</summary>
                                   <div class="hm-ab-edit-grid">
                                     <div class="hm-field">
                                       <label class="hm-label">右侧前置画风词</label>
                                       <textarea class="hm-textarea hm-issue-edit-field" data-sname="${escapeHtml(it.name)}" data-field="fixedPrompt" style="min-height:74px;">${escapeHtml(draft.fixedPrompt)}</textarea>
                                     </div>
                                     <div class="hm-field">
                                       <label class="hm-label">右侧后置补充词</label>
                                       <textarea class="hm-textarea hm-issue-edit-field" data-sname="${escapeHtml(it.name)}" data-field="fixedPromptEnd" style="min-height:54px;">${escapeHtml(draft.fixedPromptEnd)}</textarea>
                                     </div>
                                     <div class="hm-field">
                                       <label class="hm-label">右侧负面提示词</label>
                                       <textarea class="hm-textarea hm-issue-edit-field" data-sname="${escapeHtml(it.name)}" data-field="negativePrompt" style="min-height:66px;">${escapeHtml(draft.negativePrompt)}</textarea>
                                     </div>
                                   </div>
                                   <div class="hm-btn-group" style="margin-top:6px;">
                                     <button type="button" class="hm-btn hm-btn-xs hm-issue-reset-clean" data-sname="${escapeHtml(it.name)}">重置为自动清洗版</button>
                                     <button type="button" class="hm-btn hm-btn-xs hm-issue-reset-orig" data-sname="${escapeHtml(it.name)}">填回原版内容</button>
                                   </div>
                                 </details>
                                 ${renderAbTestImageSection(issueKey, '原版', '右侧修改版')}
                                 ${renderFollowUpWorkbench(issueKey, { allowApplyPatch: true, isSim: false })}
                                 <div class="hm-ab-decision-bar">
                                   <span class="hm-hint" style="margin:0;">确认出图效果后再决定：</span>
                                   <div class="hm-btn-group">
                                     <button type="button" class="hm-btn hm-btn-xs hm-issue-keep-orig" data-sname="${escapeHtml(it.name)}">保留原版</button>
                                     <button type="button" class="hm-btn hm-btn-xs hm-btn-primary hm-issue-apply-right" data-sname="${escapeHtml(it.name)}" data-ab-key="${escapeHtml(issueKey)}">${
                                       getAbScope(issueKey) === 'pos_only'
                                         ? '仅保存正面修改'
                                         : getAbScope(issueKey) === 'neg_only'
                                           ? '仅保存负面修改'
                                           : '采用右侧全部并保存'
                                     }</button>
                                   </div>
                                 </div>
                               </div>`
                            : ''
                        }
                      </div>`;
                  })
                  .join('')}
              </div>
            </div>
          `);
        } else if (scanFilter === 'errors') {
          blocks.push(`<div class="hm-notice">太棒了，本地规则未扫描到正/负面提示词的语法、权重、偏置词、重复或冲突问题。</div>`);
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
          `<div class="hm-notice">全库 ${report.totalCount} 套画风预设体检非常干净！如需针对单套画师串试画调优，可切到「预设诊断」；如需全库分组规划，可切到「整理助手」。</div>`
        );
      }

      return `${testWorkbenchBarHtml}${statsHtml}${toolbarHtml}${blocks.join('')}`;
    })();

    // 标签页 2「整理助手」：独立全库整理顾问页
    const organizeBodyHtml = (() => {
      return `
        <div class="hm-notice" style="margin-bottom:10px;">
          当前模型：<strong>${escapeHtml(providerLabel)}</strong> · <code>${escapeHtml(activeModel)}</code>（自动结合全库 ${report.totalCount} 套画风摘要与体检结果回答）。
        </div>
        <div class="hm-audit-stats" style="margin-bottom:12px;">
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
            <span class="hm-audit-stat-num">${report.emptyPresets.length}</span>
            <span class="hm-audit-stat-lbl">空预设</span>
          </div>
        </div>
        <div class="hm-audit-section">
          <div class="hm-audit-sec-title">全库整理顾问</div>
          <div class="hm-field">
            <textarea class="hm-textarea" id="hm-pa-ask-input" style="min-height:84px;" placeholder="例如：帮我把这批画风按风格给出分组建议；或者告诉我哪些重复/相似的画风可以优先删掉？">${escapeHtml(aiAskText)}</textarea>
          </div>
          <div class="hm-btn-group" style="justify-content:space-between;align-items:center;">
            <div class="hm-btn-group">
              <button type="button" class="hm-btn hm-btn-xs hm-pa-quick-q" data-q="请帮我把当前全部画风预设按风格类型给出清晰的分组规划建议（如厚涂、平涂赛璐璐、韩漫、水彩等），并列出每个分组建议放哪些画风。">规划分组</button>
              <button type="button" class="hm-btn hm-btn-xs hm-pa-quick-q" data-q="请结合体检报告里的完全重复与高度相似画风，帮我整理一份可安全删除或合并精简的优先清单。">精简去重</button>
              <button type="button" class="hm-btn hm-btn-xs hm-pa-quick-q" data-q="请帮我排查当前画风库里最容易导致性别错乱、过拟合崩坏或正负面冲突的问题预设，按优先级告诉我怎么改。">排雷优先项</button>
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

    // 标签页 3「预设诊断」：单套画风常驻提示词展示 + 翻译 + 手动微调 + 实时试画多组对比 + AI 诊断 + 带图追问
    const diagnoseBodyHtml = (() => {
      const targetPreset = presets[selectedAiStyle] || {};
      const draft = getOrInitDiagnoseDraft(selectedAiStyle, targetPreset);
      const aiReport = aiSingleResultMap.get(selectedAiStyle) || null;
      const latestLogInfo = getLatestGenLogForStyle(selectedAiStyle, curCfg);
      const aiCompareKey = `ai::${selectedAiStyle}`;
      const hasModified = isPresetDraftModified(targetPreset, draft);
      const rightColTitle =
        draft.source === 'ai'
          ? 'AI 修复版'
          : draft.source === 'local'
            ? '本地清洗版'
            : hasModified
              ? '优化修改版'
              : '优化草稿（与原版一致）';

      compareTargetMap.set(aiCompareKey, {
        leftName: `${selectedAiStyle}（原版）`,
        leftPreset: targetPreset,
        rightName: `${selectedAiStyle}（${draft.source === 'ai' ? 'AI 修复版' : '优化版'}）`,
        rightPreset: {
          ...targetPreset,
          fixedPrompt: draft.fixedPrompt,
          fixedPromptEnd: draft.fixedPromptEnd,
          negativePrompt: draft.negativePrompt,
        },
      });

      const localScanForStyle = report.issuePresets.find((x) => x.name === selectedAiStyle);

      return `
        ${testWorkbenchBarHtml}
        <div class="hm-audit-section">
          <div class="hm-field">
            <label class="hm-label" for="hm-pa-ai-style">当前诊断画风（复用模型：${escapeHtml(providerLabel)} · <code>${escapeHtml(activeModel)}</code>）</label>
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
                ${aiSingleLoading ? 'AI 诊断中...' : '让 AI 诊断并整理'}
              </button>
            </div>
          </div>

          ${
            latestLogInfo.log
              ? `
              <div class="hm-audit-log-box">
                <label class="hm-audit-log-check">
                  <input type="checkbox" id="hm-pa-inc-log" ${includeLatestLog ? 'checked' : ''} />
                  <span>AI 诊断时附带最近一次出图记录（${latestLogInfo.matchedStyle ? '同画风' : `最近画风：${escapeHtml(latestLogInfo.log.styleName || '未知')}`} · ${escapeHtml(latestLogInfo.log.model || 'NAI')}）</span>
                </label>
                <div class="hm-audit-log-preview" title="${escapeHtml(latestLogInfo.log.rawTag || '')}">
                  原剧情 Tag：${escapeHtml(String(latestLogInfo.log.rawTag || '(无)').slice(0, 120))}${String(latestLogInfo.log.rawTag || '').length > 120 ? '...' : ''}
                </div>
              </div>`
              : ''
          }

          <div class="hm-field">
            <label class="hm-label" for="hm-pa-ai-goal">出图问题 / AI 诊断要求（可选，也可直接在下方手动改词并试画对比）</label>
            <div class="hm-style-group-pills" style="margin-bottom:6px;">
              ${SYMPTOM_CHIPS.map(
                (chip, idx) =>
                  `<button type="button" class="hm-style-group-pill hm-pa-symptom-chip" data-idx="${idx}">${escapeHtml(chip.label)}</button>`
              ).join('')}
            </div>
            <textarea class="hm-textarea" id="hm-pa-ai-goal" style="min-height:52px;" placeholder="例如：明明剧情是男女拥抱，却直接画出了两个男生，帮我看看画师串和负面词里到底哪个词或权重搞的鬼，顺便整理去重">${escapeHtml(aiGoalText)}</textarea>
          </div>
          ${aiSingleError ? `<div class="hm-notice hm-notice-err">${escapeHtml(aiSingleError)}</div>` : ''}

          ${
            localScanForStyle && !aiReport
              ? `<div class="hm-audit-local-hint">
                   <div class="hm-audit-local-hint-head">
                     <strong>本地规则发现 ${localScanForStyle.issues.length} 项提示</strong>
                     <button type="button" class="hm-btn hm-btn-xs" id="hm-pa-diag-local-clean">一键填入本地清洗版</button>
                   </div>
                   <ul class="hm-audit-issue-ul" style="margin-top:4px;">
                     ${localScanForStyle.issues
                       .map(
                         (iss) =>
                           `<li class="is-${iss.severity}"><strong>[${escapeHtml(iss.fieldLabel)}]</strong> ${escapeHtml(iss.detail)}</li>`
                       )
                       .join('')}
                   </ul>
                 </div>`
              : ''
          }

          ${
            aiReport
              ? `<div class="hm-audit-ai-report">
                   <div class="hm-audit-rootcause">
                     <div class="hm-audit-rootcause-title">AI 问题根因诊断${aiReport.usedLog ? '（已结合最近出图记录）' : ''}</div>
                     <div class="hm-audit-rootcause-body">${escapeHtml(aiReport.rootCause)}</div>
                   </div>
                   ${
                     aiReport.summary && aiReport.summary !== aiReport.rootCause
                       ? `<div class="hm-audit-ai-summary" style="margin-top:8px;">${escapeHtml(aiReport.summary)}</div>`
                       : ''
                   }
                   ${
                     Array.isArray(aiReport.issues) && aiReport.issues.length > 0
                       ? `<ul class="hm-audit-issue-ul" style="margin:6px 0 0;">
                            ${aiReport.issues
                              .map(
                                (iss) =>
                                  `<li class="is-${iss.severity}"><strong>[${escapeHtml(iss.field)}]</strong> ${escapeHtml(iss.detail)}</li>`
                              )
                              .join('')}
                          </ul>`
                       : ''
                   }
                 </div>`
              : ''
          }

          <!-- 常驻单套预设提示词对照 + 手动微调 + 试画与多组对比工作台 -->
          <div class="hm-audit-ai-card">
            <div style="margin-bottom:8px;">
              ${renderDiffLegendBar(
                aiCompareKey,
                '橙底 = 原版被删/改动的词',
                '青底 = 右侧新增/改后的词',
                '灰底 = 两侧一致',
                targetPreset,
                draft
              )}
            </div>
            <div id="hm-pa-ai-diff-wrap">
              ${renderFieldDiffBlock('前置画风词', targetPreset.fixedPrompt, draft.fixedPrompt, '原版（当前保存）', rightColTitle, { showTrans: transEnabledKeys.has(aiCompareKey), getTrans: getTagZh, showWhenEmpty: true })}
              ${renderFieldDiffBlock('后置补充词', targetPreset.fixedPromptEnd, draft.fixedPromptEnd, '原版（当前保存）', rightColTitle, { showTrans: transEnabledKeys.has(aiCompareKey), getTrans: getTagZh })}
              ${renderFieldDiffBlock('负面提示词', targetPreset.negativePrompt, draft.negativePrompt, '原版（当前保存）', rightColTitle, { showTrans: transEnabledKeys.has(aiCompareKey), getTrans: getTagZh, showWhenEmpty: true })}
            </div>

            <details class="hm-ab-edit-details" ${!aiReport ? 'open' : ''} style="margin-top:8px;">
              <summary>编辑右侧优化版提示词（可直接调整画师串 / 权重 / 负面词并实时出图对比）</summary>
              <div class="hm-ab-edit-grid">
                <div class="hm-field">
                  <label class="hm-label">右侧前置画风词</label>
                  <textarea class="hm-textarea hm-ai-edit-field" data-field="fixedPrompt" style="min-height:76px;">${escapeHtml(draft.fixedPrompt)}</textarea>
                </div>
                <div class="hm-field">
                  <label class="hm-label">右侧后置补充词</label>
                  <textarea class="hm-textarea hm-ai-edit-field" data-field="fixedPromptEnd" style="min-height:50px;">${escapeHtml(draft.fixedPromptEnd)}</textarea>
                </div>
                <div class="hm-field">
                  <label class="hm-label">右侧负面提示词</label>
                  <textarea class="hm-textarea hm-ai-edit-field" data-field="negativePrompt" style="min-height:66px;">${escapeHtml(draft.negativePrompt)}</textarea>
                </div>
              </div>
              <div class="hm-btn-group" style="margin-top:6px;">
                <button type="button" class="hm-btn hm-btn-xs" id="hm-pa-diag-clean-btn">本地无损清洗右侧</button>
                <button type="button" class="hm-btn hm-btn-xs" id="hm-pa-diag-reset-btn">还原为原版内容</button>
              </div>
            </details>

            <div style="margin-top:10px;">
              ${renderAbTestImageSection(aiCompareKey, '原版', draft.source === 'ai' ? 'AI 修复版' : '优化版')}
            </div>
            <div style="margin-top:10px;">
              ${renderFollowUpWorkbench(aiCompareKey, { allowApplyPatch: true, isSim: false, defaultOpen: Boolean(aiReport) })}
            </div>

            <div class="hm-ab-decision-bar" style="margin-top:10px;">
              <span class="hm-hint" style="margin:0;">${
                hasModified
                  ? '右侧已有改动 · 确认对比图效果后再决定是否保存：'
                  : '当前右侧与原版一致 · 可手动微调上方词条或点「让 AI 诊断并整理」'
              }</span>
              <div class="hm-btn-group">
                <button type="button" class="hm-btn hm-btn-sm" id="hm-pa-ai-apply-draft" data-ab-key="${escapeHtml(aiCompareKey)}" ${!hasModified ? 'disabled' : ''}>填入草稿微调</button>
                <button type="button" class="hm-btn hm-btn-sm hm-btn-primary" id="hm-pa-ai-apply-save" data-ab-key="${escapeHtml(aiCompareKey)}" ${!hasModified ? 'disabled' : ''}>${
                  getAbScope(aiCompareKey) === 'pos_only'
                    ? '仅保存正面修改'
                    : getAbScope(aiCompareKey) === 'neg_only'
                      ? '仅保存负面修改'
                      : '采用右侧全部并保存'
                }</button>
              </div>
            </div>
          </div>
        </div>
      `;
    })();

    const activeBodyHtml =
      activeTab === 'scan'
        ? scanBodyHtml
        : activeTab === 'organize'
          ? organizeBodyHtml
          : diagnoseBodyHtml;

    modal.innerHTML = `
      <div class="hm-modal-card hm-modal-card-audit" role="dialog" aria-modal="true" aria-label="画风预设体检与诊断">
        <div class="hm-modal-head">
          <h3 class="hm-modal-title">画风预设体检与诊断</h3>
          <button type="button" class="hm-icon-btn" data-act="close" title="关闭">✕</button>
        </div>
        <div class="hm-audit-tabs">
          <button type="button" class="hm-audit-tab${activeTab === 'scan' ? ' is-active' : ''}" data-atab="scan">快速体检</button>
          <button type="button" class="hm-audit-tab${activeTab === 'organize' ? ' is-active' : ''}" data-atab="organize">整理助手</button>
          <button type="button" class="hm-audit-tab${activeTab === 'diagnose' ? ' is-active' : ''}" data-atab="diagnose">预设诊断</button>
        </div>
        <div class="hm-modal-body" data-hm-scroll-key="preset_audit:${activeTab}">
          ${activeBodyHtml}
        </div>
        <div class="hm-modal-foot">
          <button type="button" class="hm-btn hm-btn-primary" data-act="close">关闭</button>
        </div>
      </div>
    `;

    // 顶部测试提示词、多图组数、防限流间隔与种子事件
    modal.querySelector('#hm-pa-test-prompt')?.addEventListener('input', (e) => {
      persistTestPrompt(e.target.value);
    });
    modal.querySelector('#hm-pa-batch-count')?.addEventListener('change', (e) => {
      const v = Math.floor(Number(e.target.value));
      batchCount = BATCH_COUNT_OPTIONS.includes(v) ? v : 1;
      persistBatchSettings();
      renderInner();
    });
    modal.querySelector('#hm-pa-batch-interval')?.addEventListener('change', (e) => {
      const v = Number(e.target.value);
      batchIntervalSec = Number.isFinite(v) && v >= 2 ? v : 3.5;
      persistBatchSettings();
      renderInner();
    });
    modal.querySelector('#hm-pa-test-seed')?.addEventListener('change', (e) => {
      const raw = String(e.target.value || '').trim();
      const n = Math.floor(Number(raw));
      lockedSeed = raw && Number.isFinite(n) && n > 0 ? Math.min(4294967295, n) : 0;
      renderInner();
    });
    modal.querySelector('#hm-pa-clear-seed')?.addEventListener('click', () => {
      lockedSeed = 0;
      renderInner();
    });

    // 对比范围切换（正负都改 / 只改正面 / 只改负面）
    modal.querySelectorAll('.hm-ab-scope-btn:not(.hm-fu-pair-btn)').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.abKey;
        const scope = btn.dataset.scope;
        if (!key || !scope) return;
        abScopeMap.set(key, scope);
        renderInner();
      });
    });

    // 切页签（快速体检 / 整理助手 / 预设诊断）
    modal.querySelectorAll('[data-atab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = normalizeInitialTab(btn.dataset.atab);
        pendingDeleteName = '';
        pendingPairDeleteKey = '';
        renderInner();
      });
    });

    // 本地筛选
    modal.querySelectorAll('[data-sf]').forEach((btn) => {
      btn.addEventListener('click', () => {
        scanFilter = btn.dataset.sf || 'all';
        pendingDeleteName = '';
        pendingPairDeleteKey = '';
        renderInner();
      });
    });

    // 安全防限流冷却等待（每两张图之间强制遵守安全间隔，支持随时中断）
    const waitSafeInterval = async (slot, nextLabel) => {
      const cfgNow = getConfig();
      const cfgGap = Number(cfgNow.general?.genIntervalMs) || 0;
      const targetMs = Math.max(Math.round(batchIntervalSec * 1000), cfgGap, 2000);
      const startAt = Date.now();
      let lastShownSec = -1;
      while (true) {
        if (slot.cancelRequested || !modal.isConnected) return false;
        const remain = targetMs - (Date.now() - startAt);
        if (remain <= 0) return true;
        const secDisplay = Math.ceil(remain / 500) / 2; // 0.5s 粒度显示
        if (secDisplay !== lastShownSec) {
          lastShownSec = secDisplay;
          slot.statusText = `防限流安全间隔等待 ${secDisplay.toFixed(1)}s${nextLabel ? `（下一张：${nextLabel}）` : ''}...`;
          if (modal.isConnected) renderInner();
        }
        await sleepMs(Math.min(250, remain));
      }
    };

    // 单张试画核心执行（写入指定 pairIdx 的 left/right）
    const runSingleImageIntoPair = async (key, pairIdx, side, target, useSeed, stepStatus = '') => {
      const slot = getOrInitSlot(key);
      if (!slot.pairs[pairIdx]) {
        slot.pairs[pairIdx] = { seed: useSeed, left: {}, right: {} };
      }
      const pair = slot.pairs[pairIdx];
      if (!pair.seed) pair.seed = useSeed;

      const scope = getAbScope(key);
      const scopeLabel = getScopeLabel(scope, Boolean(target.isSim));
      const presetObj =
        side === 'left'
          ? target.leftPreset
          : buildScopedRightPreset(target.leftPreset, target.rightPreset, scope);
      const styleLabel = side === 'left' ? target.leftName : target.rightName;
      const auditLabel = side === 'right' ? `${styleLabel}（${scopeLabel}）` : styleLabel;

      pair[side] = { loading: true, seed: useSeed, scopeLabel, auditLabel, styleLabel };
      if (stepStatus) slot.statusText = stepStatus;
      if (modal.isConnected) renderInner();

      try {
        const res = await generateTestPreviewWithNovelAI(testPromptText, {
          styleName: styleLabel,
          stylePresetOverride: presetObj,
          seed: useSeed,
          auditLabel,
        });
        pair[side] = {
          loading: false,
          dataUrl: res.dataUrl,
          durationSec: res.durationSec,
          seed: res.seed,
          scopeLabel,
          auditLabel,
          styleLabel,
          entry: res.savedEntry || null,
          md5: res.md5 || '',
          genParams: res.genParams || null,
          error: '',
        };
        pair.seed = res.seed || useSeed;
        slot.activeAttachIdx = pairIdx;
        return { ok: true, rateLimited: false };
      } catch (err) {
        const errMsg = err?.message || '试画失败';
        pair[side] = {
          loading: false,
          dataUrl: '',
          error: errMsg,
          seed: useSeed,
          scopeLabel,
          auditLabel,
          styleLabel,
        };
        const rl = isRateLimitLikeError(errMsg);
        if (!rl) {
          showToast(errMsg, 'error');
        }
        return { ok: false, rateLimited: rl, error: errMsg };
      } finally {
        if (modal.isConnected) renderInner();
      }
    };

    // 批量/单轮试画调度器（自动按安全间隔串行请求，避免触发 NovelAI 滥用保护）
    const executeCompareRun = async (key, side, target) => {
      const slot = getOrInitSlot(key);
      if (slot.running) return;

      slot.running = true;
      slot.cancelRequested = false;
      slot.statusText = '';

      const rounds = Math.max(1, Math.min(4, batchCount));
      let hasGeneratedAnyInThisRun = false;

      try {
        if (side === 'both') {
          slot.pairs = [];
          for (let r = 0; r < rounds; r++) {
            if (slot.cancelRequested || !modal.isConnected) break;
            const roundSeed = lockedSeed > 0 ? Math.min(4294967295, lockedSeed + r) : makeSessionSeed();
            slot.pairs.push({ seed: roundSeed, left: {}, right: {} });

            if (hasGeneratedAnyInThisRun) {
              const keepGoing = await waitSafeInterval(slot, `第 ${r + 1}/${rounds} 组 · 左图`);
              if (!keepGoing) break;
            }

            const leftRes = await runSingleImageIntoPair(
              key,
              r,
              'left',
              target,
              roundSeed,
              rounds > 1 ? `连测中：第 ${r + 1}/${rounds} 组 · 左图（种子 ${roundSeed}）` : `正在生成左图（种子 ${roundSeed}）...`
            );
            hasGeneratedAnyInThisRun = true;
            if (leftRes.rateLimited) {
              showToast('检测到 NovelAI 限流/频繁提示，已自动停止后续连测，请调大防限流间隔后再试', 'error');
              break;
            }
            if (slot.cancelRequested || !modal.isConnected) break;

            // 左右两张图之间同样严格遵守安全间隔，防止触发并发/短时高频限流
            const keepGoingRight = await waitSafeInterval(
              slot,
              rounds > 1 ? `第 ${r + 1}/${rounds} 组 · 右图` : '右图对比'
            );
            if (!keepGoingRight) break;

            const rightRes = await runSingleImageIntoPair(
              key,
              r,
              'right',
              target,
              roundSeed,
              rounds > 1 ? `连测中：第 ${r + 1}/${rounds} 组 · 右图（种子 ${roundSeed}）` : `正在生成右图（种子 ${roundSeed}）...`
            );
            if (rightRes.rateLimited) {
              showToast('检测到 NovelAI 限流/频繁提示，已自动停止后续连测，请调大防限流间隔后再试', 'error');
              break;
            }
          }
        } else if (side === 'left' || side === 'right') {
          if (rounds === 1) {
            // 单张试画：若已有 1 组且另一侧有图而本侧无图或种子未对齐，则在当前组补齐对比；否则覆盖/新建第 1 组
            const existingPair = slot.pairs.length > 0 ? slot.pairs[slot.pairs.length - 1] : null;
            const otherSide = side === 'left' ? 'right' : 'left';
            const otherSeed = Number(existingPair?.[otherSide]?.seed) || 0;
            const selfSeed = Number(existingPair?.[side]?.seed) || 0;
            const targetIdx = existingPair ? slot.pairs.length - 1 : 0;
            const singleSeed =
              lockedSeed > 0
                ? lockedSeed
                : otherSeed > 0 && selfSeed !== otherSeed
                  ? otherSeed
                  : makeSessionSeed();
            if (!existingPair) {
              slot.pairs.push({ seed: singleSeed, left: {}, right: {} });
            }
            const res = await runSingleImageIntoPair(
              key,
              targetIdx,
              side,
              target,
              singleSeed,
              `正在生成${side === 'left' ? '左图' : '右图'}（种子 ${singleSeed}）...`
            );
            if (res.rateLimited) {
              showToast('检测到 NovelAI 限流提示，请稍等片刻或调大防限流间隔后再试', 'error');
            }
          } else {
            // 多张单侧连画（如一次画 3 张原版看该画师串稳定性）
            if (slot.pairs.length !== rounds) {
              const nextPairs = [];
              for (let r = 0; r < rounds; r++) {
                const prev = slot.pairs[r];
                const seed =
                  lockedSeed > 0
                    ? Math.min(4294967295, lockedSeed + r)
                    : Number(prev?.seed) > 0
                      ? Number(prev.seed)
                      : makeSessionSeed();
                nextPairs.push(prev ? { ...prev, seed } : { seed, left: {}, right: {} });
              }
              slot.pairs = nextPairs;
            }
            for (let r = 0; r < rounds; r++) {
              if (slot.cancelRequested || !modal.isConnected) break;
              const pair = slot.pairs[r];
              const otherSide = side === 'left' ? 'right' : 'left';
              const roundSeed =
                lockedSeed > 0
                  ? Math.min(4294967295, lockedSeed + r)
                  : Number(pair?.[otherSide]?.seed) > 0
                    ? Number(pair[otherSide].seed)
                    : makeSessionSeed();
              pair.seed = roundSeed;

              if (hasGeneratedAnyInThisRun) {
                const keepGoing = await waitSafeInterval(
                  slot,
                  `第 ${r + 1}/${rounds} 张（${side === 'left' ? '左图' : '右图'}）`
                );
                if (!keepGoing) break;
              }
              const res = await runSingleImageIntoPair(
                key,
                r,
                side,
                target,
                roundSeed,
                `连画中：第 ${r + 1}/${rounds} 张（${side === 'left' ? '左图' : '右图'} · 种子 ${roundSeed}）`
              );
              hasGeneratedAnyInThisRun = true;
              if (res.rateLimited) {
                showToast('检测到 NovelAI 限流/频繁提示，已自动停止后续连画，请调大防限流间隔后再试', 'error');
                break;
              }
            }
          }
        }
      } finally {
        const wasCancelled = slot.cancelRequested;
        slot.running = false;
        slot.cancelRequested = false;
        slot.statusText = wasCancelled ? '已手动停止连测（已保留已生成的对比图）' : '';
        if (modal.isConnected) renderInner();
      }
    };

    modal.querySelectorAll('.hm-ab-gen-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const key = btn.dataset.abKey;
        const side = btn.dataset.side;
        const target = compareTargetMap.get(key);
        if (!target) return;
        if (!String(testPromptText || '').trim()) {
          showToast('请先在顶部填写体检试画提示词', 'error');
          modal.querySelector('#hm-pa-test-prompt')?.focus();
          return;
        }
        await executeCompareRun(key, side, target);
      });
    });

    modal.querySelectorAll('.hm-ab-stop-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.abKey;
        const slot = testImgCache.get(key);
        if (!slot) return;
        slot.cancelRequested = true;
        slot.statusText = '正在停止连测（当前请求完成后立即停止）...';
        renderInner();
      });
    });

    modal.querySelectorAll('.hm-ab-clear-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.abKey;
        if (!key) return;
        testImgCache.delete(key);
        renderInner();
      });
    });

    // 点击试画图放大看图（支持在全部多组对比图间无缝左右翻页，且浮于诊断弹窗之上）
    modal.querySelectorAll('.hm-ab-img-preview').forEach((imgEl) => {
      imgEl.addEventListener('click', () => {
        const key = imgEl.dataset.abZoom;
        const pairIdx = Number(imgEl.dataset.pairIdx) || 0;
        const side = imgEl.dataset.side;
        const slot = testImgCache.get(key);
        const st = slot?.pairs?.[pairIdx]?.[side];
        if (!st?.dataUrl || typeof openLightbox !== 'function') return;

        const multi = (slot?.pairs?.length || 0) > 1;
        const buildViewerEntry = (sObj, fallbackLabel) => ({
          ...(sObj.entry || {}),
          md5: sObj.md5 || sObj.entry?.md5 || '',
          date: sObj.entry?.date || Date.now(),
          genParams: sObj.entry?.genParams || sObj.genParams || {
            category: 'audit',
            isAuditTest: true,
            auditLabel: sObj.auditLabel || fallbackLabel,
            styleName: sObj.styleLabel || fallbackLabel,
            displayPrompt: testPromptText,
            seed: sObj.seed,
          },
          _directSrc: sObj.dataUrl,
        });

        const compareList = [];
        let initialIdx = 0;
        (slot?.pairs || []).forEach((p, idx) => {
          const prefix = multi ? `第 ${idx + 1} 组 · ` : '';
          if (p?.left?.dataUrl) {
            if (idx === pairIdx && side === 'left') initialIdx = compareList.length;
            compareList.push(buildViewerEntry(p.left, `${prefix}左侧原版`));
          }
          if (p?.right?.dataUrl) {
            if (idx === pairIdx && side === 'right') initialIdx = compareList.length;
            compareList.push(buildViewerEntry(p.right, `${prefix}右侧对比版`));
          }
        });

        const currentEntry = compareList[initialIdx] || buildViewerEntry(st, imgEl.alt || '体检对比试画');
        openLightbox({
          src: st.dataUrl,
          rawTag: currentEntry.genParams?.displayPrompt || imgEl.alt || '体检对比试画',
          md5: currentEntry.md5 || '',
          entry: currentEntry,
          galleryList: compareList.length > 0 ? compareList : null,
          galleryIndex: initialIdx,
        });
      });
    });

    // 高度相似对：展开/收起 & 决策按钮
    modal.querySelectorAll('.hm-sim-toggle').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.simKey;
        if (!k) return;
        if (expandedSimKeys.has(k)) expandedSimKeys.delete(k);
        else expandedSimKeys.add(k);
        pendingPairDeleteKey = '';
        renderInner();
      });
    });
    modal.querySelectorAll('.hm-sim-del-ask').forEach((btn) => {
      btn.addEventListener('click', () => {
        pendingPairDeleteKey = btn.dataset.delKey || '';
        renderInner();
      });
    });
    modal.querySelectorAll('.hm-sim-del-cancel').forEach((btn) => {
      btn.addEventListener('click', () => {
        pendingPairDeleteKey = '';
        renderInner();
      });
    });
    modal.querySelectorAll('.hm-sim-del-confirm').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const delName = btn.dataset.delName;
        const keepName = btn.dataset.keepName;
        const ok = await deleteStylePresetByName(delName, curCfg);
        pendingPairDeleteKey = '';
        if (ok) {
          renderInner();
          showToast(`已保留「${keepName}」并删除「${delName}」`, 'success');
        }
      });
    });
    modal.querySelectorAll('.hm-sim-keep-both').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.simKey;
        if (k) {
          dismissedSimKeys.add(k);
          expandedSimKeys.delete(k);
        }
        pendingPairDeleteKey = '';
        renderInner();
        showToast('已标记两套均保留');
      });
    });

    // 语法/问题预设：展开/收起、实时编辑右侧草稿、决策按钮
    modal.querySelectorAll('.hm-issue-toggle').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sName = btn.dataset.sname;
        if (!sName) return;
        if (expandedIssueNames.has(sName)) expandedIssueNames.delete(sName);
        else expandedIssueNames.add(sName);
        renderInner();
      });
    });

    modal.querySelectorAll('.hm-issue-edit-field').forEach((ta) => {
      ta.addEventListener('input', (e) => {
        const sName = ta.dataset.sname;
        const field = ta.dataset.field;
        const orig = curCfg.styles.presets[sName];
        if (!orig || !field) return;
        const draft = getOrInitIssueDraft(sName, orig);
        draft[field] = e.target.value;
        const issueKey = `issue::${sName}`;
        compareTargetMap.set(issueKey, {
          leftName: `${sName}（原版）`,
          leftPreset: orig,
          rightName: `${sName}（修改版）`,
          rightPreset: { ...orig, ...draft },
        });
        const diffWrap = modal.querySelector(`.hm-issue-diff-wrap[data-issue-diff="${CSS.escape(sName)}"]`);
        if (diffWrap) {
          const tOpt = { showTrans: transEnabledKeys.has(issueKey), getTrans: getTagZh };
          diffWrap.innerHTML =
            renderFieldDiffBlock('前置画风词', orig.fixedPrompt, draft.fixedPrompt, '原版（当前）', '右侧整理/修改版', tOpt) +
            renderFieldDiffBlock('后置补充词', orig.fixedPromptEnd, draft.fixedPromptEnd, '原版（当前）', '右侧整理/修改版', tOpt) +
            renderFieldDiffBlock('负面提示词', orig.negativePrompt, draft.negativePrompt, '原版（当前）', '右侧整理/修改版', tOpt);
        }
      });
    });

    modal.querySelectorAll('.hm-issue-reset-clean').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sName = btn.dataset.sname;
        const orig = curCfg.styles.presets[sName];
        if (!orig) return;
        const cleaned = localCleanStylePreset(orig);
        issueEditDrafts.set(sName, {
          fixedPrompt: cleaned.fixedPrompt,
          fixedPromptEnd: cleaned.fixedPromptEnd,
          negativePrompt: cleaned.negativePrompt,
        });
        renderInner();
      });
    });
    modal.querySelectorAll('.hm-issue-reset-orig').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sName = btn.dataset.sname;
        const orig = curCfg.styles.presets[sName];
        if (!orig) return;
        issueEditDrafts.set(sName, {
          fixedPrompt: String(orig.fixedPrompt || ''),
          fixedPromptEnd: String(orig.fixedPromptEnd || ''),
          negativePrompt: String(orig.negativePrompt || ''),
        });
        renderInner();
      });
    });
    modal.querySelectorAll('.hm-issue-keep-orig').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sName = btn.dataset.sname;
        if (sName) expandedIssueNames.delete(sName);
        renderInner();
        showToast(`已保留画风「${sName}」原版`);
      });
    });
    modal.querySelectorAll('.hm-issue-apply-right').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sName = btn.dataset.sname;
        const abKey = btn.dataset.abKey || `issue::${sName}`;
        const orig = curCfg.styles.presets[sName];
        if (!orig) return;
        const draft = getOrInitIssueDraft(sName, orig);
        const scope = getAbScope(abKey);
        if (scope !== 'neg_only') {
          orig.fixedPrompt = draft.fixedPrompt;
          orig.fixedPromptEnd = draft.fixedPromptEnd;
        }
        if (scope !== 'pos_only') {
          orig.negativePrompt = draft.negativePrompt;
        }
        commitPresetSnapshot('style', sName, curCfg);
        issueEditDrafts.delete(sName);
        diagnoseDraftMap.delete(sName);
        expandedIssueNames.delete(sName);
        onDataChanged?.();
        renderInner();
        const scopeTxt = scope === 'pos_only' ? '（仅正面）' : scope === 'neg_only' ? '（仅负面）' : '';
        showToast(`已采用右侧版本${scopeTxt}并保存画风「${sName}」`, 'success');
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
        issueEditDrafts.delete(it.name);
        diagnoseDraftMap.delete(it.name);
        fixedCount++;
      }
      if (fixedCount > 0) {
        onDataChanged?.();
        renderInner();
        showToast(`已完成 ${fixedCount} 套画风的本地无损清洗并保存`, 'success');
      } else {
        showToast('没有需要本地清洗的画风');
      }
    });

    // 跳转到该画风编辑
    modal.querySelectorAll('.hm-pa-goto').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sName = btn.dataset.sname;
        if (!sName || !curCfg.styles.presets[sName]) return;
        curCfg.styles.activePresetId = sName;
        saveConfig('styles', true);
        onSwitchStyle?.(sName);
        cancelAllRunningBatches();
        closeActiveDropdown();
        modal.remove();
        showToast(`已切换至画风「${sName}」`);
      });
    });

    // 送入预设诊断页签
    modal.querySelectorAll('.hm-pa-send-ai').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sName = btn.dataset.sname;
        if (!sName || !curCfg.styles.presets[sName]) return;
        selectedAiStyle = sName;
        activeTab = 'diagnose';
        aiSingleError = '';
        renderInner();
      });
    });

    // 删除完全重复/空预设（二次内联确认）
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
        const ok = await deleteStylePresetByName(sName, curCfg);
        pendingDeleteName = '';
        if (ok) {
          renderInner();
          showToast(`已删除画风预设「${sName}」`);
        }
      });
    });

    // ---------- 预设诊断 Tab 控件 ----------
    modal.querySelector('#hm-pa-ai-style')?.addEventListener('change', (e) => {
      selectedAiStyle = e.target.value;
      aiSingleError = '';
      renderInner();
    });

    modal.querySelector('#hm-pa-inc-log')?.addEventListener('change', (e) => {
      includeLatestLog = e.target.checked;
    });

    const aiGoalInput = modal.querySelector('#hm-pa-ai-goal');
    aiGoalInput?.addEventListener('input', (e) => {
      aiGoalText = e.target.value;
    });

    modal.querySelectorAll('.hm-pa-symptom-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.idx);
        const chip = SYMPTOM_CHIPS[idx];
        if (!chip) return;
        aiGoalText = chip.text;
        if (aiGoalInput) aiGoalInput.value = aiGoalText;
      });
    });

    const applyLocalCleanToDiagnoseDraft = () => {
      const orig = curCfg.styles.presets[selectedAiStyle];
      if (!orig) return;
      const aiKey = `ai::${selectedAiStyle}`;
      const prevDraft = getOrInitDiagnoseDraft(selectedAiStyle, orig);
      if (isPresetDraftModified(orig, prevDraft)) {
        if (!revisionUndoMap.has(aiKey)) revisionUndoMap.set(aiKey, []);
        revisionUndoMap.get(aiKey).push({
          fixedPrompt: prevDraft.fixedPrompt,
          fixedPromptEnd: prevDraft.fixedPromptEnd,
          negativePrompt: prevDraft.negativePrompt,
        });
      }
      const cleaned = localCleanStylePreset(orig);
      diagnoseDraftMap.set(selectedAiStyle, {
        fixedPrompt: cleaned.fixedPrompt,
        fixedPromptEnd: cleaned.fixedPromptEnd,
        negativePrompt: cleaned.negativePrompt,
        source: cleaned.changed ? 'local' : 'orig',
      });
      renderInner();
      showToast(cleaned.changed ? '已将本地无损清洗版填入右侧，可直接对比试画' : '该预设无需本地清洗');
    };

    modal.querySelector('#hm-pa-diag-local-clean')?.addEventListener('click', applyLocalCleanToDiagnoseDraft);
    modal.querySelector('#hm-pa-diag-clean-btn')?.addEventListener('click', applyLocalCleanToDiagnoseDraft);

    modal.querySelector('#hm-pa-diag-reset-btn')?.addEventListener('click', () => {
      const orig = curCfg.styles.presets[selectedAiStyle];
      if (!orig) return;
      diagnoseDraftMap.set(selectedAiStyle, {
        fixedPrompt: String(orig.fixedPrompt || ''),
        fixedPromptEnd: String(orig.fixedPromptEnd || ''),
        negativePrompt: String(orig.negativePrompt || ''),
        source: 'orig',
      });
      renderInner();
      showToast('右侧已还原为当前保存的原版提示词');
    });

    modal.querySelector('#hm-pa-ai-run')?.addEventListener('click', async () => {
      if (aiSingleLoading || !selectedAiStyle || !curCfg.styles.presets[selectedAiStyle]) return;
      aiSingleLoading = true;
      aiSingleError = '';
      renderInner();
      try {
        const orig = curCfg.styles.presets[selectedAiStyle];
        const res = await analyzeStylePresetWithAI(
          selectedAiStyle,
          orig,
          aiGoalText,
          curCfg,
          { includeLatestLog }
        );
        const aiKey = `ai::${selectedAiStyle}`;
        const prevDraft = getOrInitDiagnoseDraft(selectedAiStyle, orig);
        if (isPresetDraftModified(orig, prevDraft)) {
          if (!revisionUndoMap.has(aiKey)) revisionUndoMap.set(aiKey, []);
          revisionUndoMap.get(aiKey).push({
            fixedPrompt: prevDraft.fixedPrompt,
            fixedPromptEnd: prevDraft.fixedPromptEnd,
            negativePrompt: prevDraft.negativePrompt,
          });
        }
        diagnoseDraftMap.set(selectedAiStyle, {
          fixedPrompt: res.fixedPrompt,
          fixedPromptEnd: res.fixedPromptEnd,
          negativePrompt: res.negativePrompt,
          source: 'ai',
        });
        aiSingleResultMap.set(selectedAiStyle, {
          styleName: selectedAiStyle,
          rootCause: res.rootCause,
          summary: res.summary,
          issues: res.issues || [],
          usedLog: res.usedLog,
        });
        testImgCache.delete(aiKey);
      } catch (err) {
        aiSingleError = err?.message || 'AI 诊断失败，请检查「副 AI 与清洗」页的模型配置';
      } finally {
        aiSingleLoading = false;
        if (modal.isConnected) renderInner();
      }
    });

    modal.querySelectorAll('.hm-ai-edit-field').forEach((ta) => {
      ta.addEventListener('input', (e) => {
        const orig = curCfg.styles.presets[selectedAiStyle];
        const field = ta.dataset.field;
        if (!orig || !field) return;
        const draft = getOrInitDiagnoseDraft(selectedAiStyle, orig);
        draft[field] = e.target.value;
        if (draft.source === 'orig') draft.source = 'manual';

        const aiKey = `ai::${selectedAiStyle}`;
        compareTargetMap.set(aiKey, {
          leftName: `${selectedAiStyle}（原版）`,
          leftPreset: orig,
          rightName: `${selectedAiStyle}（${draft.source === 'ai' ? 'AI 修复版' : '优化版'}）`,
          rightPreset: {
            ...orig,
            fixedPrompt: draft.fixedPrompt,
            fixedPromptEnd: draft.fixedPromptEnd,
            negativePrompt: draft.negativePrompt,
          },
        });
        const diffWrap = modal.querySelector('#hm-pa-ai-diff-wrap');
        if (diffWrap) {
          const tOpt = { showTrans: transEnabledKeys.has(aiKey), getTrans: getTagZh };
          const rTitle = draft.source === 'ai' ? 'AI 修复版' : '优化修改版';
          diffWrap.innerHTML =
            renderFieldDiffBlock('前置画风词', orig.fixedPrompt, draft.fixedPrompt, '原版（当前保存）', rTitle, { ...tOpt, showWhenEmpty: true }) +
            renderFieldDiffBlock('后置补充词', orig.fixedPromptEnd, draft.fixedPromptEnd, '原版（当前保存）', rTitle, tOpt) +
            renderFieldDiffBlock('负面提示词', orig.negativePrompt, draft.negativePrompt, '原版（当前保存）', rTitle, { ...tOpt, showWhenEmpty: true });
        }
        // 同步启用底部保存按钮（不重建 textarea，避免输入失焦）
        const dirty = isPresetDraftModified(orig, draft);
        const btnDraft = modal.querySelector('#hm-pa-ai-apply-draft');
        const btnSave = modal.querySelector('#hm-pa-ai-apply-save');
        if (btnDraft) btnDraft.disabled = !dirty;
        if (btnSave) btnSave.disabled = !dirty;
      });
    });

    modal.querySelector('#hm-pa-ai-apply-draft')?.addEventListener('click', (e) => {
      const targetName = selectedAiStyle;
      const p = curCfg.styles.presets[targetName];
      if (!p) return;
      const draft = getOrInitDiagnoseDraft(targetName, p);
      const abKey = e.currentTarget.dataset.abKey || `ai::${targetName}`;
      const scope = getAbScope(abKey);
      if (scope !== 'neg_only') {
        p.fixedPrompt = draft.fixedPrompt;
        p.fixedPromptEnd = draft.fixedPromptEnd;
      }
      if (scope !== 'pos_only') {
        p.negativePrompt = draft.negativePrompt;
      }
      curCfg.styles.activePresetId = targetName;
      onAppliedToDraft?.(targetName);
      cancelAllRunningBatches();
      closeActiveDropdown();
      modal.remove();
      const scopeTxt = scope === 'pos_only' ? '（仅正面）' : scope === 'neg_only' ? '（仅负面）' : '';
      showToast(`已将优化结果${scopeTxt}填入「${targetName}」草稿`, 'success');
    });

    modal.querySelector('#hm-pa-ai-apply-save')?.addEventListener('click', (e) => {
      const targetName = selectedAiStyle;
      const p = curCfg.styles.presets[targetName];
      if (!p) return;
      const draft = getOrInitDiagnoseDraft(targetName, p);
      const abKey = e.currentTarget.dataset.abKey || `ai::${targetName}`;
      const scope = getAbScope(abKey);
      if (scope !== 'neg_only') {
        p.fixedPrompt = draft.fixedPrompt;
        p.fixedPromptEnd = draft.fixedPromptEnd;
      }
      if (scope !== 'pos_only') {
        p.negativePrompt = draft.negativePrompt;
      }
      commitPresetSnapshot('style', targetName, curCfg);
      diagnoseDraftMap.set(targetName, {
        fixedPrompt: String(p.fixedPrompt || ''),
        fixedPromptEnd: String(p.fixedPromptEnd || ''),
        negativePrompt: String(p.negativePrompt || ''),
        source: 'orig',
      });
      onDataChanged?.();
      renderInner();
      const scopeTxt = scope === 'pos_only' ? '（仅正面）' : scope === 'neg_only' ? '（仅负面）' : '';
      showToast(`已采用右侧版本${scopeTxt}并保存画风「${targetName}」`, 'success');
    });

    // ---------- 整理助手 Tab 控件 ----------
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

    // ---------- 提示词 & 画师串中英对照翻译事件 ----------
    const triggerTranslateForKey = async (abKey) => {
      const target = compareTargetMap.get(abKey);
      if (!target) return;
      const missing = collectMissingTransTokens(target.leftPreset, target.rightPreset);
      if (missing.length === 0) {
        if (modal.isConnected) renderInner();
        return;
      }
      transLoadingKeys.add(abKey);
      if (modal.isConnected) renderInner();
      try {
        const mapped = await translateAuditTagsWithAI(missing, curCfg);
        for (const [k, v] of Object.entries(mapped || {})) {
          if (v) tagTransCache.set(k, v);
        }
      } catch (err) {
        showToast(`副 AI 补全翻译失败（已保留本地词典翻译）：${err?.message || '请检查副 AI 配置'}`, 'error');
      } finally {
        transLoadingKeys.delete(abKey);
        if (modal.isConnected) renderInner();
      }
    };

    modal.querySelectorAll('.hm-diff-trans-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const abKey = btn.dataset.abKey;
        if (!abKey || transLoadingKeys.has(abKey)) return;
        if (transEnabledKeys.has(abKey)) {
          transEnabledKeys.delete(abKey);
          renderInner();
          return;
        }
        transEnabledKeys.add(abKey);
        renderInner();
        await triggerTranslateForKey(abKey);
      });
    });

    modal.querySelectorAll('.hm-diff-trans-refresh').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const abKey = btn.dataset.abKey;
        if (!abKey || transLoadingKeys.has(abKey)) return;
        await triggerTranslateForKey(abKey);
      });
    });

    // ---------- 带对比图多轮追问副 AI & 保真迭代事件 ----------
    modal.querySelectorAll('.hm-fu-toggle').forEach((btn) => {
      btn.addEventListener('click', () => {
        const abKey = btn.dataset.abKey;
        if (!abKey) return;
        const fu = getOrInitFollowUp(abKey);
        fu.open = !fu.open;
        fu._userToggled = true;
        renderInner();
      });
    });

    modal.querySelectorAll('.hm-fu-attach').forEach((chk) => {
      chk.addEventListener('change', (e) => {
        const abKey = chk.dataset.abKey;
        if (!abKey) return;
        const fu = getOrInitFollowUp(abKey);
        fu.attachImages = Boolean(e.target.checked);
        renderInner();
      });
    });

    modal.querySelectorAll('.hm-fu-pair-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const abKey = btn.dataset.abKey;
        const pIdx = Number(btn.dataset.pairIdx);
        if (!abKey || !Number.isFinite(pIdx)) return;
        const slot = getOrInitSlot(abKey);
        slot.activeAttachIdx = pIdx;
        renderInner();
      });
    });

    modal.querySelectorAll('.hm-fu-input').forEach((ta) => {
      ta.addEventListener('input', (e) => {
        const abKey = ta.dataset.abKey;
        if (!abKey) return;
        const fu = getOrInitFollowUp(abKey);
        fu.input = e.target.value;
      });
    });

    modal.querySelectorAll('.hm-fu-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const abKey = btn.dataset.abKey;
        const cIdx = Number(btn.dataset.cidx);
        const isSim = btn.dataset.sim === '1';
        const list = isSim ? FOLLOWUP_SIM_CHIPS : FOLLOWUP_CHIPS;
        const chip = list[cIdx];
        if (!abKey || !chip) return;
        const fu = getOrInitFollowUp(abKey);
        fu.input = chip.text;
        const ta = modal.querySelector(`.hm-fu-input[data-ab-key="${CSS.escape(abKey)}"]`);
        if (ta) {
          ta.value = chip.text;
          ta.focus();
        }
      });
    });

    modal.querySelectorAll('.hm-fu-send').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const abKey = btn.dataset.abKey;
        const target = compareTargetMap.get(abKey);
        if (!abKey || !target) return;
        const fu = getOrInitFollowUp(abKey);
        if (fu.loading) return;
        const q = String(fu.input || '').trim();
        if (!q) {
          showToast('请先输入追问内容，或点上方快捷问题', 'error');
          return;
        }

        const slot = getOrInitSlot(abKey);
        const attachInfo = getActiveAttachPairInfo(slot);
        const activePair = attachInfo.pair;
        const scope = getAbScope(abKey);
        const effectiveRight = buildScopedRightPreset(target.leftPreset, target.rightPreset, scope);
        const leftSrc = activePair?.left?.dataUrl || '';
        const rightSrc = activePair?.right?.dataUrl || '';
        const wantImg = Boolean(fu.attachImages && (leftSrc || rightSrc));
        const usedSeed = Number(activePair?.right?.seed || activePair?.left?.seed || activePair?.seed || lockedSeed || 0);
        const prevHistory = fu.history.slice();

        fu.history.push({
          role: 'user',
          text: q,
          attachedLeft: Boolean(wantImg && leftSrc),
          attachedRight: Boolean(wantImg && rightSrc),
          pairLabel: attachInfo.validIndices.length > 1 ? `第 ${attachInfo.pairIdx + 1} 组` : '',
        });
        fu.input = '';
        fu.error = '';
        fu.loading = true;
        renderInner();

        try {
          const isAiCard = abKey.startsWith('ai::');
          const styleKeyName = isAiCard ? abKey.slice(4) : abKey.startsWith('issue::') ? abKey.slice(7) : '';
          const aiReportObj = isAiCard ? aiSingleResultMap.get(styleKeyName) : null;
          const res = await followUpStyleDiagnosisWithAI({
            styleName: styleKeyName || `${target.leftName} vs ${target.rightName}`,
            leftLabel: target.leftName,
            rightLabel: target.rightName,
            leftPreset: target.leftPreset,
            rightPreset: effectiveRight,
            scope,
            testPrompt: testPromptText,
            seed: usedSeed,
            leftImageSrc: wantImg ? leftSrc : '',
            rightImageSrc: wantImg ? rightSrc : '',
            attachImages: wantImg,
            history: prevHistory,
            userMessage: q,
            initialRootCause: aiReportObj ? aiReportObj.rootCause : '',
            initialSummary: aiReportObj ? aiReportObj.summary : '',
            cfg: curCfg,
          });
          fu.history.push({
            role: 'assistant',
            analysis: res.analysis,
            causeTags: res.causeTags,
            summary: res.summary,
            hasPatch: res.hasPatch,
            fixedPrompt: res.fixedPrompt,
            fixedPromptEnd: res.fixedPromptEnd,
            negativePrompt: res.negativePrompt,
            usedImages: res.usedImages,
            fallbackTextOnly: res.fallbackTextOnly,
          });
          if (res.fallbackTextOnly) {
            showToast('当前副 AI 模型不支持识图，已自动按词条差异完成分析', 'info');
          }
        } catch (err) {
          fu.history.pop();
          fu.input = q;
          fu.error = err?.message || '追问副 AI 失败，请检查副 AI 配置';
        } finally {
          fu.loading = false;
          if (modal.isConnected) renderInner();
        }
      });
    });

    modal.querySelectorAll('.hm-fu-apply').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const abKey = btn.dataset.abKey;
        const msgIdx = Number(btn.dataset.msgIdx);
        const mode = btn.dataset.mode || 'only';
        const fu = followUpMap.get(abKey);
        const msg = fu?.history?.[msgIdx];
        if (!abKey || !msg || msg.role !== 'assistant' || !msg.hasPatch) return;

        const pushUndo = (prev) => {
          if (!revisionUndoMap.has(abKey)) revisionUndoMap.set(abKey, []);
          revisionUndoMap.get(abKey).push({
            fixedPrompt: String(prev.fixedPrompt || ''),
            fixedPromptEnd: String(prev.fixedPromptEnd || ''),
            negativePrompt: String(prev.negativePrompt || ''),
          });
        };

        let updatedTarget = null;
        if (abKey.startsWith('ai::')) {
          const sName = abKey.slice(4);
          const orig = curCfg.styles.presets[sName] || {};
          const curDraft = getOrInitDiagnoseDraft(sName, orig);
          pushUndo(curDraft);
          diagnoseDraftMap.set(sName, {
            fixedPrompt: msg.fixedPrompt,
            fixedPromptEnd: msg.fixedPromptEnd,
            negativePrompt: msg.negativePrompt,
            source: 'ai',
          });
          updatedTarget = {
            leftName: `${sName}（原版）`,
            leftPreset: orig,
            rightName: `${sName}（AI 修复版）`,
            rightPreset: {
              ...orig,
              fixedPrompt: msg.fixedPrompt,
              fixedPromptEnd: msg.fixedPromptEnd,
              negativePrompt: msg.negativePrompt,
            },
          };
          compareTargetMap.set(abKey, updatedTarget);
        } else if (abKey.startsWith('issue::')) {
          const sName = abKey.slice(7);
          const orig = curCfg.styles.presets[sName];
          if (!orig) return;
          const curDraft = getOrInitIssueDraft(sName, orig);
          pushUndo(curDraft);
          issueEditDrafts.set(sName, {
            fixedPrompt: msg.fixedPrompt,
            fixedPromptEnd: msg.fixedPromptEnd,
            negativePrompt: msg.negativePrompt,
          });
          updatedTarget = {
            leftName: `${sName}（原版）`,
            leftPreset: orig,
            rightName: `${sName}（修改版）`,
            rightPreset: {
              ...orig,
              fixedPrompt: msg.fixedPrompt,
              fixedPromptEnd: msg.fixedPromptEnd,
              negativePrompt: msg.negativePrompt,
            },
          };
          compareTargetMap.set(abKey, updatedTarget);
        }

        if (!updatedTarget) return;
        renderInner();
        if (mode === 'and-gen') {
          if (!String(testPromptText || '').trim()) {
            showToast('已填入新一轮修订版，请先在顶部填写体检试画提示词', 'info');
            return;
          }
          const slot = getOrInitSlot(abKey);
          const attachInfo = getActiveAttachPairInfo(slot);
          const targetPair = attachInfo.pair;
          const existingLeftSeed = Number(targetPair?.left?.seed) || 0;
          if (existingLeftSeed > 0 && targetPair?.left?.dataUrl) {
            slot.running = true;
            slot.cancelRequested = false;
            showToast(`已采用修订版，正使用左图同种子 ${existingLeftSeed} 重画右侧...`, 'success');
            try {
              await runSingleImageIntoPair(
                abKey,
                attachInfo.pairIdx,
                'right',
                updatedTarget,
                existingLeftSeed,
                `正在用同种子 ${existingLeftSeed} 重画右侧修订版...`
              );
            } finally {
              slot.running = false;
              slot.statusText = '';
              if (modal.isConnected) renderInner();
            }
          } else {
            showToast('已采用修订版，开始同种子对比试画...', 'success');
            await executeCompareRun(abKey, 'both', updatedTarget);
          }
        } else {
          showToast('已填入新一轮修订版到右侧对比区，可核对差异或点击试画', 'success');
        }
      });
    });

    modal.querySelectorAll('.hm-fu-undo').forEach((btn) => {
      btn.addEventListener('click', () => {
        const abKey = btn.dataset.abKey;
        const stack = revisionUndoMap.get(abKey);
        if (!stack || stack.length === 0) return;
        const prev = stack.pop();
        if (abKey.startsWith('ai::')) {
          const sName = abKey.slice(4);
          const orig = curCfg.styles.presets[sName] || {};
          diagnoseDraftMap.set(sName, {
            ...prev,
            source: isPresetDraftModified(orig, prev) ? 'manual' : 'orig',
          });
        } else if (abKey.startsWith('issue::')) {
          const sName = abKey.slice(7);
          issueEditDrafts.set(sName, { ...prev });
        }
        renderInner();
        showToast('已撤回到上一版右侧提示词');
      });
    });

    enhanceSelectDropdowns(modal);
    bindScrollableMemory(modal);
  };

  modal.addEventListener('click', (e) => {
    if (e.target === modal || e.target.closest('[data-act="close"]')) {
      cancelAllRunningBatches();
      closeActiveDropdown();
      modal.remove();
    }
  });

  renderInner();
  document.body.appendChild(modal);
  shieldOverlayElement(modal);
  syncHuimengTheme(modal);
}
