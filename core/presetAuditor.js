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
import { callAssistantChat, getActiveAssistantModel, getAssistantProvider } from './assistant.js';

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
 * 按顶层逗号切分提示词，同时保护 `weight::...::` 块内部不被拆碎
 */
export function splitPromptTokensPreserveWeights(rawText) {
  const working = String(rawText || '');
  if (!working.trim()) return [];
  const parts = [];
  let buf = '';
  let inWeightBlock = false;
  for (let i = 0; i < working.length; i++) {
    if (working[i] === ':' && working[i + 1] === ':') {
      buf += '::';
      i++;
      inWeightBlock = !inWeightBlock;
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
 * 提取一段提示词中所有有效标签原子
 */
export function extractTagAtoms(text) {
  const segs = splitPromptSegments(text);
  const atoms = [];
  for (const seg of segs) {
    const atom = normalizeTagAtom(seg);
    if (atom) atoms.push({ raw: seg, norm: atom });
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

function checkNaiWeightSyntax(text) {
  const s = String(text || '');
  const issues = [];
  const matches = s.match(/::/g);
  const count = matches ? matches.length : 0;
  if (count % 2 !== 0) {
    issues.push({
      severity: 'error',
      code: 'weight_syntax',
      detail: `检测到奇数个权重分隔符 "::"（共 ${count} 处），缺少闭合 "::" 会导致后续全部提示词被错误加权`,
    });
  }

  // 检测极端数值权重（|weight| >= 3，NAI V4/V4.5/V5 正常推荐 0.5 ~ 2.0）
  const extremeHits = [];
  const weightPrefixRe = /(?:^|[,\s\n])(-?\d+(?:\.\d+)?)::\s*([^,:]{1,42})/g;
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
      detail: `包含 ${extremeHits.length} 处过高/过激数值权重（|权重| ≥ 3）：${sample}${extremeHits.length > 4 ? ' 等' : ''}。NAI 权重过高极易碾压正文人物/剧情词，引发性别错乱、过拟合或崩图（通常建议控制在 0.5~2.0 内）`,
    });
  }

  // 检测 SD/WebUI 风格 (tag:1.25) 提示
  const sdWeights = s.match(/\([^()]+:\s*-?\d+(?:\.\d+)?\)/g);
  if (sdWeights && sdWeights.length > 0) {
    const sample = sdWeights.slice(0, 2).join('、');
    issues.push({
      severity: 'warn',
      code: 'sd_weight_hint',
      detail: `包含 SD 风格权重语法 ${sample}（NovelAI 推荐使用 {tag} 或 1.2::tag::）`,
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
      });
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
 * 清洗单段提示词（去首尾残留引号 + 全角标点转半角 + 规范 Artist: + 去多余空逗号 + 顺序去重）
 */
function cleanPromptField(rawText, externalSeenPos = null) {
  const orig = String(rawText || '');
  if (!orig.trim()) {
    return { text: '', changed: false, removedDupes: 0, fixedPunct: false, strippedQuotes: false, fixedArtistCase: false };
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

  // 按逗号切分时跟踪是否正处于 `weight::...::` 块内部，块内部不乱拆以保护权重结构
  const parts = [];
  let buf = '';
  let inWeightBlock = false;
  for (let i = 0; i < working.length; i++) {
    if (working[i] === ':' && working[i + 1] === ':') {
      buf += '::';
      i++;
      inWeightBlock = !inWeightBlock;
      continue;
    }
    const ch = working[i];
    if ((ch === ',' || ch === '\n' || ch === '\r') && !inWeightBlock) {
      parts.push(buf);
      buf = '';
    } else {
      buf += ch;
    }
  }
  if (buf) parts.push(buf);

  const seen = externalSeenPos || new Set();
  const kept = [];
  let removedDupes = 0;

  for (const part of parts) {
    const trimmed = part.trim().replace(/\s+/g, ' ');
    if (!trimmed) continue;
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
  return { text: cleaned, changed, removedDupes, fixedPunct, strippedQuotes, fixedArtistCase, fixedYearSpace };
}

/**
 * 对单套画风预设执行纯本地安全无损清洗（不改动原对象，返回预览结果）
 */
export function localCleanStylePreset(preset) {
  const p = preset && typeof preset === 'object' ? preset : {};
  const sharedPosSeen = new Set();
  const rPre = cleanPromptField(p.fixedPrompt || '', sharedPosSeen);
  const rEnd = cleanPromptField(p.fixedPromptEnd || '', sharedPosSeen);
  const rNeg = cleanPromptField(p.negativePrompt || '', new Set());

  const changes = [];
  if (rPre.strippedQuotes || rEnd.strippedQuotes || rNeg.strippedQuotes) changes.push('移除首尾残留引号');
  if (rPre.fixedPunct || rEnd.fixedPunct || rNeg.fixedPunct) changes.push('全角标点转半角英文');
  if (rPre.fixedArtistCase || rEnd.fixedArtistCase || rNeg.fixedArtistCase) changes.push('规范 Artist: 小写');
  if (rPre.fixedYearSpace || rEnd.fixedYearSpace || rNeg.fixedYearSpace) changes.push('规范年份空格');
  const totalDupes = rPre.removedDupes + rEnd.removedDupes + rNeg.removedDupes;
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
3. **整理与提纯**：在尽量保留用户原本想要的画风质感前提下，压低极端权重到合理区间（通常 0.5~2.0）、去除重复词、剔除会带偏性别/人数/角色外貌的污染词，给出干净好用的前置词、后置词与负面词。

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

  return {
    reply: String(reply || '').trim(),
    provider: getAssistantProvider(cfg),
    model: getActiveAssistantModel(cfg),
  };
}
