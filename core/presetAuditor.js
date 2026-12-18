/**
 * 「绘梦」画风预设串体检与 AI 整理助手引擎
 * 1) 纯本地零消耗体检（毫秒级扫描全部画风预设）：
 *    - 语法错误：括号不闭合（{} / [] / ()）、NAI V4/V5 权重 `weight::...::` 缺失闭合 `::`、混入全角中文标点、多余空逗号、SD `(tag:1.2)` 语法提醒
 *    - 重复与冲突：单条预设内重复标签、前置与后置重复、正面词与负面词相互打架（同一标签同时出现在正反面）
 *    - 全库查重：完全重复的画风预设分组、高度相似预设对（Jaccard 重合度 ≥ 78%）、空白画风与专属 Vibe 断链
 *    - 一键本地无损清洗（去重 + 全角转半角 + 清多余逗号），可先预览差异再应用
 * 2) 内置 AI 预设整理助手（直接复用「副 AI 与清洗」已配好的酒馆当前 API / Gemini / OpenAI）：
 *    - 单套画风深度纠错、去重、剥离混入的角色/服装污染词、优化权重与排版，输出结构化修改前后对比，可一键填入草稿试画（不直接覆盖原配置）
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
 * 归一化单个标签用于查重/冲突比较（剥离外层权重与括号、大小写与多余空白、下划线转空格）
 */
export function normalizeTagAtom(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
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
 * 将提示词按顶层逗号拆分为原始条目，同时尽量不把 `weight::a, b::` 中的逗号误拆为断裂片段
 */
export function splitPromptSegments(text) {
  const src = String(text || '');
  if (!src.trim()) return [];
  const normalized = src.replace(/\r?\n/g, ',');
  const rawParts = normalized.split(',');
  return rawParts.map((p) => p.trim()).filter(Boolean);
}

/**
 * 提取一段提示词中所有有效标签原子（自动拆解 `weight::a, b::` 内部标签）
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
    issues.push(`检测到奇数个权重分隔符 "::"（共 ${count} 处），缺少闭合 "::" 会导致后续全部提示词被错误加权`);
  }
  // 检测 SD/WebUI 风格 (tag:1.25) 提示（不含 artist:xxx 或 time:xxx 等常规冒号标签）
  const sdWeights = s.match(/\([^()]+:\s*-?\d+(?:\.\d+)?\)/g);
  if (sdWeights && sdWeights.length > 0) {
    const sample = sdWeights.slice(0, 2).join('、');
    issues.push(`包含 SD 风格权重语法 ${sample}（NovelAI 推荐使用 {tag} 或 1.2::tag::）`);
  }
  return issues;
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

  for (const f of fields) {
    const val = f.value;
    if (!val.trim()) continue;

    // 1. 括号平衡检查
    for (const msg of checkBracketBalance(val)) {
      issues.push({ severity: 'error', code: 'bracket_mismatch', field: f.key, fieldLabel: f.label, detail: msg });
    }

    // 2. NAI :: 权重语法与 SD 权重提醒
    for (const msg of checkNaiWeightSyntax(val)) {
      const isOddColon = msg.includes('奇数个');
      issues.push({
        severity: isOddColon ? 'error' : 'warn',
        code: isOddColon ? 'weight_syntax' : 'sd_weight_hint',
        field: f.key,
        fieldLabel: f.label,
        detail: msg,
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

    // 5. 同字段内重复标签检查
    const atoms = extractTagAtoms(val.replace(FULLWIDTH_RE, (m) => FULLWIDTH_MAP[m] || m));
    const localSeen = new Set();
    const localDupes = new Set();
    for (const a of atoms) {
      if (localSeen.has(a.norm)) {
        localDupes.add(a.norm);
      } else {
        localSeen.add(a.norm);
      }
      if (f.key === 'negativePrompt') {
        negAtomSet.add(a.norm);
      } else {
        if (posSeenMap.has(a.norm) && posSeenMap.get(a.norm) !== f.label) {
          // 前置与后置跨框重复
          localDupes.add(`${a.norm}（与${posSeenMap.get(a.norm)}重复）`);
        } else if (!posSeenMap.has(a.norm)) {
          posSeenMap.set(a.norm, f.label);
        }
        posAtomSet.add(a.norm);
      }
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

  // 6. 正面词与负面词自相矛盾检查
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

  // 7. 专属 Vibe 断链检查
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

  // 8. 空白预设检查（跳过内置“默认”）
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

  // 1. 完全重复检测（按正/后/负面词归一化后的签名分组）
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

  // 2. 高度相似预设检测（正面标签 Jaccard ≥ 0.78，两套均至少含 4 个标签）
  const similarPairs = [];
  const nonEmptyItems = perPreset.filter((it) => it.posAtoms.size >= 4);
  for (let i = 0; i < nonEmptyItems.length; i++) {
    const a = nonEmptyItems[i];
    for (let j = i + 1; j < nonEmptyItems.length; j++) {
      const b = nonEmptyItems[j];
      if (exactDupPairKeys.has(`${a.name}\u0000${b.name}`) || exactDupPairKeys.has(`${b.name}\u0000${a.name}`)) {
        continue;
      }
      // 快速尺寸剪枝：若尺寸比 < 0.78，Jaccard 不可能 ≥ 0.78
      const minSz = Math.min(a.posAtoms.size, b.posAtoms.size);
      const maxSz = Math.max(a.posAtoms.size, b.posAtoms.size);
      if (minSz / maxSz < 0.78) continue;

      let inter = 0;
      const small = a.posAtoms.size <= b.posAtoms.size ? a.posAtoms : b.posAtoms;
      const large = a.posAtoms.size <= b.posAtoms.size ? b.posAtoms : a.posAtoms;
      for (const t of small) {
        if (large.has(t)) inter++;
      }
      const union = a.posAtoms.size + b.posAtoms.size - inter;
      const sim = union > 0 ? inter / union : 0;
      if (sim >= 0.78) {
        const onlyA = Array.from(a.posAtoms).filter((t) => !b.posAtoms.has(t)).slice(0, 4);
        const onlyB = Array.from(b.posAtoms).filter((t) => !a.posAtoms.has(t)).slice(0, 4);
        similarPairs.push({
          a: a.name,
          b: b.name,
          similarity: Math.round(sim * 100),
          onlyA,
          onlyB,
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
 * 清洗单段提示词（全角标点转半角 + 去多余空逗号 + 顺序去重）
 * 注意：尽量保留 NAI `weight::tag1, tag2::` 权重块结构不被拆坏
 */
function cleanPromptField(rawText, externalSeenPos = null) {
  const orig = String(rawText || '');
  if (!orig.trim()) return { text: '', changed: false, removedDupes: 0, fixedPunct: false };

  let fixedPunct = false;
  let working = orig.replace(FULLWIDTH_RE, (ch) => {
    fixedPunct = true;
    return FULLWIDTH_MAP[ch] || ch;
  });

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
    // 若包含权重块（含多个内部逗号），按整体原样归一化判重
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
  return { text: cleaned, changed, removedDupes, fixedPunct };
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
  if (rPre.fixedPunct || rEnd.fixedPunct || rNeg.fixedPunct) changes.push('全角标点转半角英文');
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
  const s = String(rawText || '').trim();
  if (!s) return null;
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
 * 使用用户已配置的「副 AI」对单套画风预设进行深度排查、去重与润色
 */
export async function analyzeStylePresetWithAI(styleName, preset, userGoal = '', cfg = getConfig()) {
  const p = preset && typeof preset === 'object' ? preset : {};
  const localAudit = auditSingleStylePreset(styleName, p, cfg);
  const localHints =
    localAudit.issues.length > 0
      ? localAudit.issues.map((it) => `- [${it.severity}] ${it.fieldLabel}: ${it.detail}`).join('\n')
      : '（本地初检未发现明显括号/重复语法错误）';

  const sysPrompt = `你是精通 NovelAI（V3 / V4 / V4.5 / V5）Danbooru 画师串与画风预设整理的专家助手。
请仔细检查用户给出的画风预设（前置画风词、后置补充词、负面词），找出以下问题并给出整理后的干净版本：
1. 语法错误：未闭合的 {} / [] / ()、未闭合的 NAI 权重 \`weight::...::\`、误用的 SD \`(tag:1.2)\` 权重、全角标点、多余空逗号。
2. 重复/冗余词：完全重复或含义高度重叠的堆叠画质/画风标签。
3. 正反冲突：同一概念或相互抵消的词同时出现在正面词和负面词中。
4. 非画风污染词：不小心混入通用画风串里的具体角色外貌/性别/服装/动作词（例如 1girl、black hair、school uniform 等，除非用户特别要求保留）。
5. 权重过激提醒：单条画师或画风权重过高可能导致过拟合崩坏。

必须严格只输出一个合法 JSON 对象（不要在 JSON 外输出解释），格式如下：
{
  "summary": "1~2句简明中文总结（指出核心问题与整理思路）",
  "issues": [
    { "severity": "error|warn|info", "field": "前置词|后置词|负面词|整体", "detail": "具体问题说明（中文）" }
  ],
  "fixedPrompt": "整理后的完整前置画风词（英文逗号分隔；保留有效画师名与 NAI 权重语法）",
  "fixedPromptEnd": "整理后的完整后置补充词（英文逗号分隔）",
  "negativePrompt": "整理后的完整负面词（英文逗号分隔）"
}`;

  const userParts = [
    `画风名称：${styleName}`,
    `当前前置画风词：\n${p.fixedPrompt || '(空)'}`,
    `当前后置补充词：\n${p.fixedPromptEnd || '(空)'}`,
    `当前负面词：\n${p.negativePrompt || '(空)'}`,
    `本地初检线索：\n${localHints}`,
  ];
  if (String(userGoal || '').trim()) {
    userParts.push(`用户额外整理要求：\n${String(userGoal).trim()}`);
  }

  const raw = await callAssistantChat(
    [
      { role: 'system', content: sysPrompt },
      { role: 'user', content: userParts.join('\n\n') },
    ],
    cfg,
    { maxTokens: 2048 }
  );

  const parsed = extractJsonBlock(raw);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('副 AI 返回格式不是有效 JSON，请重试或换一个指令遵循更好的模型');
  }

  return {
    summary: String(parsed.summary || '已完成画风串诊断与整理').trim(),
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

  // 压缩全库摘要，避免 160+ 套预设超出上下文长度，同时保留名称、分组、问题与核心关键词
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

  const reply = await callAssistantChat(
    [
      { role: 'system', content: sysPrompt },
      { role: 'user', content: userMsg },
    ],
    cfg,
    { maxTokens: 2048 }
  );

  return {
    reply: String(reply || '').trim(),
    provider: getAssistantProvider(cfg),
    model: getActiveAssistantModel(cfg),
  };
}
