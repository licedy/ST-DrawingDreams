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

  return {
    id,
    name: String(partial.name || '新角色'),
    aliases: String(partial.aliases || ''),
    enabled: partial.enabled !== false,
    appearance: String(partial.appearance || ''),
    negativePrompt: String(partial.negativePrompt || ''),
    refImageId: String(partial.refImageId || ''),
    bindToCharRef: Boolean(partial.bindToCharRef),
    activeOutfitId:
      partial.activeOutfitId && outfits.some((o) => o.id === partial.activeOutfitId)
        ? partial.activeOutfitId
        : outfits[0].id,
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
  const outfits = Array.isArray(char.outfits) ? char.outfits : [];
  if (outfits.length === 0) return null;
  return outfits.find((o) => o.id === char.activeOutfitId) || outfits[0];
}

function findOutfitByName(char, outfitName) {
  const outfits = Array.isArray(char.outfits) ? char.outfits : [];
  if (!outfitName) return getActiveOutfit(char);
  const needle = outfitName.trim().toLowerCase();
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
 * 三重触发角色展开（同层与非同层共用）
 */
export function expandCharacterPrompts(rawPrompt, { messageText = '', cfg = getConfig() } = {}) {
  const charCfg = cfg.characters || {};
  const enabledChars = (charCfg.items || []).filter((c) => c && c.enabled !== false);
  if (!charCfg.enabled || enabledChars.length === 0) {
    return {
      prompt: rawPrompt || '',
      matchedCharacters: [],
      characterNegatives: [],
      boundRefImageIds: [],
    };
  }

  let out = String(rawPrompt || '');
  const matchedMap = new Map(); // char.id -> { char, outfit, mode }
  const negatives = [];
  const boundRefIds = [];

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

  // ① 精准语法：$角色名$ 或 $角色名:服装名$（支持中文冒号）
  out = out.replace(/\$([^$:：$]+?)(?:[:：]([^$]+?))?\$/g, (full, namePart, outfitPart) => {
    const char = findCharacterByToken(enabledChars, namePart);
    if (!char) return full;
    const outfit = findOutfitByName(char, outfitPart);
    markMatched(char, outfit, outfitPart ? 'exact-outfit' : 'exact');
    const expanded = composeCharacterPrompt(char, outfit);
    return expanded || full;
  });

  // ② 可选「自动匹配名字」：不带 $ 时直接出现已启用角色名/别名
  if (charCfg.autoMatchNames !== false) {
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
          out = out.replace(re, expanded);
          markMatched(char, outfit, 'auto-name');
          break;
        }
      }
    }
  }

  // ③ 可选「正文自动感应」：扫描清洗后的当前楼层正文，若命中角色但提示词没写，则自动补入
  if (charCfg.autoSenseFromText && messageText) {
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
        if (expanded) additions.push(expanded);
      }
    }
    if (additions.length > 0) {
      out = out ? `${additions.join(', ')}, ${out}` : additions.join(', ');
    }
  }

  return {
    prompt: out.replace(/,\s*,+/g, ', ').replace(/^,\s*|\s*,\s*$/g, '').trim(),
    matchedCharacters: Array.from(matchedMap.values()).map((x) => ({
      name: x.char.name,
      outfit: x.outfit?.name || '',
      mode: x.mode,
    })),
    characterNegatives: negatives,
    boundRefImageIds: boundRefIds,
  };
}

/**
 * 一键生成 2~3 行大白话同层提示词规则，供用户直接粘贴进主 AI 预设
 */
export function buildInlinePromptRulesCopy(cfg = getConfig()) {
  const sTag = cfg.general?.startTag || 'image###';
  const eTag = cfg.general?.endTag || '###';
  const enabledChars = (cfg.characters?.items || []).filter((c) => c && c.enabled !== false);

  const charLines = enabledChars.slice(0, 6).map((c) => {
    const outfits = (c.outfits || []).map((o) => o.name).filter(Boolean);
    const outfitHint = outfits.length > 1 ? `（可选服装：${outfits.join('/')}，换装写 $${c.name}:服装名$）` : '';
    return `$${c.name}$${outfitHint}`;
  });

  if (charLines.length === 0) {
    return [
      `每次回复末尾用 ${sTag}英文画面标签${eTag} 输出一张插图描述。`,
      `标签只写人物动作、表情、服装、场景与光影，用英文逗号分隔。`,
    ].join('\n');
  }

  return [
    `每次回复末尾用 ${sTag}英文画面标签${eTag} 输出插图描述。`,
    `画到以下角色时直接写暗号即可，无需重复外貌：${charLines.join('、')}。`,
    `多人同框可写 Scene Composition: 场景; Character 1 Prompt: $角色A$, 动作 | centers: B3; Character 2 Prompt: $角色B$, 动作 | centers: D3;`,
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
