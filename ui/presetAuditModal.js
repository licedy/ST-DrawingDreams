/**
 * 「绘梦」画风预设体检、左右对比试画与 AI 诊断整理助手弹窗
 * - 标签页 1「全库快速体检」（纯本地 0 消耗，毫秒级扫描全部画风的正/后/负面词）：
 *   - 排查括号不闭合、奇数 :: 权重、极端数值权重(|w| ≥ 3)、残留引号、全角标点、正面误贴负面词、负面误排性别/画质词、异常画师标签、重复词、冲突年份、正反冲突、性别/IP 偏置词、专属 Vibe 断链
 *   - 检测跨预设完全重复组与高度相似预设对（同时比对正面 + 负面）
 *   - 支持展开「左右异色差异对比 + 同种子实时试画」工作台（使用用户自定义的测试提示词，不污染图库缓存），直接看图决定保留 A/删 B、保留原版或采用修改版
 * - 标签页 2「AI 诊断与整理助手」（复用「副 AI 与清洗」已配好的 API）：
 *   - 自动附带最近一次真实出图记录，针对“男女画成俩男 / 崩图 / 不听正文”精准定位元凶标签
 *   - 同样支持正/后/负面异色差异对比 + 同种子实时试画对比，满意可直接保存或填入草稿微调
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
  { showTrans = false, getTrans = null } = {}
) {
  const lStr = String(leftText || '');
  const rStr = String(rightText || '');
  if (!lStr.trim() && !rStr.trim()) return '';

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

  let activeTab = initialTab === 'ai' ? 'ai' : 'scan';
  let scanFilter = 'all'; // 'all' | 'errors' | 'dupes' | 'similar' | 'empty'
  let selectedAiStyle =
    focusStyleName && cfg.styles?.presets?.[focusStyleName]
      ? focusStyleName
      : cfg.styles?.activePresetId || Object.keys(cfg.styles?.presets || {})[0] || '';
  let includeLatestLog = true;
  let aiGoalText = '';
  let aiSingleLoading = false;
  let aiSingleResult = null;
  let aiSingleError = '';
  let aiAskText = '';
  let aiAskLoading = false;
  let aiAskReply = '';
  let aiAskError = '';
  let pendingDeleteName = '';
  let pendingPairDeleteKey = ''; // `${pairKey}::${targetName}`

  // 对比试画台状态（自定义测试词持久保存；lockedSeed=0 表示默认每次双图对比自动随机一个新种子，左右严格同种子）
  let testPromptText = String(cfg.styles?.auditTestPrompt || DEFAULT_TEST_PROMPT);
  let lockedSeed = 0;

  // 展开状态与内存草稿 / 试画图缓存（对比试画图同时归档至图库独立「诊断对比」专区，不混入正常插图）
  const expandedSimKeys = new Set();
  const dismissedSimKeys = new Set();
  const expandedIssueNames = new Set();
  const issueEditDrafts = new Map(); // styleName -> { fixedPrompt, fixedPromptEnd, negativePrompt }
  const testImgCache = new Map(); // compareKey -> { left: {...}, right: {...} }
  const abScopeMap = new Map(); // compareKey -> 'both' | 'pos_only' | 'neg_only'

  // 提示词与画师串中英翻译缓存（优先本地 0 消耗词典秒翻，其余词条与画师风格交由副 AI 补全并缓存）
  const tagTransCache = new Map(); // rawToken -> zh
  const transEnabledKeys = new Set(); // compareKey
  const transLoadingKeys = new Set(); // compareKey

  // 带对比图多轮追问副 AI 状态 & 修订回退栈
  const followUpMap = new Map(); // compareKey -> { open, input, attachImages, loading, error, history: [] }
  const revisionUndoMap = new Map(); // compareKey -> [{ fixedPrompt, fixedPromptEnd, negativePrompt }]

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
      testImgCache.set(key, { left: {}, right: {} });
    }
    return testImgCache.get(key);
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
    const renderImgBox = (side, label) => {
      const st = slot[side] || {};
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
            <img src="${escapeHtml(st.dataUrl)}" alt="${escapeHtml(`${label}${scopeTag}`)}" class="hm-ab-img-preview" data-ab-zoom="${escapeHtml(compareKey)}" data-side="${side}" title="点击查看大图" />
            <div class="hm-ab-img-meta">${escapeHtml(label)}${escapeHtml(scopeTag)} · ${st.durationSec}s · 种子 ${st.seed}</div>
          </div>`;
      }
      return `
        <div class="hm-ab-img-box">
          <div class="hm-ab-img-status">尚未出图 · 点击上方按钮试画对比</div>
        </div>`;
    };

    const busy = Boolean(slot.left?.loading || slot.right?.loading);
    const seedHint = lockedSeed > 0 ? `固定种子 ${lockedSeed}` : '每轮自动随机同种子';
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
            <button type="button" class="hm-btn hm-btn-xs hm-ab-gen-btn" data-ab-key="${escapeHtml(compareKey)}" data-side="left" ${busy ? 'disabled' : ''}>左侧试画</button>
            <button type="button" class="hm-btn hm-btn-xs hm-btn-primary hm-ab-gen-btn" data-ab-key="${escapeHtml(compareKey)}" data-side="both" ${busy ? 'disabled' : ''}>同种子双图对比</button>
            <button type="button" class="hm-btn hm-btn-xs hm-ab-gen-btn" data-ab-key="${escapeHtml(compareKey)}" data-side="right" ${busy ? 'disabled' : ''}>右侧试画</button>
          </div>
        </div>
        <div class="hm-ab-grid">
          ${renderImgBox('left', leftLabel)}
          ${renderImgBox('right', rightLabel)}
        </div>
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
    const hasLeftImg = Boolean(slot.left?.dataUrl);
    const hasRightImg = Boolean(slot.right?.dataUrl);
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
              : '觉得整理后画风变了、变丑或没解决？可带上对比图直接向副 AI 追问原因并迭代修复。'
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
                      ? '已附带 左图 + 右图'
                      : msg.attachedLeft
                        ? '已附带 左图'
                        : msg.attachedRight
                          ? '已附带 右图'
                          : '纯词条追问';
                  return `
                    <div class="hm-fu-msg is-user">
                      <div class="hm-fu-msg-head">
                        <strong>你的追问</strong>
                        <span class="hm-fu-badge">${imgBadge}</span>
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
                ? `附带当前对比图给副 AI 识图（${hasLeftImg && hasRightImg ? '左图 + 右图' : hasLeftImg ? '仅左图' : '仅右图'}）`
                : '暂未生成对比图（可先点上方「同种子双图对比」后再带图追问，或直接按词条差异追问）'
            }</span>
          </label>
          ${
            hasAnyImg
              ? `<div class="hm-fu-thumbs">
                   ${hasLeftImg ? `<span class="hm-fu-thumb-pill"><img src="${escapeHtml(slot.left.dataUrl)}" alt="左图" /><span>左图</span></span>` : ''}
                   ${hasRightImg ? `<span class="hm-fu-thumb-pill"><img src="${escapeHtml(slot.right.dataUrl)}" alt="右图" /><span>右图</span></span>` : ''}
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

    // 顶部共享试画测试词 + 种子条（默认留空自动随机，填数字才固定）
    const testWorkbenchBarHtml = `
      <div class="hm-pa-testbar">
        <div class="hm-pa-testbar-prompt">
          <label class="hm-pa-testbar-lbl" for="hm-pa-test-prompt">体检试画提示词（对比图自动存至图库「诊断对比」专区，不与正常插图混在一起）</label>
          <input type="text" class="hm-input" id="hm-pa-test-prompt" value="${escapeHtml(testPromptText)}" placeholder="输入用于测试画风的英文 Tag，例如：1girl, 1boy, upper body, indoor, soft sunlight" />
        </div>
        <div class="hm-pa-testbar-seed">
          <label class="hm-pa-testbar-lbl" for="hm-pa-test-seed">对比种子（留空=每轮自动随机）</label>
          <div class="hm-input-row" style="gap:5px;">
            <input type="number" class="hm-input" id="hm-pa-test-seed" value="${lockedSeed > 0 ? escapeHtml(lockedSeed) : ''}" min="0" max="4294967295" placeholder="自动随机" style="width:128px;" />
            ${
              lockedSeed > 0
                ? `<button type="button" class="hm-btn hm-btn-sm" id="hm-pa-clear-seed" title="恢复为每次双图对比自动随机新种子">恢复随机</button>`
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

      // 2. 高度相似预设对（支持展开左右异色对比 + 正负面全量展示 + 同种子试画 + 直接留删决策）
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

      // 3. 单条语法 / 极端权重 / 偏置词 / 负面词误排 / 重复 / 冲突明细（支持展开左右对比、右侧实时编辑与同种子试画）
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
                            <button type="button" class="hm-btn hm-btn-xs hm-pa-send-ai" data-sname="${escapeHtml(it.name)}">AI 诊断</button>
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
          `<div class="hm-notice">全库 ${report.totalCount} 套画风预设体检非常干净！如需排查某张图为什么画崩/性别跑偏或深入整理，请切到上方「AI 诊断与整理助手」。</div>`
        );
      }

      return `${testWorkbenchBarHtml}${statsHtml}${toolbarHtml}${blocks.join('')}`;
    })();

    const aiBodyHtml = (() => {
      const targetPreset = presets[selectedAiStyle] || {};
      const latestLogInfo = getLatestGenLogForStyle(selectedAiStyle, curCfg);
      const resultMatchesTarget = aiSingleResult && aiSingleResult.styleName === selectedAiStyle;
      const aiCompareKey = `ai::${selectedAiStyle}`;

      if (resultMatchesTarget) {
        compareTargetMap.set(aiCompareKey, {
          leftName: `${selectedAiStyle}（原版）`,
          leftPreset: targetPreset,
          rightName: `${selectedAiStyle}（AI 修复版）`,
          rightPreset: {
            ...targetPreset,
            fixedPrompt: aiSingleResult.fixedPrompt,
            fixedPromptEnd: aiSingleResult.fixedPromptEnd,
            negativePrompt: aiSingleResult.negativePrompt,
          },
        });
      }

      return `
        ${testWorkbenchBarHtml}
        <div class="hm-notice" style="margin-bottom:10px;">
          直接复用「副 AI 与清洗」页模型：<strong>${escapeHtml(providerLabel)}</strong> · <code>${escapeHtml(activeModel)}</code>（已为思考模型自动预留充足思考额度）。
          同时排查正面与负面提示词及最近出图词；生成结果可直接在下方同种子出图对比，确认好看再保存。
        </div>

        <div class="hm-audit-section">
          <div class="hm-audit-sec-title">1. 出图异常诊断 & 单套画风深度整理</div>
          <div class="hm-field">
            <label class="hm-label" for="hm-pa-ai-style">选择要诊断/整理的画风预设</label>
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
                  <span>附带最近一次出图记录一起诊断（${latestLogInfo.matchedStyle ? '同画风' : `最近画风：${escapeHtml(latestLogInfo.log.styleName || '未知')}`} · ${escapeHtml(latestLogInfo.log.model || 'NAI')}）</span>
                </label>
                <div class="hm-audit-log-preview" title="${escapeHtml(latestLogInfo.log.rawTag || '')}">
                  原剧情 Tag：${escapeHtml(String(latestLogInfo.log.rawTag || '(无)').slice(0, 120))}${String(latestLogInfo.log.rawTag || '').length > 120 ? '...' : ''}
                </div>
              </div>`
              : `<div class="hm-hint" style="margin-bottom:8px;">当前暂无近期出图记录，AI 将直接分析该画风预设的正/后/负面词。</div>`
          }

          <div class="hm-field">
            <label class="hm-label" for="hm-pa-ai-goal">遇到什么奇怪现象 / 整理要求（可点下方快捷症状）</label>
            <div class="hm-style-group-pills" style="margin-bottom:6px;">
              ${SYMPTOM_CHIPS.map(
                (chip, idx) =>
                  `<button type="button" class="hm-style-group-pill hm-pa-symptom-chip" data-idx="${idx}">${escapeHtml(chip.label)}</button>`
              ).join('')}
            </div>
            <textarea class="hm-textarea" id="hm-pa-ai-goal" style="min-height:60px;" placeholder="例如：明明剧情是男女拥抱，却直接画出了两个男生，帮我看看画师串和负面词里到底哪个词或权重搞的鬼，顺便整理去重">${escapeHtml(aiGoalText)}</textarea>
          </div>
          ${aiSingleError ? `<div class="hm-notice hm-notice-err">${escapeHtml(aiSingleError)}</div>` : ''}
          ${
            resultMatchesTarget
              ? `
              <div class="hm-audit-ai-card">
                <div class="hm-audit-rootcause">
                  <div class="hm-audit-rootcause-title">问题根因诊断${aiSingleResult.usedLog ? '（已结合最近出图记录）' : ''}</div>
                  <div class="hm-audit-rootcause-body">${escapeHtml(aiSingleResult.rootCause)}</div>
                </div>
                ${
                  aiSingleResult.summary && aiSingleResult.summary !== aiSingleResult.rootCause
                    ? `<div class="hm-audit-ai-summary" style="margin-top:8px;">${escapeHtml(aiSingleResult.summary)}</div>`
                    : ''
                }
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
                <div style="margin-top:8px;">
                  ${renderDiffLegendBar(
                    aiCompareKey,
                    '橙底 = 原版被删/改动的词',
                    '青底 = AI 修复后新增/改后的词',
                    '灰底 = 两侧一致',
                    targetPreset,
                    aiSingleResult
                  )}
                </div>
                <div id="hm-pa-ai-diff-wrap">
                  ${renderFieldDiffBlock('前置画风词', targetPreset.fixedPrompt, aiSingleResult.fixedPrompt, '原版', 'AI 修复版', { showTrans: transEnabledKeys.has(aiCompareKey), getTrans: getTagZh })}
                  ${renderFieldDiffBlock('后置补充词', targetPreset.fixedPromptEnd, aiSingleResult.fixedPromptEnd, '原版', 'AI 修复版', { showTrans: transEnabledKeys.has(aiCompareKey), getTrans: getTagZh })}
                  ${renderFieldDiffBlock('负面提示词', targetPreset.negativePrompt, aiSingleResult.negativePrompt, '原版', 'AI 修复版', { showTrans: transEnabledKeys.has(aiCompareKey), getTrans: getTagZh })}
                </div>
                <details class="hm-ab-edit-details">
                  <summary>手动微调 AI 修复后的正/后/负面词</summary>
                  <div class="hm-ab-edit-grid">
                    <div class="hm-field">
                      <label class="hm-label">AI 前置画风词</label>
                      <textarea class="hm-textarea hm-ai-edit-field" data-field="fixedPrompt" style="min-height:74px;">${escapeHtml(aiSingleResult.fixedPrompt)}</textarea>
                    </div>
                    <div class="hm-field">
                      <label class="hm-label">AI 后置补充词</label>
                      <textarea class="hm-textarea hm-ai-edit-field" data-field="fixedPromptEnd" style="min-height:54px;">${escapeHtml(aiSingleResult.fixedPromptEnd)}</textarea>
                    </div>
                    <div class="hm-field">
                      <label class="hm-label">AI 负面提示词</label>
                      <textarea class="hm-textarea hm-ai-edit-field" data-field="negativePrompt" style="min-height:66px;">${escapeHtml(aiSingleResult.negativePrompt)}</textarea>
                    </div>
                  </div>
                </details>
                ${renderAbTestImageSection(aiCompareKey, '原版', 'AI 修复版')}
                ${renderFollowUpWorkbench(aiCompareKey, { allowApplyPatch: true, isSim: false, defaultOpen: true })}
                <div class="hm-ab-decision-bar">
                  <span class="hm-hint" style="margin:0;">确认对比效果后再决定：</span>
                  <div class="hm-btn-group">
                    <button type="button" class="hm-btn hm-btn-sm" id="hm-pa-ai-apply-draft" data-ab-key="${escapeHtml(aiCompareKey)}">填入草稿微调</button>
                    <button type="button" class="hm-btn hm-btn-sm hm-btn-primary" id="hm-pa-ai-apply-save" data-ab-key="${escapeHtml(aiCompareKey)}">${
                      getAbScope(aiCompareKey) === 'pos_only'
                        ? '仅采用 AI 正面并保存'
                        : getAbScope(aiCompareKey) === 'neg_only'
                          ? '仅采用 AI 负面并保存'
                          : '采用 AI 全部并保存'
                    }</button>
                  </div>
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

    modal.innerHTML = `
      <div class="hm-modal-card hm-modal-card-audit" role="dialog" aria-modal="true" aria-label="画风预设体检与 AI 诊断助手">
        <div class="hm-modal-head">
          <h3 class="hm-modal-title">画风预设体检 · 左右对比试画 & AI 诊断</h3>
          <button type="button" class="hm-icon-btn" data-act="close" title="关闭">✕</button>
        </div>
        <div class="hm-audit-tabs">
          <button type="button" class="hm-audit-tab${activeTab === 'scan' ? ' is-active' : ''}" data-atab="scan">
            全库快速体检（本地 0 消耗）
          </button>
          <button type="button" class="hm-audit-tab${activeTab === 'ai' ? ' is-active' : ''}" data-atab="ai">
            AI 诊断与整理助手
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

    // 顶部测试提示词 & 种子事件（留空/0 = 每次双图对比自动随机新种子）
    modal.querySelector('#hm-pa-test-prompt')?.addEventListener('input', (e) => {
      persistTestPrompt(e.target.value);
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
    modal.querySelectorAll('.hm-ab-scope-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.abKey;
        const scope = btn.dataset.scope;
        if (!key || !scope) return;
        abScopeMap.set(key, scope);
        renderInner();
      });
    });

    // 切页签
    modal.querySelectorAll('[data-atab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.atab === 'ai' ? 'ai' : 'scan';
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

    // 实时 A/B 试画触发（支持每轮自动随机同种子 & 按所选对比范围只改正面/只改负面/正负都改，自动归档至图库「诊断对比」专区）
    const runSingleSideGen = async (key, side, target, useSeed) => {
      const slot = getOrInitSlot(key);
      const scope = getAbScope(key);
      const scopeLabel = getScopeLabel(scope, Boolean(target.isSim));
      const presetObj =
        side === 'left'
          ? target.leftPreset
          : buildScopedRightPreset(target.leftPreset, target.rightPreset, scope);
      const styleLabel = side === 'left' ? target.leftName : target.rightName;
      const auditLabel = side === 'right' ? `${styleLabel}（${scopeLabel}）` : styleLabel;
      slot[side] = { loading: true, seed: useSeed, scopeLabel, auditLabel, styleLabel };
      if (modal.isConnected) renderInner();
      try {
        const res = await generateTestPreviewWithNovelAI(testPromptText, {
          styleName: styleLabel,
          stylePresetOverride: presetObj,
          seed: useSeed,
          auditLabel,
        });
        slot[side] = {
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
      } catch (err) {
        slot[side] = {
          loading: false,
          dataUrl: '',
          error: err?.message || '试画失败',
          seed: useSeed,
          scopeLabel,
          auditLabel,
          styleLabel,
        };
        showToast(slot[side].error, 'error');
      } finally {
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
        const slot = getOrInitSlot(key);
        if (side === 'both') {
          // 默认每轮自动随机一个新种子，左右两张严格共享该种子
          const roundSeed = lockedSeed > 0 ? lockedSeed : makeSessionSeed();
          await runSingleSideGen(key, 'left', target, roundSeed);
          if (modal.isConnected) {
            await runSingleSideGen(key, 'right', target, roundSeed);
          }
        } else if (side === 'left' || side === 'right') {
          const otherSide = side === 'left' ? 'right' : 'left';
          const otherSeed = Number(slot[otherSide]?.seed) || 0;
          const selfSeed = Number(slot[side]?.seed) || 0;
          // 未固定种子时：若另一侧已出图且本侧还没配对该种子，自动对齐另一侧种子方便配对对比；否则随机新种子
          const singleSeed =
            lockedSeed > 0
              ? lockedSeed
              : otherSeed > 0 && selfSeed !== otherSeed
                ? otherSeed
                : makeSessionSeed();
          await runSingleSideGen(key, side, target, singleSeed);
        }
      });
    });

    // 点击试画图放大看图（浮于诊断弹窗之上；左右两张都已生成时支持直接左右切图对比，关闭后无缝回到诊断页）
    modal.querySelectorAll('.hm-ab-img-preview').forEach((imgEl) => {
      imgEl.addEventListener('click', () => {
        const key = imgEl.dataset.abZoom;
        const side = imgEl.dataset.side;
        const slot = testImgCache.get(key);
        const st = slot?.[side];
        if (!st?.dataUrl || typeof openLightbox !== 'function') return;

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
        if (slot?.left?.dataUrl) {
          if (side === 'left') initialIdx = compareList.length;
          compareList.push(buildViewerEntry(slot.left, '左侧原版'));
        }
        if (slot?.right?.dataUrl) {
          if (side === 'right') initialIdx = compareList.length;
          compareList.push(buildViewerEntry(slot.right, '右侧对比版'));
        }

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
        // 同步更新 compareTargetMap 与异色差异区（不重建 textarea 保持焦点不丢）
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
        closeActiveDropdown();
        modal.remove();
        showToast(`已切换至画风「${sName}」`);
      });
    });

    // 送入 AI 诊断页签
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

    // AI Tab 控件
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
          curCfg,
          { includeLatestLog }
        );
        aiSingleResult = { styleName: selectedAiStyle, ...res };
        testImgCache.delete(`ai::${selectedAiStyle}`);
      } catch (err) {
        aiSingleError = err?.message || 'AI 诊断失败，请检查「副 AI 与清洗」页的模型配置';
      } finally {
        aiSingleLoading = false;
        if (modal.isConnected) renderInner();
      }
    });

    modal.querySelectorAll('.hm-ai-edit-field').forEach((ta) => {
      ta.addEventListener('input', (e) => {
        if (!aiSingleResult) return;
        const field = ta.dataset.field;
        if (!field) return;
        aiSingleResult[field] = e.target.value;
        const orig = curCfg.styles.presets[aiSingleResult.styleName] || {};
        compareTargetMap.set(`ai::${aiSingleResult.styleName}`, {
          leftName: `${aiSingleResult.styleName}（原版）`,
          leftPreset: orig,
          rightName: `${aiSingleResult.styleName}（AI 修复版）`,
          rightPreset: {
            ...orig,
            fixedPrompt: aiSingleResult.fixedPrompt,
            fixedPromptEnd: aiSingleResult.fixedPromptEnd,
            negativePrompt: aiSingleResult.negativePrompt,
          },
        });
        const diffWrap = modal.querySelector('#hm-pa-ai-diff-wrap');
        if (diffWrap) {
          const aiKey = `ai::${aiSingleResult.styleName}`;
          const tOpt = { showTrans: transEnabledKeys.has(aiKey), getTrans: getTagZh };
          diffWrap.innerHTML =
            renderFieldDiffBlock('前置画风词', orig.fixedPrompt, aiSingleResult.fixedPrompt, '原版', 'AI 修复版', tOpt) +
            renderFieldDiffBlock('后置补充词', orig.fixedPromptEnd, aiSingleResult.fixedPromptEnd, '原版', 'AI 修复版', tOpt) +
            renderFieldDiffBlock('负面提示词', orig.negativePrompt, aiSingleResult.negativePrompt, '原版', 'AI 修复版', tOpt);
        }
      });
    });

    modal.querySelector('#hm-pa-ai-apply-draft')?.addEventListener('click', (e) => {
      if (!aiSingleResult || !curCfg.styles.presets[aiSingleResult.styleName]) return;
      const targetName = aiSingleResult.styleName;
      const abKey = e.currentTarget.dataset.abKey || `ai::${targetName}`;
      const scope = getAbScope(abKey);
      const p = curCfg.styles.presets[targetName];
      if (scope !== 'neg_only') {
        p.fixedPrompt = aiSingleResult.fixedPrompt;
        p.fixedPromptEnd = aiSingleResult.fixedPromptEnd;
      }
      if (scope !== 'pos_only') {
        p.negativePrompt = aiSingleResult.negativePrompt;
      }
      curCfg.styles.activePresetId = targetName;
      onAppliedToDraft?.(targetName);
      closeActiveDropdown();
      modal.remove();
      const scopeTxt = scope === 'pos_only' ? '（仅正面）' : scope === 'neg_only' ? '（仅负面）' : '';
      showToast(`已将 AI 修复结果${scopeTxt}填入「${targetName}」草稿`, 'success');
    });

    modal.querySelector('#hm-pa-ai-apply-save')?.addEventListener('click', (e) => {
      if (!aiSingleResult || !curCfg.styles.presets[aiSingleResult.styleName]) return;
      const targetName = aiSingleResult.styleName;
      const abKey = e.currentTarget.dataset.abKey || `ai::${targetName}`;
      const scope = getAbScope(abKey);
      const p = curCfg.styles.presets[targetName];
      if (scope !== 'neg_only') {
        p.fixedPrompt = aiSingleResult.fixedPrompt;
        p.fixedPromptEnd = aiSingleResult.fixedPromptEnd;
      }
      if (scope !== 'pos_only') {
        p.negativePrompt = aiSingleResult.negativePrompt;
      }
      commitPresetSnapshot('style', targetName, curCfg);
      onDataChanged?.();
      renderInner();
      const scopeTxt = scope === 'pos_only' ? '（仅正面）' : scope === 'neg_only' ? '（仅负面）' : '';
      showToast(`已采用 AI 修复版${scopeTxt}并保存画风「${targetName}」`, 'success');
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
        const scope = getAbScope(abKey);
        const effectiveRight = buildScopedRightPreset(target.leftPreset, target.rightPreset, scope);
        const leftSrc = slot.left?.dataUrl || '';
        const rightSrc = slot.right?.dataUrl || '';
        const wantImg = Boolean(fu.attachImages && (leftSrc || rightSrc));
        const usedSeed = Number(slot.right?.seed || slot.left?.seed || lockedSeed || 0);
        const prevHistory = fu.history.slice();

        fu.history.push({
          role: 'user',
          text: q,
          attachedLeft: Boolean(wantImg && leftSrc),
          attachedRight: Boolean(wantImg && rightSrc),
        });
        fu.input = '';
        fu.error = '';
        fu.loading = true;
        renderInner();

        try {
          const isAiCard = abKey.startsWith('ai::');
          const res = await followUpStyleDiagnosisWithAI({
            styleName: isAiCard ? abKey.slice(4) : abKey.startsWith('issue::') ? abKey.slice(7) : `${target.leftName} vs ${target.rightName}`,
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
            initialRootCause: isAiCard && aiSingleResult ? aiSingleResult.rootCause : '',
            initialSummary: isAiCard && aiSingleResult ? aiSingleResult.summary : '',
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
          // 发送失败时撤回刚压入的用户气泡并恢复输入框文本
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
        if (abKey.startsWith('ai::') && aiSingleResult) {
          const sName = abKey.slice(4);
          pushUndo(aiSingleResult);
          aiSingleResult.fixedPrompt = msg.fixedPrompt;
          aiSingleResult.fixedPromptEnd = msg.fixedPromptEnd;
          aiSingleResult.negativePrompt = msg.negativePrompt;
          const orig = curCfg.styles.presets[sName] || {};
          updatedTarget = {
            leftName: `${sName}（原版）`,
            leftPreset: orig,
            rightName: `${sName}（AI 修复版）`,
            rightPreset: {
              ...orig,
              fixedPrompt: aiSingleResult.fixedPrompt,
              fixedPromptEnd: aiSingleResult.fixedPromptEnd,
              negativePrompt: aiSingleResult.negativePrompt,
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
          const existingLeftSeed = Number(slot.left?.seed) || 0;
          if (existingLeftSeed > 0 && slot.left?.dataUrl) {
            // 左图原版已有：直接复用左图同种子重画右侧，省一次生图且 100% 同种子对比！
            showToast(`已采用修订版，正使用左图同种子 ${existingLeftSeed} 重画右侧...`, 'success');
            await runSingleSideGen(abKey, 'right', updatedTarget, existingLeftSeed);
          } else {
            const roundSeed = lockedSeed > 0 ? lockedSeed : makeSessionSeed();
            showToast('已采用修订版，开始同种子双图对比...', 'success');
            await runSingleSideGen(abKey, 'left', updatedTarget, roundSeed);
            if (modal.isConnected) {
              await runSingleSideGen(abKey, 'right', updatedTarget, roundSeed);
            }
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
        if (abKey.startsWith('ai::') && aiSingleResult) {
          aiSingleResult.fixedPrompt = prev.fixedPrompt;
          aiSingleResult.fixedPromptEnd = prev.fixedPromptEnd;
          aiSingleResult.negativePrompt = prev.negativePrompt;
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
      closeActiveDropdown();
      modal.remove();
    }
  });

  renderInner();
  document.body.appendChild(modal);
  shieldOverlayElement(modal);
  syncHuimengTheme(modal);
}
