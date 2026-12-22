/**
 * 「绘梦」角色与换装引擎 + 三重触发 + NAI v4/v4.5/v5 分角色防串色解析
 * - 角色卡片 + 专属衣柜（外貌、负面词、多套服装、角色参考图绑定）
 * - 三重触发机制（同层 & 非同层通用）：
 *   1) 精准语法：$角色名$ 展开为外貌+当前所穿服装；$角色名:服装名$ 展开为外貌+指定服装
 *   2) 可选「自动匹配名字」：不带 $ 时直接出现已启用角色名/别名也自动展开
 *   3) 可选「正文自动感应」：主 AI 忘写角色名时，扫描清洗后的楼层正文命中已启用角色，自动补入外貌/服装与绑定参考图
 * - NAI v4 / v4.5 / v5 分角色防串色解析（Scene Composition / Character N Prompt / centers / Character N UC）
 */

import { getConfig } from './config.js';
import { cleanTextForAssistant } from './cleaner.js';

export const NO_OUTFIT_LOCK_ID = '__NONE__';

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function createCharacterItem(partial = {}) {
  const id = partial.id || `char_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const defaultOutfitId = `outfit_${Date.now()}_0`;
  const outfits =
    Array.isArray(partial.outfits) && partial.outfits.length > 0
      ? partial.outfits.map((o, i) => ({
          id: o.id || `outfit_${Date.now()}_${i}`,
          name: String(o.name || `服装 ${i + 1}`),
          prompt: String(o.prompt || ''),
        }))
      : [{ id: defaultOutfitId, name: '日常服', prompt: '' }];

  const hasNonEmptyFirstOutfit = outfits.some((o) => o.prompt && o.prompt.trim());
  let activeOutfitId = NO_OUTFIT_LOCK_ID;
  if (partial.activeOutfitId === NO_OUTFIT_LOCK_ID) {
    activeOutfitId = NO_OUTFIT_LOCK_ID;
  } else if (partial.activeOutfitId && outfits.some((o) => o.id === partial.activeOutfitId)) {
    activeOutfitId = partial.activeOutfitId;
  } else if (hasNonEmptyFirstOutfit) {
    activeOutfitId = outfits[0].id;
  }

  return {
    id,
    name: String(partial.name || '新角色'),
    aliases: String(partial.aliases || ''),
    enabled: partial.enabled !== false,
    appearance: String(partial.appearance || ''),
    negativePrompt: String(partial.negativePrompt || ''),
    refImageId: String(partial.refImageId || ''),
    bindToCharRef: Boolean(partial.bindToCharRef),
    activeOutfitId,
    outfits,
  };
}

export function getCharacterAliasList(char) {
  const list = [];
  if (char.name && char.name.trim()) list.push(char.name.trim());
  if (char.aliases && typeof char.aliases === 'string') {
    for (const part of char.aliases.split(/[|｜,，/]/)) {
      const t = part.trim();
      if (t && !list.includes(t)) list.push(t);
    }
  }
  return list.sort((a, b) => b.length - a.length);
}

export function getActiveOutfit(char) {
  if (!char || char.activeOutfitId === NO_OUTFIT_LOCK_ID) return null;
  const outfits = Array.isArray(char.outfits) ? char.outfits : [];
  if (outfits.length === 0) return null;
  const found = outfits.find((o) => o.id === char.activeOutfitId);
  if (!found) return null;
  return found.prompt && found.prompt.trim() ? found : null;
}

function findOutfitByName(char, outfitName) {
  const outfits = Array.isArray(char.outfits) ? char.outfits : [];
  if (!outfitName) return getActiveOutfit(char);
  const needle = outfitName.trim().toLowerCase();
  if (needle === 'none' || needle === '无' || needle === '不锁') return null;
  return (
    outfits.find((o) => o.name.trim().toLowerCase() === needle) ||
    outfits.find((o) => o.name.trim().toLowerCase().includes(needle)) ||
    getActiveOutfit(char)
  );
}

function composeCharacterPrompt(char, outfit) {
  const parts = [];
  if (char.appearance && char.appearance.trim()) parts.push(char.appearance.trim());
  if (outfit && outfit.prompt && outfit.prompt.trim()) parts.push(outfit.prompt.trim());
  return parts.join(', ');
}

function findCharacterByToken(enabledChars, token) {
  const needle = String(token || '').trim().toLowerCase();
  if (!needle) return null;
  for (const ch of enabledChars) {
    const aliases = getCharacterAliasList(ch);
    if (aliases.some((a) => a.toLowerCase() === needle)) {
      return ch;
    }
  }
  return null;
}

/**
 * 预判一段正文里是否出现了已启用的角色（用于非同层副 AI 生成前精准告知出场名单）
 */
export function detectCharactersInText(text, cfg = getConfig()) {
  const charCfg = cfg.characters || {};
  const enabledChars = (charCfg.items || []).filter((c) => c && c.enabled !== false);
  if (!charCfg.enabled || enabledChars.length === 0 || !text) return [];

  const cleaned = cleanTextForAssistant(String(text), cfg);
  if (!cleaned) return [];

  const hits = [];
  for (const char of enabledChars) {
    const aliases = getCharacterAliasList(char);
    const matchedAlias = aliases.find((alias) => {
      const isAscii = /^[a-z0-9_\s-]+$/i.test(alias);
      const re = isAscii
        ? new RegExp(`\\b${escapeRegExp(alias)}\\b`, 'i')
        : new RegExp(escapeRegExp(alias));
      return re.test(cleaned);
    });
    if (matchedAlias) {
      const activeOutfit = getActiveOutfit(char);
      hits.push({
        char,
        matchedAlias,
        hasLockedOutfit: Boolean(activeOutfit && activeOutfit.prompt && activeOutfit.prompt.trim()),
        activeOutfit,
      });
    }
  }
  return hits;
}

// 仅覆盖发色/瞳色/发长基础特征，绝不触碰任何衣服、首饰、动作与表情
const HAIR_COLOR_RE =
  /^(?:blonde|black|brown|white|silver|grey|gray|red|pink|blue|dark blue|light blue|aqua|cyan|green|dark green|light green|purple|violet|lavender|orange|ginger|auburn|platinum|golden|multicolored|two-tone|gradient|streaked)\s+hair$/i;
const EYE_COLOR_RE =
  /^(?:blue|red|green|yellow|amber|golden|gold|brown|black|purple|violet|pink|orange|grey|gray|silver|white|aqua|cyan|teal|hazel|emerald|crimson|heterochromia)\s+eyes?$/i;
const HAIR_LENGTH_RE =
  /^(?:very long|absurdly long|long|medium|short|very short|shoulder-length|waist-length)\s+hair$/i;

// 常见 Danbooru 英文服装词（仅在角色「锁定了服装」时用于清理外部冲突衣服；故意排除首饰/眼镜/丝带等配饰）
const CLOTHING_TAG_RE =
  /^(?:(?:[a-z-]+\s+){0,3})?(?:shirt|t-shirt|tee|blouse|dress|gown|evening gown|sundress|skirt|miniskirt|pleated skirt|jeans|pants|trousers|slacks|shorts|hotpants|coat|trench coat|overcoat|jacket|blazer|hoodie|sweater|cardigan|pullover|turtleneck|vest|waistcoat|uniform|school uniform|serafuku|sailor uniform|suit|business suit|tuxedo|pajamas|nightgown|bathrobe|kimono|yukata|hanfu|cheongsam|qipao|bikini|swimsuit|one-piece swimsuit|lingerie|underwear|bra|panties|bodysuit|leotard|apron|cape|cloak|robe|tank top|crop top|tube top|camisole|tracksuit|sportswear|overalls|jumpsuit|romper|leggings|stockings|tights|pantyhose|thighhighs|kneehighs|socks|formal wear|casual wear|maid outfit|waitress outfit|nurse outfit|outfit|attire|clothes|clothing|top|bottoms)$/i;

function unwrapTokenText(rawInner, stripUnmatched) {
  const inner = String(rawInner || '').trim();
  if (!inner) return stripUnmatched ? '' : '';

  // 兼容旧版 JSON 宏 ${"name":"...",...}$：未命中或关闭角色库时直接清除，绝不漏给 NAI
  if (inner.startsWith('{') && inner.endsWith('}')) {
    return '';
  }

  const pipeIdx = inner.search(/[|｜]/);
  if (pipeIdx >= 0) {
    const fallbackPart = inner.slice(pipeIdx + 1).trim();
    return fallbackPart || '';
  }
  return stripUnmatched ? '' : '';
}

/**
 * 无论角色库是否启用，发给 NovelAI 前一律兜底剥离未处理的 $...$ 及漏写闭合 $ 的残片
 * 确保 NovelAI 永远不会收到非法 $、| 或 JSON 宏符号
 */
export function sanitizeUnresolvedCharacterSyntax(text) {
  if (!text || typeof text !== 'string') return '';
  let out = text;

  // 1) 成对 $...$（保留 | 后的兜底外貌，去掉 $名字| 与纯 $未知$）
  out = out.replace(/\$([^$\n]+?)\$/g, (_full, inner) => unwrapTokenText(inner, true));

  // 2) 容错：AI 漏写闭合 $ 的残片（例如 "$路人甲|short brown hair, cafe" 或 "$路人甲, cafe"）
  out = out.replace(/\$([^$,;\n)]+?)[|｜]([^$,;\n)]+)/g, (_full, _name, fallback) => fallback.trim());
  out = out.replace(/\$\{[^}\n]*\}?/g, '');
  out = out.replace(/\$[^$,;\n)]+/g, '');
  out = out.replace(/\$/g, '');

  return out
    .replace(/\(\s*,+/g, '(')
    .replace(/,\s*\)/g, ')')
    .replace(/,\s*,+/g, ', ')
    .replace(/;\s*,+/g, '; ')
    .replace(/,\s*;/g, ';')
    .replace(/^[\s,]+|[\s,]+$/g, '')
    .trim();
}

function collectTraitFlagsForSlots(chunkText, slotMetaMap) {
  let hasHairColor = false;
  let hasEyeColor = false;
  let hasHairLength = false;
  let hasLockedOutfit = false;

  const slotRe = /__HM_CHAR_SLOT_(\d+)__/g;
  let m;
  while ((m = slotRe.exec(chunkText)) !== null) {
    const meta = slotMetaMap[Number(m[1])];
    if (!meta) continue;
    if (meta.hasLockedOutfit) hasLockedOutfit = true;
    const tags = String(meta.char?.appearance || '')
      .split(',')
      .map((s) => s.trim().toLowerCase());
    for (const t of tags) {
      if (HAIR_COLOR_RE.test(t)) hasHairColor = true;
      if (EYE_COLOR_RE.test(t)) hasEyeColor = true;
      if (HAIR_LENGTH_RE.test(t)) hasHairLength = true;
    }
  }
  return { hasHairColor, hasEyeColor, hasHairLength, hasLockedOutfit };
}

function cleanSegmentConflicts(seg, flags) {
  if (!flags.hasHairColor && !flags.hasEyeColor && !flags.hasHairLength && !flags.hasLockedOutfit) {
    return seg;
  }
  return seg
    .split(',')
    .map((part) => part.trim())
    .filter((part) => {
      if (!part) return false;
      if (part.includes('__HM_CHAR_SLOT_')) return true;
      // 剥离 NAI 权重包装（如 0.4::white shirt:: 或 (white shirt)）后再判断类别
      const norm = part
        .replace(/^[0-9.]+\s*::\s*/, '')
        .replace(/\s*::$/, '')
        .replace(/^[{\[\(]+|[}\]\)]+$/g, '')
        .trim();
      if (flags.hasHairColor && HAIR_COLOR_RE.test(norm)) return false;
      if (flags.hasEyeColor && EYE_COLOR_RE.test(norm)) return false;
      if (flags.hasHairLength && HAIR_LENGTH_RE.test(norm)) return false;
      if (flags.hasLockedOutfit && CLOTHING_TAG_RE.test(norm)) return false;
      return true;
    })
    .join(', ');
}

/**
 * 智能分块冲突去重：
 * - 优先按 NAI 多角色语法（; 分段）或括号角色模板（(...) 分块）隔离去重，互不误伤另一位角色
 * - 没锁服装的角色只清冲突发色/瞳色/发长，绝不动衣服和首饰
 * - 锁了服装的角色才顺带清理本块内外部冲突服装词，绝不碰首饰/动作/表情
 */
function dedupeConflictingTraitsOutsidePlaceholders(text, slotMetaMap) {
  if (!text || !slotMetaMap || slotMetaMap.length === 0) return text;

  // 1) 兼容 NAI 分角色语法（Scene Composition: ...; Character 1 Prompt: ...;）
  if (text.includes(';')) {
    return text
      .split(';')
      .map((chunk) => {
        if (!chunk.includes('__HM_CHAR_SLOT_')) return chunk;
        const flags = collectTraitFlagsForSlots(chunk, slotMetaMap);
        const colonIdx = chunk.indexOf(':');
        if (colonIdx !== -1 && /(?:Character\s+\d+\s+Prompt|Scene Composition)/i.test(chunk.slice(0, colonIdx))) {
          return `${chunk.slice(0, colonIdx + 1)} ${cleanSegmentConflicts(chunk.slice(colonIdx + 1), flags)}`;
        }
        return cleanSegmentConflicts(chunk, flags);
      })
      .join('; ');
  }

  // 2) 兼容括号分角色模板，如：($林晚$, white shirt, blushing), ($男主$, black coat, smiling)
  if (/\([^()]*__HM_CHAR_SLOT_\d+__[^()]*\)/.test(text)) {
    return text.replace(/\(([^()]*__HM_CHAR_SLOT_\d+__[^()]*)\)/g, (_full, inner) => {
      const flags = collectTraitFlagsForSlots(inner, slotMetaMap);
      return `(${cleanSegmentConflicts(inner, flags)})`;
    });
  }

  // 3) 普通单段提示词
  const flags = collectTraitFlagsForSlots(text, slotMetaMap);
  return cleanSegmentConflicts(text, flags);
}

function parseDollarTokenInner(rawInner) {
  const inner = String(rawInner || '').trim();
  // 兼容旧版 JSON 宏 ${"name":"xiao hong","angle":"from front",...}$
  if (inner.startsWith('{') && inner.endsWith('}')) {
    try {
      const obj = JSON.parse(inner);
      if (obj && typeof obj.name === 'string') {
        return {
          namePart: obj.name.trim(),
          outfitPart: typeof obj.outfit === 'string' ? obj.outfit.trim() : '',
          fallbackPart: '',
          isLegacyJson: true,
        };
      }
    } catch {
      // JSON 解析失败时按普通未命中处理
    }
    return { namePart: '', outfitPart: '', fallbackPart: '', isLegacyJson: true };
  }

  // 拆分 | 兜底外貌（兼容中文 ｜）
  const pipeIdx = inner.search(/[|｜]/);
  const headPart = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
  const fallbackPart = (pipeIdx >= 0 ? inner.slice(pipeIdx + 1) : '').trim();

  // 拆分 : 服装名（兼容中文 ：）
  const colonIdx = headPart.search(/[:：]/);
  const namePart = (colonIdx >= 0 ? headPart.slice(0, colonIdx) : headPart).trim();
  const outfitPart = (colonIdx >= 0 ? headPart.slice(colonIdx + 1) : '').trim();

  return { namePart, outfitPart, fallbackPart, isLegacyJson: false };
}

/**
 * 角色展开（同层与非同层统一逻辑）
 * 支持：
 * - $角色名$（匹配主名或任意别名：中文名/英文名/拼音）
 * - $角色名:服装名$（指定衣柜服装）
 * - $角色名|兜底外貌$ 或 $角色名:服装名|兜底外貌$（命中用角色卡并丢弃兜底，未命中保留兜底外貌）
 * - 旧版 JSON 宏 ${"name":"角色名",...}$ 向下兼容
 * - 无论角色库开关如何，最终都会剥离残留 $ / | 符号，确保 NovelAI 只收到干净英文标签
 */
export function expandCharacterPrompts(rawPrompt, { messageText = '', cfg = getConfig() } = {}) {
  const charCfg = cfg.characters || {};
  const enabledChars = (charCfg.items || []).filter((c) => c && c.enabled !== false);
  const stripUnmatched = charCfg.stripUnmatchedTokens !== false;

  // 即使关闭角色库，也要兜底剥离 $名字|兜底$ / $未知$，绝不把 $ 或 | 漏给 NovelAI
  if (!charCfg.enabled) {
    return {
      prompt: sanitizeUnresolvedCharacterSyntax(String(rawPrompt || '')),
      matchedCharacters: [],
      characterNegatives: [],
      boundRefImageIds: [],
    };
  }

  let out = String(rawPrompt || '');
  const matchedMap = new Map(); // char.id -> { char, outfit, mode }
  const negatives = [];
  const boundRefIds = [];
  const slotValues = [];
  const slotMetaMap = [];

  const markMatched = (char, outfit, mode) => {
    if (!matchedMap.has(char.id)) {
      matchedMap.set(char.id, { char, outfit, mode });
      if (char.negativePrompt && char.negativePrompt.trim()) {
        negatives.push(char.negativePrompt.trim());
      }
      if (char.bindToCharRef && char.refImageId) {
        boundRefIds.push({
          imageId: char.refImageId,
          name: char.name,
          strength: 0.8,
          type: 'character',
          preferSameOutfit: false,
        });
      }
    }
  };

  const makeSlot = (expandedText, char, outfit) => {
    const idx = slotValues.length;
    slotValues.push(expandedText);
    slotMetaMap.push({
      char,
      hasLockedOutfit: Boolean(outfit && outfit.prompt && outfit.prompt.trim()),
    });
    return `__HM_CHAR_SLOT_${idx}__`;
  };

  // ① 精准语法：$角色名$、$角色名:服装名$、$角色名|兜底外貌$、兼容 ${"name":"..."}$
  out = out.replace(/\$([^$\n]+?)\$/g, (full, inner) => {
    const rawInner = String(inner || '').trim();
    if (!rawInner) return '';

    const { namePart, outfitPart, fallbackPart, isLegacyJson } = parseDollarTokenInner(rawInner);
    const char = namePart ? findCharacterByToken(enabledChars, namePart) : null;
    if (!char) {
      if (fallbackPart) return fallbackPart;
      if (isLegacyJson || stripUnmatched) return '';
      return full;
    }

    const outfit = findOutfitByName(char, outfitPart);
    markMatched(char, outfit, outfitPart ? 'exact-outfit' : 'exact');
    const expanded = composeCharacterPrompt(char, outfit);
    if (!expanded) {
      return fallbackPart || '';
    }
    return makeSlot(expanded, char, outfit);
  });

  // ② 可选「自动匹配名字」：不带 $ 时直接出现已启用角色名/别名
  if (charCfg.autoMatchNames !== false && enabledChars.length > 0) {
    for (const char of enabledChars) {
      if (matchedMap.has(char.id)) continue;
      const aliases = getCharacterAliasList(char);
      const outfit = getActiveOutfit(char);
      const expanded = composeCharacterPrompt(char, outfit);
      if (!expanded || aliases.length === 0) continue;

      for (const alias of aliases) {
        const isAscii = /^[a-z0-9_\s-]+$/i.test(alias);
        const re = isAscii
          ? new RegExp(`\\b${escapeRegExp(alias)}\\b`, 'gi')
          : new RegExp(escapeRegExp(alias), 'g');
        if (re.test(out)) {
          re.lastIndex = 0;
          let hitIdx = 0;
          out = out.replace(re, () => {
            hitIdx++;
            return hitIdx === 1 ? makeSlot(expanded, char, outfit) : '';
          });
          markMatched(char, outfit, 'auto-name');
          break;
        }
      }
    }
  }

  // ③ 可选「正文自动感应」：扫描清洗后的当前楼层正文，若命中角色但提示词没写，则自动补入
  if (charCfg.autoSenseFromText && messageText && enabledChars.length > 0) {
    const cleanedMsg = cleanTextForAssistant(messageText, cfg);
    const additions = [];
    for (const char of enabledChars) {
      if (matchedMap.has(char.id)) continue;
      const aliases = getCharacterAliasList(char);
      const hit = aliases.some((alias) => {
        const isAscii = /^[a-z0-9_\s-]+$/i.test(alias);
        const re = isAscii
          ? new RegExp(`\\b${escapeRegExp(alias)}\\b`, 'i')
          : new RegExp(escapeRegExp(alias));
        return re.test(cleanedMsg);
      });
      if (hit) {
        const outfit = getActiveOutfit(char);
        const expanded = composeCharacterPrompt(char, outfit);
        markMatched(char, outfit, 'auto-sense');
        if (expanded) additions.push(makeSlot(expanded, char, outfit));
      }
    }
    if (additions.length > 0) {
      out = out ? `${additions.join(', ')}, ${out}` : additions.join(', ');
    }
  }

  // ④ 可选「冲突词智能去重」：未锁服装仅清发色/瞳色/发长；锁定服装时同时清理本块内外部冲突服装词
  if (charCfg.dedupeConflictingTraits && slotMetaMap.length > 0) {
    out = dedupeConflictingTraitsOutsidePlaceholders(out, slotMetaMap);
  }

  // ⑤ 兜底剥离未闭合的 $ 或残留符号（在还原占位符前执行，保证角色卡自身内容完整）
  if (stripUnmatched) {
    out = sanitizeUnresolvedCharacterSyntax(out);
  }

  // 还原占位符为真实角色展开词
  out = out.replace(/__HM_CHAR_SLOT_(\d+)__/g, (_m, idxStr) => slotValues[Number(idxStr)] || '');

  return {
    prompt: out
      .replace(/\(\s*,+/g, '(')
      .replace(/,\s*\)/g, ')')
      .replace(/,\s*,+/g, ', ')
      .replace(/;\s*,+/g, '; ')
      .replace(/,\s*;/g, ';')
      .replace(/^[\s,]+|[\s,]+$/g, '')
      .trim(),
    matchedCharacters: Array.from(matchedMap.values()).map((x) => ({
      name: x.char.name,
      outfit: x.outfit?.name || '不锁服装',
      mode: x.mode,
    })),
    characterNegatives: negatives,
    boundRefImageIds: boundRefIds,
  };
}

/**
 * 一键生成大白话同层提示词规则，供用户直接粘贴进主 AI 预设
 */
export function buildInlinePromptRulesCopy(cfg = getConfig()) {
  const sTag = cfg.general?.startTag || 'image###';
  const eTag = cfg.general?.endTag || '###';
  const enabledChars = (cfg.characters?.items || []).filter((c) => c && c.enabled !== false);

  const charLines = enabledChars.slice(0, 8).map((c) => {
    const activeOutfit = getActiveOutfit(c);
    const outfits = (c.outfits || []).filter((o) => o.prompt && o.prompt.trim()).map((o) => o.name);
    const modeNote = activeOutfit ? `已锁外貌与服装` : `仅锁外貌/发型，需按正文写服装首饰`;
    const outfitHint = outfits.length > 0 ? `；换装可写 $${c.name}:服装名$` : '';
    return `$${c.name}$(${modeNote}${outfitHint})`;
  });

  if (charLines.length === 0) {
    return [
      `每次回复末尾用 ${sTag}英文画面标签${eTag} 输出一张插图描述。`,
      `标签写人物外貌、服装首饰、动作表情、场景与光影，用英文逗号分隔。`,
      `若使用人物暗号，可写 $角色名|简短英文外貌$，已建档角色会自动替换为精准设定，未建档路人自动保留竖线后的外貌。`,
    ].join('\n');
  }

  return [
    `每次回复末尾用 ${sTag}英文画面标签${eTag} 输出插图描述（纯英文 Danbooru 标签，逗号分隔）。`,
    `画到以下已建档角色时写对应暗号，禁止再重复写他们的发色/瞳色/发型：${charLines.join('、')}。`,
    `未列出的角色或路人请写 $名字|英文外貌$（或直接用英文写外貌），并按剧情正常描写每个人的当前服装、首饰、动作、表情与场景。`,
    `多人同框可写 Scene Composition: 场景; Character 1 Prompt: $角色A$, 服装与动作 | centers: B3; Character 2 Prompt: $角色B$, 服装与动作 | centers: D3;`,
  ].join('\n');
}

/**
 * 解析坐标（兼容 0.2, 0.5 / [0.2, 0.5] / {x:0.2,y:0.5} / A1~E5 宫格坐标）
 * 参考原版 /_legacy/index.js L9094-9160
 */
export function parseCoordinateCenter(raw) {
  if (!raw) return { x: 0.5, y: 0.5 };
  if (typeof raw === 'object' && raw !== null) {
    const x = parseFloat(raw.x ?? raw.X);
    const y = parseFloat(raw.y ?? raw.Y);
    if (!Number.isNaN(x) && !Number.isNaN(y)) {
      return {
        x: Number(Math.min(1, Math.max(0, x)).toFixed(3)),
        y: Number(Math.min(1, Math.max(0, y)).toFixed(3)),
      };
    }
    return { x: 0.5, y: 0.5 };
  }

  const trimmed = String(raw).trim();
  const numMatch = trimmed.match(/([-+]?[0-9.]+)\s*[,，\s]\s*([-+]?[0-9.]+)/);
  if (numMatch) {
    const x = parseFloat(numMatch[1]);
    const y = parseFloat(numMatch[2]);
    if (!Number.isNaN(x) && !Number.isNaN(y)) {
      return {
        x: Number(Math.min(1, Math.max(0, x)).toFixed(3)),
        y: Number(Math.min(1, Math.max(0, y)).toFixed(3)),
      };
    }
  }

  const gridMatch = trimmed.match(/([a-e])([1-5])/i);
  if (gridMatch) {
    const colMap = { a: 0.1, b: 0.3, c: 0.5, d: 0.7, e: 0.9 };
    const rowMap = { 1: 0.1, 2: 0.3, 3: 0.5, 4: 0.7, 5: 0.9 };
    return {
      x: colMap[gridMatch[1].toLowerCase()] ?? 0.5,
      y: rowMap[parseInt(gridMatch[2], 10)] ?? 0.5,
    };
  }

  return { x: 0.5, y: 0.5 };
}

/**
 * 解析 NAI v4 / v4.5 / v5 分角色防串色语法
 * 参考原版 /_legacy/index.js L90348-90562 与 L9059-9093
 */
export function parseMultiCharacterPrompt(promptText, useAiDefaultCoords = true) {
  if (!promptText || typeof promptText !== 'string') {
    return { baseScene: '', chars: [] };
  }

  const sceneMatch = promptText.match(/Scene Composition\s*:([\s\S]*?);/i);
  const baseScene = sceneMatch ? sceneMatch[1].trim() : promptText;

  const chars = [];
  const charRegex = /Character\s+(\d+)\s+Prompt\s*:([\s\S]*?)(?:\|\s*(?:centers|coordinates)\s*:\s*([^;]+?))?\s*;/gi;
  let m;
  while ((m = charRegex.exec(promptText)) !== null) {
    const id = parseInt(m[1], 10);
    const content = (m[2] || '').trim();
    if (!content) continue;
    chars.push({
      id,
      prompt: content,
      uc: '',
      center: useAiDefaultCoords ? { x: 0.5, y: 0.5 } : parseCoordinateCenter(m[3]),
    });
  }

  // 支持独立写的 Character N coordinates: ...;
  const coordRegex = /Character\s+(\d+)\s+coordinates\s*:([\s\S]*?);/gi;
  let cMatch;
  while ((cMatch = coordRegex.exec(promptText)) !== null) {
    const id = parseInt(cMatch[1], 10);
    const target = chars.find((c) => c.id === id);
    if (target && !useAiDefaultCoords) {
      target.center = parseCoordinateCenter(cMatch[2]);
    }
  }

  const ucRegex = /Character\s+(\d+)\s+UC\s*:([\s\S]*?);/gi;
  let uMatch;
  while ((uMatch = ucRegex.exec(promptText)) !== null) {
    const id = parseInt(uMatch[1], 10);
    const target = chars.find((c) => c.id === id);
    if (target) target.uc = (uMatch[2] || '').trim();
  }

  chars.sort((a, b) => a.id - b.id);
  return { baseScene, chars };
}

function normalizeCharacterBlockHead(rawFirstSeg) {
  const seg = String(rawFirstSeg || '').trim();
  if (!seg) return { isCharHead: false, normalizedHead: '' };

  const unwrapped = seg
    .replace(/^[+-]?[0-9.]+\s*::\s*/, '')
    .replace(/\s*::$/, '')
    .replace(/\s*:\s*[+-]?[0-9.]+$/, '')
    .trim();

  // 1) girlA / boyA / 1girl / 1boy / womanB / man1 等角色占位头 -> 还原为 NAI V4 原生主语词
  const roleMatch = unwrapped.match(/^(?:1)?(girl|boy|woman|man|female|male|other)[a-z0-9_-]*$/i);
  if (roleMatch) {
    const baseRole = roleMatch[1].toLowerCase();
    return { isCharHead: true, normalizedHead: baseRole };
  }

  // 2) 著名 ACGN 角色头，如 1.2::Yuki Makoto(Persona3):: 或 Yuki Makoto (Persona 3):1.2
  if (/\([^()]+\)/.test(unwrapped) && (/::/.test(seg) || /:\s*[0-9.]+$/.test(seg))) {
    return { isCharHead: true, normalizedHead: seg };
  }

  return { isCharHead: false, normalizedHead: seg };
}

/**
 * 解析世界书括号分角色语法：(1.2::girlA::, $角色A|...$, 服装, 动作), (1.2::boyA::, $角色B|...$, 服装, 动作)
 * - 采用平衡括号扫描，完美兼容内部含作品出处的嵌套括号如 (1.2::Yuki Makoto(Persona3)::, ...)
 * - 多角色（>=2 人）时在 NAI V4 / V4.5 / V5 下自动拆入原生 char_captions 独立注意力通道，彻底杜绝配饰串色与姿势粘连
 * - 单角色或 NAI V3 下自动剥离无效的伪标签 girlA/boyA 与外层冗余圆括号
 */
export function parseParenthesizedCharacterBlocks(promptText, useAiDefaultCoords = true) {
  if (!promptText || typeof promptText !== 'string') {
    return { matched: false, baseScene: promptText || '', chars: [], cleanedFlatPrompt: promptText || '' };
  }

  const spans = [];
  let depth = 0;
  let startIdx = -1;
  let inDollar = false;

  for (let i = 0; i < promptText.length; i++) {
    const ch = promptText[i];
    if (ch === '$') {
      inDollar = !inDollar;
      continue;
    }
    if (inDollar) continue;
    if (ch === '(') {
      if (depth === 0) startIdx = i;
      depth++;
    } else if (ch === ')' && depth > 0) {
      depth--;
      if (depth === 0 && startIdx >= 0) {
        spans.push({ start: startIdx, end: i + 1, inner: promptText.slice(startIdx + 1, i) });
        startIdx = -1;
      }
    }
  }

  if (spans.length === 0) {
    return { matched: false, baseScene: promptText, chars: [], cleanedFlatPrompt: promptText };
  }

  const charBlocks = [];
  for (const sp of spans) {
    const inner = sp.inner.trim();
    if (!inner) continue;
    const commaIdx = inner.indexOf(',');
    const firstSeg = (commaIdx >= 0 ? inner.slice(0, commaIdx) : inner).trim();
    const restSeg = commaIdx >= 0 ? inner.slice(commaIdx + 1).trim() : '';
    const headInfo = normalizeCharacterBlockHead(firstSeg);
    const hasDollarVar = /\$[^$\n]+\$/.test(inner);

    if ((headInfo.isCharHead && (commaIdx >= 0 || /\([^()]+\)/.test(firstSeg))) || (hasDollarVar && commaIdx >= 0)) {
      const normalizedInner = headInfo.isCharHead
        ? [headInfo.normalizedHead, restSeg].filter(Boolean).join(', ')
        : inner;
      charBlocks.push({
        start: sp.start,
        end: sp.end,
        normalizedInner: normalizedInner.replace(/,\s*,+/g, ', ').replace(/^[\s,]+|[\s,]+$/g, '').trim(),
        restOnly: restSeg.replace(/,\s*,+/g, ', ').replace(/^[\s,]+|[\s,]+$/g, '').trim(),
        isGenericRoleHead: /^(girl|boy|woman|man|female|male|other)$/i.test(headInfo.normalizedHead),
      });
    }
  }

  if (charBlocks.length === 0) {
    return { matched: false, baseScene: promptText, chars: [], cleanedFlatPrompt: promptText };
  }

  // 构建剔除角色括号后的纯场景 baseScene，以及供单人/V3 使用的清洗平铺串 cleanedFlatPrompt
  let baseScene = '';
  let flatOut = '';
  let cursor = 0;
  const hasGlobalPersonCount = /\b[1-6](?:girl|boy|woman|man)s?\b/i.test(promptText);

  for (const blk of charBlocks) {
    const before = promptText.slice(cursor, blk.start);
    baseScene += before;
    flatOut += before;
    // 单人平铺时若顶层已有 1girl/1boy，不再重复塞入冗余 girl/boy 头，彻底去掉伪标签 girlA/boyA
    const flatReplacement =
      charBlocks.length === 1 && hasGlobalPersonCount && blk.isGenericRoleHead && blk.restOnly
        ? blk.restOnly
        : blk.normalizedInner;
    flatOut += flatReplacement;
    cursor = blk.end;
  }
  baseScene += promptText.slice(cursor);
  flatOut += promptText.slice(cursor);

  const tidyCommas = (s) =>
    s
      .replace(/[\r\n]+/g, ' ')
      .replace(/\s*,\s*,+\s*/g, ', ')
      .replace(/^[\s,;]+|[\s,;]+$/g, '')
      .trim();

  const chars = charBlocks.map((blk, idx) => ({
    id: idx + 1,
    prompt: blk.normalizedInner,
    uc: '',
    center: useAiDefaultCoords ? { x: 0.5, y: 0.5 } : { x: 0.5, y: 0.5 },
  }));

  return {
    matched: true,
    baseScene: tidyCommas(baseScene),
    chars,
    cleanedFlatPrompt: tidyCommas(flatOut),
  };
}

/**
 * 从旧版 st-chatu8 导入角色预设（兼容常见旧版字段结构，只读不破坏旧版）
 */
export function importLegacyCharacters(legacy, cfg = getConfig()) {
  if (!legacy || typeof legacy !== 'object') return 0;
  const existingNames = new Set((cfg.characters.items || []).map((c) => c.name.trim().toLowerCase()));
  let imported = 0;

  const tryAdd = (rawName, data) => {
    const name = String(rawName || data?.name || '').trim();
    if (!name || existingNames.has(name.toLowerCase())) return;
    const aliases = Array.isArray(data?.aliases)
      ? data.aliases.join('|')
      : String(data?.aliases || data?.triggers || data?.keywords || '');
    const appearance = String(
      data?.appearance || data?.prompt || data?.positivePrompt || data?.basePrompt || data?.features || ''
    );
    const negativePrompt = String(data?.negativePrompt || data?.uc || data?.negative || '');

    const rawOutfits = data?.outfits || data?.clothes || data?.costumes;
    let outfits = [];
    if (Array.isArray(rawOutfits)) {
      outfits = rawOutfits.map((o, idx) => ({
        id: `outfit_${Date.now()}_${imported}_${idx}`,
        name: String(o?.name || `服装 ${idx + 1}`),
        prompt: String(o?.prompt || o?.tags || o?.text || ''),
      }));
    } else if (rawOutfits && typeof rawOutfits === 'object') {
      outfits = Object.entries(rawOutfits).map(([oName, oVal], idx) => ({
        id: `outfit_${Date.now()}_${imported}_${idx}`,
        name: oName,
        prompt: typeof oVal === 'string' ? oVal : String(oVal?.prompt || oVal?.tags || ''),
      }));
    }
    if (outfits.length === 0) {
      outfits = [{ id: `outfit_${Date.now()}_${imported}_0`, name: '默认服装', prompt: String(data?.clothing || '') }];
    }

    cfg.characters.items.push(
      createCharacterItem({
        name,
        aliases,
        enabled: data?.enabled !== false,
        appearance,
        negativePrompt,
        refImageId: String(data?.imageId || data?.avatarImageId || ''),
        outfits,
      })
    );
    existingNames.add(name.toLowerCase());
    imported++;
  };

  // 兼容旧版多种角色字段容器
  const candidates = [
    legacy.characters,
    legacy.characterPresets,
    legacy.character_presets,
    legacy.rolePresets,
    legacy.characterProfiles,
  ];
  for (const container of candidates) {
    if (Array.isArray(container)) {
      container.forEach((item) => tryAdd(item?.name, item));
    } else if (container && typeof container === 'object') {
      for (const [k, v] of Object.entries(container)) {
        if (v && typeof v === 'object') tryAdd(k, v);
      }
    }
  }

  if (imported > 0) {
    cfg.characters.enabled = true;
  }
  return imported;
}
