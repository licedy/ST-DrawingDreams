/**
 * 「绘梦」画风预设串体检与 AI 诊断整理助手引擎
 * 1) 纯本地零消耗体检（毫秒级扫描全部画风预设）：
 *    - 语法与格式错误：括号不闭合（{} / [] / ()）、NAI V4/V5 权重 `weight::...::` 缺失闭合 `::`、
 *      极端数值权重（|w| ≥ 3 易碾压正文导致性别/人物失控）、首尾残留引号（如 `"nsfw, ...`）、
 *      SD `(tag:1.2)` 语法提醒、混入全角中文标点、多余空逗号、异常画师标签（大写 `Artist:` / 含 `(delete)` 等）
 *    - 重复与冲突：单条预设内重复标签、前置与后置重复、正面词与负面词相互打架、多个冲突年份（如 year 2025 与 year 2026）
 *    - 人物/性别/作品偏置预警：检测混入通用画风串的性别人数词、体态强制词（same height / similar build / mature face）与强性别向作品名（love and deepspace / nijisanji 等）
 *    - 全库查重：完全重复的画风预设分组、高度相似预设对（Jaccard 重合度 ≥ 78%）、空白画风与专属 Vibe 断链
 *    - 一键本地无损清洗（去残留引号 + 去重 + 全角转半角 + 清多余逗号 + 规范 `Artist:`），可先预览差异再应用
 * 2) 内置 AI 诊断与预设整理助手（直接复用「副 AI 与清洗」已配好的酒馆当前 API / Gemini / OpenAI）：
 *    - 支持自动读取最近一次实际出图日志（原剧情 Tag、实际发给 NAI 的完整正/负面提示词、模型与 Vibe），针对“为什么画成俩男生 / 画面崩坏 / 不听正文”等异常现象精准定位元凶标签（`rootCause`），并输出修改前后对比，一键填入实时草稿试画
 *    - 全库整理问答：结合全库体检报告，向 AI 询问分组建议、合并精简方案或画风权重排查
 */

import { getConfig, normalizeStyleVibeOverride } from './config.js';
import {
  callAssistantChat,
  getActiveAssistantModel,
  getAssistantProvider,
  prepareVisionImageDataUrl,
  stripImagesFromMessages,
} from './assistant.js';

const FULLWIDTH_MAP = {
  '，': ',',
  '、': ',',
  '；': ',',
  '：': ':',
  '（': '(',
  '）': ')',
  '｛': '{',
  '｝': '}',
  '［': '[',
  '］': ']',
  '【': '[',
  '】': ']',
};

const FULLWIDTH_RE = /[，、；：（）｛｝［］【】]/g;

/**
 * 常见混入通用画风串后会劫持性别、人数、体型或画面风格的偏置词表
 */
const SUBJECT_BIAS_RULES = [
  {
    re: /^(?:1boy|2boys|3boys|multiple boys|male focus|yaoi|boys love|bl|bara|shonen ai)$/,
    reason: '男性向/人数词，极易把男女或女性画面强行画成纯男性/双男',
  },
  {
    re: /^(?:1girl|2girls|3girls|multiple girls|female focus|yuri|girls love|solo|solo focus)$/,
    reason: '固定人数/性别词，会与剧情实际人数或男女互动打架',
  },
  {
    re: /^(?:same height|similar build|identical height|masculine|mature male|handsome man)$/,
    reason: '强制体型/身高一致或偏男性特征，容易抹掉男女体型差导致双男脸/同体型',
  },
  {
    re: /mature face|male face|masculine face|longer and smoother mature face/,
    reason: '偏成熟男性向五官描述，叠加男主画师串时极易把女主画成男脸',
  },
  {
    re: /^(?:love and deepspace|nijisanji|genshin impact|honkai|blue archive|arknights|touhou|fate\/grand order|ensemble stars|twisted wonderland)$/,
    reason: '特定作品/IP 标签（如乙游或特定男团 IP），会强烈带偏人物性别与默认长相',
  },
];

/**
 * 负面词中不应误放的正常画质词/人物性别词（放进负面词会直接屏蔽角色或拉垮画质）
 */
const NEGATIVE_ACCIDENTAL_RULES = [
  {
    re: /^(?:1girl|2girls|girl|girls|female|woman|women|1boy|2boys|boy|boys|male|man|men)$/,
    reason: '将性别/人物词写进负面词，会直接导致画面画不出对应性别角色或强行转性',
  },
  {
    re: /^(?:masterpiece|best quality|amazing quality|very aesthetic|absurdres|highres|detailed|extremely detailed)$/,
    reason: '画质正向词误写进了负面词，会反向拉低成图精细度',
  },
];

/**
 * 按顶层逗号切分提示词，同时智能识别 `weight::...::` 权重块（即使遇到孤立/奇数 "::" 也不会把后续整段吞并错乱）
 */
export function splitPromptTokensPreserveWeights(rawText) {
  const working = String(rawText || '');
  if (!working.trim()) return [];
  const parts = [];
  let buf = '';
  let inWeightBlock = false;
  let i = 0;

  while (i < working.length) {
    // 检测权重开启标记：(-?\d+(?:\.\d+)?)::
    const openerMatch = working.slice(i).match(/^(-?\d+(?:\.\d+)?)\s*::/);
    if (openerMatch) {
      const prevChar = i > 0 ? working[i - 1] : '';
      const isBoundary = !prevChar || /[\s,，、\n\r:]/.test(prevChar);
      if (isBoundary) {
        if (inWeightBlock && buf.trim()) {
          // 上一个权重块缺少闭合 "::"，在此切开以免后续全部粘连
          parts.push(buf.trim());
          buf = '';
        }
        buf += openerMatch[0];
        i += openerMatch[0].length;
        inWeightBlock = true;
        continue;
      }
    }

    // 检测闭合/孤立 "::"
    if (working[i] === ':' && working[i + 1] === ':') {
      buf += '::';
      i += 2;
      if (inWeightBlock) {
        inWeightBlock = false;
      }
      continue;
    }

    const ch = working[i];
    if ((ch === ',' || ch === '\n' || ch === '\r' || ch === '，' || ch === '、') && !inWeightBlock) {
      const t = buf.trim();
      if (t) parts.push(t);
      buf = '';
    } else {
      buf += ch;
    }
    i++;
  }
  const tail = buf.trim();
  if (tail) parts.push(tail);
  return parts;
}

/**
 * 计算两段提示词（前置/后置/负面均可）的左右标签级差异，供界面用不同底色高亮对比
 * - 同一标签若权重或写法有变化（例如 `5::masterpiece::` vs `1.2::masterpiece::`）也会精确标为差异
 */
export function computeTagDiff(leftText, rightText) {
  const leftRaw = splitPromptTokensPreserveWeights(leftText);
  const rightRaw = splitPromptTokensPreserveWeights(rightText);

  const tokenKey = (raw) => {
    const t = String(raw || '').trim().replace(/\s+/g, ' ');
    if (!t) return '';
    // 若包含数值权重或括号修饰，保留结构特征以便把权重调整高亮为差异
    if (t.includes('::') || /[{}\[\]()]/.test(t)) {
      return t.toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ');
    }
    return normalizeTagAtom(t);
  };

  const leftKeys = leftRaw.map(tokenKey);
  const rightKeys = rightRaw.map(tokenKey);

  const rightCounts = new Map();
  for (const k of rightKeys) {
    rightCounts.set(k, (rightCounts.get(k) || 0) + 1);
  }
  const leftCounts = new Map();
  for (const k of leftKeys) {
    leftCounts.set(k, (leftCounts.get(k) || 0) + 1);
  }

  // 逐项消耗计数，能准确标出重复词被删掉的那一个
  const remRight = new Map(rightCounts);
  const leftTokens = leftRaw.map((raw, i) => {
    const k = leftKeys[i];
    const c = remRight.get(k) || 0;
    if (c > 0) {
      remRight.set(k, c - 1);
      return { raw, key: k, status: 'same' };
    }
    return { raw, key: k, status: 'diff' };
  });

  const remLeft = new Map(leftCounts);
  const rightTokens = rightRaw.map((raw, i) => {
    const k = rightKeys[i];
    const c = remLeft.get(k) || 0;
    if (c > 0) {
      remLeft.set(k, c - 1);
      return { raw, key: k, status: 'same' };
    }
    return { raw, key: k, status: 'diff' };
  });

  const leftDiffCount = leftTokens.filter((t) => t.status === 'diff').length;
  const rightDiffCount = rightTokens.filter((t) => t.status === 'diff').length;

  return {
    leftTokens,
    rightTokens,
    leftDiffCount,
    rightDiffCount,
    hasDiff: leftDiffCount > 0 || rightDiffCount > 0 || String(leftText || '').trim() !== String(rightText || '').trim(),
  };
}

/**
 * 归一化单个标签用于查重/冲突比较（剥离外层权重与括号、引号、大小写与多余空白、下划线转空格）
 */
export function normalizeTagAtom(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  s = s.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
  // 剥离外层 NAI 数值权重前缀/后缀（如 1.2::artist:foo:: -> artist:foo）
  s = s.replace(/^-?\d+(?:\.\d+)?::/g, '').replace(/::$/g, '').trim();
  // 循环剥离成对或外层 {} [] ()
  let prev = '';
  while (s && s !== prev) {
    prev = s;
    s = s.replace(/^[{[(]+/, '').replace(/[}\])]+$/, '').trim();
  }
  // 剥离 SD 权重尾缀 (:1.2)
  s = s.replace(/:\s*-?\d+(?:\.\d+)?$/, '').trim();
  s = s.replace(/_/g, ' ').replace(/\s+/g, ' ').toLowerCase();
  return s;
}

/**
 * 将提示词按顶层逗号拆分为原始条目
 */
export function splitPromptSegments(text) {
  const src = String(text || '');
  if (!src.trim()) return [];
  const normalized = src.replace(/\r?\n/g, ',');
  const rawParts = normalized.split(',');
  return rawParts.map((p) => p.trim()).filter(Boolean);
}

/**
 * 提取一段提示词中所有有效标签原子（自动记录是否处于负权重块 `-w::...::` 内，避免正面负权重抑制词被误报为正反冲突）
 */
export function extractTagAtoms(text) {
  const blocks = splitPromptTokensPreserveWeights(text);
  const atoms = [];
  for (const blk of blocks) {
    let inner = String(blk || '').trim();
    if (!inner) continue;
    let isNegWeight = false;
    const wm = inner.match(/^(-?\d+(?:\.\d+)?)\s*::([\s\S]*?)(?:::\s*)?$/);
    if (wm) {
      const wVal = Number(wm[1]);
      if (Number.isFinite(wVal) && wVal < 0) isNegWeight = true;
      inner = wm[2];
    }
    const segs = splitPromptSegments(inner);
    for (const seg of segs) {
      const atom = normalizeTagAtom(seg);
      if (atom) atoms.push({ raw: seg, norm: atom, isNegWeight });
    }
  }
  return atoms;
}

function checkBracketBalance(text) {
  const s = String(text || '');
  const issues = [];
  const pairs = [
    ['{', '}', '花括号 {}'],
    ['[', ']', '方括号 []'],
    ['(', ')', '圆括号 ()'],
  ];
  for (const [open, close, label] of pairs) {
    let depth = 0;
    let extraClose = 0;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === open) depth++;
      else if (ch === close) {
        if (depth > 0) depth--;
        else extraClose++;
      }
    }
    if (depth > 0 || extraClose > 0) {
      issues.push(`${label}不闭合（缺 ${depth} 个右括号、多 ${extraClose} 个右括号）`);
    }
  }
  return issues;
}

/**
 * 确定性修复 NovelAI V4/V4.5/V5 的权重语法错误：
 * - SD 风格 `(tag:1.4)` → `1.4::tag::`
 * - 缺失闭合 `::`（如 `1.5::a, 1.3::b::` → `1.5::a::, 1.3::b::`）
 * - 孤立残余 `::`（如 `::, 1.35::iuui`、`::dopey_(dopq)::`）
 * - 相邻权重块缺逗号（如 `1.2::a:: 1.8::b::` → `1.2::a::, 1.8::b::`）
 * - 权重块内末尾多余逗号与冗余空格（如 `0.1::foo,::` → `0.1::foo::`）
 * - 可选将极端数值权重（|w| ≥ 3）温和限幅到安全区间（±2.0 内）
 */
function repairNaiWeightSyntaxAndClamp(rawText, { clampExtreme = true } = {}) {
  let working = String(rawText || '');
  let convertedSdCount = 0;
  let repairedWeightBlocks = 0;
  let clampedExtremeCount = 0;

  // 1. 将 SD 风格 `(tag:1.4)` 转为 NAI V4 标准 `1.4::tag::`
  working = working.replace(/\(([^()]+?)\s*:\s*(-?\d+(?:\.\d+)?)\)/g, (_, innerTag, weightStr) => {
    const cleanInner = String(innerTag || '').trim().replace(/^,+|,+$/g, '').trim();
    const wNum = Number(weightStr);
    if (!cleanInner || !Number.isFinite(wNum)) return _;
    convertedSdCount++;
    return `${weightStr}::${cleanInner}::`;
  });

  // 2. 状态机精确修复 "::" 开闭配对、孤立 "::"、缺失逗号与块内首尾多余逗号/空格
  const hasAnyDoubleColon = working.includes('::');
  if (hasAnyDoubleColon) {
    let out = '';
    let inBlock = false;
    let blockWeight = '';
    let blockBody = '';
    let i = 0;

    const flushBlock = (wasAutoClosed = false) => {
      let body = blockBody
        .replace(/^[\s,]+|[\s,]+$/g, '')
        .replace(/\s*,\s*/g, ', ')
        .replace(/,\s*,+/g, ',')
        .trim();
      if (wasAutoClosed || body !== blockBody) {
        repairedWeightBlocks++;
      }
      if (!body) {
        // 空权重块直接丢弃
        repairedWeightBlocks++;
        inBlock = false;
        blockWeight = '';
        blockBody = '';
        return;
      }
      let wStr = blockWeight;
      const wNum = Number(wStr);
      if (clampExtreme && Number.isFinite(wNum) && Math.abs(wNum) >= 3) {
        wStr = wNum > 0 ? '2' : '-2';
        clampedExtremeCount++;
      }
      if (out.trim() && !/,\s*$/.test(out)) {
        out = `${out.replace(/\s+$/, '')}, `;
      }
      out += `${wStr}::${body}::`;
      inBlock = false;
      blockWeight = '';
      blockBody = '';
    };

    while (i < working.length) {
      // 匹配数值权重开启：(-?\d+(?:\.\d+)?)::
      const opener = working.slice(i).match(/^(-?\d+(?:\.\d+)?)\s*::/);
      if (opener) {
        const prevChar = i > 0 ? working[i - 1] : '';
        const isBoundary = !prevChar || /[\s,，、\n\r:]/.test(prevChar);
        if (isBoundary) {
          if (inBlock) {
            // 前一块没闭合就来了新权重块 → 自动补闭合 "::"
            flushBlock(true);
          }
          if (opener[0].includes(' ')) repairedWeightBlocks++;
          inBlock = true;
          blockWeight = opener[1];
          blockBody = '';
          i += opener[0].length;
          continue;
        }
      }

      // 匹配独立 "::"
      if (working[i] === ':' && working[i + 1] === ':') {
        i += 2;
        if (inBlock) {
          flushBlock(false);
          // 闭合后若紧跟非逗号非结尾内容，自动补逗号分隔
          const rest = working.slice(i);
          if (rest.trim() && !/^\s*,/.test(rest)) {
            out += ', ';
            repairedWeightBlocks++;
          }
        } else {
          // 块外出现孤立 "::" → 直接清理
          repairedWeightBlocks++;
        }
        continue;
      }

      if (inBlock) {
        blockBody += working[i];
      } else {
        out += working[i];
      }
      i++;
    }

    if (inBlock) {
      // 结尾仍未闭合 → 自动补齐 "::"
      flushBlock(true);
    }
    working = out;
  }

  return {
    text: working,
    convertedSdCount,
    repairedWeightBlocks,
    clampedExtremeCount,
  };
}

function checkNaiWeightSyntax(text) {
  const s = String(text || '');
  const issues = [];
  const matches = s.match(/::/g);
  const count = matches ? matches.length : 0;
  // 除了检测总数为奇数，也检测是否有孤立 "::"、未闭合嵌套开块或块间缺逗号
  const syntaxProbe = repairNaiWeightSyntaxAndClamp(s, { clampExtreme: false });
  if (count % 2 !== 0) {
    issues.push({
      severity: 'error',
      code: 'weight_syntax',
      detail: `检测到奇数个权重分隔符 "::"（共 ${count} 处），缺少闭合 "::" 会导致后续全部提示词被错误加权`,
      autoFixable: true,
    });
  } else if (syntaxProbe.repairedWeightBlocks > 0) {
    issues.push({
      severity: 'warn',
      code: 'weight_syntax',
      detail: `检测到 ${syntaxProbe.repairedWeightBlocks} 处 "::" 权重格式不规范（如孤立 "::"、权重块间缺少逗号或块内首尾多余逗号/空格）`,
      autoFixable: true,
    });
  }

  // 检测极端数值权重（|weight| >= 3，NAI V4/V4.5/V5 正常推荐 0.5 ~ 2.0）
  const extremeHits = [];
  const weightPrefixRe = /(?:^|[,\s\n:])(-?\d+(?:\.\d+)?)\s*::\s*([^,:]{1,42})/g;
  let m;
  while ((m = weightPrefixRe.exec(s)) !== null) {
    const w = Number(m[1]);
    if (Number.isFinite(w) && Math.abs(w) >= 3) {
      extremeHits.push(`${m[1]}::${m[2].trim()}...::`);
    }
  }
  if (extremeHits.length > 0) {
    const sample = extremeHits.slice(0, 4).join('、');
    issues.push({
      severity: 'warn',
      code: 'extreme_weight',
      detail: `包含 ${extremeHits.length} 处过高/过激数值权重（|权重| ≥ 3）：${sample}${extremeHits.length > 4 ? ' 等' : ''}。NAI 权重过高极易碾压正文人物/剧情词，引发性别错乱、过拟合或崩图（本地清洗可自动温和回调至 ±2.0 内）`,
      autoFixable: true,
    });
  }

  // 检测 SD/WebUI 风格 (tag:1.25) 提示
  const sdWeights = s.match(/\([^()]+:\s*-?\d+(?:\.\d+)?\)/g);
  if (sdWeights && sdWeights.length > 0) {
    const sample = sdWeights.slice(0, 2).join('、');
    issues.push({
      severity: 'warn',
      code: 'sd_weight_hint',
      detail: `包含 ${sdWeights.length} 处 SD 风格权重语法如 ${sample}（NovelAI 推荐使用 1.2::tag::，本地清洗可一键自动转换）`,
      autoFixable: true,
    });
  }
  return issues;
}

/**
 * 查找某套画风最近一次的真实出图记录（若无同画风记录则回退返回全局最近一次有效出图）
 */
export function getLatestGenLogForStyle(styleName, cfg = getConfig()) {
  const logs = Array.isArray(cfg?.logs) ? cfg.logs : [];
  const cleanName = String(styleName || '').trim();
  const exact = logs.find((item) => {
    if (!item || !item.finalPrompt) return false;
    const logged = String(item.styleName || '').replace(/（随机）$/, '').trim();
    return cleanName && logged === cleanName;
  });
  if (exact) return { log: exact, matchedStyle: true };
  const latestAny = logs.find((item) => item && item.finalPrompt);
  if (latestAny) return { log: latestAny, matchedStyle: false };
  return { log: null, matchedStyle: false };
}

/**
 * 对单套画风预设进行纯本地零消耗体检
 */
export function auditSingleStylePreset(name, preset, cfg = getConfig()) {
  const p = preset && typeof preset === 'object' ? preset : {};
  const fields = [
    { key: 'fixedPrompt', label: '前置词', value: String(p.fixedPrompt || '') },
    { key: 'fixedPromptEnd', label: '后置词', value: String(p.fixedPromptEnd || '') },
    { key: 'negativePrompt', label: '负面词', value: String(p.negativePrompt || '') },
  ];

  const issues = [];
  let hasAutoFixable = false;

  const posAtomSet = new Set();
  const posSeenMap = new Map(); // norm -> fieldLabel
  const negAtomSet = new Set();
  const foundYears = new Set();
  const biasHits = [];

  for (const f of fields) {
    const val = f.value;
    if (!val.trim()) continue;

    // 0. 首尾残留引号检测（常见于从 JSON/表格复制画师串漏删的双引号，如 `"nsfw, lowres...`）
    if (/^\s*["'“”‘’]|["'“”‘’]\s*$/.test(val)) {
      issues.push({
        severity: 'warn',
        code: 'stray_quotes',
        field: f.key,
        fieldLabel: f.label,
        detail: '首尾残留多余引号（" 或 \'），会污染首尾标签的匹配效果',
        autoFixable: true,
      });
      hasAutoFixable = true;
    }

    // 1. 括号平衡检查
    for (const msg of checkBracketBalance(val)) {
      issues.push({ severity: 'error', code: 'bracket_mismatch', field: f.key, fieldLabel: f.label, detail: msg });
    }

    // 2. NAI :: 权重语法、极端权重与 SD 权重提醒
    for (const wIss of checkNaiWeightSyntax(val)) {
      issues.push({
        severity: wIss.severity,
        code: wIss.code,
        field: f.key,
        fieldLabel: f.label,
        detail: wIss.detail,
        autoFixable: Boolean(wIss.autoFixable),
      });
      if (wIss.autoFixable) hasAutoFixable = true;
    }

    // 3. 全角中文标点检查
    const fwMatches = val.match(FULLWIDTH_RE);
    if (fwMatches && fwMatches.length > 0) {
      const uniqFw = Array.from(new Set(fwMatches)).join(' ');
      issues.push({
        severity: 'warn',
        code: 'fullwidth_punct',
        field: f.key,
        fieldLabel: f.label,
        detail: `混入中文全角标点（${uniqFw}），可能导致标签粘连失效`,
        autoFixable: true,
      });
      hasAutoFixable = true;
    }

    // 4. 多余空逗号检查
    if (/,\s*,|^\s*,|,\s*$/.test(val.replace(FULLWIDTH_RE, (m) => FULLWIDTH_MAP[m] || m))) {
      issues.push({
        severity: 'info',
        code: 'empty_commas',
        field: f.key,
        fieldLabel: f.label,
        detail: '存在连续空逗号或首尾多余逗号',
        autoFixable: true,
      });
      hasAutoFixable = true;
    }

    // 5. 异常画师标签格式检查（大写 `Artist:` 或含 `(delete)` / `（删）` 脏标记）
    if (/\bArtist:/g.test(val)) {
      issues.push({
        severity: 'info',
        code: 'dirty_artist_tag',
        field: f.key,
        fieldLabel: f.label,
        detail: '包含大写前缀 "Artist:"，建议统一为标准小写 "artist:"',
        autoFixable: true,
      });
      hasAutoFixable = true;
    }
    const dirtyArtistDelete = val.match(/artist:[^,:]*\(\s*delete\s*\)/gi);
    if (dirtyArtistDelete && dirtyArtistDelete.length > 0) {
      issues.push({
        severity: 'warn',
        code: 'dirty_artist_tag',
        field: f.key,
        fieldLabel: f.label,
        detail: `包含异常/废除画师标签：${dirtyArtistDelete.slice(0, 3).join('、')}`,
      });
    }

    // 5.5 混入中文/中英文粘贴标签前缀检查（例如把“负面:lowres...”整段误贴进正面词，或负面词里混入“正面:”/中文注释）
    if (f.key !== 'negativePrompt' && /(?:负面|反向|负向|negative\s*prompt|uc)\s*[:：]/i.test(val)) {
      issues.push({
        severity: 'error',
        code: 'mixed_neg_in_pos',
        field: f.key,
        fieldLabel: f.label,
        detail: '正面提示词中疑似误贴了负面词段落（检测到「负面: / negative:」标记），会导致原本想排除的差评词被当成正面词画出来！',
      });
    } else if (f.key === 'negativePrompt' && /(?:正面|正向|positive\s*prompt)\s*[:：]/i.test(val)) {
      issues.push({
        severity: 'error',
        code: 'mixed_pos_in_neg',
        field: f.key,
        fieldLabel: f.label,
        detail: '负面提示词中疑似误贴了正面词段落（检测到「正面: / positive:」标记）',
      });
    } else if (/[\u4e00-\u9fff]/.test(val)) {
      const zhSample = (val.match(/[\u4e00-\u9fff]+/g) || []).slice(0, 3).join('、');
      issues.push({
        severity: 'warn',
        code: 'chinese_text',
        field: f.key,
        fieldLabel: f.label,
        detail: `混入中文字符（${zhSample}），NovelAI 无法识别中文标签且容易污染相邻英文词`,
      });
    }

    // 5.6 异常连写年份（如 Year2025 缺少空格，NovelAI 规范为 year 2025）
    const compactYearMatches = val.match(/\byear(20\d{2})\b/gi);
    if (compactYearMatches && compactYearMatches.length > 0) {
      issues.push({
        severity: 'info',
        code: 'malformed_year',
        field: f.key,
        fieldLabel: f.label,
        detail: `年份标签缺少空格（${compactYearMatches.slice(0, 2).join('、')}），NovelAI 标准写法为 "year 2025"`,
        autoFixable: true,
      });
      hasAutoFixable = true;
    }

    // 6. 同字段内重复标签 + 性别/体态/作品偏置词 + 负面词误排 + 年份冲突采集
    const atoms = extractTagAtoms(val.replace(FULLWIDTH_RE, (m) => FULLWIDTH_MAP[m] || m));
    const localSeen = new Set();
    const localDupes = new Set();
    const negAccidentalHits = [];
    for (const a of atoms) {
      if (localSeen.has(a.norm)) {
        localDupes.add(a.norm);
      } else {
        localSeen.add(a.norm);
      }
      if (f.key === 'negativePrompt') {
        negAtomSet.add(a.norm);
        for (const nRule of NEGATIVE_ACCIDENTAL_RULES) {
          if (nRule.re.test(a.norm)) {
            if (!negAccidentalHits.some((h) => h.tag === a.norm)) {
              negAccidentalHits.push({ tag: a.norm, reason: nRule.reason });
            }
            break;
          }
        }
      } else {
        // 正面词里的负权重块（如 -0.7::deformed::、-2::text::）属于“反向抑制词”，不算正向断言，不触发正反冲突或正向偏置误报
        if (!a.isNegWeight) {
          if (posSeenMap.has(a.norm) && posSeenMap.get(a.norm) !== f.label) {
            localDupes.add(`${a.norm}（与${posSeenMap.get(a.norm)}重复）`);
          } else if (!posSeenMap.has(a.norm)) {
            posSeenMap.set(a.norm, f.label);
          }
          posAtomSet.add(a.norm);

          // 收集年份标签（兼容 year 2025 与 year2025）
          const ym = a.norm.match(/^year\s*(20\d{2})$/);
          if (ym) foundYears.add(`year ${ym[1]}`);

          // 检查性别/体型/特定 IP 偏置污染词
          for (const rule of SUBJECT_BIAS_RULES) {
            if (rule.re.test(a.norm)) {
              if (!biasHits.some((h) => h.tag === a.norm)) {
                biasHits.push({ tag: a.norm, reason: rule.reason, fieldLabel: f.label });
              }
              break;
            }
          }
        }
      }
    }
    if (negAccidentalHits.length > 0) {
      const sample = negAccidentalHits
        .slice(0, 4)
        .map((h) => `「${h.tag}」（${h.reason}）`)
        .join('；');
      issues.push({
        severity: 'warn',
        code: 'negative_accidental_tag',
        field: 'negativePrompt',
        fieldLabel: '负面词误排',
        detail: `负面词中包含可能误伤人物或画质的标签：${sample}${negAccidentalHits.length > 4 ? ' 等' : ''}`,
      });
    }
    if (localDupes.size > 0) {
      const sample = Array.from(localDupes).slice(0, 5).join('、');
      issues.push({
        severity: 'warn',
        code: 'duplicate_tags',
        field: f.key,
        fieldLabel: f.label,
        detail: `发现 ${localDupes.size} 处重复标签：${sample}${localDupes.size > 5 ? ' 等' : ''}`,
        autoFixable: true,
      });
      hasAutoFixable = true;
    }
  }

  // 7. 性别/体态/IP 偏置污染词汇总预警
  if (biasHits.length > 0) {
    const summaryList = biasHits
      .slice(0, 4)
      .map((h) => `「${h.tag}」（${h.reason}）`)
      .join('；');
    issues.push({
      severity: 'warn',
      code: 'subject_bias_tags',
      field: 'fixedPrompt',
      fieldLabel: '偏置词预警',
      detail: `画风串中混入了可能带偏性别/人数/长相的词：${summaryList}${biasHits.length > 4 ? ' 等' : ''}`,
    });
  }

  // 8. 冲突年份检查
  if (foundYears.size >= 2) {
    issues.push({
      severity: 'warn',
      code: 'conflicting_years',
      field: 'fixedPrompt',
      fieldLabel: '年份冲突',
      detail: `同时写入了多个年份标签（${Array.from(foundYears).sort().join(' 与 ')}），建议只保留一个`,
    });
  }

  // 9. 正面词与负面词自相矛盾检查
  const conflicts = [];
  for (const tag of posAtomSet) {
    if (negAtomSet.has(tag)) conflicts.push(tag);
  }
  if (conflicts.length > 0) {
    issues.push({
      severity: 'error',
      code: 'pos_neg_conflict',
      field: 'negativePrompt',
      fieldLabel: '正反冲突',
      detail: `以下标签同时出现在正面与负面词中：${conflicts.slice(0, 5).join('、')}${conflicts.length > 5 ? ' 等' : ''}`,
    });
  }

  // 10. 专属 Vibe 断链检查
  const ov = normalizeStyleVibeOverride(p.vibeOverride);
  if (ov.enabled) {
    const groups = cfg?.references?.vibeGroups || {};
    const libIds = new Set((cfg?.references?.vibeLibrary || []).map((v) => v?.id).filter(Boolean));
    if (ov.mode === 'group') {
      if (!ov.groupId || !groups[ov.groupId]) {
        issues.push({
          severity: 'warn',
          code: 'broken_vibe_ref',
          field: 'vibeOverride',
          fieldLabel: '专属 Vibe',
          detail: `复用 Vibe 分组「${ov.groupId || '未选择'}」不存在或已被删除`,
        });
      }
    } else if (ov.mode === 'custom') {
      const missingCount = ov.items.filter((it) => it && it.vibeId && !libIds.has(it.vibeId)).length;
      if (missingCount > 0) {
        issues.push({
          severity: 'warn',
          code: 'broken_vibe_ref',
          field: 'vibeOverride',
          fieldLabel: '专属 Vibe',
          detail: `专属自定义 Vibe 中有 ${missingCount} 条滤镜已从滤镜库删除`,
        });
      }
    }
  }

  // 11. 空白预设检查（跳过内置“默认”）
  const allEmpty = !fields[0].value.trim() && !fields[1].value.trim() && !fields[2].value.trim() && !ov.enabled;
  if (allEmpty && name !== '默认') {
    issues.push({
      severity: 'info',
      code: 'empty_preset',
      field: 'fixedPrompt',
      fieldLabel: '空预设',
      detail: '前置、后置、负面词均为空且未启用专属 Vibe',
    });
  }

  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warnCount = issues.filter((i) => i.severity === 'warn').length;
  const infoCount = issues.filter((i) => i.severity === 'info').length;

  return {
    name,
    group: String(p.group || '默认分组'),
    hasPreview: Boolean(p.previewImageId),
    previewSource: p.previewSource === 'auto' ? 'auto' : p.previewImageId ? 'manual' : '',
    tagCount: posAtomSet.size + negAtomSet.size,
    posAtoms: posAtomSet,
    negAtoms: negAtomSet,
    issues,
    errorCount,
    warnCount,
    infoCount,
    hasAutoFixable,
    isEmpty: allEmpty,
  };
}

/**
 * 全库画风预设体检（本地零消耗，160+ 套预设通常 < 15ms 完成）
 */
export function auditAllStylePresets(cfg = getConfig()) {
  const presets = cfg?.styles?.presets || {};
  const names = Object.keys(presets);
  const perPreset = names.map((name) => auditSingleStylePreset(name, presets[name], cfg));

  // 1. 完全重复检测
  const sigMap = new Map();
  for (const item of perPreset) {
    if (item.isEmpty) continue;
    const p = presets[item.name] || {};
    const sig = [
      extractTagAtoms(String(p.fixedPrompt || '').replace(FULLWIDTH_RE, (m) => FULLWIDTH_MAP[m] || m))
        .map((a) => a.norm)
        .join(','),
      extractTagAtoms(String(p.fixedPromptEnd || '').replace(FULLWIDTH_RE, (m) => FULLWIDTH_MAP[m] || m))
        .map((a) => a.norm)
        .join(','),
      extractTagAtoms(String(p.negativePrompt || '').replace(FULLWIDTH_RE, (m) => FULLWIDTH_MAP[m] || m))
        .map((a) => a.norm)
        .join(','),
    ].join('||');
    if (!sig.replace(/\|/g, '')) continue;
    if (!sigMap.has(sig)) sigMap.set(sig, []);
    sigMap.get(sig).push(item.name);
  }
  const exactDuplicateGroups = [];
  const exactDupPairKeys = new Set();
  for (const groupNames of sigMap.values()) {
    if (groupNames.length >= 2) {
      exactDuplicateGroups.push(groupNames);
      for (let i = 0; i < groupNames.length; i++) {
        for (let j = i + 1; j < groupNames.length; j++) {
          exactDupPairKeys.add(`${groupNames[i]}\u0000${groupNames[j]}`);
        }
      }
    }
  }

  // 2. 高度相似预设检测（综合对比正面词 + 负面词：正面重合 ≥ 78%，或正+负综合重合 ≥ 78%）
  const calcJaccard = (setA, setB) => {
    const aSz = setA.size;
    const bSz = setB.size;
    if (aSz === 0 && bSz === 0) return 1;
    if (aSz === 0 || bSz === 0) return 0;
    let inter = 0;
    const small = aSz <= bSz ? setA : setB;
    const large = aSz <= bSz ? setB : setA;
    for (const t of small) {
      if (large.has(t)) inter++;
    }
    const union = aSz + bSz - inter;
    return union > 0 ? inter / union : 0;
  };

  const similarPairs = [];
  const nonEmptyItems = perPreset.filter((it) => it.posAtoms.size + it.negAtoms.size >= 4);
  for (let i = 0; i < nonEmptyItems.length; i++) {
    const a = nonEmptyItems[i];
    for (let j = i + 1; j < nonEmptyItems.length; j++) {
      const b = nonEmptyItems[j];
      if (exactDupPairKeys.has(`${a.name}\u0000${b.name}`) || exactDupPairKeys.has(`${b.name}\u0000${a.name}`)) {
        continue;
      }

      const posSim = a.posAtoms.size >= 3 && b.posAtoms.size >= 3 ? calcJaccard(a.posAtoms, b.posAtoms) : 0;
      const negSim = calcJaccard(a.negAtoms, b.negAtoms);

      // 计算正+负合并集合 Jaccard（前缀区分正/负，避免正面词和负面词误碰）
      let combInter = 0;
      for (const t of a.posAtoms) if (b.posAtoms.has(t)) combInter++;
      for (const t of a.negAtoms) if (b.negAtoms.has(t)) combInter++;
      const combUnion = a.posAtoms.size + b.posAtoms.size + a.negAtoms.size + b.negAtoms.size - combInter;
      const combSim = combUnion > 0 ? combInter / combUnion : 0;

      if (posSim >= 0.78 || combSim >= 0.78) {
        const onlyA = Array.from(a.posAtoms).filter((t) => !b.posAtoms.has(t)).slice(0, 4);
        const onlyB = Array.from(b.posAtoms).filter((t) => !a.posAtoms.has(t)).slice(0, 4);
        const negOnlyA = Array.from(a.negAtoms).filter((t) => !b.negAtoms.has(t)).slice(0, 4);
        const negOnlyB = Array.from(b.negAtoms).filter((t) => !a.negAtoms.has(t)).slice(0, 4);
        similarPairs.push({
          a: a.name,
          b: b.name,
          similarity: Math.round(Math.max(posSim, combSim) * 100),
          posSimilarity: Math.round(posSim * 100),
          negSimilarity: Math.round(negSim * 100),
          onlyA,
          onlyB,
          negOnlyA,
          negOnlyB,
        });
      }
    }
  }
  similarPairs.sort((x, y) => y.similarity - x.similarity);

  const issuePresets = perPreset.filter((it) => it.issues.length > 0);
  const autoFixablePresets = perPreset.filter((it) => it.hasAutoFixable);
  const emptyPresets = perPreset.filter((it) => it.isEmpty && it.name !== '默认').map((it) => it.name);
  const missingPreviewCount = perPreset.filter((it) => !it.hasPreview).length;

  return {
    totalCount: names.length,
    issuePresets,
    autoFixablePresets,
    exactDuplicateGroups,
    similarPairs: similarPairs.slice(0, 50),
    emptyPresets,
    missingPreviewCount,
    errorTotal: perPreset.reduce((acc, it) => acc + it.errorCount, 0),
    warnTotal: perPreset.reduce((acc, it) => acc + it.warnCount, 0),
    perPreset,
  };
}

/**
 * 清洗单段提示词（去首尾残留引号 + 全角标点转半角 + 规范 Artist:/year 空格 + SD 权重转 NAI 权重 + 修复 "::" 权重配对与闭合 + 温和回调极端权重 + 去多余空逗号 + 顺序去重）
 */
function cleanPromptField(rawText, externalSeenPos = null) {
  const orig = String(rawText || '');
  if (!orig.trim()) {
    return {
      text: '',
      changed: false,
      removedDupes: 0,
      fixedPunct: false,
      strippedQuotes: false,
      fixedArtistCase: false,
      fixedYearSpace: false,
      convertedSdCount: 0,
      repairedWeightBlocks: 0,
      clampedExtremeCount: 0,
    };
  }

  let strippedQuotes = false;
  let working = orig.trim();
  if (/^["'“”‘’]+|["'“”‘’]+$/.test(working)) {
    working = working.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
    strippedQuotes = true;
  }

  let fixedPunct = false;
  working = working.replace(FULLWIDTH_RE, (ch) => {
    fixedPunct = true;
    return FULLWIDTH_MAP[ch] || ch;
  });

  let fixedArtistCase = false;
  if (/\bArtist:/g.test(working)) {
    working = working.replace(/\bArtist:/g, 'artist:');
    fixedArtistCase = true;
  }

  let fixedYearSpace = false;
  if (/\byear(20\d{2})\b/i.test(working)) {
    working = working.replace(/\byear(20\d{2})\b/gi, 'year $1');
    fixedYearSpace = true;
  }

  // 修复 SD 权重 `(tag:1.4)` → `1.4::tag::`、修复奇数/孤立/缺逗号 "::" 权重块，并将极端权重(|w|>=3)温和回调到 ±2.0
  const weightFix = repairNaiWeightSyntaxAndClamp(working, { clampExtreme: true });
  working = weightFix.text;

  // 智能切分顶层标签并顺序去重
  const parts = splitPromptTokensPreserveWeights(working);
  const seen = externalSeenPos || new Set();
  const kept = [];
  let removedDupes = 0;

  for (const part of parts) {
    const trimmed = part.trim().replace(/\s+/g, ' ');
    if (!trimmed || trimmed === '::') continue;
    const norm = trimmed.includes('::') ? trimmed.toLowerCase().replace(/\s+/g, ' ') : normalizeTagAtom(trimmed);
    if (!norm) continue;
    if (seen.has(norm)) {
      removedDupes++;
      continue;
    }
    seen.add(norm);
    kept.push(trimmed);
  }

  const cleaned = kept.join(', ');
  const changed = cleaned !== orig.trim();
  return {
    text: cleaned,
    changed,
    removedDupes,
    fixedPunct,
    strippedQuotes,
    fixedArtistCase,
    fixedYearSpace,
    convertedSdCount: weightFix.convertedSdCount,
    repairedWeightBlocks: weightFix.repairedWeightBlocks,
    clampedExtremeCount: weightFix.clampedExtremeCount,
  };
}

/**
 * 对单套画风预设执行纯本地确定性语法/权重/格式清洗（不改动原对象，返回预览结果与具体修复摘要）
 */
export function localCleanStylePreset(preset) {
  const p = preset && typeof preset === 'object' ? preset : {};
  const sharedPosSeen = new Set();
  const rPre = cleanPromptField(p.fixedPrompt || '', sharedPosSeen);
  const rEnd = cleanPromptField(p.fixedPromptEnd || '', sharedPosSeen);
  const rNeg = cleanPromptField(p.negativePrompt || '', new Set());

  const changes = [];
  const totalRepairedWeights = rPre.repairedWeightBlocks + rEnd.repairedWeightBlocks + rNeg.repairedWeightBlocks;
  const totalSdConverted = rPre.convertedSdCount + rEnd.convertedSdCount + rNeg.convertedSdCount;
  const totalClamped = rPre.clampedExtremeCount + rEnd.clampedExtremeCount + rNeg.clampedExtremeCount;
  const totalDupes = rPre.removedDupes + rEnd.removedDupes + rNeg.removedDupes;

  if (totalRepairedWeights > 0) changes.push(`修复 ${totalRepairedWeights} 处 NAI "::" 权重配对/闭合与分隔格式`);
  if (totalSdConverted > 0) changes.push(`转换 ${totalSdConverted} 处 SD 权重 (tag:w) → w::tag::`);
  if (totalClamped > 0) changes.push(`温和回调 ${totalClamped} 处极端权重至 ±2.0 安全区间`);
  if (rPre.strippedQuotes || rEnd.strippedQuotes || rNeg.strippedQuotes) changes.push('移除首尾残留引号');
  if (rPre.fixedPunct || rEnd.fixedPunct || rNeg.fixedPunct) changes.push('全角标点转半角英文');
  if (rPre.fixedArtistCase || rEnd.fixedArtistCase || rNeg.fixedArtistCase) changes.push('规范 Artist: 小写');
  if (rPre.fixedYearSpace || rEnd.fixedYearSpace || rNeg.fixedYearSpace) changes.push('规范年份空格');
  if (totalDupes > 0) changes.push(`去重 ${totalDupes} 处重复标签`);
  if ((rPre.changed || rEnd.changed || rNeg.changed) && changes.length === 0) {
    changes.push('清理多余空逗号与首尾空白');
  }

  return {
    changed: rPre.changed || rEnd.changed || rNeg.changed,
    fixedPrompt: rPre.text,
    fixedPromptEnd: rEnd.text,
    negativePrompt: rNeg.text,
    changes,
  };
}

function extractJsonBlock(rawText) {
  let s = String(rawText || '').trim();
  if (!s) return null;
  // 剥离部分反代把思考链拼在正文开头的 <think>...</think> / <thought>...</thought>
  s = s.replace(/<(?:think|thinking|thought)>[\s\S]*?<\/(?:think|thinking|thought)>/gi, '').trim();
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : s;
  try {
    return JSON.parse(candidate);
  } catch {
    const first = candidate.indexOf('{');
    const last = candidate.lastIndexOf('}');
    if (first >= 0 && last > first) {
      try {
        return JSON.parse(candidate.slice(first, last + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * 使用用户已配置的「副 AI」对单套画风预设进行深度异常诊断、去重与整理
 * 支持自动附带最近一次实际出图日志（原 Tag、完整发送提示词、模型、Vibe），直接定位如“男女画成俩男”等根因！
 */
export async function analyzeStylePresetWithAI(
  styleName,
  preset,
  userGoal = '',
  cfg = getConfig(),
  { includeLatestLog = true } = {}
) {
  const p = preset && typeof preset === 'object' ? preset : {};
  const localAudit = auditSingleStylePreset(styleName, p, cfg);
  const localHints =
    localAudit.issues.length > 0
      ? localAudit.issues.map((it) => `- [${it.severity}] ${it.fieldLabel}: ${it.detail}`).join('\n')
      : '（本地初检未发现明显括号/重复语法错误）';

  const latestLogInfo = includeLatestLog ? getLatestGenLogForStyle(styleName, cfg) : { log: null, matchedStyle: false };

  const sysPrompt = `你是精通 NovelAI（V3 / V4 / V4.5 / V5）Danbooru 画师串排查、出图异常诊断与提示词整理的专家助手。
用户可能会反馈出图异常现象（例如：明明是男女互动却画成俩男生、人物特征被吞、过拟合崩坏、画面脏、风格跑偏等），也可能需要整理重复词与修正格式错误。

请结合用户提供的画风预设（前置词、后置词、负面词）、本地线索以及最近一次真实出图记录，逐项深度排查：
1. **异常根因定位（rootCause）**：直接点名导致画面跑偏/性别错乱/过拟合的元凶词（例如：乙游/男团 IP 标签如 love and deepspace / nijisanji、强制同身高同体型 same height / similar build / mature face、严重偏男性向的画师串、极端权重如 5:: / -5:: / 4:: 碾压正文提示词、重复堆叠质量词、或正反面矛盾词）。
2. **语法与格式修复**：修正未闭合括号、奇数 "::"、SD 风格 (tag:1.2) 权重、首尾残留引号（如 "nsfw）、大写 Artist:、异常废词如 artist:xxx (delete)、全角标点与冲突年份（如同时写 year 2025 和 year 2026）。
3. **最小改动与画风保真原则（极其重要）**：
   - **严禁破坏用户原本的画风质感**：只精准移除真正引发问题的元凶词、去重重复词和修语法错误；不要大刀阔斧重写整套正面/负面词，也不要擅自把原本在前置词里的光影/皮肤/材质词大量挪到后置词！
   - **特别保护 NovelAI 负面画师反推词**：很多写实/半厚涂画风会故意在负面词里放入 \`artist:xxx\`（如 \`0.4::artist:nameo...::\`）来排斥二次元平涂画风，它们是决定画风的核心定型词，**切勿当成多余词删除**！
   - 负面词里原有的质量/风格排斥词尽量原样保留（仅去重与修格式），不要擅自删光或替换成一套完全不同的通用负面模板。

必须严格只输出一个合法 JSON 对象（不要在 JSON 外输出解释；请保持内部思考简短直接，尽快输出最终 JSON），格式如下：
{
  "rootCause": "用大白话直接回答为什么会出问题/核心症结是什么（2~4句，必须点名具体元凶标签）",
  "summary": "1句简明整理思路总结",
  "issues": [
    { "severity": "error|warn|info", "field": "前置词|后置词|负面词|整体", "detail": "具体问题与原因说明（中文）" }
  ],
  "fixedPrompt": "整理修复后的完整前置画风词（英文逗号分隔；保留核心有效画师与合理 NAI 权重）",
  "fixedPromptEnd": "整理修复后的完整后置补充词（英文逗号分隔）",
  "negativePrompt": "整理修复后的完整负面词（英文逗号分隔，不带残留引号）"
}`;

  const userParts = [
    `画风名称：${styleName}`,
    `当前前置画风词：\n${p.fixedPrompt || '(空)'}`,
    `当前后置补充词：\n${p.fixedPromptEnd || '(空)'}`,
    `当前负面词：\n${p.negativePrompt || '(空)'}`,
    `本地初检线索：\n${localHints}`,
  ];

  if (latestLogInfo.log) {
    const lg = latestLogInfo.log;
    userParts.push(
      `最近一次真实出图记录（${latestLogInfo.matchedStyle ? '同画风' : `全局最近·画风:${lg.styleName || '未知'}`}）：
- 模型与尺寸：${lg.model || '未知'} / ${lg.size || '未知'}
- 备注/Vibe：${lg.notes || '无'}
- 正文原始出图 Tag：${String(lg.rawTag || '(无)').slice(0, 600)}
- 实际发给 NovelAI 的完整正面提示词：${String(lg.finalPrompt || '(无)').slice(0, 1400)}
- 实际发给 NovelAI 的完整负面词：${String(lg.negativePrompt || '(无)').slice(0, 600)}`
    );
  }

  if (String(userGoal || '').trim()) {
    userParts.push(`用户遇到的异常现象 / 整理需求：\n${String(userGoal).trim()}`);
  }

  // 思考模型（如 Gemini 2.5 / Gemini 4 / DeepSeek R1 等）的思考 Token 计入 max_tokens，
  // 必须留足 ≥ 8192 额度避免 2000+ 思考耗尽导致正文为空
  const diagMaxTokens = Math.max(Number(cfg?.assistant?.maxTokens) || 0, 8192);
  const raw = await callAssistantChat(
    [
      { role: 'system', content: sysPrompt },
      { role: 'user', content: userParts.join('\n\n') },
    ],
    cfg,
    { maxTokens: diagMaxTokens }
  );

  const rawClean = String(raw || '').trim();
  if (looksLikeApiErrorText(rawClean)) {
    throw new Error(rawClean);
  }

  const parsed = extractJsonBlock(raw);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('副 AI 返回格式不是有效 JSON，请重试或换一个指令遵循更好的模型');
  }

  return {
    rootCause: String(parsed.rootCause || parsed.summary || '已完成画风串异常排查与整理').trim(),
    summary: String(parsed.summary || '').trim(),
    issues: Array.isArray(parsed.issues)
      ? parsed.issues
          .filter((x) => x && typeof x === 'object' && x.detail)
          .map((x) => ({
            severity: x.severity === 'error' || x.severity === 'warn' ? x.severity : 'info',
            field: String(x.field || '整体'),
            detail: String(x.detail || '').trim(),
          }))
      : [],
    fixedPrompt: typeof parsed.fixedPrompt === 'string' ? parsed.fixedPrompt.trim() : String(p.fixedPrompt || ''),
    fixedPromptEnd:
      typeof parsed.fixedPromptEnd === 'string' ? parsed.fixedPromptEnd.trim() : String(p.fixedPromptEnd || ''),
    negativePrompt:
      typeof parsed.negativePrompt === 'string' ? parsed.negativePrompt.trim() : String(p.negativePrompt || ''),
    usedLog: Boolean(latestLogInfo.log),
    provider: getAssistantProvider(cfg),
    model: getActiveAssistantModel(cfg),
  };
}

/**
 * 基于全库体检摘要向副 AI 提问（例如归类建议、合并精简方案、画风库整理策略）
 */
export async function askPresetLibraryAssistantWithAI(question, auditReport, cfg = getConfig()) {
  const q = String(question || '').trim();
  if (!q) throw new Error('请输入你想让 AI 帮忙整理或排查的问题');

  const presets = cfg?.styles?.presets || {};
  const report = auditReport || auditAllStylePresets(cfg);

  const sampleLines = report.perPreset.slice(0, 180).map((it) => {
    const p = presets[it.name] || {};
    const head = String(p.fixedPrompt || '')
      .replace(/\s+/g, ' ')
      .slice(0, 90);
    const flags = [];
    if (it.errorCount) flags.push(`${it.errorCount}错`);
    if (it.warnCount) flags.push(`${it.warnCount}警`);
    if (it.isEmpty) flags.push('空');
    if (!it.hasPreview) flags.push('无预览');
    return `- ${it.name} [${it.group}]${flags.length ? ` (${flags.join('/')})` : ''}: ${head || '(空)'}`;
  });

  const dupSummary =
    report.exactDuplicateGroups.length > 0
      ? report.exactDuplicateGroups.map((g) => g.join(' = ')).join('；')
      : '无';
  const simSummary =
    report.similarPairs.length > 0
      ? report.similarPairs
          .slice(0, 15)
          .map((s) => `${s.a} ≈ ${s.b} (${s.similarity}%)`)
          .join('；')
      : '无';

  const sysPrompt = `你是「绘梦」NovelAI 画风预设库整理顾问。请根据用户提供的画风库摘要与体检结果，用简洁、条理清晰的中文给出可落地的整理建议（比如如何合并重复项、如何合理建分组、哪些画风存在错误需要优先修复等）。不要输出冗长客套话。`;

  const userMsg = `当前画风库共 ${report.totalCount} 套预设（存在问题 ${report.issuePresets.length} 套、完全重复 ${report.exactDuplicateGroups.length} 组、高度相似 ${report.similarPairs.length} 对、无预览 ${report.missingPreviewCount} 套）。
完全重复组：${dupSummary}
高度相似对：${simSummary}

预设清单（名称 [分组]: 前置词片段）：
${sampleLines.join('\n')}

我的整理需求：
${q}`;

  const advisorMaxTokens = Math.max(Number(cfg?.assistant?.maxTokens) || 0, 8192);
  const reply = await callAssistantChat(
    [
      { role: 'system', content: sysPrompt },
      { role: 'user', content: userMsg },
    ],
    cfg,
    { maxTokens: advisorMaxTokens }
  );

  const cleanReply = String(reply || '').trim();
  if (looksLikeApiErrorText(cleanReply)) {
    throw new Error(cleanReply);
  }

  return {
    reply: cleanReply,
    provider: getAssistantProvider(cfg),
    model: getActiveAssistantModel(cfg),
  };
}

/**
 * 常见 NovelAI / Danbooru 提示词本地秒翻词典（0 消耗即时展示；未知词与画师风格再交由副 AI 补全）
 */
const LOCAL_TAG_ZH_DICT = {
  masterpiece: '杰作',
  'best quality': '最佳画质',
  'amazing quality': '绝佳画质',
  'great quality': '高画质',
  'high quality': '高质量',
  'very aesthetic': '极具美感',
  aesthetic: '美感',
  absurdres: '超高分辨率',
  highres: '高分辨率',
  'ultra detailed': '极致细节',
  'highly detailed': '高度精细',
  'intricate details': '繁复细节',
  'detailed background': '精细背景',
  'detailed shading': '精细光影',
  'detailed eyes': '精致眼眸',
  'detailed face': '精致五官',
  'detailed skin': '细腻皮肤',
  'detailed hair': '精细发丝',
  'highly detailed hair': '高度精细发丝',
  'fluffy hair': '蓬松发丝',
  'realistic skin texture': '写实皮肤质感',
  'smooth skin': '细腻光滑皮肤',
  'natural skin texture': '自然皮肤纹理',
  'pale skin': '白皙皮肤',
  'unified artstyle': '统一画风',
  'modern anime style': '现代日漫风',
  'anime style': '二次元动漫风',
  'anime coloring': '日系平涂上色',
  'cel shading': '赛璐璐平涂',
  impasto: '厚涂肌理',
  'oil painting': '油画质感',
  watercolor: '水彩画风',
  'semi-realistic': '半写实画风',
  realistic: '写实风格',
  photorealistic: '照片级写实',
  '3d': '3D立体感',
  sketch: '草图线稿',
  lineart: '线条画',
  monochrome: '黑白单色',
  greyscale: '灰度图',
  'cinematic lighting': '电影级光影',
  'volumetric lighting': '体积光/丁达尔光',
  'rim lighting': '轮廓逆光',
  'soft lighting': '柔和光线',
  'dramatic lighting': '戏剧强光影',
  'natural lighting': '自然光',
  'warm lighting': '暖色调光影',
  'warm colors': '暖色调',
  'cool colors': '冷色调',
  'depth of field': '景深虚化',
  bokeh: '焦外光斑',
  'lens flare': '镜头光晕',
  'ray tracing': '光线追踪感',
  bloom: '柔光泛光',
  'soft focus': '柔焦',
  'sharp focus': '清晰对焦',
  'no text': '无文字',
  'blush lines': '害羞斜线',
  'blush stickers': '腮红贴纸',
  feet: '脚部',
  chibi: 'Q版小人',
  'artist collaboration': '画师合作/多人画风',
  nsfw: '限制级/成人向',
  sfw: '全年龄/安全向',
  '1girl': '1名女性',
  '1boy': '1名男性',
  '2girls': '2名女性',
  '2boys': '2名男性',
  'multiple girls': '多名女性',
  'multiple boys': '多名男性',
  solo: '单人',
  couple: '情侣/双人',
  'looking at viewer': '直视镜头',
  'upper body': '上半身',
  'cowboy shot': '七分身镜头',
  'full body': '全身',
  portrait: '肖像特写',
  'close-up': '近景特写',
  'from side': '侧面视角',
  'from behind': '背影视角',
  'from above': '俯视视角',
  'from below': '仰视视角',
  indoor: '室内场景',
  outdoor: '室外场景',
  // 常见负面词
  lowres: '低分辨率',
  'worst quality': '最差画质',
  'bad quality': '差画质',
  'low quality': '低画质',
  'normal quality': '普通画质',
  'very displeasing': '观感极差',
  displeasing: '观感差',
  'artistic error': '作画失误',
  'bad anatomy': '解剖结构错误',
  'distorted anatomy': '人体结构扭曲',
  disfigured: '畸形走样',
  'bad hands': '手部画崩',
  'missing finger': '少手指',
  'missing fingers': '少手指',
  'extra digits': '多手指',
  'extra fingers': '多手指',
  'fused fingers': '手指粘连',
  'too many fingers': '手指过多',
  mutation: '畸变',
  mutated: '畸变',
  'mutated hands': '畸形手',
  'extra arms': '多手臂',
  'extra legs': '多腿',
  'extra limbs': '多余肢体',
  'long neck': '长脖子',
  'bad feet': '脚部画崩',
  'misplaced limbs': '肢体错位',
  'intersecting body parts': '身体穿模交错',
  'merged bodies': '身体融合粘连',
  'overlapping figures': '人物重叠穿模',
  'extra person': '多余路人',
  'undetailed eyes': '眼睛缺细节',
  'mismatched pupils': '瞳孔不对称',
  'glowing eyes': '发光眼睛',
  blurry: '画面模糊',
  upscaled: '放大涂抹感',
  'film grain': '胶片颗粒',
  'scan artifacts': '扫描噪点',
  'jpeg artifacts': 'JPEG压缩伪影',
  'chromatic aberration': '色差/红蓝偏边',
  dithering: '抖动噪点',
  halftone: '半色调网点',
  screentone: '漫画网点',
  'disorganized colors': '色彩杂乱',
  'multiple views': '多视图拼接',
  'variant set': '差分合集图',
  'large variant set': '大型差分合集',
  '4koma': '四格漫画',
  '2koma': '二格漫画',
  comic: '漫画分格',
  oekaki: '简笔涂鸦',
  'negative space': '大面积留白',
  'blank page': '空白页',
  text: '文字',
  logo: '标志/Logo',
  signature: '画师签名',
  watermark: '水印',
  username: '用户名水印',
  'web address': '网址水印',
  'too many watermarks': '过多水印',
  cropped: '画面裁切',
  error: '错误',
  ugly: '丑陋',
  aliasing: '锯齿边缘',
  'jaggy lines': '锯齿线条',
  'bad proportions': '人体比例失调',
  'poorly drawn face': '面部画崩',
  'poorly drawn hands': '手部画崩',
  'out of frame': '超出画框',
  'duplicate': '重复元素',
  'abstract': '抽象杂乱',
  'flat color': '平涂无立体感',
  'thick outline': '粗黑描边',
  'dark outline': '黑描边',
  'same height': '强制同身高',
  'similar build': '强制同体型',
  'mature face': '成熟脸型偏置',
  'love and deepspace': '恋与深空(乙游IP偏置)',
  nijisanji: '彩虹社(男团/VTuber偏置)',
  'one arms': '单臂(语法错拼)',
  'one legs': '单腿(语法错拼)',
  'lots of hands': '过多手部',
  'lots of arms': '过多手臂',
};

/**
 * 本地 0 消耗解析单个词条的中文释义（支持权重块、{} / [] 括号、artist:、year 2025 与词典直查）
 */
export function getLocalTagTranslation(rawToken) {
  const raw = String(rawToken || '').trim();
  if (!raw) return { zh: '', isKnown: true, isArtist: false };

  let inner = raw;
  let weightSuffix = '';

  // 解析 NAI V4/V5 数值权重块：0.4::...:: 或 -1.2::...::
  const numWeightMatch = inner.match(/^(-?\d+(?:\.\d+)?)\s*::([\s\S]*?)::\s*$/);
  if (numWeightMatch) {
    const w = numWeightMatch[1];
    inner = numWeightMatch[2].trim();
    weightSuffix = w.startsWith('-') ? ` (反向 ${w})` : ` (×${w})`;
  } else if (/^\{+[\s\S]*?\}+$/.test(inner)) {
    const depth = (inner.match(/^\{+/)?.[0] || '').length;
    inner = inner.replace(/^\{+|\}+$/g, '').trim();
    weightSuffix = depth > 1 ? ` (强×${depth})` : ' (强化)';
  } else if (/^\[+[\s\S]*?\]+$/.test(inner)) {
    const depth = (inner.match(/^\[+/)?.[0] || '').length;
    inner = inner.replace(/^\[+|\]+$/g, '').trim();
    weightSuffix = depth > 1 ? ` (弱×${depth})` : ' (弱化)';
  }

  // 检查是否包含多个逗号分隔的 artist: 块（如 0.4::artist:a, artist:b::）
  if (/\bartist\s*:/i.test(inner)) {
    const subParts = inner
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const artistNames = subParts.map((s) => s.replace(/^artist\s*:\s*/i, '').trim()).filter(Boolean);
    const label =
      artistNames.length > 1
        ? `画师串：${artistNames.slice(0, 3).join(' / ')}${artistNames.length > 3 ? ' 等' : ''}`
        : `画师：${artistNames[0] || inner}`;
    return {
      zh: `${label}${weightSuffix}`,
      isKnown: false, // 标记 isKnown: false，方便点击翻译时再请副 AI 补充画师风格特征
      isArtist: true,
    };
  }

  // 年份标签
  const yearMatch = inner.match(/^year\s*(20\d{2})$/i);
  if (yearMatch) {
    return {
      zh: `${yearMatch[1]}年画风${weightSuffix}`,
      isKnown: true,
      isArtist: false,
    };
  }

  // 词典直查（同时兼容下划线与空格）
  const norm = inner.toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  if (LOCAL_TAG_ZH_DICT[norm]) {
    return {
      zh: `${LOCAL_TAG_ZH_DICT[norm]}${weightSuffix}`,
      isKnown: true,
      isArtist: false,
    };
  }

  // 多词组合权重块（如 1.2::soft lighting, warm colors::）尝试逐个本地翻译
  if (inner.includes(',')) {
    const subs = inner
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const translated = subs.map((s) => {
      const k = s.toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
      return LOCAL_TAG_ZH_DICT[k] || '';
    });
    if (translated.length > 0 && translated.every(Boolean)) {
      return {
        zh: `${translated.join('、')}${weightSuffix}`,
        isKnown: true,
        isArtist: false,
      };
    }
  }

  return {
    zh: '',
    isKnown: false,
    isArtist: false,
  };
}

/**
 * 调用副 AI 批量翻译英文提示词与画师串（含简要画风特征说明），返回 { 原词: 中文翻译 }
 */
export async function translateAuditTagsWithAI(rawTokens, cfg = getConfig()) {
  const unique = Array.from(
    new Set(
      (rawTokens || [])
        .map((t) => String(t || '').trim())
        .filter(Boolean)
    )
  ).slice(0, 140);
  if (unique.length === 0) return {};

  const sysPrompt = `你是精通 NovelAI / Danbooru 英文提示词与画师串的中文翻译助手。
请把用户提供的词条数组逐一翻译为简洁易懂的中文对照，严格只输出一个 JSON 对象，key 必须与输入原词逐字完全一致，value 为简明中文：
1. 普通画质/光影/构图/负面词：给 2~10 字的准确中文意思；若原词带权重（如 1.3::...:: / -1.2::...:: / {tag}），在括号里标出权重作用，例如 "写实皮肤质感 (×1.3)"、"害羞斜线 (反向-1.2)"。
2. 画师标签（artist:xxx 或多个 artist: 组合）：格式如 "画师名（简要画风特点，如厚涂/日系平涂/写实/水彩等，不认识的冷门画师只写 画师名·风格词，切勿瞎编）"；若带权重如 0.4::artist:...::，在末尾标出 "(×0.4)"。
3. 严禁漏词、改 key 或输出 JSON 之外的任何说明文字，内部思考尽量简短。`;

  const userMsg = `请翻译以下 ${unique.length} 条提示词/画师串：\n${JSON.stringify(unique, null, 2)}`;

  const maxTokens = Math.max(Number(cfg?.assistant?.maxTokens) || 0, 8192);
  const raw = await callAssistantChat(
    [
      { role: 'system', content: sysPrompt },
      { role: 'user', content: userMsg },
    ],
    cfg,
    { maxTokens }
  );

  const parsed = extractJsonBlock(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('副 AI 返回的翻译格式无效，请重试');
  }

  const out = {};
  for (const tok of unique) {
    if (typeof parsed[tok] === 'string' && parsed[tok].trim()) {
      out[tok] = parsed[tok].trim();
    } else {
      // 宽松小写匹配兜底
      const lower = tok.toLowerCase();
      const matchedKey = Object.keys(parsed).find((k) => k.trim().toLowerCase() === lower);
      if (matchedKey && typeof parsed[matchedKey] === 'string' && parsed[matchedKey].trim()) {
        out[tok] = parsed[matchedKey].trim();
      }
    }
  }
  return out;
}

function summarizeDiffChangesForAI(label, textA, textB) {
  const diff = computeTagDiff(textA, textB);
  const removed = (diff.leftTokens || []).filter((x) => x.status === 'diff').map((x) => x.raw);
  const added = (diff.rightTokens || []).filter((x) => x.status === 'diff').map((x) => x.raw);
  if (removed.length === 0 && added.length === 0) {
    return `【${label}】两侧完全一致（无改动）`;
  }
  return [
    `【${label}】`,
    `- 左侧被删/改动的词（${removed.length} 项）：${removed.length ? removed.slice(0, 80).join(', ') : '(无)'}`,
    `- 右侧新增/改后的词（${added.length} 项）：${added.length ? added.slice(0, 80).join(', ') : '(无)'}`,
  ].join('\n');
}

function isVisionUnsupportedError(err) {
  const msg = String(err?.message || err || '').toLowerCase();
  return (
    /(image|vision|multimodal|image_url|inline_data|media|picture|attachment)/i.test(msg) &&
    /(not support|unsupported|invalid|cannot|doesn't support|does not support|400|422|unrecognized|unknown)/i.test(msg)
  );
}

/**
 * 带左右对比图与完整词条差异，向副 AI 发起多轮追问与保真迭代修复
 * - 自动将对比图压缩为轻量 JPEG 发给多模态副 AI（兼容 OpenAI 兼容 / Gemini 原生 / 酒馆后端转发）
 * - 若目标副 AI 模型不支持识图，自动无痛回退纯文本差异分析并标明 `fallbackTextOnly: true`
 */
function looksLikeApiErrorText(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  return /^\[API\s*错误\]|endpoint failed with status\s*[45]\d\d|status\s*(?:429|50[0234])|experiencing high demand|rate limit exceeded|service unavailable|bad gateway/i.test(
    s
  );
}

export async function followUpStyleDiagnosisWithAI({
  styleName = '当前画风',
  leftLabel = '左侧原版',
  rightLabel = '右侧修改版',
  leftPreset = {},
  rightPreset = {},
  scope = 'both',
  testPrompt = '',
  seed = 0,
  leftImageSrc = '',
  rightImageSrc = '',
  imagePairs = null,
  attachImages = true,
  history = [],
  userMessage = '',
  initialRootCause = '',
  initialSummary = '',
  cfg = getConfig(),
} = {}) {
  const q = String(userMessage || '').trim();
  if (!q) {
    throw new Error('请先输入你想追问的问题（或点上方快捷问题）');
  }

  const lp = leftPreset || {};
  const rp = rightPreset || {};
  const scopeDesc =
    scope === 'pos_only'
      ? '本次仅修改了正面提示词（负面沿用左侧）'
      : scope === 'neg_only'
        ? '本次仅修改了负面提示词（正面沿用左侧）'
        : '本次同时修改了正面与负面提示词';

  const diffSummary = [
    summarizeDiffChangesForAI('前置画风词', lp.fixedPrompt, rp.fixedPrompt),
    summarizeDiffChangesForAI('后置补充词', lp.fixedPromptEnd, rp.fixedPromptEnd),
    summarizeDiffChangesForAI('负面提示词', lp.negativePrompt, rp.negativePrompt),
  ].join('\n\n');

  // 归一化多组对比图输入（兼容旧版单组 leftImageSrc/rightImageSrc 参数）
  const rawPairs =
    Array.isArray(imagePairs) && imagePairs.length > 0
      ? imagePairs.filter((p) => p && (p.leftImageSrc || p.rightImageSrc))
      : leftImageSrc || rightImageSrc
        ? [{ label: '第 1 组', seed, leftImageSrc, rightImageSrc }]
        : [];

  const sysPrompt = `你是精通 NovelAI（V3 / V4 / V4.5 / V5）画风调校、对比图视觉诊断与画师串保真微调的专家助手。
用户刚刚对画风预设做了对比或整理，并用相同种子生成了「左侧」与「右侧」的一组或多组对比测试图，现在带着对比图（或词条差异）向你追问原因并希望迭代改进或做去留决策。

核心诊断经验（请务必牢记）：
1. **看图说话 + 对照精确改动列表**：如果附带了一组或多组对比图，请逐组观察每组左图与右图的画面/画风差别（如厚涂写实变成二次元平涂、立体感/皮肤质感丢失、色调发灰、人物脸崩、构图跑偏、或者“有的种子 A 好看、有的种子 B 好看”的稳定性波动），再严格结合下方【精确删改清单】，一针见血找出**具体是哪几个词的差异**导致了这种表现！
2. **多组对比特别分析**：当用户发来多组不同种子的对比图时，请综合全部组别判断哪一侧整体更稳定、为什么某些组呈现明显差异（例如某些词加重了随机波动、特定构图/光影下容易过拟合或泛化能力不同），并给出明确的取舍或平衡调优建议。
3. **特别排查 NovelAI 高发画风漂移元凶**：
   - 删掉了负面词里的「负面画师反推词」（如 \`0.4::artist:nameo...::\` 这类专门用来排斥二次元/平涂、把画面拉向厚涂/写实的核心定型词）；
   - 把原本在前置词的画风/材质/皮肤词挪到了后置词，或凭空新增了大量 \`cinematic lighting / realistic skin texture / smooth skin / pale skin\` 破坏了原有质感平衡；
   - 删掉了负面词中原本压制漫画网点、平涂、涂鸦或重复强化的词，导致画风回弹成默认二次元；
   - 过度削弱核心画师权重，或误改了原本起化学反应的标签顺序/括号强度。
4. **保真迭代原则**：给出新一版修订方案时，务必**以左侧原版为底稿做最小外科手术式修改**——把造成画风跑偏的误改全部恢复原样，只精准动导致用户原始问题（如语法错/性别偏置/特定崩坏）的那极少数标签！

必须严格只输出一个合法 JSON 对象（不要在 JSON 外输出解释；请保持内部思考简短直接），格式如下：
{
  "analysis": "用大白话详细回答用户的追问（3~10句）：1) 先逐组或综合描述左图与右图的画面/画风差别；2) 明确点名具体是哪几个标签的差异/删改造成了画风变化或波动，并解释它们在 NovelAI 里的真实作用；3) 给出明确的取舍建议或在解决原问题基础上保住原画风的方案。",
  "causeTags": ["关键元凶改动1（简短中文+原标签）", "关键元凶改动2"],
  "summary": "1句话总结本次核心结论或修订思路",
  "hasPatch": true,
  "fixedPrompt": "新一轮保真修订后的完整前置画风词（英文逗号分隔；若无需改动可与左侧原版一致）",
  "fixedPromptEnd": "新一轮保真修订后的完整后置补充词（英文逗号分隔；原版为空且不需要时请留空）",
  "negativePrompt": "新一轮保真修订后的完整负面提示词（英文逗号分隔；务必保留对画风起反推定型作用的词）"
}`;

  const seedDesc =
    rawPairs.length > 1
      ? rawPairs
          .map((p, idx) => {
            const parts = [`种子 ${p.seed || '未知'}`];
            if (p.dimLabel) parts.push(`维度:${p.dimLabel}`);
            if (p.verdict) parts.push(`用户评价:${p.verdict}`);
            if (p.testPrompt) parts.push(`测试词:${p.testPrompt}`);
            return `${p.label || `第 ${idx + 1} 组`}(${parts.join(' · ')})`;
          })
          .join('；')
      : rawPairs[0]
        ? `${rawPairs[0].label || '第 1 组'}(种子 ${rawPairs[0].seed || seed || '未知'}${rawPairs[0].dimLabel ? ` · 维度:${rawPairs[0].dimLabel}` : ''}${rawPairs[0].verdict ? ` · 用户评价:${rawPairs[0].verdict}` : ''})`
        : seed
          ? String(seed)
          : '';

  const contextBlock = [
    `画风名称：${styleName}`,
    `左侧标签：${leftLabel} ｜ 右侧标签：${rightLabel}`,
    `当前对比范围：${scopeDesc}`,
    testPrompt ? `试画测试主体词：${testPrompt}` : '',
    seedDesc ? `本次附带对比组、测试维度与用户评价：${seedDesc}` : '',
    initialRootCause ? `上一轮诊断结论：${initialRootCause}` : '',
    initialSummary ? `上一轮整理摘要：${initialSummary}` : '',
    `\n=== 左侧（${leftLabel}）完整词条 ===`,
    `前置词：${lp.fixedPrompt || '(空)'}`,
    `后置词：${lp.fixedPromptEnd || '(空)'}`,
    `负面词：${lp.negativePrompt || '(空)'}`,
    `\n=== 右侧（${rightLabel}）当前完整词条 ===`,
    `前置词：${rp.fixedPrompt || '(空)'}`,
    `后置词：${rp.fixedPromptEnd || '(空)'}`,
    `负面词：${rp.negativePrompt || '(空)'}`,
    `\n=== 左右精确删改清单 ===`,
    diffSummary,
  ]
    .filter(Boolean)
    .join('\n');

  // 准备多模态图片（支持一次附带多组对比图，按图片总张数自适应压缩以控制请求体积）
  const preparedPairs = [];
  let totalImages = 0;
  if (attachImages && rawPairs.length > 0) {
    const rawImageCount = rawPairs.reduce(
      (sum, p) => sum + (p.leftImageSrc ? 1 : 0) + (p.rightImageSrc ? 1 : 0),
      0
    );
    const compressOpt =
      rawImageCount >= 6
        ? { maxSide: 576, quality: 0.76 }
        : rawImageCount >= 3
          ? { maxSide: 672, quality: 0.8 }
          : { maxSide: 768, quality: 0.85 };

    for (let i = 0; i < rawPairs.length; i++) {
      const p = rawPairs[i];
      const leftDataUrl = p.leftImageSrc
        ? await prepareVisionImageDataUrl(p.leftImageSrc, compressOpt)
        : '';
      const rightDataUrl = p.rightImageSrc
        ? await prepareVisionImageDataUrl(p.rightImageSrc, compressOpt)
        : '';
      if (leftDataUrl || rightDataUrl) {
        if (leftDataUrl) totalImages++;
        if (rightDataUrl) totalImages++;
        preparedPairs.push({
          label: p.label || `第 ${i + 1} 组`,
          seed: p.seed || 0,
          dimLabel: String(p.dimLabel || '').trim(),
          verdict: String(p.verdict || '').trim(),
          testPrompt: String(p.testPrompt || '').trim(),
          testPromptZh: String(p.testPromptZh || '').trim(),
          leftDataUrl,
          rightDataUrl,
        });
      }
    }
  }
  const hasImages = totalImages > 0;

  const messages = [{ role: 'system', content: sysPrompt }];

  // 附加历史追问上下文（最多保留最近 6 轮，自动跳过 API 异常报错气泡，防止污染上下文）
  const rawHistory = Array.isArray(history) ? history.slice(-12) : [];
  const cleanHistory = [];
  for (let i = 0; i < rawHistory.length; i++) {
    const h = rawHistory[i];
    if (!h) continue;
    if (h.role === 'assistant' && (h.isApiError || looksLikeApiErrorText(h.analysis))) {
      // 如果上一条是对应的用户提问且后面跟的是报错气泡，避免孤立错误问答污染上下文
      if (cleanHistory.length > 0 && cleanHistory[cleanHistory.length - 1].role === 'user') {
        cleanHistory.pop();
      }
      continue;
    }
    cleanHistory.push(h);
  }

  if (cleanHistory.length > 0) {
    messages.push({
      role: 'user',
      content: `以下是当前画风预设与前后版本的基准信息：\n${contextBlock}`,
    });
    messages.push({
      role: 'assistant',
      content: '已了解左右版本的完整词条与删改差异，请发送你的追问。',
    });
    for (const h of cleanHistory) {
      if (h.role === 'user' && h.text) {
        messages.push({ role: 'user', content: String(h.text) });
      } else if (h.role === 'assistant' && (h.analysis || h.summary)) {
        messages.push({
          role: 'assistant',
          content: JSON.stringify({
            analysis: h.analysis || '',
            summary: h.summary || '',
            fixedPrompt: h.fixedPrompt ?? '',
            fixedPromptEnd: h.fixedPromptEnd ?? '',
            negativePrompt: h.negativePrompt ?? '',
          }),
        });
      }
    }
  }

  const finalTextPrompt =
    cleanHistory.length > 0
      ? `【最新一次对比基准与删改清单】\n${contextBlock}\n\n【用户追问】\n${q}`
      : `${contextBlock}\n\n【用户追问】\n${q}`;

  if (hasImages) {
    const contentParts = [{ type: 'text', text: finalTextPrompt }];
    let imgNo = 0;
    const multiPair = preparedPairs.length > 1;
    for (const p of preparedPairs) {
      const metaBits = [];
      if (multiPair) metaBits.push(`${p.label}${p.seed ? `·种子${p.seed}` : ''}`);
      if (p.dimLabel) metaBits.push(p.dimLabel);
      if (p.verdict) metaBits.push(`用户评价:${p.verdict}`);
      const grpPrefix = metaBits.length > 0 ? `${metaBits.join(' · ')} · ` : '';
      const promptNote = p.testPrompt
        ? `（测试词：${p.testPrompt}${p.testPromptZh ? ` / ${p.testPromptZh}` : ''}）`
        : '';
      if (p.leftDataUrl) {
        imgNo++;
        contentParts.push({
          type: 'text',
          text: `【图 ${imgNo}（${grpPrefix}左侧：${leftLabel}）${promptNote}】`,
        });
        contentParts.push({ type: 'image_url', image_url: { url: p.leftDataUrl } });
      }
      if (p.rightDataUrl) {
        imgNo++;
        contentParts.push({
          type: 'text',
          text: `【图 ${imgNo}（${grpPrefix}右侧：${rightLabel}）${promptNote}】`,
        });
        contentParts.push({ type: 'image_url', image_url: { url: p.rightDataUrl } });
      }
    }
    messages.push({ role: 'user', content: contentParts });
  } else {
    messages.push({ role: 'user', content: finalTextPrompt });
  }

  const maxTokens = Math.max(Number(cfg?.assistant?.maxTokens) || 0, 8192);
  let raw = '';
  let usedImages = hasImages;
  let fallbackTextOnly = false;

  try {
    raw = await callAssistantChat(messages, cfg, { maxTokens });
  } catch (err) {
    if (hasImages && isVisionUnsupportedError(err)) {
      usedImages = false;
      fallbackTextOnly = true;
      raw = await callAssistantChat(stripImagesFromMessages(messages), cfg, { maxTokens });
    } else {
      throw err;
    }
  }

  const parsed = extractJsonBlock(raw);
  if (!parsed || typeof parsed !== 'object') {
    const cleanText = String(raw || '')
      .replace(/<(?:think|thinking|thought)>[\s\S]*?<\/(?:think|thinking|thought)>/gi, '')
      .trim();
    const isApiError = looksLikeApiErrorText(cleanText);
    return {
      analysis: cleanText || '副 AI 已回复但未能解析结构化内容。',
      causeTags: [],
      summary: '',
      hasPatch: false,
      isApiError,
      fixedPrompt: String(rp.fixedPrompt || ''),
      fixedPromptEnd: String(rp.fixedPromptEnd || ''),
      negativePrompt: String(rp.negativePrompt || ''),
      usedImages: isApiError ? false : usedImages,
      fallbackTextOnly,
      attachedPairCount: preparedPairs.length,
      attachedImageCount: totalImages,
      provider: getAssistantProvider(cfg),
      model: getActiveAssistantModel(cfg),
    };
  }

  const nextPos = typeof parsed.fixedPrompt === 'string' ? parsed.fixedPrompt.trim() : String(rp.fixedPrompt || '');
  const nextEnd =
    typeof parsed.fixedPromptEnd === 'string' ? parsed.fixedPromptEnd.trim() : String(rp.fixedPromptEnd || '');
  const nextNeg =
    typeof parsed.negativePrompt === 'string' ? parsed.negativePrompt.trim() : String(rp.negativePrompt || '');
  const patchDiffers =
    nextPos !== String(rp.fixedPrompt || '').trim() ||
    nextEnd !== String(rp.fixedPromptEnd || '').trim() ||
    nextNeg !== String(rp.negativePrompt || '').trim();

  return {
    analysis: String(parsed.analysis || parsed.rootCause || parsed.summary || '已完成对比原因分析').trim(),
    causeTags: Array.isArray(parsed.causeTags)
      ? parsed.causeTags.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 8)
      : [],
    summary: String(parsed.summary || '').trim(),
    hasPatch: parsed.hasPatch !== false && (patchDiffers || typeof parsed.fixedPrompt === 'string'),
    isApiError: false,
    fixedPrompt: nextPos,
    fixedPromptEnd: nextEnd,
    negativePrompt: nextNeg,
    usedImages,
    fallbackTextOnly,
    attachedPairCount: preparedPairs.length,
    attachedImageCount: totalImages,
    provider: getAssistantProvider(cfg),
    model: getActiveAssistantModel(cfg),
  };
}

/**
 * 根据用户的中文想法，调用当前已配置的「副 AI」批量生成 N 组具体、差异化的 NovelAI 英文测试提示词及中文对照
 * - 仅在用户主动点击「副 AI 生成测试组」时调用，不走任何额外第三方接口
 */
export async function generateAuditTestScenesWithAI(chineseIdea, count = 4, cfg = getConfig()) {
  const idea = String(chineseIdea || '').trim();
  const n = Math.max(1, Math.min(6, Math.floor(Number(count) || 4)));

  const sysPrompt = `你是精通 NovelAI V4/V4.5 英文 Danbooru Tag 的试画场景设计师。
用户正在测试对比画风预设的画风还原度、构图准确度与人物/动作/光影控制力，需要你生成 ${n} 组**彼此明显不同、画面要素非常具体**的英文测试提示词（仅包含主体人物、性别人数、外貌发色瞳色、服装细节、具体手部/肢体动作、道具、景别、具体场景与光影氛围，**严禁混入任何画风词、画师词或 masterpiece / best quality 等画质词**，以免干扰画风预设对比）。

要求：
1. 每组英文提示词用英文逗号分隔，包含 8~15 个清晰具体的 NovelAI / Danbooru 常用英文标签（如人物数量 1girl / 1boy / 1girl, 1boy、具体发色瞳色、服装、动作、道具、场景、光线、景别 upper body / cowboy shot 等）。
2. 如果用户指定了想测的方向（如“男女双人互动”、“古风长发男生”、“雨夜和阳光对比”等），务必紧扣用户需求并在 ${n} 组间拉开姿势、构图、光线与场景变化；如果用户未写具体方向，则均衡覆盖单女、单男、1女1男双人互动与不同光线场景。
3. 每组同时给出简洁准确、逐要素对应的中文翻译（zh），方便用户对照出图检查准确度。
4. 严格只输出一个合法 JSON 对象，禁止输出任何多余解释：
{
  "scenes": [
    {
      "prompt": "1girl, long silver hair, blue eyes, white collared shirt, holding an open book, sunlit cafe window, upper body, gentle smile",
      "zh": "1名女孩，长银发，蓝眼，白翻领衬衫，手捧打开的书，阳光咖啡馆窗边，上半身，温柔微笑"
    }
  ]
}`;

  const userMsg = idea
    ? `请根据以下中文需求，为我生成 ${n} 组彼此不同的具体测试提示词与中文对照：\n${idea}`
    : `请为我生成 ${n} 组彼此不同、适合检验画风预设准确度与稳定性的具体测试提示词与中文对照（涵盖人物性别、服装、动作手部、光影与场景）。`;

  const maxTokens = Math.max(Number(cfg?.assistant?.maxTokens) || 0, 4096);
  const raw = await callAssistantChat(
    [
      { role: 'system', content: sysPrompt },
      { role: 'user', content: userMsg },
    ],
    cfg,
    { maxTokens }
  );

  const rawClean = String(raw || '').trim();
  if (looksLikeApiErrorText(rawClean)) {
    throw new Error(rawClean);
  }

  const parsed = extractJsonBlock(raw);
  const arr = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.scenes)
      ? parsed.scenes
      : Array.isArray(parsed?.items)
        ? parsed.items
        : null;

  if (!arr || arr.length === 0) {
    throw new Error('副 AI 未能返回有效的测试词队列，请点击重试');
  }

  const scenes = arr
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const prompt = String(item.prompt || item.en || item.tags || '').trim();
      const zh = String(item.zh || item.cn || item.desc || item.translation || '').trim();
      if (!prompt) return null;
      return { prompt, zh };
    })
    .filter(Boolean)
    .slice(0, n);

  if (scenes.length === 0) {
    throw new Error('副 AI 生成的测试词为空，请点击重试');
  }

  return {
    scenes,
    provider: getAssistantProvider(cfg),
    model: getActiveAssistantModel(cfg),
  };
}


