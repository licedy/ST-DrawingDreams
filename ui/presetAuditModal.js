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
  toggleStyleFavorite,
  renameStylePresetInConfig,
} from '../core/config.js';
import { deleteConfigImage } from '../core/references.js';
import {
  auditSingleStylePreset,
  auditAllStylePresets,
  localCleanStylePreset,
  computeTagDiff,
  getLatestGenLogForStyle,
  analyzeStylePresetWithAI,
  askPresetLibraryAssistantWithAI,
  getLocalTagTranslation,
  translateAuditTagsWithAI,
  followUpStyleDiagnosisWithAI,
  generateAuditTestScenesWithAI,
} from '../core/presetAuditor.js';
import { generateTestPreviewWithNovelAI } from '../core/novelai.js';
import { getAssistantProvider, getActiveAssistantModel } from '../core/assistant.js';
import { syncHuimengTheme } from './themeSync.js';
import { shieldOverlayElement } from './overlayShield.js';
import { enhanceSelectDropdowns, bindScrollableMemory, closeActiveDropdown, preserveScrollOnRender } from './dropdownMemory.js';

const DEFAULT_TEST_PROMPT = '1girl, long silver hair, blue eyes, white collared shirt, holding an open book, sitting by sunlit cafe window, upper body, gentle smile';
const BATCH_COUNT_OPTIONS = [1, 2, 3, 4];
const BATCH_INTERVAL_OPTIONS = [
  { sec: 2.5, label: '2.5 秒' },
  { sec: 3.5, label: '3.5 秒（推荐）' },
  { sec: 5, label: '5 秒' },
  { sec: 8, label: '8 秒（超稳）' },
];

const AUDIT_TEST_DIMS = [
  { id: 'all', label: '全维度轮换' },
  { id: 'female', label: '单女' },
  { id: 'male', label: '单男' },
  { id: 'couple', label: '双人互动' },
  { id: 'hands', label: '动作手部' },
  { id: 'lighting', label: '光影场景' },
];

// 本地 0 消耗具体测试场景库（按维度分类，连测时自动轮换维度，便于看出每套画风各自擅长什么）
const AUDIT_TEST_SCENES = [
  {
    dim: 'female',
    dimLabel: '单女',
    prompt: '1girl, long silver hair, blue eyes, white collared shirt, black pleated skirt, holding an open book, sitting by sunlit cafe window, upper body, gentle smile',
    zh: '1名女孩，长银发，蓝眼，白翻领衬衫，黑百褶裙，手捧打开的书，坐在阳光咖啡馆窗边，上半身，温柔微笑',
  },
  {
    dim: 'couple',
    dimLabel: '双人互动',
    prompt: '1girl, 1boy, tall boy with short black hair in dark trench coat, girl with brown ponytail in knit sweater, sharing a transparent umbrella in rainy city street at night, neon reflections, upper body',
    zh: '1女1男，短黑发高个男生穿深色风衣，棕色马尾女生穿针织毛衣，雨夜城市街头共撑透明伞，霓虹倒影，上半身',
  },
  {
    dim: 'male',
    dimLabel: '单男',
    prompt: '1boy, messy dark blue hair, amber eyes, unbuttoned white dress shirt, loosened black necktie, leaning on balcony railing at golden sunset, warm backlight, confident smirk, upper body',
    zh: '1名男孩，凌乱深蓝发，琥珀眼，解开扣子的白衬衫，松开的黑领带，金色日落倚靠阳台栏杆，暖色逆光，自信轻笑，上半身',
  },
  {
    dim: 'hands',
    dimLabel: '动作手部',
    prompt: '1girl, short blonde bob hair, emerald eyes, red beret, beige cardigan over plaid dress, holding a steaming ceramic mug with both hands, cozy wooden library, warm indoor lighting, upper body',
    zh: '1名女孩，金色齐耳短发，翠绿眼，红贝雷帽，米色开衫配格纹裙，双手捧冒热气的陶瓷杯，温馨木质图书馆，暖色室内光，上半身',
  },
  {
    dim: 'couple',
    dimLabel: '双人互动',
    prompt: '1girl, 1boy, boy with silver hair and glasses reading a newspaper, girl with long black hair leaning over his shoulder pointing at the page, bright morning kitchen, sunlight through curtains, upper body',
    zh: '1女1男，银发戴眼镜男生看报纸，黑长发女生靠在他肩头指着报页，明亮清晨厨房，窗帘透进阳光，上半身',
  },
  {
    dim: 'hands',
    dimLabel: '动作手部',
    prompt: '1girl, twin braids, violet eyes, dark navy sailor uniform, red neckerchief, standing on school rooftop, wind blowing hair, blue sky with fluffy white clouds, hand shading eyes, upper body',
    zh: '1名女孩，双麻花辫，紫眼，深蓝水手服，红领巾，站在学校天台，风吹发丝，蓝天白云，手举额前遮阳，上半身',
  },
  {
    dim: 'male',
    dimLabel: '单男',
    prompt: '1boy, long white hair tied in low ponytail, crimson eyes, traditional dark kimono with gold embroidery, holding a folding paper fan near chin, falling cherry blossoms, moonlight, upper body',
    zh: '1名男孩，白长发低马尾，绯红眼，深色金绣传统和服，折扇轻抵下巴，樱花飘落，月光氛围，上半身',
  },
  {
    dim: 'female',
    dimLabel: '单女',
    prompt: '1girl, wavy chestnut hair, hazel eyes, off-shoulder ivory lace dress, pearl necklace, holding a bouquet of white roses, misty flower garden at dawn, soft diffused light, upper body',
    zh: '1名女孩，波浪栗发，榛色眼，露肩象牙白蕾丝裙，珍珠项链，手捧白玫瑰花束，清晨薄雾花园，柔和散射光，上半身',
  },
  {
    dim: 'couple',
    dimLabel: '双人互动',
    prompt: '1girl, 1boy, standing face to face in snowy street, girl with pink scarf offering a warm canned drink, boy with dark hair in wool coat smiling gently, falling snowflakes, streetlamp glow, upper body',
    zh: '1女1男，站在下雪街头面对面，粉围巾女生递出热罐装饮料，穿羊毛大衣黑发男生温柔微笑，雪花飘落，路灯暖光，上半身',
  },
  {
    dim: 'lighting',
    dimLabel: '光影场景',
    prompt: '1girl, high black ponytail, golden eyes, fitted leather jacket over white tank top, fingerless gloves, leaning against brick alley wall, dramatic rim lighting, cool expression, upper body',
    zh: '1名女孩，黑高马尾，金眼，修身皮夹克内搭白背心，露指手套，倚靠砖墙小巷，戏剧性轮廓光，冷酷神情，上半身',
  },
  {
    dim: 'hands',
    dimLabel: '动作手部',
    prompt: '1boy, curly brown hair, green eyes, olive green hoodie, headphones around neck, holding a retro film camera up to eye, autumn park with orange maple leaves, dappled sunlight, upper body',
    zh: '1名男孩，棕色卷发，绿眼，橄榄绿连帽卫衣，颈挂耳机，举起复古胶片相机凑近眼边，秋日枫叶公园，斑驳阳光，上半身',
  },
  {
    dim: 'lighting',
    dimLabel: '光影场景',
    prompt: '1girl, long straight black hair, red eyes, gothic black velvet dress with white lace collar, holding an antique brass lantern, dimly lit cathedral corridor, stained glass glow, upper body',
    zh: '1名女孩，黑长直发，红眼，哥特风黑丝绒连衣裙配白蕾丝领，手提复古黄铜灯笼，幽暗教堂走廊，彩绘玻璃微光，上半身',
  },
  {
    dim: 'couple',
    dimLabel: '双人互动',
    prompt: '1girl, 1boy, sitting side by side on wooden park bench at twilight, girl with short brown hair wearing yellow cardigan laughing, boy with blonde hair sketching in a notebook, purple orange sky, upper body',
    zh: '1女1男，黄昏并肩坐公园木长椅，穿黄开衫短棕发女生开怀大笑，金发男生在笔记本素描，紫橙晚霞天空，上半身',
  },
  {
    dim: 'hands',
    dimLabel: '动作手部',
    prompt: '1girl, shoulder-length auburn hair, freckles, blue denim overalls over striped tee, holding a paintbrush with paint smudges on cheek, bright art studio with canvases, natural window light, upper body',
    zh: '1名女孩，齐肩红棕发，小雀斑，蓝牛仔背带裤配条纹T恤，手持画笔脸颊沾颜料，明亮画室背景画布，自然窗光，上半身',
  },
  {
    dim: 'male',
    dimLabel: '单男',
    prompt: '1boy, neat ash-grey hair, sharp blue eyes, tailored charcoal suit, burgundy tie, adjusting his cufflinks, luxury hotel lounge with warm chandelier bokeh, upper body',
    zh: '1名男孩，利落灰发，锐利蓝眼，剪裁精良炭灰西装，酒红领带，正整理袖扣，温暖吊灯光斑酒店大堂，上半身',
  },
  {
    dim: 'lighting',
    dimLabel: '光影场景',
    prompt: '1girl, long mint green hair, golden eyes, white sundress with straw hat held against chest, standing by sparkling ocean pier, summer afternoon sunlight, breezy hair, upper body',
    zh: '1名女孩，长薄荷绿发，金眼，白色夏日连衣裙，胸前轻按草帽，站在波光粼粼的海边栈桥，夏日午后阳光，微风拂发，上半身',
  },
];

function pickRandomConcreteScene(usedPrompts = null, dimFilter = 'all') {
  const used = usedPrompts instanceof Set ? usedPrompts : new Set();
  const dimPool =
    dimFilter && dimFilter !== 'all'
      ? AUDIT_TEST_SCENES.filter((s) => s.dim === dimFilter)
      : AUDIT_TEST_SCENES;
  const basePool = dimPool.length > 0 ? dimPool : AUDIT_TEST_SCENES;
  const candidates = basePool.filter((s) => !used.has(s.prompt));
  const pool = candidates.length > 0 ? candidates : basePool;
  const chosen = pool[Math.floor(Math.random() * pool.length)] || AUDIT_TEST_SCENES[0];
  return { prompt: chosen.prompt, zh: chosen.zh, dim: chosen.dim, dimLabel: chosen.dimLabel };
}

function pickBalancedSceneBatch(count, usedPrompts = null, dimFilter = 'all', firstScene = null) {
  const used = new Set(usedPrompts instanceof Set ? Array.from(usedPrompts) : []);
  const res = [];
  if (firstScene && firstScene.prompt && (dimFilter === 'all' || firstScene.dim === dimFilter)) {
    res.push({
      prompt: firstScene.prompt,
      zh: firstScene.zh || '',
      dim: firstScene.dim || '',
      dimLabel: firstScene.dimLabel || '',
    });
    used.add(firstScene.prompt);
  }
  const dimCycle = ['female', 'couple', 'male', 'hands', 'lighting'];
  while (res.length < count) {
    let targetDim = dimFilter;
    if (!targetDim || targetDim === 'all') {
      const usedDims = new Set(res.map((x) => x.dim).filter(Boolean));
      const nextDim = dimCycle.find((d) => !usedDims.has(d)) || dimCycle[res.length % dimCycle.length];
      targetDim = nextDim;
    }
    const picked = pickRandomConcreteScene(used, targetDim);
    res.push(picked);
    used.add(picked.prompt);
  }
  return res.slice(0, count);
}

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
  if (tab === 'compare') return 'compare';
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
  onClose = null,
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
  let renamingAiStyle = false;

  // 对比试画台状态（支持 3 种测试词模式：本地随机具体词 / 手动输入 / 中文生成队列）
  let testPromptMode =
    cfg.styles?.auditPromptMode === 'manual' || cfg.styles?.auditPromptMode === 'queue'
      ? cfg.styles.auditPromptMode
      : 'random';
  let testPromptText = String(cfg.styles?.auditTestPrompt || DEFAULT_TEST_PROMPT);
  let sceneIdeaText = String(cfg.styles?.auditSceneIdea || '');
  let customSceneQueue = Array.isArray(cfg.styles?.auditSceneQueue)
    ? cfg.styles.auditSceneQueue
        .filter((x) => x && typeof x === 'object' && String(x.prompt || '').trim())
        .map((x) => ({ prompt: String(x.prompt || '').trim(), zh: String(x.zh || '').trim() }))
        .slice(0, 8)
    : [];
  let aiScenesLoading = false;
  let aiScenesError = '';
  let testDimFilter = 'all';
  let nextRandomScene = pickRandomConcreteScene(null, testDimFilter);
  let customCompareA = '';
  let customCompareB = '';

  let lockedSeed = 0;
  let batchCount = BATCH_COUNT_OPTIONS.includes(Number(cfg.styles?.auditBatchCount))
    ? Number(cfg.styles.auditBatchCount)
    : 1;
  let batchIntervalSec = Number(cfg.styles?.auditBatchIntervalSec);
  if (!Number.isFinite(batchIntervalSec) || batchIntervalSec < 2) {
    batchIntervalSec = 3.5;
  }

  // 当前独立对比目标（进入对比后切到「当前对比」独立页签，不再混在一堆其他组中间）与内存草稿 / 试画图缓存
  let activeCompare = null; // null | { type: 'sim', a: string, b: string, key: string } | { type: 'issue', styleName: string, key: string }
  const dismissedSimKeys = new Set();
  const simEditDrafts = new Map(); // styleName -> { fixedPrompt, fixedPromptEnd, negativePrompt }
  const issueEditDrafts = new Map(); // styleName -> { fixedPrompt, fixedPromptEnd, negativePrompt }
  const diagnoseDraftMap = new Map(); // styleName -> { fixedPrompt, fixedPromptEnd, negativePrompt, source }
  const aiSingleResultMap = new Map(); // styleName -> { styleName, rootCause, summary, issues, usedLog }
  const testImgCache = new Map(); // compareKey -> { pairs: [{ seed, testPrompt, testPromptZh, left, right }], running, cancelRequested, statusText, selectedAttachIndices: Set, _userClearedAttach, queueCursor }
  const abScopeMap = new Map(); // compareKey -> 'both' | 'pos_only' | 'neg_only'

  // 提示词与画师串中英翻译缓存（优先本地 0 消耗词典秒翻，其余词条与画师风格交由副 AI 补全并缓存）
  const tagTransCache = new Map(); // rawToken -> zh
  const transEnabledKeys = new Set(); // compareKey
  const transLoadingKeys = new Set(); // compareKey

  // 带对比图多轮追问副 AI 状态 & 修订回退栈
  const followUpMap = new Map(); // compareKey -> { open, input, attachImages, loading, regenTargetIdx, error, history: [] }
  const revisionUndoMap = new Map(); // compareKey -> [{ fixedPrompt, fixedPromptEnd, negativePrompt }]

  let cachedAuditReport = null;
  let auditReportDirty = true;
  const markAuditReportDirty = () => {
    auditReportDirty = true;
  };

  const cancelAllRunningBatches = () => {
    for (const slot of testImgCache.values()) {
      if (slot && slot.running) {
        slot.cancelRequested = true;
      }
    }
  };

  const closeAuditModal = () => {
    cancelAllRunningBatches();
    closeActiveDropdown();
    modal.remove();
    onClose?.();
  };

  const getTagZh = (rawToken) => {
    const key = String(rawToken || '').trim();
    if (!key) return '';
    if (tagTransCache.has(key)) return tagTransCache.get(key) || '';
    const local = getLocalTagTranslation(key);
    return local.zh || '';
  };

  // 为任意测试提示词生成即时的中文对照（优先匹配本地场景库/AI 队列，其次逐标签本地词典翻译，0 额外消耗）
  const buildTestPromptZh = (promptStr, fallbackZh = '') => {
    const clean = String(promptStr || '').trim();
    if (fallbackZh && String(fallbackZh).trim()) return String(fallbackZh).trim();
    if (!clean) return '';
    const builtIn = AUDIT_TEST_SCENES.find((s) => s.prompt === clean);
    if (builtIn) return builtIn.zh;
    const queued = customSceneQueue.find((s) => s.prompt === clean && s.zh);
    if (queued) return queued.zh;
    const parts = clean
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return '';
    const mapped = parts.map((tk) => {
      const zh = getTagZh(tk);
      return zh ? zh : tk;
    });
    return mapped.join('，');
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
        regenTargetIdx: -1,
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
        selectedAttachIndices: new Set(),
        _userClearedAttach: false,
        queueCursor: 0,
      });
    }
    const slot = testImgCache.get(key);
    if (!(slot.selectedAttachIndices instanceof Set)) {
      slot.selectedAttachIndices = new Set();
    }
    return slot;
  };

  // 获取当前对比组中可附带与已多选附带的对比组列表
  const getSelectedAttachPairs = (slot) => {
    const pairs = Array.isArray(slot?.pairs) ? slot.pairs : [];
    const validIndices = [];
    for (let i = 0; i < pairs.length; i++) {
      if (pairs[i]?.left?.dataUrl || pairs[i]?.right?.dataUrl) {
        validIndices.push(i);
      }
    }
    if (validIndices.length === 0) {
      slot.selectedAttachIndices.clear();
      return { validIndices, selectedIndices: [], selectedPairs: [], totalImages: 0 };
    }
    // 清理已失效索引
    for (const idx of Array.from(slot.selectedAttachIndices)) {
      if (!validIndices.includes(idx)) {
        slot.selectedAttachIndices.delete(idx);
      }
    }
    if (slot.selectedAttachIndices.size === 0 && !slot._userClearedAttach) {
      validIndices.forEach((idx) => slot.selectedAttachIndices.add(idx));
    }
    const selectedIndices = validIndices.filter((idx) => slot.selectedAttachIndices.has(idx));
    const selectedPairs = selectedIndices.map((idx) => {
      const p = pairs[idx];
      return {
        pairIdx: idx,
        label: `第 ${idx + 1} 组`,
        seed: Number(p?.right?.seed || p?.left?.seed || p?.seed || 0),
        dimLabel: String(p?.dimLabel || '').trim(),
        verdict: String(p?.verdict || ''),
        testPrompt: String(p?.testPrompt || '').trim(),
        testPromptZh: String(p?.testPromptZh || '').trim(),
        leftImageSrc: p?.left?.dataUrl || '',
        rightImageSrc: p?.right?.dataUrl || '',
      };
    });
    const totalImages = selectedPairs.reduce(
      (sum, p) => sum + (p.leftImageSrc ? 1 : 0) + (p.rightImageSrc ? 1 : 0),
      0
    );
    return { validIndices, selectedIndices, selectedPairs, totalImages };
  };

  const getOrInitSimDraft = (name, preset) => {
    if (!simEditDrafts.has(name)) {
      const p = preset || {};
      simEditDrafts.set(name, {
        fixedPrompt: String(p.fixedPrompt || ''),
        fixedPromptEnd: String(p.fixedPromptEnd || ''),
        negativePrompt: String(p.negativePrompt || ''),
      });
    }
    return simEditDrafts.get(name);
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

  // 实时读取左右方案的最新状态（保证每次出图与追问永远跟随当前最新编辑内容，不落后于内存草稿）
  const resolveLiveCompareTarget = (key, fallbackTarget = null) => {
    const curCfg = getConfig();
    const presets = curCfg.styles?.presets || {};
    if (key && key.startsWith('sim::')) {
      const rest = key.slice(5);
      const sep = rest.indexOf('|');
      let a = '';
      let b = '';
      if (sep > 0) {
        try {
          a = decodeURIComponent(rest.slice(0, sep));
          b = decodeURIComponent(rest.slice(sep + 1));
        } catch {
          a = activeCompare?.type === 'sim' ? activeCompare.a : '';
          b = activeCompare?.type === 'sim' ? activeCompare.b : '';
        }
      }
      const pA = presets[a];
      const pB = presets[b];
      if (pA && pB) {
        const draftA = getOrInitSimDraft(a, pA);
        const draftB = getOrInitSimDraft(b, pB);
        const dirtyA = isPresetDraftModified(pA, draftA);
        const dirtyB = isPresetDraftModified(pB, draftB);
        return {
          leftName: dirtyA ? `${a}（已修改）` : a,
          leftPreset: { ...pA, ...draftA },
          rightName: dirtyB ? `${b}（已修改）` : b,
          rightPreset: { ...pB, ...draftB },
          isSim: true,
        };
      }
    } else if (key && key.startsWith('issue::')) {
      const sName = key.slice(7);
      const orig = presets[sName];
      if (orig) {
        const draft = getOrInitIssueDraft(sName, orig);
        return {
          leftName: `${sName}（原版）`,
          leftPreset: orig,
          rightName: `${sName}（修改版）`,
          rightPreset: { ...orig, ...draft },
          isSim: false,
        };
      }
    } else if (key && key.startsWith('ai::')) {
      const sName = key.slice(4);
      const orig = presets[sName];
      if (orig) {
        const draft = getOrInitDiagnoseDraft(sName, orig);
        return {
          leftName: `${sName}（原版）`,
          leftPreset: orig,
          rightName: `${sName}（${draft.source === 'ai' ? 'AI 修复版' : '优化版'}）`,
          rightPreset: {
            ...orig,
            fixedPrompt: draft.fixedPrompt,
            fixedPromptEnd: draft.fixedPromptEnd,
            negativePrompt: draft.negativePrompt,
          },
          isSim: false,
        };
      }
    }
    return fallbackTarget;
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
    simEditDrafts.delete(sName);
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
    markAuditReportDirty();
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
      const shownLabel = st.styleLabel || label;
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
            <img src="${escapeHtml(st.dataUrl)}" alt="${escapeHtml(`${shownLabel}${scopeTag}`)}" class="hm-ab-img-preview" data-ab-zoom="${escapeHtml(compareKey)}" data-pair-idx="${pairIdx}" data-side="${side}" title="点击查看大图（支持翻看全部累计对比图）" />
            <div class="hm-ab-img-meta">${escapeHtml(shownLabel)}${escapeHtml(scopeTag)} · ${st.durationSec}s · 种子 ${st.seed}</div>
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

    const leftBtnText = batchCount > 1 ? `左侧追加 ${batchCount} 张` : '左侧试画';
    const bothBtnText =
      batchCount > 1
        ? `${pairs.length > 0 ? '继续连测' : '同种子连测'} ${batchCount} 组（${batchCount * 2}张）`
        : pairs.length > 0
          ? '追加一组同种子对比'
          : '同种子双图对比';
    const rightBtnText = batchCount > 1 ? `右侧追加 ${batchCount} 张` : '右侧试画';

    const leftWins = pairs.filter((p) => p?.verdict === 'left').length;
    const rightWins = pairs.filter((p) => p?.verdict === 'right').length;
    const ties = pairs.filter((p) => p?.verdict === 'tie').length;
    const hasVerdictScore = leftWins + rightWins + ties > 0;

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
              .map((pair, pIdx) => {
                const pairPrompt = String(pair?.testPrompt || '').trim();
                const pairZh = pairPrompt ? buildTestPromptZh(pairPrompt, pair?.testPromptZh || '') : '';
                const pairDim = String(pair?.dimLabel || '').trim();
                const verdict = String(pair?.verdict || '');
                const hasPairImg = Boolean(pair?.left?.dataUrl || pair?.right?.dataUrl);
                return `
                  <div class="hm-ab-pair-row">
                    <div class="hm-ab-pair-head">
                      <span class="hm-ab-pair-badge">第 ${pIdx + 1} 组</span>
                      ${pairDim ? `<span class="hm-ab-dim-pill">${escapeHtml(pairDim)}</span>` : ''}
                      <span class="hm-hint" style="margin:0;">种子 ${escapeHtml(pair.seed || pair.left?.seed || pair.right?.seed || '随机')}</span>
                      ${
                        hasPairImg
                          ? `<div class="hm-ab-verdict-group" role="group" aria-label="本组胜负标记">
                               <button type="button" class="hm-ab-verdict-btn${verdict === 'left' ? ' is-active is-left' : ''}" data-ab-key="${escapeHtml(compareKey)}" data-pair-idx="${pIdx}" data-verdict="left" title="标记本组左图效果更好（追问副 AI 时会自动带入你的判断）">左更好</button>
                               <button type="button" class="hm-ab-verdict-btn${verdict === 'tie' ? ' is-active' : ''}" data-ab-key="${escapeHtml(compareKey)}" data-pair-idx="${pIdx}" data-verdict="tie" title="标记本组两侧差不多">平手</button>
                               <button type="button" class="hm-ab-verdict-btn${verdict === 'right' ? ' is-active is-right' : ''}" data-ab-key="${escapeHtml(compareKey)}" data-pair-idx="${pIdx}" data-verdict="right" title="标记本组右图效果更好（追问副 AI 时会自动带入你的判断）">右更好</button>
                             </div>`
                          : ''
                      }
                      ${
                        !busy
                          ? `<button type="button" class="hm-ab-pair-del" data-ab-key="${escapeHtml(compareKey)}" data-pair-idx="${pIdx}" title="移出这一组对比图（不影响图库记录）">×</button>`
                          : ''
                      }
                    </div>
                    <div class="hm-ab-grid">
                      ${renderImgBox(pair, pIdx, 'left', leftLabel)}
                      ${renderImgBox(pair, pIdx, 'right', rightLabel)}
                    </div>
                    ${
                      pairPrompt
                        ? `<div class="hm-ab-pair-prompt">
                             <div class="hm-ab-pair-prompt-en"><strong>测试词：</strong>${escapeHtml(pairPrompt)}</div>
                             ${pairZh ? `<div class="hm-ab-pair-prompt-zh"><strong>中文对照：</strong>${escapeHtml(pairZh)}</div>` : ''}
                           </div>`
                        : ''
                    }
                  </div>
                `;
              })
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
            <span class="hm-hint" style="margin:0;">· ${escapeHtml(seedHint)}${pairs.length > 0 ? ` · 本次累计 ${pairs.length} 组` : ''}</span>
            ${
              hasVerdictScore
                ? `<span class="hm-ab-scoreboard" title="根据你标记的每组胜负自动汇总，追问副 AI 时也会一并告知">左胜 ${leftWins} · 平 ${ties} · 右胜 ${rightWins}</span>`
                : ''
            }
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
    const attachInfo = getSelectedAttachPairs(slot);
    const hasValidImgs = attachInfo.validIndices.length > 0;
    const hasSelectedImgs = attachInfo.totalImages > 0;
    const fu = getOrInitFollowUp(compareKey, { defaultOpen: defaultOpen || hasValidImgs });
    if (defaultOpen && hasValidImgs && fu.history.length === 0 && !fu._userToggled) {
      fu.open = true;
    }
    const undoStack = revisionUndoMap.get(compareKey) || [];
    const chips = isSim ? FOLLOWUP_SIM_CHIPS : FOLLOWUP_CHIPS;

    if (!fu.open) {
      return `
        <div class="hm-fu-collapsed">
          <span class="hm-hint" style="margin:0;">${
            isSim
              ? '拿不准这两套对比图的差别？可一次附带多组对比图与差异词问副 AI。'
              : '觉得修改后画风变了、变丑或没解决？可附带多组对比图直接向副 AI 追问原因并迭代修复。'
          }</span>
          <button type="button" class="hm-btn hm-btn-xs hm-fu-toggle" data-ab-key="${escapeHtml(compareKey)}">
            ${hasValidImgs ? '带对比图追问副 AI' : '向副 AI 追问改动原因'}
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
                  const imgBadge = msg.attachedSummary
                    ? msg.attachedSummary
                    : msg.attachedLeft && msg.attachedRight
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
                const isErr = Boolean(msg.isApiError);
                const isRegeningThis = fu.loading && fu.regenTargetIdx === idx;
                const modeBadge = isErr
                  ? 'API 异常'
                  : msg.usedImages
                    ? msg.attachedPairCount > 1
                      ? `已结合 ${msg.attachedPairCount} 组对比图（${msg.attachedImageCount || msg.attachedPairCount * 2} 张）`
                      : '已结合对比图分析'
                    : msg.fallbackTextOnly
                      ? '模型不支持识图 · 已按词条差异分析'
                      : '按词条差异分析';
                return `
                  <div class="hm-fu-msg is-ai${isErr ? ' is-api-err' : ''}">
                    <div class="hm-fu-msg-head">
                      <strong>副 AI 分析与建议</strong>
                      <div class="hm-fu-head-ops">
                        <span class="hm-fu-badge ${isErr ? 'is-err' : msg.usedImages ? 'is-vision' : ''}">${escapeHtml(modeBadge)}</span>
                        <button type="button" class="hm-btn hm-btn-xs ${isErr ? 'hm-btn-primary' : ''} hm-fu-regen" data-ab-key="${escapeHtml(compareKey)}" data-msg-idx="${idx}" ${fu.loading ? 'disabled' : ''}>
                          ${isRegeningThis ? '重新生成中...' : '重新生成'}
                        </button>
                      </div>
                    </div>
                    <div class="hm-fu-msg-body">${escapeHtml(msg.analysis)}</div>
                    ${
                      !isErr && Array.isArray(msg.causeTags) && msg.causeTags.length > 0
                        ? `<div class="hm-fu-causes">
                             <span class="hm-fu-causes-lbl">关键元凶：</span>
                             ${msg.causeTags.map((t) => `<span class="hm-fu-cause-pill">${escapeHtml(t)}</span>`).join('')}
                           </div>`
                        : ''
                    }
                    ${!isErr && msg.summary ? `<div class="hm-fu-summary">修订思路：${escapeHtml(msg.summary)}</div>` : ''}
                    ${
                      !isErr && allowApplyPatch && msg.hasPatch
                        ? isSim
                          ? `<div class="hm-fu-patch-bar">
                               <span class="hm-hint" style="margin:0;">副 AI 已生成融合/修订方案（可填入任意一侧继续对比，不满意可随时恢复）：</span>
                               <div class="hm-btn-group">
                                 <button type="button" class="hm-btn hm-btn-xs hm-fu-apply" data-ab-key="${escapeHtml(compareKey)}" data-msg-idx="${idx}" data-apply-side="left" data-mode="only">填入左侧方案</button>
                                 <button type="button" class="hm-btn hm-btn-xs hm-fu-apply" data-ab-key="${escapeHtml(compareKey)}" data-msg-idx="${idx}" data-apply-side="right" data-mode="only">填入右侧方案</button>
                                 <button type="button" class="hm-btn hm-btn-xs hm-btn-primary hm-fu-apply" data-ab-key="${escapeHtml(compareKey)}" data-msg-idx="${idx}" data-apply-side="right" data-mode="and-gen">填入右侧并追加对比图</button>
                               </div>
                             </div>`
                          : `<div class="hm-fu-patch-bar">
                               <span class="hm-hint" style="margin:0;">已生成新一轮保真修订版：</span>
                               <div class="hm-btn-group">
                                 <button type="button" class="hm-btn hm-btn-xs hm-fu-apply" data-ab-key="${escapeHtml(compareKey)}" data-msg-idx="${idx}" data-mode="only">填入右侧对比</button>
                                 <button type="button" class="hm-btn hm-btn-xs hm-btn-primary hm-fu-apply" data-ab-key="${escapeHtml(compareKey)}" data-msg-idx="${idx}" data-mode="and-gen">采用并追加一组对比图</button>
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

    const allSelected =
      attachInfo.validIndices.length > 0 &&
      attachInfo.selectedIndices.length === attachInfo.validIndices.length;

    const pairPickerHtml =
      attachInfo.validIndices.length > 1
        ? `<div class="hm-fu-pair-pick">
             <span class="hm-hint" style="margin:0;">多选附带组：</span>
             ${attachInfo.validIndices
               .map(
                 (pIdx) =>
                   `<button type="button" class="hm-ab-scope-btn hm-fu-pair-btn${attachInfo.selectedIndices.includes(pIdx) ? ' is-active' : ''}" data-ab-key="${escapeHtml(compareKey)}" data-pair-idx="${pIdx}" title="点击勾选或取消附带第 ${pIdx + 1} 组">第 ${pIdx + 1} 组</button>`
               )
               .join('')}
             <button type="button" class="hm-btn hm-btn-xs hm-fu-pair-all" data-ab-key="${escapeHtml(compareKey)}" title="${allSelected ? '改为仅附带最新一组' : '一键附带全部对比组'}">${allSelected ? '仅最新' : '全选'}</button>
           </div>`
        : '';

    const attachLabelText = !hasValidImgs
      ? '暂未生成对比图（可先点上方「同种子双图对比」后再带图追问，或直接按词条差异追问）'
      : hasSelectedImgs
        ? `附带对比图给副 AI 识图（已选 ${attachInfo.selectedPairs.length} 组 · 共 ${attachInfo.totalImages} 张图）`
        : '未勾选任何对比组（点右侧组号可多选附带，或按纯词条差异追问）';

    const thumbsHtml =
      hasSelectedImgs && fu.attachImages
        ? `<div class="hm-fu-thumbs">
             ${attachInfo.selectedPairs
               .map((p) => {
                 const tag = attachInfo.validIndices.length > 1 ? `G${p.pairIdx + 1} ` : '';
                 return [
                   p.leftImageSrc
                     ? `<span class="hm-fu-thumb-pill"><img src="${escapeHtml(p.leftImageSrc)}" alt="${tag}左" /><span>${tag}左</span></span>`
                     : '',
                   p.rightImageSrc
                     ? `<span class="hm-fu-thumb-pill"><img src="${escapeHtml(p.rightImageSrc)}" alt="${tag}右" /><span>${tag}右</span></span>`
                     : '',
                 ].join('');
               })
               .join('')}
           </div>`
        : '';

    return `
      <div class="hm-fu-box">
        <div class="hm-fu-head">
          <span class="hm-fu-title">${isSim ? '带对比图咨询副 AI（支持多组同时附带）' : '带对比图追问副 AI · 查明画风变化 & 迭代调优'}</span>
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
            <input type="checkbox" class="hm-fu-attach" data-ab-key="${escapeHtml(compareKey)}" ${fu.attachImages && hasSelectedImgs ? 'checked' : ''} ${!hasValidImgs ? 'disabled' : ''} />
            <span>${escapeHtml(attachLabelText)}</span>
          </label>
          ${pairPickerHtml}
          ${thumbsHtml}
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
          <textarea class="hm-textarea hm-fu-input" data-ab-key="${escapeHtml(compareKey)}" style="min-height:54px;" placeholder="例如：对比了多组，有的A好有的B好，到底是什么词造成了画面波动？或者整理后画风变丑了怎么在去问题同时保住原画风？">${escapeHtml(fu.input)}</textarea>
          <button type="button" class="hm-btn hm-btn-sm hm-btn-primary hm-fu-send" data-ab-key="${escapeHtml(compareKey)}" ${fu.loading ? 'disabled' : ''}>
            ${fu.loading && fu.regenTargetIdx < 0 ? '分析中...' : hasSelectedImgs && fu.attachImages ? `带图追问（${attachInfo.selectedPairs.length}组）` : '发送追问'}
          </button>
        </div>
        ${fu.error ? `<div class="hm-notice hm-notice-err" style="margin-top:6px;">${escapeHtml(fu.error)}</div>` : ''}
      </div>
    `;
  };

  // 保存自定义试画提示词与队列防抖
  let savePromptTimer = null;
  const persistAuditPromptPrefs = () => {
    const curCfg = getConfig();
    if (!curCfg.styles) curCfg.styles = {};
    curCfg.styles.auditPromptMode = testPromptMode;
    curCfg.styles.auditTestPrompt = testPromptText;
    curCfg.styles.auditSceneIdea = sceneIdeaText;
    curCfg.styles.auditSceneQueue = customSceneQueue.slice(0, 8);
    clearTimeout(savePromptTimer);
    savePromptTimer = setTimeout(() => {
      saveConfig('styles', false);
    }, 280);
  };

  const persistBatchSettings = () => {
    const curCfg = getConfig();
    if (!curCfg.styles) curCfg.styles = {};
    curCfg.styles.auditBatchCount = batchCount;
    curCfg.styles.auditBatchIntervalSec = batchIntervalSec;
    curCfg.styles.auditPromptMode = testPromptMode;
    saveConfig('styles', false);
  };

  modal.innerHTML = `
    <div class="hm-modal-card hm-modal-card-audit" role="dialog" aria-modal="true" aria-label="画风预设体检与诊断">
      <div class="hm-modal-head">
        <h3 class="hm-modal-title">画风预设体检与诊断</h3>
        <button type="button" class="hm-icon-btn" data-act="close" title="关闭">✕</button>
      </div>
      <div class="hm-audit-tabs" id="hm-pa-tabs-bar"></div>
      <div class="hm-modal-body" id="hm-pa-modal-body" data-hm-scroll-key="preset_audit:${activeTab}"></div>
      <div class="hm-modal-foot">
        <button type="button" class="hm-btn hm-btn-primary" data-act="close">关闭</button>
      </div>
    </div>
  `;
  const tabsBarEl = modal.querySelector('#hm-pa-tabs-bar');
  const bodyEl = modal.querySelector('#hm-pa-modal-body');

  const renderInner = () => {
    const curCfg = getConfig();
    const presets = curCfg.styles?.presets || {};
    const allNames = Object.keys(presets);
    if (!presets[selectedAiStyle] && allNames.length > 0) {
      selectedAiStyle = allNames[0];
    }

    if (auditReportDirty || !cachedAuditReport) {
      cachedAuditReport = auditAllStylePresets(curCfg);
      auditReportDirty = false;
    }
    const report = cachedAuditReport;
    const providerLabel = getProviderLabel(getAssistantProvider(curCfg));
    const activeModel = getActiveAssistantModel(curCfg) || '未选择模型';

    // 若当前对比引用的预设已被删除或标记保留，自动退出「当前对比」
    if (activeCompare) {
      if (
        activeCompare.type === 'sim' &&
        (!presets[activeCompare.a] || !presets[activeCompare.b] || dismissedSimKeys.has(activeCompare.key))
      ) {
        activeCompare = null;
      } else if (activeCompare.type === 'issue' && !presets[activeCompare.styleName]) {
        activeCompare = null;
      }
    }
    if (activeTab === 'compare' && !activeCompare) {
      activeTab = 'scan';
    }

    // 当前页所有可触发试画的 A/B 预设映射表（key -> { leftName, leftPreset, rightName, rightPreset }）
    const compareTargetMap = new Map();

    // 顶部共享试画测试词工作台（3 模式：全维度随机 0 消耗 / 手动输入 0 消耗 / 中文生成队列 副AI）+ 组数 + 间隔 + 种子
    const testbarModeBodyHtml = (() => {
      if (testPromptMode === 'random') {
        return `
          <div class="hm-pa-dim-row">
            <span class="hm-hint" style="margin:0;">测试维度（0 AI 消耗）：</span>
            <div class="hm-style-group-pills" style="margin:0;">
              ${AUDIT_TEST_DIMS.map(
                (d) =>
                  `<button type="button" class="hm-style-group-pill hm-pa-dim-btn${testDimFilter === d.id ? ' is-active' : ''}" data-dim="${d.id}">${escapeHtml(d.label)}</button>`
              ).join('')}
            </div>
          </div>
          <div class="hm-pa-scene-preview">
            <div class="hm-pa-scene-preview-txt">
              <div class="hm-pa-scene-en">
                ${nextRandomScene.dimLabel ? `<span class="hm-ab-dim-pill">${escapeHtml(nextRandomScene.dimLabel)}</span> ` : ''}
                <strong>下一组具体词（连测自动跨维度轮换）：</strong>${escapeHtml(nextRandomScene.prompt)}
              </div>
              <div class="hm-pa-scene-zh"><strong>中文对照：</strong>${escapeHtml(nextRandomScene.zh)}</div>
            </div>
            <div class="hm-btn-group">
              <button type="button" class="hm-btn hm-btn-xs" id="hm-pa-roll-scene" title="按当前测试维度重新随机一条具体场景">换一条</button>
              <button type="button" class="hm-btn hm-btn-xs" id="hm-pa-copy-to-manual" title="把这一条复制到「手动输入」模式方便你微调">拿去手动改</button>
            </div>
          </div>
        `;
      }
      if (testPromptMode === 'manual') {
        const manualLines = String(testPromptText || '')
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
        const firstLineZh = manualLines.length > 0 ? buildTestPromptZh(manualLines[0]) : '';
        return `
          <div class="hm-pa-manual-wrap">
            <div class="hm-pa-manual-head">
              <span class="hm-hint" style="margin:0;">直接填英文 Tag（单行=每组共用；写多行=每行一组挨个出图 · 0 AI 消耗）</span>
              <button type="button" class="hm-btn hm-btn-xs" id="hm-pa-fill-random-manual">填入一条具体词</button>
            </div>
            <textarea class="hm-textarea" id="hm-pa-test-prompt" style="min-height:52px;" placeholder="例如：1girl, long silver hair, blue eyes, white shirt, holding a book, sunlit cafe window, upper body&#10;（支持换行写多条，连测时自动按行挨组出图）">${escapeHtml(testPromptText)}</textarea>
            <div class="hm-pa-manual-zh" id="hm-pa-manual-zh"${firstLineZh ? '' : ' style="display:none;"'}>
              ${firstLineZh ? `<strong>本地中文对照${manualLines.length > 1 ? `（共 ${manualLines.length} 行，首行预览）` : ''}：</strong>${escapeHtml(firstLineZh)}` : ''}
            </div>
          </div>
        `;
      }
      // testPromptMode === 'queue'
      return `
        <div class="hm-pa-queue-wrap">
          <div class="hm-pa-queue-idea-row">
            <input type="text" class="hm-input" id="hm-pa-scene-idea" value="${escapeHtml(sceneIdeaText)}" placeholder="用中文描述想测的画面方向，如：测男女雨夜撑伞互动、古风长发男生手持折扇、阳光下女生看书的手部与脸部准确度" />
            <div class="hm-btn-group">
              <button type="button" class="hm-btn hm-btn-xs hm-btn-primary" id="hm-pa-gen-scenes-ai" ${aiScenesLoading ? 'disabled' : ''} title="调用当前副 AI 将中文方向拆成多组具体英文测试词与中文对照">
                ${aiScenesLoading ? '副 AI 生成中...' : `副 AI 生成 ${batchCount} 组`}
              </button>
              <button type="button" class="hm-btn hm-btn-xs" id="hm-pa-gen-scenes-local" ${aiScenesLoading ? 'disabled' : ''} title="不调用 AI，直接从本地具体场景库跨维度填充">本地随机填 ${batchCount} 组</button>
              <button type="button" class="hm-btn hm-btn-xs" id="hm-pa-queue-add" title="手动新增一条空白测试组">+ 加一组</button>
            </div>
          </div>
          ${
            aiScenesError
              ? `<div class="hm-notice hm-notice-err hm-notice-inline-retry" style="margin-top:6px;">
                   <span>${escapeHtml(aiScenesError)}</span>
                   <button type="button" class="hm-btn hm-btn-xs hm-btn-primary" id="hm-pa-gen-scenes-retry" ${aiScenesLoading ? 'disabled' : ''}>重试</button>
                 </div>`
              : ''
          }
          ${
            customSceneQueue.length === 0
              ? `<div class="hm-hint" style="margin-top:4px;">当前队列为空：输入中文需求点「副 AI 生成 ${batchCount} 组」，或直接点「本地随机填 ${batchCount} 组」（0 消耗），生成后将按序号挨组出图。</div>`
              : `<div class="hm-pa-queue-list">
                   ${customSceneQueue
                     .map(
                       (item, qIdx) => `
                       <div class="hm-pa-queue-item">
                         <span class="hm-ab-pair-badge">#${qIdx + 1}</span>
                         <div class="hm-pa-queue-fields">
                           <input type="text" class="hm-input hm-pa-q-prompt" data-qidx="${qIdx}" value="${escapeHtml(item.prompt)}" placeholder="英文测试提示词（仅写人物/服装/动作/场景/光影，不要写画风词）" />
                           <input type="text" class="hm-input hm-pa-q-zh" data-qidx="${qIdx}" value="${escapeHtml(item.zh)}" placeholder="中文对照说明（留空将自动按本地词典翻译）" />
                         </div>
                         <button type="button" class="hm-ab-pair-del hm-pa-q-del" data-qidx="${qIdx}" title="删除该组">×</button>
                       </div>`
                     )
                     .join('')}
                 </div>`
          }
        </div>
      `;
    })();

    const testWorkbenchBarHtml = `
      <div class="hm-pa-testbar hm-pa-testbar-v2">
        <div class="hm-pa-testbar-top">
          <div class="hm-pa-mode-wrap">
            <span class="hm-pa-testbar-lbl" style="margin:0;">测试词模式：</span>
            <div class="hm-ab-scope-seg" role="group" aria-label="测试词模式">
              <button type="button" class="hm-ab-scope-btn hm-pa-mode-btn${testPromptMode === 'random' ? ' is-active' : ''}" data-pmode="random" title="按单女/单男/双人/动作手部/光影场景维度随机抽取，0 AI 消耗">全维度随机</button>
              <button type="button" class="hm-ab-scope-btn hm-pa-mode-btn${testPromptMode === 'manual' ? ' is-active' : ''}" data-pmode="manual" title="自己输入单条或多行英文提示词，0 AI 消耗">手动输入</button>
              <button type="button" class="hm-ab-scope-btn hm-pa-mode-btn${testPromptMode === 'queue' ? ' is-active' : ''}" data-pmode="queue" title="输入中文方向由副 AI 生成多组具体描述，或本地随机填充队列挨组出图">中文生成队列</button>
            </div>
          </div>
          <div class="hm-pa-testbar-ctrls">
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
                <input type="number" class="hm-input" id="hm-pa-test-seed" value="${lockedSeed > 0 ? escapeHtml(lockedSeed) : ''}" min="0" max="4294967295" placeholder="自动随机" style="width:112px;" />
                ${
                  lockedSeed > 0
                    ? `<button type="button" class="hm-btn hm-btn-sm" id="hm-pa-clear-seed" title="恢复为每轮自动随机新种子">随机</button>`
                    : ''
                }
              </div>
            </div>
          </div>
        </div>
        ${testbarModeBodyHtml}
      </div>
    `;

    const buildScanBodyHtml = () => {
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

      if (!presets[customCompareA] && allNames.length > 0) {
        customCompareA = curCfg.styles.activePresetId && presets[curCfg.styles.activePresetId] ? curCfg.styles.activePresetId : allNames[0];
      }
      if ((!presets[customCompareB] || customCompareB === customCompareA) && allNames.length > 1) {
        customCompareB = allNames.find((n) => n !== customCompareA) || allNames[0];
      }

      const customCompareBarHtml =
        allNames.length >= 2
          ? `
            <div class="hm-scan-custom-cmp">
              <span class="hm-pa-testbar-lbl" style="margin:0;">任意两套 PK 对比：</span>
              <select class="hm-select hm-pa-mini-sel" id="hm-pa-custom-a" aria-label="左侧画风">
                ${allNames
                  .map((n) => `<option value="${escapeHtml(n)}"${n === customCompareA ? ' selected' : ''}>${escapeHtml(n)}</option>`)
                  .join('')}
              </select>
              <span class="hm-hint" style="margin:0;">vs</span>
              <select class="hm-select hm-pa-mini-sel" id="hm-pa-custom-b" aria-label="右侧画风">
                ${allNames
                  .map((n) => `<option value="${escapeHtml(n)}"${n === customCompareB ? ' selected' : ''}>${escapeHtml(n)}</option>`)
                  .join('')}
              </select>
              <button type="button" class="hm-btn hm-btn-xs hm-btn-primary" id="hm-pa-custom-go">进入左右对比</button>
            </div>
          `
          : '';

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
                ? `<button type="button" class="hm-btn hm-btn-sm" id="hm-pa-clean-all" title="直接对全部可自动修复的画风执行格式/权重/去重清洗并保存">直接本地清洗全部（${report.autoFixablePresets.length}）</button>`
                : ''
            }
          </div>
        </div>
        ${customCompareBarHtml}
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

      // 2. 高度相似预设对（点击直接进入独立的「当前对比」页签，避免上下混杂其他组）
      if (scanFilter === 'all' || scanFilter === 'similar') {
        if (visibleSimPairs.length > 0) {
          blocks.push(`
            <div class="hm-audit-section">
              <div class="hm-audit-sec-title">高度相似预设对（综合比对正面与负面词，点「左右对比 & 试画」进入独立对比页）</div>
              <div class="hm-audit-list">
                ${visibleSimPairs
                  .map((pair) => {
                    const pairKey = makeSimPairKey(pair.a, pair.b);
                    const isCurrentCompare = activeCompare?.type === 'sim' && activeCompare.key === pairKey;
                    return `
                      <div class="hm-audit-item${isCurrentCompare ? ' is-expanded' : ''}">
                        <div class="hm-audit-item-head">
                          <span class="hm-audit-badge is-info">综合重合 ${pair.similarity}%</span>
                          <span class="hm-hint" style="margin:0;">正面 ${pair.posSimilarity}% · 负面 ${pair.negSimilarity}%</span>
                          <span class="hm-audit-item-title">「${escapeHtml(pair.a)}」 ≈ 「${escapeHtml(pair.b)}」</span>
                          <div class="hm-btn-group" style="margin-left:auto;">
                            <button type="button" class="hm-btn hm-btn-xs hm-btn-primary hm-sim-toggle" data-sim-key="${escapeHtml(pairKey)}" data-sim-a="${escapeHtml(pair.a)}" data-sim-b="${escapeHtml(pair.b)}">
                              ${isCurrentCompare ? '进入当前对比' : '左右对比 & 试画'}
                            </button>
                          </div>
                        </div>
                        <div class="hm-audit-diff-line">
                          ${pair.onlyA.length ? `<span>正面仅「${escapeHtml(pair.a)}」有：${escapeHtml(pair.onlyA.join(', '))}</span>` : ''}
                          ${pair.onlyB.length ? `<span>正面仅「${escapeHtml(pair.b)}」有：${escapeHtml(pair.onlyB.join(', '))}</span>` : ''}
                          ${pair.negOnlyA?.length ? `<span>负面仅「${escapeHtml(pair.a)}」有：${escapeHtml(pair.negOnlyA.join(', '))}</span>` : ''}
                          ${pair.negOnlyB?.length ? `<span>负面仅「${escapeHtml(pair.b)}」有：${escapeHtml(pair.negOnlyB.join(', '))}</span>` : ''}
                        </div>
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

      // 3. 单条语法 / 极端权重 / 偏置词 / 负面词误排 / 重复 / 冲突明细（点击直接进入独立「当前对比」页签）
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
                    const isCurrentCompare = activeCompare?.type === 'issue' && activeCompare.styleName === it.name;
                    return `
                      <div class="hm-audit-item${isCurrentCompare ? ' is-expanded' : ''}">
                        <div class="hm-audit-item-head">
                          <span class="hm-audit-badge ${it.errorCount > 0 ? 'is-err' : it.warnCount > 0 ? 'is-warn' : 'is-info'}">
                            ${it.errorCount > 0 ? `${it.errorCount} 错误` : it.warnCount > 0 ? `${it.warnCount} 警告` : `${it.infoCount} 提示`}
                          </span>
                          <span class="hm-audit-item-title">${escapeHtml(it.name)}</span>
                          <span class="hm-hint">[${escapeHtml(it.group)}]</span>
                          <div class="hm-btn-group" style="margin-left:auto;">
                            <button type="button" class="hm-btn hm-btn-xs hm-btn-primary hm-issue-toggle" data-sname="${escapeHtml(it.name)}">
                              ${isCurrentCompare ? '进入当前对比' : '对比 & 试画'}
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

      return `${statsHtml}${toolbarHtml}${blocks.join('')}`;
    };

    // 标签页 2「整理助手」：独立全库整理顾问页
    const buildOrganizeBodyHtml = () => {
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
          ${
            aiAskError
              ? `<div class="hm-notice hm-notice-err hm-notice-inline-retry" style="margin-top:8px;">
                   <span>${escapeHtml(aiAskError)}</span>
                   <button type="button" class="hm-btn hm-btn-xs hm-btn-primary" id="hm-pa-ask-retry" ${aiAskLoading ? 'disabled' : ''}>重试</button>
                 </div>`
              : ''
          }
          ${
            aiAskReply
              ? `<div class="hm-audit-ai-reply-wrap">
                   <div class="hm-audit-reply-head">
                     <strong>AI 顾问建议</strong>
                     <button type="button" class="hm-btn hm-btn-xs" id="hm-pa-ask-regen" ${aiAskLoading ? 'disabled' : ''}>${aiAskLoading ? '重新生成中...' : '重新生成'}</button>
                   </div>
                   <div class="hm-audit-ai-reply">${escapeHtml(aiAskReply)}</div>
                 </div>`
              : ''
          }
        </div>
      `;
    };

    // 标签页 3「预设诊断」：单套画风常驻提示词展示 + 翻译 + 手动微调 + 实时试画多组对比 + AI 诊断 + 带图追问
    const buildDiagnoseBodyHtml = () => {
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
      const draftHealth = hasModified
        ? auditSingleStylePreset(selectedAiStyle, { ...targetPreset, ...draft }, curCfg)
        : null;

      return `
        ${testWorkbenchBarHtml}
        <div class="hm-audit-section">
          <div class="hm-field">
            <label class="hm-label" for="hm-pa-ai-style">当前诊断画风（复用模型：${escapeHtml(providerLabel)} · <code>${escapeHtml(activeModel)}</code>）</label>
            <div class="hm-input-row">
              <button type="button" class="hm-star-btn${targetPreset?.favorite ? ' is-fav' : ''}" id="hm-pa-ai-fav" title="${targetPreset?.favorite ? '已收藏（点击取消收藏，不影响原分组）' : '点击收藏该画风（不影响原分组）'}" aria-label="${targetPreset?.favorite ? '取消收藏' : '加入收藏'}"><svg class="hm-star-svg${targetPreset?.favorite ? ' is-filled' : ''}" viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M12 2.4l2.92 5.91 6.53.95-4.72 4.6 1.11 6.5L12 17.29l-5.84 3.07 1.11-6.5-4.72-4.6 6.53-.95L12 2.4z"/></svg></button>
              <select class="hm-select" id="hm-pa-ai-style">
                ${allNames
                  .map((n) => {
                    const isFavOpt = Boolean(curCfg.styles.presets[n]?.favorite);
                    return `<option value="${escapeHtml(n)}"${n === selectedAiStyle ? ' selected' : ''}>${isFavOpt ? '★ ' : ''}${escapeHtml(n)}</option>`;
                  })
                  .join('')}
              </select>
              <button type="button" class="hm-btn hm-btn-sm" id="hm-pa-ai-rename">改名</button>
              <button type="button" class="hm-btn hm-btn-sm hm-btn-primary" id="hm-pa-ai-run" ${aiSingleLoading ? 'disabled' : ''}>
                ${aiSingleLoading ? 'AI 诊断中...' : '让 AI 诊断并整理'}
              </button>
            </div>
            ${
              renamingAiStyle
                ? `<div class="hm-inline-bar" style="margin-top:6px;">
                     <input class="hm-input" id="hm-pa-ai-rename-input" value="${escapeHtml(selectedAiStyle)}" placeholder="输入新的画风名称（回车保存）" />
                     <button type="button" class="hm-btn hm-btn-sm hm-btn-primary" id="hm-pa-ai-rename-ok">保存</button>
                     <button type="button" class="hm-btn hm-btn-sm" id="hm-pa-ai-rename-no">取消</button>
                   </div>`
                : ''
            }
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
          ${
            aiSingleError
              ? `<div class="hm-notice hm-notice-err hm-notice-inline-retry">
                   <span>${escapeHtml(aiSingleError)}</span>
                   <button type="button" class="hm-btn hm-btn-xs hm-btn-primary" id="hm-pa-ai-retry" ${aiSingleLoading ? 'disabled' : ''}>重试</button>
                 </div>`
              : ''
          }

          ${
            localScanForStyle && !aiReport
              ? `<div class="hm-audit-local-hint">
                   <div class="hm-audit-local-hint-head">
                     <strong>原版发现 ${localScanForStyle.issues.length} 项本地规则提示</strong>
                     <div class="hm-btn-group">
                       ${
                         draftHealth
                           ? draftHealth.issues.length === 0
                             ? `<span class="hm-audit-badge is-ok">右侧草稿已全部修复 ✓</span>`
                             : `<span class="hm-audit-badge is-warn">右侧草稿剩余 ${draftHealth.issues.length} 项</span>`
                           : ''
                       }
                       <button type="button" class="hm-btn hm-btn-xs hm-btn-primary" id="hm-pa-diag-local-clean">一键填入本地清洗版</button>
                     </div>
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
                     <div class="hm-audit-rootcause-head">
                       <div class="hm-audit-rootcause-title">AI 问题根因诊断${aiReport.usedLog ? '（已结合最近出图记录）' : ''}</div>
                       <button type="button" class="hm-btn hm-btn-xs" id="hm-pa-ai-regen" ${aiSingleLoading ? 'disabled' : ''}>${aiSingleLoading ? '重新生成中...' : '重新生成'}</button>
                     </div>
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
    };

    // 标签页 4「当前对比」：独立专注对比工作台（仅展示当前进入的这一组，不显示其他对比组）
    const buildCompareBodyHtml = () => {
      if (!activeCompare) {
        return `<div class="hm-notice">当前没有正在进行的对比，请先在「快速体检」中选择任意相似对或问题预设点击进入对比。</div>`;
      }

      if (activeCompare.type === 'sim') {
        const pairKey = activeCompare.key;
        const pA = presets[activeCompare.a] || {};
        const pB = presets[activeCompare.b] || {};
        const draftA = getOrInitSimDraft(activeCompare.a, pA);
        const draftB = getOrInitSimDraft(activeCompare.b, pB);
        const dirtyA = isPresetDraftModified(pA, draftA);
        const dirtyB = isPresetDraftModified(pB, draftB);
        const liveA = { ...pA, ...draftA };
        const liveB = { ...pB, ...draftB };
        const leftTitle = dirtyA ? `${activeCompare.a}（已修改）` : activeCompare.a;
        const rightTitle = dirtyB ? `${activeCompare.b}（已修改）` : activeCompare.b;
        const matchedPair = report.similarPairs.find(
          (p) => (p.a === activeCompare.a && p.b === activeCompare.b) || (p.a === activeCompare.b && p.b === activeCompare.a)
        );
        compareTargetMap.set(pairKey, {
          leftName: leftTitle,
          leftPreset: liveA,
          rightName: rightTitle,
          rightPreset: liveB,
          isSim: true,
        });
        const confirmDelB = pendingPairDeleteKey === `${pairKey}::${activeCompare.b}`;
        const confirmDelA = pendingPairDeleteKey === `${pairKey}::${activeCompare.a}`;

        return `
          ${testWorkbenchBarHtml}
          <div class="hm-compare-focus-bar">
            <div class="hm-compare-focus-info">
              ${matchedPair ? `<span class="hm-audit-badge is-info">综合重合 ${matchedPair.similarity}%</span>` : '<span class="hm-audit-badge is-info">双方案 PK</span>'}
              ${matchedPair ? `<span class="hm-hint" style="margin:0;">正面 ${matchedPair.posSimilarity}% · 负面 ${matchedPair.negSimilarity}%</span>` : ''}
              <span class="hm-audit-item-title">「${escapeHtml(activeCompare.a)}」 vs 「${escapeHtml(activeCompare.b)}」</span>
            </div>
            <div class="hm-btn-group">
              <button type="button" class="hm-btn hm-btn-xs hm-compare-back">返回体检列表</button>
              <button type="button" class="hm-btn hm-btn-xs hm-compare-close">结束对比</button>
            </div>
          </div>
          <div class="hm-ab-panel hm-ab-panel-focus">
            ${renderDiffLegendBar(
              pairKey,
              `橙底 = 仅「${activeCompare.a}」有`,
              `青底 = 仅「${activeCompare.b}」有`,
              '灰底 = 两者共有',
              liveA,
              liveB
            )}
            <div id="hm-sim-diff-wrap">
              ${renderFieldDiffBlock('前置画风词', draftA.fixedPrompt, draftB.fixedPrompt, leftTitle, rightTitle, { showTrans: transEnabledKeys.has(pairKey), getTrans: getTagZh, showWhenEmpty: true })}
              ${renderFieldDiffBlock('后置补充词', draftA.fixedPromptEnd, draftB.fixedPromptEnd, leftTitle, rightTitle, { showTrans: transEnabledKeys.has(pairKey), getTrans: getTagZh })}
              ${renderFieldDiffBlock('负面提示词', draftA.negativePrompt, draftB.negativePrompt, leftTitle, rightTitle, { showTrans: transEnabledKeys.has(pairKey), getTrans: getTagZh, showWhenEmpty: true })}
            </div>
            <details class="hm-ab-edit-details" ${dirtyA || dirtyB ? 'open' : ''} style="margin-top:8px;">
              <summary>直接编辑左右方案（实时生效 · 试画永远跟随当前编辑状态，不满意可随时恢复修改前）</summary>
              <div class="hm-sim-edit-cols">
                <div class="hm-sim-edit-col is-left">
                  <div class="hm-sim-edit-col-head">
                    <div class="hm-sim-edit-col-title">
                      <strong>左侧：${escapeHtml(activeCompare.a)}</strong>
                      <span class="hm-audit-badge is-warn hm-sim-dirty-badge" data-sim-dirty="${escapeHtml(activeCompare.a)}"${dirtyA ? '' : ' style="display:none;"'}>未保存修改</span>
                    </div>
                    <div class="hm-btn-group">
                      <button type="button" class="hm-btn hm-btn-xs hm-sim-clean-side" data-sname="${escapeHtml(activeCompare.a)}" title="自动修复格式、权重与重复">本地清洗</button>
                      <button type="button" class="hm-btn hm-btn-xs hm-sim-reset-side" data-sname="${escapeHtml(activeCompare.a)}" ${dirtyA ? '' : 'disabled'}>恢复修改前</button>
                      <button type="button" class="hm-btn hm-btn-xs hm-btn-primary hm-sim-save-side" data-sname="${escapeHtml(activeCompare.a)}" ${dirtyA ? '' : 'disabled'}>保存左侧</button>
                    </div>
                  </div>
                  <div class="hm-field">
                    <label class="hm-label">前置画风词</label>
                    <textarea class="hm-textarea hm-sim-edit-field" data-sname="${escapeHtml(activeCompare.a)}" data-side="left" data-field="fixedPrompt" style="min-height:74px;">${escapeHtml(draftA.fixedPrompt)}</textarea>
                  </div>
                  <div class="hm-field">
                    <label class="hm-label">后置补充词</label>
                    <textarea class="hm-textarea hm-sim-edit-field" data-sname="${escapeHtml(activeCompare.a)}" data-side="left" data-field="fixedPromptEnd" style="min-height:46px;">${escapeHtml(draftA.fixedPromptEnd)}</textarea>
                  </div>
                  <div class="hm-field">
                    <label class="hm-label">负面提示词</label>
                    <textarea class="hm-textarea hm-sim-edit-field" data-sname="${escapeHtml(activeCompare.a)}" data-side="left" data-field="negativePrompt" style="min-height:64px;">${escapeHtml(draftA.negativePrompt)}</textarea>
                  </div>
                </div>
                <div class="hm-sim-edit-col is-right">
                  <div class="hm-sim-edit-col-head">
                    <div class="hm-sim-edit-col-title">
                      <strong>右侧：${escapeHtml(activeCompare.b)}</strong>
                      <span class="hm-audit-badge is-warn hm-sim-dirty-badge" data-sim-dirty="${escapeHtml(activeCompare.b)}"${dirtyB ? '' : ' style="display:none;"'}>未保存修改</span>
                    </div>
                    <div class="hm-btn-group">
                      <button type="button" class="hm-btn hm-btn-xs hm-sim-clean-side" data-sname="${escapeHtml(activeCompare.b)}" title="自动修复格式、权重与重复">本地清洗</button>
                      <button type="button" class="hm-btn hm-btn-xs hm-sim-reset-side" data-sname="${escapeHtml(activeCompare.b)}" ${dirtyB ? '' : 'disabled'}>恢复修改前</button>
                      <button type="button" class="hm-btn hm-btn-xs hm-btn-primary hm-sim-save-side" data-sname="${escapeHtml(activeCompare.b)}" ${dirtyB ? '' : 'disabled'}>保存右侧</button>
                    </div>
                  </div>
                  <div class="hm-field">
                    <label class="hm-label">前置画风词</label>
                    <textarea class="hm-textarea hm-sim-edit-field" data-sname="${escapeHtml(activeCompare.b)}" data-side="right" data-field="fixedPrompt" style="min-height:74px;">${escapeHtml(draftB.fixedPrompt)}</textarea>
                  </div>
                  <div class="hm-field">
                    <label class="hm-label">后置补充词</label>
                    <textarea class="hm-textarea hm-sim-edit-field" data-sname="${escapeHtml(activeCompare.b)}" data-side="right" data-field="fixedPromptEnd" style="min-height:46px;">${escapeHtml(draftB.fixedPromptEnd)}</textarea>
                  </div>
                  <div class="hm-field">
                    <label class="hm-label">负面提示词</label>
                    <textarea class="hm-textarea hm-sim-edit-field" data-sname="${escapeHtml(activeCompare.b)}" data-side="right" data-field="negativePrompt" style="min-height:64px;">${escapeHtml(draftB.negativePrompt)}</textarea>
                  </div>
                </div>
              </div>
            </details>
            ${renderAbTestImageSection(pairKey, leftTitle, rightTitle, { isSim: true })}
            ${renderFollowUpWorkbench(pairKey, { allowApplyPatch: true, isSim: true })}
            <div class="hm-ab-decision-bar">
              <span class="hm-hint" style="margin:0;">看完对比直接决定：</span>
              <div class="hm-btn-group">
                ${
                  confirmDelB
                    ? `<button type="button" class="hm-btn hm-btn-xs hm-btn-danger hm-sim-del-confirm" data-sim-key="${escapeHtml(pairKey)}" data-del-name="${escapeHtml(activeCompare.b)}" data-keep-name="${escapeHtml(activeCompare.a)}">确认删除「${escapeHtml(activeCompare.b)}」</button>
                       <button type="button" class="hm-btn hm-btn-xs hm-sim-del-cancel">取消</button>`
                    : `<button type="button" class="hm-btn hm-btn-xs hm-btn-danger hm-sim-del-ask" data-del-key="${escapeHtml(`${pairKey}::${activeCompare.b}`)}">保留「${escapeHtml(activeCompare.a)}」· 删「${escapeHtml(activeCompare.b)}」</button>`
                }
                ${
                  confirmDelA
                    ? `<button type="button" class="hm-btn hm-btn-xs hm-btn-danger hm-sim-del-confirm" data-sim-key="${escapeHtml(pairKey)}" data-del-name="${escapeHtml(activeCompare.a)}" data-keep-name="${escapeHtml(activeCompare.b)}">确认删除「${escapeHtml(activeCompare.a)}」</button>
                       <button type="button" class="hm-btn hm-btn-xs hm-sim-del-cancel">取消</button>`
                    : `<button type="button" class="hm-btn hm-btn-xs hm-btn-danger hm-sim-del-ask" data-del-key="${escapeHtml(`${pairKey}::${activeCompare.a}`)}">保留「${escapeHtml(activeCompare.b)}」· 删「${escapeHtml(activeCompare.a)}」</button>`
                }
                <button type="button" class="hm-btn hm-btn-xs hm-sim-keep-both" data-sim-key="${escapeHtml(pairKey)}">两套都留</button>
              </div>
            </div>
          </div>
        `;
      }

      // type === 'issue'
      const sName = activeCompare.styleName;
      const issueKey = activeCompare.key;
      const orig = presets[sName] || {};
      const draft = getOrInitIssueDraft(sName, orig);
      const it = report.issuePresets.find((x) => x.name === sName);
      compareTargetMap.set(issueKey, {
        leftName: `${sName}（原版）`,
        leftPreset: orig,
        rightName: `${sName}（修改版）`,
        rightPreset: { ...orig, ...draft },
      });

      return `
        ${testWorkbenchBarHtml}
        <div class="hm-compare-focus-bar">
          <div class="hm-compare-focus-info">
            ${
              it
                ? `<span class="hm-audit-badge ${it.errorCount > 0 ? 'is-err' : it.warnCount > 0 ? 'is-warn' : 'is-info'}">
                     ${it.errorCount > 0 ? `${it.errorCount} 错误` : it.warnCount > 0 ? `${it.warnCount} 警告` : `${it.infoCount} 提示`}
                   </span>`
                : '<span class="hm-audit-badge is-info">预设对比</span>'
            }
            <span class="hm-audit-item-title">${escapeHtml(sName)}</span>
            ${it ? `<span class="hm-hint">[${escapeHtml(it.group)}]</span>` : ''}
          </div>
          <div class="hm-btn-group">
            <button type="button" class="hm-btn hm-btn-xs hm-pa-send-ai" data-sname="${escapeHtml(sName)}">转到预设诊断</button>
            <button type="button" class="hm-btn hm-btn-xs hm-compare-back">返回体检列表</button>
            <button type="button" class="hm-btn hm-btn-xs hm-compare-close">结束对比</button>
          </div>
        </div>
        ${
          it && it.issues.length > 0
            ? `<div class="hm-audit-local-hint" style="margin-top:0;">
                 <ul class="hm-audit-issue-ul" style="margin:0;">
                   ${it.issues
                     .map(
                       (iss) =>
                         `<li class="is-${iss.severity}"><strong>[${escapeHtml(iss.fieldLabel)}]</strong> ${escapeHtml(iss.detail)}</li>`
                     )
                     .join('')}
                 </ul>
               </div>`
            : ''
        }
        <div class="hm-ab-panel hm-ab-panel-focus" data-issue-panel="${escapeHtml(sName)}">
          ${renderDiffLegendBar(
            issueKey,
            '橙底 = 原版将被删/改动的词',
            '青底 = 右侧新版本保留/改后的词',
            '灰底 = 两侧一致',
            orig,
            draft
          )}
          <div class="hm-issue-diff-wrap" data-issue-diff="${escapeHtml(sName)}">
            ${renderFieldDiffBlock('前置画风词', orig.fixedPrompt, draft.fixedPrompt, '原版（当前）', '右侧整理/修改版', { showTrans: transEnabledKeys.has(issueKey), getTrans: getTagZh, showWhenEmpty: true })}
            ${renderFieldDiffBlock('后置补充词', orig.fixedPromptEnd, draft.fixedPromptEnd, '原版（当前）', '右侧整理/修改版', { showTrans: transEnabledKeys.has(issueKey), getTrans: getTagZh })}
            ${renderFieldDiffBlock('负面提示词', orig.negativePrompt, draft.negativePrompt, '原版（当前）', '右侧整理/修改版', { showTrans: transEnabledKeys.has(issueKey), getTrans: getTagZh, showWhenEmpty: true })}
          </div>
          <details class="hm-ab-edit-details">
            <summary>手动微调右侧版本（前置 / 后置 / 负面词，改完可直接出图对比）</summary>
            <div class="hm-ab-edit-grid">
              <div class="hm-field">
                <label class="hm-label">右侧前置画风词</label>
                <textarea class="hm-textarea hm-issue-edit-field" data-sname="${escapeHtml(sName)}" data-field="fixedPrompt" style="min-height:74px;">${escapeHtml(draft.fixedPrompt)}</textarea>
              </div>
              <div class="hm-field">
                <label class="hm-label">右侧后置补充词</label>
                <textarea class="hm-textarea hm-issue-edit-field" data-sname="${escapeHtml(sName)}" data-field="fixedPromptEnd" style="min-height:54px;">${escapeHtml(draft.fixedPromptEnd)}</textarea>
              </div>
              <div class="hm-field">
                <label class="hm-label">右侧负面提示词</label>
                <textarea class="hm-textarea hm-issue-edit-field" data-sname="${escapeHtml(sName)}" data-field="negativePrompt" style="min-height:66px;">${escapeHtml(draft.negativePrompt)}</textarea>
              </div>
            </div>
            <div class="hm-btn-group" style="margin-top:6px;">
              <button type="button" class="hm-btn hm-btn-xs hm-issue-reset-clean" data-sname="${escapeHtml(sName)}">重置为自动清洗版</button>
              <button type="button" class="hm-btn hm-btn-xs hm-issue-reset-orig" data-sname="${escapeHtml(sName)}">填回原版内容</button>
            </div>
          </details>
          ${renderAbTestImageSection(issueKey, '原版', '右侧修改版')}
          ${renderFollowUpWorkbench(issueKey, { allowApplyPatch: true, isSim: false })}
          <div class="hm-ab-decision-bar">
            <span class="hm-hint" style="margin:0;">确认出图效果后再决定：</span>
            <div class="hm-btn-group">
              <button type="button" class="hm-btn hm-btn-xs hm-issue-keep-orig" data-sname="${escapeHtml(sName)}">保留原版</button>
              <button type="button" class="hm-btn hm-btn-xs hm-btn-primary hm-issue-apply-right" data-sname="${escapeHtml(sName)}" data-ab-key="${escapeHtml(issueKey)}">${
                getAbScope(issueKey) === 'pos_only'
                  ? '仅保存正面修改'
                  : getAbScope(issueKey) === 'neg_only'
                    ? '仅保存负面修改'
                    : '采用右侧全部并保存'
              }</button>
            </div>
          </div>
        </div>
      `;
    };

    const activeBodyHtml =
      activeTab === 'scan'
        ? buildScanBodyHtml()
        : activeTab === 'organize'
          ? buildOrganizeBodyHtml()
          : activeTab === 'compare'
            ? buildCompareBodyHtml()
            : buildDiagnoseBodyHtml();

    const compareTabTitle = activeCompare
      ? activeCompare.type === 'sim'
        ? `${activeCompare.a} ≈ ${activeCompare.b}`
        : activeCompare.styleName
      : '';

    if (tabsBarEl) {
      tabsBarEl.innerHTML = `
        <button type="button" class="hm-audit-tab${activeTab === 'scan' ? ' is-active' : ''}" data-atab="scan">快速体检</button>
        <button type="button" class="hm-audit-tab${activeTab === 'organize' ? ' is-active' : ''}" data-atab="organize">整理助手</button>
        <button type="button" class="hm-audit-tab${activeTab === 'diagnose' ? ' is-active' : ''}" data-atab="diagnose">预设诊断</button>
        ${
          activeCompare
            ? `<div class="hm-audit-tab-compare-wrap${activeTab === 'compare' ? ' is-active' : ''}" title="${escapeHtml(compareTabTitle)}">
                 <button type="button" class="hm-audit-tab-compare-btn" data-atab="compare">当前对比</button>
                 <button type="button" class="hm-audit-tab-compare-x hm-compare-close" title="结束当前对比" aria-label="结束当前对比">×</button>
               </div>`
            : ''
        }
      `;
    }

    const nextScrollKey = `preset_audit:${activeTab}`;
    if (bodyEl) {
      const prevScrollKey = bodyEl.dataset.hmScrollKey || '';
      if (prevScrollKey && prevScrollKey !== nextScrollKey) {
        bodyEl.innerHTML = '';
      }
      bodyEl.dataset.hmScrollKey = nextScrollKey;
      preserveScrollOnRender(
        bodyEl,
        () => {
          bodyEl.innerHTML = activeBodyHtml;
        },
        nextScrollKey
      );
    }

    // ---------- 顶部测试词 3 模式工作台、组数、防限流间隔与种子事件 ----------
    modal.querySelectorAll('.hm-pa-mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = btn.dataset.pmode;
        if (m !== 'random' && m !== 'manual' && m !== 'queue') return;
        testPromptMode = m;
        persistAuditPromptPrefs();
        renderInner();
      });
    });

    modal.querySelectorAll('.hm-pa-dim-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const dim = btn.dataset.dim || 'all';
        testDimFilter = dim;
        nextRandomScene = pickRandomConcreteScene(new Set([nextRandomScene?.prompt || '']), testDimFilter);
        renderInner();
      });
    });

    modal.querySelector('#hm-pa-roll-scene')?.addEventListener('click', () => {
      const used = new Set(nextRandomScene?.prompt ? [nextRandomScene.prompt] : []);
      nextRandomScene = pickRandomConcreteScene(used, testDimFilter);
      renderInner();
    });

    modal.querySelector('#hm-pa-copy-to-manual')?.addEventListener('click', () => {
      testPromptText = nextRandomScene?.prompt || DEFAULT_TEST_PROMPT;
      testPromptMode = 'manual';
      persistAuditPromptPrefs();
      renderInner();
      showToast('已填入「手动输入」模式，可自由微调');
    });

    modal.querySelector('#hm-pa-fill-random-manual')?.addEventListener('click', () => {
      const picked = pickRandomConcreteScene(new Set([testPromptText.trim()]), testDimFilter);
      testPromptText = picked.prompt;
      persistAuditPromptPrefs();
      renderInner();
    });

    modal.querySelector('#hm-pa-test-prompt')?.addEventListener('input', (e) => {
      testPromptText = e.target.value;
      persistAuditPromptPrefs();
      const zhBox = modal.querySelector('#hm-pa-manual-zh');
      if (zhBox) {
        const lines = String(testPromptText || '')
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
        const firstZh = lines.length > 0 ? buildTestPromptZh(lines[0]) : '';
        if (firstZh) {
          zhBox.style.display = '';
          zhBox.innerHTML = `<strong>本地中文对照${lines.length > 1 ? `（共 ${lines.length} 行，首行预览）` : ''}：</strong>${escapeHtml(firstZh)}`;
        } else {
          zhBox.style.display = 'none';
          zhBox.innerHTML = '';
        }
      }
    });

    modal.querySelector('#hm-pa-scene-idea')?.addEventListener('input', (e) => {
      sceneIdeaText = e.target.value;
      persistAuditPromptPrefs();
    });

    const runGenerateScenesWithAI = async () => {
      if (aiScenesLoading) return;
      const idea = String(sceneIdeaText || '').trim();
      if (!idea) {
        showToast('请先输入想测试的中文画面方向，或点「本地随机填」0 消耗填充', 'error');
        modal.querySelector('#hm-pa-scene-idea')?.focus();
        return;
      }
      aiScenesLoading = true;
      aiScenesError = '';
      renderInner();
      try {
        const wantCount = Math.max(1, Math.min(6, batchCount > 1 ? batchCount : 3));
        const res = await generateAuditTestScenesWithAI(idea, wantCount, curCfg);
        customSceneQueue = res.scenes.map((s) => ({
          prompt: String(s.prompt || '').trim(),
          zh: String(s.zh || '').trim(),
        }));
        persistAuditPromptPrefs();
        showToast(`副 AI 已生成 ${customSceneQueue.length} 组具体测试词，点击下方对比按钮将挨组出图`, 'success');
      } catch (err) {
        aiScenesError = err?.message || '副 AI 生成测试词失败，请重试或使用「本地随机填」';
      } finally {
        aiScenesLoading = false;
        if (modal.isConnected) renderInner();
      }
    };

    modal.querySelector('#hm-pa-gen-scenes-ai')?.addEventListener('click', runGenerateScenesWithAI);
    modal.querySelector('#hm-pa-gen-scenes-retry')?.addEventListener('click', runGenerateScenesWithAI);

    modal.querySelector('#hm-pa-gen-scenes-local')?.addEventListener('click', () => {
      const wantCount = Math.max(1, Math.min(6, batchCount > 1 ? batchCount : 3));
      const picked = pickBalancedSceneBatch(wantCount, null, testDimFilter);
      customSceneQueue = picked.map((s) => ({ prompt: s.prompt, zh: s.zh, dimLabel: s.dimLabel }));
      aiScenesError = '';
      persistAuditPromptPrefs();
      renderInner();
      showToast(`已从本地场景库跨维度填充 ${customSceneQueue.length} 组具体词（0 消耗）`);
    });

    modal.querySelector('#hm-pa-queue-add')?.addEventListener('click', () => {
      if (customSceneQueue.length >= 8) {
        showToast('测试队列最多支持 8 组', 'info');
        return;
      }
      customSceneQueue.push({ prompt: '', zh: '' });
      persistAuditPromptPrefs();
      renderInner();
    });

    modal.querySelectorAll('.hm-pa-q-prompt').forEach((inp) => {
      inp.addEventListener('input', (e) => {
        const idx = Number(inp.dataset.qidx);
        if (!Number.isFinite(idx) || !customSceneQueue[idx]) return;
        customSceneQueue[idx].prompt = e.target.value;
        persistAuditPromptPrefs();
      });
    });
    modal.querySelectorAll('.hm-pa-q-zh').forEach((inp) => {
      inp.addEventListener('input', (e) => {
        const idx = Number(inp.dataset.qidx);
        if (!Number.isFinite(idx) || !customSceneQueue[idx]) return;
        customSceneQueue[idx].zh = e.target.value;
        persistAuditPromptPrefs();
      });
    });
    modal.querySelectorAll('.hm-pa-q-del').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.qidx);
        if (!Number.isFinite(idx) || !customSceneQueue[idx]) return;
        customSceneQueue.splice(idx, 1);
        persistAuditPromptPrefs();
        renderInner();
      });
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

    // 快速体检：自选任意两套 PK 对比
    modal.querySelector('#hm-pa-custom-a')?.addEventListener('change', (e) => {
      customCompareA = e.target.value;
    });
    modal.querySelector('#hm-pa-custom-b')?.addEventListener('change', (e) => {
      customCompareB = e.target.value;
    });
    modal.querySelector('#hm-pa-custom-go')?.addEventListener('click', () => {
      const a = modal.querySelector('#hm-pa-custom-a')?.value || customCompareA;
      const b = modal.querySelector('#hm-pa-custom-b')?.value || customCompareB;
      if (!a || !b || !curCfg.styles.presets[a] || !curCfg.styles.presets[b]) {
        showToast('请先选择两套有效的画风预设', 'error');
        return;
      }
      if (a === b) {
        showToast('左右不能选择同一套画风，如需单套优化请切到「预设诊断」', 'error');
        return;
      }
      customCompareA = a;
      customCompareB = b;
      activeCompare = { type: 'sim', a, b, key: makeSimPairKey(a, b) };
      activeTab = 'compare';
      pendingPairDeleteKey = '';
      renderInner();
    });

    // 对比范围切换（正负都改 / 只改正面 / 只改负面）
    modal.querySelectorAll('.hm-ab-scope-btn[data-scope]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.abKey;
        const scope = btn.dataset.scope;
        if (!key || !scope) return;
        abScopeMap.set(key, scope);
        renderInner();
      });
    });

    // 切页签（快速体检 / 整理助手 / 预设诊断 / 当前对比）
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

    // 按当前测试词模式为本次连测准备每组测试词与中文对照
    const resolvePromptBatchForRun = (slot, count) => {
      if (testPromptMode === 'random') {
        const used = new Set((slot.pairs || []).map((p) => String(p?.testPrompt || '').trim()).filter(Boolean));
        const list = pickBalancedSceneBatch(count, used, testDimFilter, nextRandomScene);
        const afterUsed = new Set([...used, ...list.map((x) => x.prompt)]);
        nextRandomScene = pickRandomConcreteScene(afterUsed, testDimFilter);
        return { ok: true, items: list };
      }
      if (testPromptMode === 'manual') {
        const lines = String(testPromptText || '')
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
        if (lines.length === 0) {
          return { ok: false, error: '请先在顶部「手动输入」框填写英文测试词，或切换到「全维度随机」' };
        }
        const items = [];
        for (let i = 0; i < count; i++) {
          const prompt = lines[i % lines.length];
          items.push({ prompt, zh: buildTestPromptZh(prompt), dimLabel: '' });
        }
        return { ok: true, items };
      }
      // queue mode
      const validQueue = customSceneQueue
        .map((x) => ({
          prompt: String(x?.prompt || '').trim(),
          zh: String(x?.zh || '').trim(),
          dimLabel: String(x?.dimLabel || '').trim(),
        }))
        .filter((x) => x.prompt);
      if (validQueue.length === 0) {
        return {
          ok: false,
          error: '当前测试队列为空：请先点「副 AI 生成」或「本地随机填」生成测试词，或切换到「全维度随机」',
        };
      }
      const items = [];
      let cursor = Number(slot.queueCursor) || 0;
      for (let i = 0; i < count; i++) {
        const picked = validQueue[cursor % validQueue.length];
        cursor++;
        items.push({
          prompt: picked.prompt,
          zh: buildTestPromptZh(picked.prompt, picked.zh),
          dimLabel: picked.dimLabel || `队列 #${((cursor - 1) % validQueue.length) + 1}`,
        });
      }
      slot.queueCursor = cursor;
      return { ok: true, items };
    };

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
        const secDisplay = Math.ceil(remain / 500) / 2;
        if (secDisplay !== lastShownSec) {
          lastShownSec = secDisplay;
          slot.statusText = `防限流安全间隔等待 ${secDisplay.toFixed(1)}s${nextLabel ? `（下一张：${nextLabel}）` : ''}...`;
          if (modal.isConnected) renderInner();
        }
        await sleepMs(Math.min(250, remain));
      }
    };

    // 单张试画核心执行（每次出图前实时读取左右方案最新编辑状态，确保永远跟随着当前状态出图）
    const runSingleImageIntoPair = async (key, pairIdx, side, target, useSeed, stepStatus = '') => {
      const slot = getOrInitSlot(key);
      if (!slot.pairs[pairIdx]) {
        slot.pairs[pairIdx] = {
          seed: useSeed,
          testPrompt: nextRandomScene?.prompt || testPromptText || DEFAULT_TEST_PROMPT,
          testPromptZh: nextRandomScene?.zh || '',
          dimLabel: nextRandomScene?.dimLabel || '',
          verdict: '',
          left: {},
          right: {},
        };
      }
      const pair = slot.pairs[pairIdx];
      if (!pair.seed) pair.seed = useSeed;
      const pairPrompt = String(pair.testPrompt || testPromptText || DEFAULT_TEST_PROMPT).trim();
      pair.testPrompt = pairPrompt;
      if (!pair.testPromptZh) {
        pair.testPromptZh = buildTestPromptZh(pairPrompt);
      }

      const liveTarget = resolveLiveCompareTarget(key, target) || target;
      const scope = getAbScope(key);
      const scopeLabel = getScopeLabel(scope, Boolean(liveTarget.isSim));
      const presetObj =
        side === 'left'
          ? liveTarget.leftPreset
          : buildScopedRightPreset(liveTarget.leftPreset, liveTarget.rightPreset, scope);
      const styleLabel = side === 'left' ? liveTarget.leftName : liveTarget.rightName;
      const auditLabel = side === 'right' ? `${styleLabel}（${scopeLabel}）` : styleLabel;

      pair[side] = { loading: true, seed: useSeed, scopeLabel, auditLabel, styleLabel };
      if (stepStatus) slot.statusText = stepStatus;
      if (modal.isConnected) renderInner();

      try {
        const res = await generateTestPreviewWithNovelAI(pairPrompt, {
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
        slot._userClearedAttach = false;
        slot.selectedAttachIndices.add(pairIdx);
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

    // 批量/单轮试画调度器（保留同一次对比期间累计的所有历史对比组，绝不清空前几轮结果）
    const executeCompareRun = async (key, side, target) => {
      const slot = getOrInitSlot(key);
      if (slot.running) return;

      const rounds = Math.max(1, Math.min(4, batchCount));
      // 单侧单张且最后一组恰好缺这一侧时，直接补齐该组，无需消耗新提示词
      const lastPair = slot.pairs.length > 0 ? slot.pairs[slot.pairs.length - 1] : null;
      const otherSide = side === 'left' ? 'right' : 'left';
      const canFillLastPair =
        (side === 'left' || side === 'right') &&
        rounds === 1 &&
        lastPair &&
        Boolean(lastPair[otherSide]?.dataUrl) &&
        !lastPair[side]?.dataUrl;

      let promptItems = [];
      if (!canFillLastPair) {
        const resolved = resolvePromptBatchForRun(slot, rounds);
        if (!resolved.ok) {
          showToast(resolved.error, 'error');
          return;
        }
        promptItems = resolved.items;
      }

      slot.running = true;
      slot.cancelRequested = false;
      slot.statusText = '';
      let hasGeneratedAnyInThisRun = false;

      try {
        if (side === 'both') {
          const baseIdx = slot.pairs.length;
          for (let r = 0; r < rounds; r++) {
            if (slot.cancelRequested || !modal.isConnected) break;
            const roundSeed = lockedSeed > 0 ? Math.min(4294967295, lockedSeed + r) : makeSessionSeed();
            const item = promptItems[r] || promptItems[0];
            const pairIdx = baseIdx + r;
            slot.pairs.push({
              seed: roundSeed,
              testPrompt: item.prompt,
              testPromptZh: item.zh,
              dimLabel: item.dimLabel || '',
              verdict: '',
              left: {},
              right: {},
            });

            if (hasGeneratedAnyInThisRun) {
              const keepGoing = await waitSafeInterval(slot, `第 ${pairIdx + 1} 组 · 左图`);
              if (!keepGoing) break;
            }

            const leftRes = await runSingleImageIntoPair(
              key,
              pairIdx,
              'left',
              target,
              roundSeed,
              rounds > 1
                ? `连测中：第 ${r + 1}/${rounds} 轮（累计第 ${pairIdx + 1} 组）· 左图（种子 ${roundSeed}）`
                : `正在生成第 ${pairIdx + 1} 组左图（种子 ${roundSeed}）...`
            );
            hasGeneratedAnyInThisRun = true;
            if (leftRes.rateLimited) {
              showToast('检测到 NovelAI 限流/频繁提示，已自动停止后续连测，请调大防限流间隔后再试', 'error');
              break;
            }
            if (slot.cancelRequested || !modal.isConnected) break;

            const keepGoingRight = await waitSafeInterval(
              slot,
              rounds > 1 ? `第 ${pairIdx + 1} 组 · 右图` : '右图对比'
            );
            if (!keepGoingRight) break;

            const rightRes = await runSingleImageIntoPair(
              key,
              pairIdx,
              'right',
              target,
              roundSeed,
              rounds > 1
                ? `连测中：第 ${r + 1}/${rounds} 轮（累计第 ${pairIdx + 1} 组）· 右图（种子 ${roundSeed}）`
                : `正在生成第 ${pairIdx + 1} 组右图（种子 ${roundSeed}）...`
            );
            if (rightRes.rateLimited) {
              showToast('检测到 NovelAI 限流/频繁提示，已自动停止后续连测，请调大防限流间隔后再试', 'error');
              break;
            }
          }
        } else if (side === 'left' || side === 'right') {
          if (canFillLastPair) {
            const targetIdx = slot.pairs.length - 1;
            const alignedSeed =
              lockedSeed > 0
                ? lockedSeed
                : Number(lastPair[otherSide]?.seed || lastPair.seed) || makeSessionSeed();
            const res = await runSingleImageIntoPair(
              key,
              targetIdx,
              side,
              target,
              alignedSeed,
              `正在补齐第 ${targetIdx + 1} 组${side === 'left' ? '左图' : '右图'}（同种子 ${alignedSeed}）...`
            );
            if (res.rateLimited) {
              showToast('检测到 NovelAI 限流提示，请稍等片刻或调大防限流间隔后再试', 'error');
            }
          } else {
            const baseIdx = slot.pairs.length;
            for (let r = 0; r < rounds; r++) {
              if (slot.cancelRequested || !modal.isConnected) break;
              const roundSeed = lockedSeed > 0 ? Math.min(4294967295, lockedSeed + r) : makeSessionSeed();
              const item = promptItems[r] || promptItems[0];
              const pairIdx = baseIdx + r;
              slot.pairs.push({
                seed: roundSeed,
                testPrompt: item.prompt,
                testPromptZh: item.zh,
                dimLabel: item.dimLabel || '',
                verdict: '',
                left: {},
                right: {},
              });
              if (hasGeneratedAnyInThisRun) {
                const keepGoing = await waitSafeInterval(
                  slot,
                  `第 ${pairIdx + 1} 组（${side === 'left' ? '左图' : '右图'}）`
                );
                if (!keepGoing) break;
              }
              const res = await runSingleImageIntoPair(
                key,
                pairIdx,
                side,
                target,
                roundSeed,
                rounds > 1
                  ? `追加连画中：第 ${r + 1}/${rounds} 张（${side === 'left' ? '左图' : '右图'} · 种子 ${roundSeed}）`
                  : `正在生成第 ${pairIdx + 1} 组${side === 'left' ? '左图' : '右图'}（种子 ${roundSeed}）...`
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
        const target = resolveLiveCompareTarget(key, compareTargetMap.get(key));
        if (!target) return;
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

    // 移出单组对比图（不影响其他累计对比组）
    modal.querySelectorAll('.hm-ab-pair-del').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.abKey;
        const pIdx = Number(btn.dataset.pairIdx);
        const slot = testImgCache.get(key);
        if (!slot || slot.running || !Number.isFinite(pIdx) || !slot.pairs[pIdx]) return;
        slot.pairs.splice(pIdx, 1);
        const nextSel = new Set();
        for (const idx of slot.selectedAttachIndices) {
          if (idx < pIdx) nextSel.add(idx);
          else if (idx > pIdx) nextSel.add(idx - 1);
        }
        slot.selectedAttachIndices = nextSel;
        renderInner();
      });
    });

    // 每组胜负打分标记（左更好 / 平手 / 右更好，再次点击取消）
    modal.querySelectorAll('.hm-ab-verdict-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.abKey;
        const pIdx = Number(btn.dataset.pairIdx);
        const verdict = btn.dataset.verdict || '';
        const slot = testImgCache.get(key);
        if (!slot || !slot.pairs[pIdx]) return;
        slot.pairs[pIdx].verdict = slot.pairs[pIdx].verdict === verdict ? '' : verdict;
        renderInner();
      });
    });

    // 点击试画图放大看图（支持在全部累计对比图间无缝左右翻页，且浮于诊断弹窗之上）
    modal.querySelectorAll('.hm-ab-img-preview').forEach((imgEl) => {
      imgEl.addEventListener('click', () => {
        const key = imgEl.dataset.abZoom;
        const pairIdx = Number(imgEl.dataset.pairIdx) || 0;
        const side = imgEl.dataset.side;
        const slot = testImgCache.get(key);
        const st = slot?.pairs?.[pairIdx]?.[side];
        if (!st?.dataUrl || typeof openLightbox !== 'function') return;

        const multi = (slot?.pairs?.length || 0) > 1;
        const buildViewerEntry = (sObj, fallbackLabel, pairPrompt) => ({
          ...(sObj.entry || {}),
          md5: sObj.md5 || sObj.entry?.md5 || '',
          date: sObj.entry?.date || Date.now(),
          genParams: sObj.entry?.genParams || sObj.genParams || {
            category: 'audit',
            isAuditTest: true,
            auditLabel: sObj.auditLabel || fallbackLabel,
            styleName: sObj.styleLabel || fallbackLabel,
            displayPrompt: pairPrompt || testPromptText,
            seed: sObj.seed,
          },
          _directSrc: sObj.dataUrl,
        });

        const compareList = [];
        let initialIdx = 0;
        (slot?.pairs || []).forEach((p, idx) => {
          const prefix = multi ? `第 ${idx + 1} 组 · ` : '';
          const pPrompt = p?.testPrompt || testPromptText;
          if (p?.left?.dataUrl) {
            if (idx === pairIdx && side === 'left') initialIdx = compareList.length;
            compareList.push(buildViewerEntry(p.left, `${prefix}左侧原版`, pPrompt));
          }
          if (p?.right?.dataUrl) {
            if (idx === pairIdx && side === 'right') initialIdx = compareList.length;
            compareList.push(buildViewerEntry(p.right, `${prefix}右侧对比版`, pPrompt));
          }
        });

        const currentEntry =
          compareList[initialIdx] || buildViewerEntry(st, imgEl.alt || '体检对比试画', slot?.pairs?.[pairIdx]?.testPrompt);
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

    // 返回体检列表 / 结束当前对比
    modal.querySelectorAll('.hm-compare-back').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = 'scan';
        pendingPairDeleteKey = '';
        renderInner();
      });
    });
    modal.querySelectorAll('.hm-compare-close').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (activeCompare?.key) {
          const slot = testImgCache.get(activeCompare.key);
          if (slot && slot.running) slot.cancelRequested = true;
        }
        activeCompare = null;
        pendingPairDeleteKey = '';
        if (activeTab === 'compare') activeTab = 'scan';
        renderInner();
      });
    });

    // 高度相似对：进入「当前对比」独立页签 & 左右方案直接编辑 / 恢复 / 保存 / 决策按钮
    modal.querySelectorAll('.hm-sim-toggle').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.simKey;
        const a = btn.dataset.simA;
        const b = btn.dataset.simB;
        if (!k || !a || !b) return;
        activeCompare = { type: 'sim', a, b, key: k };
        activeTab = 'compare';
        pendingPairDeleteKey = '';
        renderInner();
      });
    });

    modal.querySelectorAll('.hm-sim-edit-field').forEach((ta) => {
      ta.addEventListener('input', (e) => {
        if (!activeCompare || activeCompare.type !== 'sim') return;
        const sName = ta.dataset.sname;
        const field = ta.dataset.field;
        const orig = curCfg.styles.presets[sName];
        if (!orig || !field) return;
        const draft = getOrInitSimDraft(sName, orig);
        draft[field] = e.target.value;

        const pairKey = activeCompare.key;
        const pA = curCfg.styles.presets[activeCompare.a] || {};
        const pB = curCfg.styles.presets[activeCompare.b] || {};
        const draftA = getOrInitSimDraft(activeCompare.a, pA);
        const draftB = getOrInitSimDraft(activeCompare.b, pB);
        const dirtyA = isPresetDraftModified(pA, draftA);
        const dirtyB = isPresetDraftModified(pB, draftB);
        const leftTitle = dirtyA ? `${activeCompare.a}（已修改）` : activeCompare.a;
        const rightTitle = dirtyB ? `${activeCompare.b}（已修改）` : activeCompare.b;

        compareTargetMap.set(pairKey, {
          leftName: leftTitle,
          leftPreset: { ...pA, ...draftA },
          rightName: rightTitle,
          rightPreset: { ...pB, ...draftB },
          isSim: true,
        });

        const diffWrap = modal.querySelector('#hm-sim-diff-wrap');
        if (diffWrap) {
          const tOpt = { showTrans: transEnabledKeys.has(pairKey), getTrans: getTagZh };
          diffWrap.innerHTML =
            renderFieldDiffBlock('前置画风词', draftA.fixedPrompt, draftB.fixedPrompt, leftTitle, rightTitle, { ...tOpt, showWhenEmpty: true }) +
            renderFieldDiffBlock('后置补充词', draftA.fixedPromptEnd, draftB.fixedPromptEnd, leftTitle, rightTitle, tOpt) +
            renderFieldDiffBlock('负面提示词', draftA.negativePrompt, draftB.negativePrompt, leftTitle, rightTitle, { ...tOpt, showWhenEmpty: true });
        }

        const isDirty = isPresetDraftModified(orig, draft);
        const badge = modal.querySelector(`.hm-sim-dirty-badge[data-sim-dirty="${CSS.escape(sName)}"]`);
        if (badge) badge.style.display = isDirty ? '' : 'none';
        const resetBtn = modal.querySelector(`.hm-sim-reset-side[data-sname="${CSS.escape(sName)}"]`);
        if (resetBtn) resetBtn.disabled = !isDirty;
        const saveBtn = modal.querySelector(`.hm-sim-save-side[data-sname="${CSS.escape(sName)}"]`);
        if (saveBtn) saveBtn.disabled = !isDirty;
      });
    });

    modal.querySelectorAll('.hm-sim-clean-side').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sName = btn.dataset.sname;
        const orig = curCfg.styles.presets[sName];
        if (!orig) return;
        const curDraft = getOrInitSimDraft(sName, orig);
        const cleaned = localCleanStylePreset({ ...orig, ...curDraft });
        if (!cleaned.changed) {
          showToast(`「${sName}」的格式与权重已经很干净，无需清洗`);
          return;
        }
        simEditDrafts.set(sName, {
          fixedPrompt: cleaned.fixedPrompt,
          fixedPromptEnd: cleaned.fixedPromptEnd,
          negativePrompt: cleaned.negativePrompt,
        });
        renderInner();
        showToast(`已清洗「${sName}」：${cleaned.changes.slice(0, 3).join('、')}`, 'success');
      });
    });

    modal.querySelectorAll('.hm-sim-reset-side').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sName = btn.dataset.sname;
        const orig = curCfg.styles.presets[sName];
        if (!orig) return;
        simEditDrafts.set(sName, {
          fixedPrompt: String(orig.fixedPrompt || ''),
          fixedPromptEnd: String(orig.fixedPromptEnd || ''),
          negativePrompt: String(orig.negativePrompt || ''),
        });
        renderInner();
        showToast(`已将「${sName}」恢复到修改前的内容`);
      });
    });

    modal.querySelectorAll('.hm-sim-save-side').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sName = btn.dataset.sname;
        const orig = curCfg.styles.presets[sName];
        if (!orig) return;
        const draft = getOrInitSimDraft(sName, orig);
        if (!isPresetDraftModified(orig, draft)) {
          showToast(`「${sName}」当前没有未保存的修改`);
          return;
        }
        orig.fixedPrompt = draft.fixedPrompt;
        orig.fixedPromptEnd = draft.fixedPromptEnd;
        orig.negativePrompt = draft.negativePrompt;
        commitPresetSnapshot('style', sName, curCfg);
        simEditDrafts.delete(sName);
        issueEditDrafts.delete(sName);
        diagnoseDraftMap.delete(sName);
        markAuditReportDirty();
        onDataChanged?.();
        renderInner();
        showToast(`已保存画风「${sName}」的修改`, 'success');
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
          if (activeCompare?.type === 'sim' && (activeCompare.a === delName || activeCompare.b === delName)) {
            activeCompare = null;
            if (activeTab === 'compare') activeTab = 'scan';
          }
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
        }
        if (activeCompare?.type === 'sim' && activeCompare.key === k) {
          activeCompare = null;
          if (activeTab === 'compare') activeTab = 'scan';
        }
        pendingPairDeleteKey = '';
        renderInner();
        showToast('已标记两套均保留');
      });
    });

    // 语法/问题预设：进入「当前对比」独立页签、实时编辑右侧草稿、决策按钮
    modal.querySelectorAll('.hm-issue-toggle').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sName = btn.dataset.sname;
        if (!sName) return;
        activeCompare = { type: 'issue', styleName: sName, key: `issue::${sName}` };
        activeTab = 'compare';
        pendingPairDeleteKey = '';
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
            renderFieldDiffBlock('前置画风词', orig.fixedPrompt, draft.fixedPrompt, '原版（当前）', '右侧整理/修改版', { ...tOpt, showWhenEmpty: true }) +
            renderFieldDiffBlock('后置补充词', orig.fixedPromptEnd, draft.fixedPromptEnd, '原版（当前）', '右侧整理/修改版', tOpt) +
            renderFieldDiffBlock('负面提示词', orig.negativePrompt, draft.negativePrompt, '原版（当前）', '右侧整理/修改版', { ...tOpt, showWhenEmpty: true });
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
        showToast(
          cleaned.changed
            ? `已重置为本地清洗版：${cleaned.changes.slice(0, 3).join('、')}`
            : '原版已符合本地清洗规则'
        );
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
        if (activeCompare?.type === 'issue' && activeCompare.styleName === sName) {
          activeCompare = null;
          if (activeTab === 'compare') activeTab = 'scan';
        }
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
        simEditDrafts.delete(sName);
        issueEditDrafts.delete(sName);
        diagnoseDraftMap.delete(sName);
        if (activeCompare?.type === 'issue' && activeCompare.styleName === sName) {
          activeCompare = null;
          if (activeTab === 'compare') activeTab = 'scan';
        }
        markAuditReportDirty();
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
        simEditDrafts.delete(it.name);
        issueEditDrafts.delete(it.name);
        diagnoseDraftMap.delete(it.name);
        fixedCount++;
      }
      if (fixedCount > 0) {
        markAuditReportDirty();
        onDataChanged?.();
        renderInner();
        showToast(`已完成 ${fixedCount} 套画风的本地格式与权重清洗并保存`, 'success');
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
      renamingAiStyle = false;
      aiSingleError = '';
      renderInner();
    });
    modal.querySelector('#hm-pa-ai-fav')?.addEventListener('click', () => {
      if (!selectedAiStyle) return;
      const nowFav = toggleStyleFavorite(selectedAiStyle, curCfg);
      if (typeof onDataChanged === 'function') onDataChanged();
      renderInner();
      showToast(nowFav ? `已收藏画风「${selectedAiStyle}」` : `已取消收藏「${selectedAiStyle}」`, nowFav ? 'success' : 'info');
    });
    modal.querySelector('#hm-pa-ai-rename')?.addEventListener('click', () => {
      renamingAiStyle = !renamingAiStyle;
      renderInner();
      const inp = modal.querySelector('#hm-pa-ai-rename-input');
      inp?.focus();
      inp?.select();
    });
    const submitAiStyleRename = () => {
      const oldName = selectedAiStyle;
      const nextName = (modal.querySelector('#hm-pa-ai-rename-input')?.value || '').trim();
      const res = renameStylePresetInConfig(oldName, nextName, curCfg);
      if (!res.ok) return showToast(res.error, 'error');
      if (!res.unchanged) {
        const migrateMapKey = (mapObj, fromK, toK) => {
          if (mapObj.has(fromK)) {
            mapObj.set(toK, mapObj.get(fromK));
            mapObj.delete(fromK);
          }
        };
        migrateMapKey(diagnoseDraftMap, oldName, res.name);
        migrateMapKey(simEditDrafts, oldName, res.name);
        migrateMapKey(issueEditDrafts, oldName, res.name);
        if (aiSingleResultMap.has(oldName)) {
          const prevRes = aiSingleResultMap.get(oldName);
          aiSingleResultMap.set(res.name, { ...prevRes, styleName: res.name });
          aiSingleResultMap.delete(oldName);
        }
        for (const prefix of ['ai::', 'issue::']) {
          const oldKey = `${prefix}${oldName}`;
          const newKey = `${prefix}${res.name}`;
          migrateMapKey(testImgCache, oldKey, newKey);
          migrateMapKey(followUpMap, oldKey, newKey);
          migrateMapKey(abScopeMap, oldKey, newKey);
          migrateMapKey(revisionUndoMap, oldKey, newKey);
          if (transEnabledKeys.has(oldKey)) {
            transEnabledKeys.delete(oldKey);
            transEnabledKeys.add(newKey);
          }
        }
        if (customCompareA === oldName) customCompareA = res.name;
        if (customCompareB === oldName) customCompareB = res.name;
        if (activeCompare?.type === 'issue' && activeCompare.styleName === oldName) {
          activeCompare = { type: 'issue', styleName: res.name, key: `issue::${res.name}` };
        }
        selectedAiStyle = res.name;
        markAuditReportDirty();
        if (typeof onDataChanged === 'function') onDataChanged();
        showToast(`画风已改名为「${res.name}」`, 'success');
      }
      renamingAiStyle = false;
      renderInner();
    };
    modal.querySelector('#hm-pa-ai-rename-ok')?.addEventListener('click', submitAiStyleRename);
    modal.querySelector('#hm-pa-ai-rename-no')?.addEventListener('click', () => {
      renamingAiStyle = false;
      renderInner();
    });
    modal.querySelector('#hm-pa-ai-rename-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitAiStyleRename();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        renamingAiStyle = false;
        renderInner();
      }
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
      showToast(
        cleaned.changed
          ? `已填入本地清洗版：${cleaned.changes.slice(0, 3).join('、')}`
          : '该预设的格式、权重与标签已很干净，无需本地清洗',
        cleaned.changed ? 'success' : 'info'
      );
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

    const runSingleAiDiagnosis = async () => {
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
      } catch (err) {
        aiSingleError = err?.message || 'AI 诊断失败，请检查「副 AI 与清洗」页的模型配置';
      } finally {
        aiSingleLoading = false;
        if (modal.isConnected) renderInner();
      }
    };

    modal.querySelector('#hm-pa-ai-run')?.addEventListener('click', runSingleAiDiagnosis);
    modal.querySelector('#hm-pa-ai-regen')?.addEventListener('click', runSingleAiDiagnosis);
    modal.querySelector('#hm-pa-ai-retry')?.addEventListener('click', runSingleAiDiagnosis);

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
      simEditDrafts.delete(targetName);
      issueEditDrafts.delete(targetName);
      diagnoseDraftMap.set(targetName, {
        fixedPrompt: String(p.fixedPrompt || ''),
        fixedPromptEnd: String(p.fixedPromptEnd || ''),
        negativePrompt: String(p.negativePrompt || ''),
        source: 'orig',
      });
      markAuditReportDirty();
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

    const runAskLibraryAssistant = async () => {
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
    };

    modal.querySelector('#hm-pa-ask-run')?.addEventListener('click', runAskLibraryAssistant);
    modal.querySelector('#hm-pa-ask-regen')?.addEventListener('click', runAskLibraryAssistant);
    modal.querySelector('#hm-pa-ask-retry')?.addEventListener('click', runAskLibraryAssistant);

    // ---------- 提示词 & 画师串中英对照翻译事件 ----------
    const triggerTranslateForKey = async (abKey) => {
      const target = resolveLiveCompareTarget(abKey, compareTargetMap.get(abKey));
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

    // ---------- 带对比图多轮追问副 AI（多组附带 + 单条重新生成 + 保真/双方案迭代） ----------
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

    // 多选附带对比组
    modal.querySelectorAll('.hm-fu-pair-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const abKey = btn.dataset.abKey;
        const pIdx = Number(btn.dataset.pairIdx);
        if (!abKey || !Number.isFinite(pIdx)) return;
        const slot = getOrInitSlot(abKey);
        if (slot.selectedAttachIndices.has(pIdx)) {
          slot.selectedAttachIndices.delete(pIdx);
          if (slot.selectedAttachIndices.size === 0) {
            slot._userClearedAttach = true;
          }
        } else {
          slot.selectedAttachIndices.add(pIdx);
          slot._userClearedAttach = false;
        }
        renderInner();
      });
    });

    modal.querySelectorAll('.hm-fu-pair-all').forEach((btn) => {
      btn.addEventListener('click', () => {
        const abKey = btn.dataset.abKey;
        if (!abKey) return;
        const slot = getOrInitSlot(abKey);
        const info = getSelectedAttachPairs(slot);
        if (info.validIndices.length === 0) return;
        const isAll = info.selectedIndices.length === info.validIndices.length;
        slot.selectedAttachIndices.clear();
        if (isAll) {
          slot.selectedAttachIndices.add(info.validIndices[info.validIndices.length - 1]);
        } else {
          info.validIndices.forEach((idx) => slot.selectedAttachIndices.add(idx));
        }
        slot._userClearedAttach = false;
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

    // 统一发送追问 & 单条重新生成（支持一次附带多组对比图 + 自动携带维度与胜负打分，出错自动落成带「重新生成」按钮的卡片）
    const runFollowUpTurn = async (abKey, { regenAiIdx = -1 } = {}) => {
      const target = resolveLiveCompareTarget(abKey, compareTargetMap.get(abKey));
      if (!abKey || !target) return;
      const fu = getOrInitFollowUp(abKey);
      if (fu.loading) return;

      const isRegen = regenAiIdx >= 0 && fu.history[regenAiIdx]?.role === 'assistant';
      let userText = '';
      let prevHistory = [];
      let userMsgIdx = -1;

      if (isRegen) {
        for (let i = regenAiIdx - 1; i >= 0; i--) {
          if (fu.history[i]?.role === 'user') {
            userMsgIdx = i;
            userText = String(fu.history[i].text || '').trim();
            break;
          }
        }
        if (!userText) {
          showToast('未找到对应的提问内容，无法重新生成', 'error');
          return;
        }
        prevHistory = fu.history.slice(0, userMsgIdx).filter((m) => !m.isApiError);
      } else {
        userText = String(fu.input || '').trim();
        if (!userText) {
          showToast('请先输入追问内容，或点上方快捷问题', 'error');
          return;
        }
        prevHistory = fu.history.filter((m) => !m.isApiError);
      }

      const slot = getOrInitSlot(abKey);
      const attachInfo = getSelectedAttachPairs(slot);
      const wantImg = Boolean(fu.attachImages && attachInfo.totalImages > 0);
      const selectedPairs = wantImg ? attachInfo.selectedPairs : [];
      const scope = getAbScope(abKey);
      const effectiveRight = buildScopedRightPreset(target.leftPreset, target.rightPreset, scope);
      const attachedSummary = wantImg
        ? selectedPairs.length > 1
          ? `已附带 ${selectedPairs.length} 组对比图（共 ${attachInfo.totalImages} 张）`
          : `已附带${selectedPairs[0]?.leftImageSrc && selectedPairs[0]?.rightImageSrc ? ' 左图 + 右图' : selectedPairs[0]?.leftImageSrc ? ' 左图' : ' 右图'}${attachInfo.validIndices.length > 1 ? `（${selectedPairs[0]?.label}）` : ''}`
        : '纯词条追问';

      if (!isRegen) {
        fu.history.push({
          role: 'user',
          text: userText,
          attachedSummary,
          attachedLeft: Boolean(wantImg && selectedPairs.some((p) => p.leftImageSrc)),
          attachedRight: Boolean(wantImg && selectedPairs.some((p) => p.rightImageSrc)),
          pairLabel: selectedPairs.map((p) => p.label).join('、'),
        });
        fu.input = '';
      } else if (userMsgIdx >= 0 && fu.history[userMsgIdx]) {
        fu.history[userMsgIdx].attachedSummary = attachedSummary;
      }

      fu.error = '';
      fu.loading = true;
      fu.regenTargetIdx = isRegen ? regenAiIdx : -1;
      renderInner();

      try {
        const isAiCard = abKey.startsWith('ai::');
        const styleKeyName = isAiCard ? abKey.slice(4) : abKey.startsWith('issue::') ? abKey.slice(7) : '';
        const aiReportObj = isAiCard ? aiSingleResultMap.get(styleKeyName) : null;
        const firstPair = selectedPairs[0] || null;
        const res = await followUpStyleDiagnosisWithAI({
          styleName: styleKeyName || `${target.leftName} vs ${target.rightName}`,
          leftLabel: target.leftName,
          rightLabel: target.rightName,
          leftPreset: target.leftPreset,
          rightPreset: effectiveRight,
          scope,
          testPrompt: firstPair?.testPrompt || testPromptText,
          seed: firstPair?.seed || lockedSeed || 0,
          imagePairs: selectedPairs,
          attachImages: wantImg,
          history: prevHistory,
          userMessage: userText,
          initialRootCause: aiReportObj ? aiReportObj.rootCause : '',
          initialSummary: aiReportObj ? aiReportObj.summary : '',
          cfg: curCfg,
        });
        const aiBubble = {
          role: 'assistant',
          isApiError: false,
          analysis: res.analysis,
          causeTags: res.causeTags,
          summary: res.summary,
          hasPatch: res.hasPatch,
          fixedPrompt: res.fixedPrompt,
          fixedPromptEnd: res.fixedPromptEnd,
          negativePrompt: res.negativePrompt,
          usedImages: res.usedImages,
          attachedPairCount: res.attachedPairCount || selectedPairs.length,
          attachedImageCount: res.attachedImageCount || attachInfo.totalImages,
          fallbackTextOnly: res.fallbackTextOnly,
        };
        if (isRegen) {
          fu.history[regenAiIdx] = aiBubble;
        } else {
          fu.history.push(aiBubble);
        }
        if (res.fallbackTextOnly) {
          showToast('当前副 AI 模型不支持识图，已自动按词条差异完成分析', 'info');
        }
      } catch (err) {
        const errMsg = err?.message || '追问副 AI 失败，请稍后点「重新生成」重试';
        const errBubble = {
          role: 'assistant',
          isApiError: true,
          analysis: errMsg,
          causeTags: [],
          summary: '',
          hasPatch: false,
          usedImages: false,
        };
        if (isRegen) {
          fu.history[regenAiIdx] = errBubble;
        } else {
          fu.history.push(errBubble);
        }
      } finally {
        fu.loading = false;
        fu.regenTargetIdx = -1;
        if (modal.isConnected) renderInner();
      }
    };

    modal.querySelectorAll('.hm-fu-send').forEach((btn) => {
      btn.addEventListener('click', () => {
        const abKey = btn.dataset.abKey;
        if (abKey) runFollowUpTurn(abKey);
      });
    });

    modal.querySelectorAll('.hm-fu-regen').forEach((btn) => {
      btn.addEventListener('click', () => {
        const abKey = btn.dataset.abKey;
        const msgIdx = Number(btn.dataset.msgIdx);
        if (abKey && Number.isFinite(msgIdx)) {
          runFollowUpTurn(abKey, { regenAiIdx: msgIdx });
        }
      });
    });

    modal.querySelectorAll('.hm-fu-apply').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const abKey = btn.dataset.abKey;
        const msgIdx = Number(btn.dataset.msgIdx);
        const mode = btn.dataset.mode || 'only';
        const applySide = btn.dataset.applySide === 'left' ? 'left' : 'right';
        const fu = followUpMap.get(abKey);
        const msg = fu?.history?.[msgIdx];
        if (!abKey || !msg || msg.role !== 'assistant' || !msg.hasPatch) return;

        const pushUndo = (prev, extra = {}) => {
          if (!revisionUndoMap.has(abKey)) revisionUndoMap.set(abKey, []);
          revisionUndoMap.get(abKey).push({
            ...extra,
            fixedPrompt: String(prev.fixedPrompt || ''),
            fixedPromptEnd: String(prev.fixedPromptEnd || ''),
            negativePrompt: String(prev.negativePrompt || ''),
          });
        };

        let appliedSideName = '';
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
          appliedSideName = '右侧对比区';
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
          appliedSideName = '右侧对比区';
        } else if (abKey.startsWith('sim::') && activeCompare?.type === 'sim') {
          const targetStyleName = applySide === 'left' ? activeCompare.a : activeCompare.b;
          const orig = curCfg.styles.presets[targetStyleName];
          if (!orig) return;
          const curDraft = getOrInitSimDraft(targetStyleName, orig);
          pushUndo(curDraft, { styleName: targetStyleName });
          simEditDrafts.set(targetStyleName, {
            fixedPrompt: msg.fixedPrompt,
            fixedPromptEnd: msg.fixedPromptEnd,
            negativePrompt: msg.negativePrompt,
          });
          appliedSideName = `${applySide === 'left' ? '左侧' : '右侧'}「${targetStyleName}」`;
        } else {
          return;
        }

        const updatedTarget = resolveLiveCompareTarget(abKey);
        if (!updatedTarget) return;
        compareTargetMap.set(abKey, updatedTarget);
        renderInner();

        if (mode === 'and-gen') {
          const slot = getOrInitSlot(abKey);
          const attachInfo = getSelectedAttachPairs(slot);
          const refPair =
            attachInfo.selectedPairs.length > 0
              ? slot.pairs[attachInfo.selectedPairs[attachInfo.selectedPairs.length - 1].pairIdx]
              : slot.pairs.length > 0
                ? slot.pairs[slot.pairs.length - 1]
                : null;
          const refLeftSeed = Number(refPair?.left?.seed || refPair?.seed) || 0;
          if (refLeftSeed > 0 && refPair?.left?.dataUrl) {
            // 追加一组新对比（保留之前全部轮次的图），左图复用同种子原图，右侧按新修订版生成
            const newPairIdx = slot.pairs.length;
            slot.pairs.push({
              seed: refLeftSeed,
              testPrompt: refPair.testPrompt || testPromptText || DEFAULT_TEST_PROMPT,
              testPromptZh: refPair.testPromptZh || buildTestPromptZh(refPair.testPrompt || testPromptText),
              dimLabel: refPair.dimLabel ? `${refPair.dimLabel} · 修订` : '修订复测',
              verdict: '',
              left: { ...refPair.left },
              right: {},
            });
            slot.running = true;
            slot.cancelRequested = false;
            showToast(`已填入${appliedSideName}，正追加第 ${newPairIdx + 1} 组（同种子 ${refLeftSeed} 重画右侧）...`, 'success');
            try {
              await runSingleImageIntoPair(
                abKey,
                newPairIdx,
                'right',
                updatedTarget,
                refLeftSeed,
                `正在追加第 ${newPairIdx + 1} 组（同种子 ${refLeftSeed} 生成修订版）...`
              );
            } finally {
              slot.running = false;
              slot.statusText = '';
              if (modal.isConnected) renderInner();
            }
          } else {
            showToast(`已填入${appliedSideName}，开始同种子对比试画...`, 'success');
            await executeCompareRun(abKey, 'both', updatedTarget);
          }
        } else {
          showToast(`已将修订方案填入${appliedSideName}，可核对差异或点击试画（不满意可随时恢复）`, 'success');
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
            fixedPrompt: prev.fixedPrompt,
            fixedPromptEnd: prev.fixedPromptEnd,
            negativePrompt: prev.negativePrompt,
            source: isPresetDraftModified(orig, prev) ? 'manual' : 'orig',
          });
        } else if (abKey.startsWith('issue::')) {
          const sName = abKey.slice(7);
          issueEditDrafts.set(sName, {
            fixedPrompt: prev.fixedPrompt,
            fixedPromptEnd: prev.fixedPromptEnd,
            negativePrompt: prev.negativePrompt,
          });
        } else if (abKey.startsWith('sim::') && prev.styleName) {
          simEditDrafts.set(prev.styleName, {
            fixedPrompt: prev.fixedPrompt,
            fixedPromptEnd: prev.fixedPromptEnd,
            negativePrompt: prev.negativePrompt,
          });
        }
        renderInner();
        showToast('已撤回到上一版提示词');
      });
    });

    enhanceSelectDropdowns(modal);
    bindScrollableMemory(modal);
  };

  modal.addEventListener('click', (e) => {
    if (e.target === modal || e.target.closest('[data-act="close"]')) {
      closeAuditModal();
    }
  });

  renderInner();
  document.body.appendChild(modal);
  shieldOverlayElement(modal);
  syncHuimengTheme(modal);
}
