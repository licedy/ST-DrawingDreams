/**
 * 「绘梦」正文清洗引擎
 * - 自定义剥离区块标签（默认 think / thinking / thought / status，支持大小写不敏感、跨行剥离）
 * - 一键去 HTML 标签 / 状态栏代码块 / 忽略已有图片标记
 * - 两列式简单词替换（发给副 AI 前 / 副 AI 返回后）+ 可选高级正则
 * - 双模式保护：同层模式扫描 image###...### 前先屏蔽思考/状态区块；非同层发给副 AI 前完整清洗
 */

import { getConfig } from './config.js';

export const DEFAULT_STRIP_TAGS = ['think', 'thinking', 'thought', 'imgthink', 'status'];

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function getConfiguredStripTags(cfg = getConfig()) {
  const raw = cfg?.cleaner?.stripTags;
  if (!Array.isArray(raw)) return [...DEFAULT_STRIP_TAGS];
  return raw.map((t) => String(t || '').trim()).filter(Boolean);
}

/**
 * 剥离自定义 <tag>...</tag> 区块（含未闭合尾部兜底，不区分大小写，支持跨行）
 */
export function stripProtectedTagBlocks(text, cfg = getConfig()) {
  if (!text || typeof text !== 'string') return '';
  const tags = getConfiguredStripTags(cfg);
  let out = text;

  for (const tag of tags) {
    const cleanName = tag.replace(/^[<\s/]+|[>\s]+$/g, '');
    if (!cleanName) continue;
    const esc = escapeRegExp(cleanName);
    // 1) 标准闭合标签 <tag ...>...</tag>
    const pairedRe = new RegExp(`<${esc}(?:\\s[^>]*)?>[\\s\\S]*?<\\/${esc}\\s*>`, 'gi');
    out = out.replace(pairedRe, '');
    // 2) 流式生成中尚未闭合的尾部 <tag>...</EOF>
    const unclosedRe = new RegExp(`<${esc}(?:\\s[^>]*)?>[\\s\\S]*$`, 'gi');
    out = out.replace(unclosedRe, '');
  }
  return out;
}

/**
 * 计算文本中所有受保护区块的字符范围（用于同层 DOM 扫描精准跳过思考区内的误触发标记）
 */
export function findProtectedTagRanges(text, cfg = getConfig()) {
  if (!text || typeof text !== 'string') return [];
  if (cfg?.cleaner?.enabled === false) return [];
  const tags = getConfiguredStripTags(cfg);
  const ranges = [];

  for (const tag of tags) {
    const cleanName = tag.replace(/^[<\s/]+|[>\s]+$/g, '');
    if (!cleanName) continue;
    const esc = escapeRegExp(cleanName);
    const pairedRe = new RegExp(`<${esc}(?:\\s[^>]*)?>[\\s\\S]*?<\\/${esc}\\s*>`, 'gi');
    let m;
    while ((m = pairedRe.exec(text)) !== null) {
      ranges.push({ start: m.index, end: m.index + m[0].length });
    }
    // 仅在存在未闭合开启标签时屏蔽到末尾
    const openRe = new RegExp(`<${esc}(?:\\s[^>]*)?>`, 'gi');
    const closeRe = new RegExp(`<\\/${esc}\\s*>`, 'gi');
    const opens = [];
    const closes = [];
    while ((m = openRe.exec(text)) !== null) opens.push(m.index);
    while ((m = closeRe.exec(text)) !== null) closes.push(m.index);
    if (opens.length > closes.length) {
      const danglingStart = opens[opens.length - 1];
      ranges.push({ start: danglingStart, end: text.length });
    }
  }
  return ranges;
}

function applySimpleWordList(text, rules) {
  if (!text || !Array.isArray(rules) || rules.length === 0) return text || '';
  let out = text;
  for (const r of rules) {
    if (!r || r.enabled === false) continue;
    const from = String(r.from || '').trim();
    if (!from) continue;
    const to = String(r.to ?? '');
    out = out.replace(new RegExp(escapeRegExp(from), 'gi'), () => to);
  }
  return out;
}

function applyCustomRegexRules(text, rules) {
  if (!text || !Array.isArray(rules) || rules.length === 0) return text || '';
  let out = text;
  for (const r of rules) {
    if (!r || r.enabled === false) continue;
    const pat = String(r.pattern || '');
    if (!pat) continue;
    try {
      const flags = String(r.flags || 'gi').replace(/[^gimsuy]/g, '') || 'g';
      const re = new RegExp(pat, flags.includes('g') ? flags : `${flags}g`);
      out = out.replace(re, String(r.replacement ?? r.replace ?? ''));
    } catch {
      // 忽略无效正则，避免阻塞出图
    }
  }
  return out;
}

function getPreWordRules(cl) {
  if (Array.isArray(cl.preWordMap) && cl.preWordMap.length > 0) return cl.preWordMap;
  if (Array.isArray(cl.preWordReplacements) && cl.preWordReplacements.length > 0) return cl.preWordReplacements;
  return [];
}

function getPostWordRules(cl) {
  if (Array.isArray(cl.postWordMap) && cl.postWordMap.length > 0) return cl.postWordMap;
  if (Array.isArray(cl.postWordReplacements) && cl.postWordReplacements.length > 0) return cl.postWordReplacements;
  return [];
}

function getRegexRules(cl) {
  if (Array.isArray(cl.regexRules) && cl.regexRules.length > 0) return cl.regexRules;
  if (Array.isArray(cl.advancedPreRegex) && cl.advancedPreRegex.length > 0) return cl.advancedPreRegex;
  return [];
}

/**
 * 发给副 AI 前的完整正文清洗
 */
export function cleanTextForAssistant(rawText, cfg = getConfig()) {
  if (!rawText || typeof rawText !== 'string') return '';
  const cl = cfg.cleaner || {};
  if (cl.enabled === false) return rawText.trim();
  let out = rawText;

  // 1. 剥离自定义 <tag>...</tag> 区块
  out = stripProtectedTagBlocks(out, cfg);

  // 2. 忽略已有图片标记
  const ignoreImgTags =
    cl.ignoreExistingImageTags !== false && cl.stripExistingImageTags !== false;
  if (ignoreImgTags) {
    const sTag = cfg.general?.startTag || 'image###';
    const eTag = cfg.general?.endTag || '###';
    if (sTag && eTag) {
      out = out.replace(new RegExp(`${escapeRegExp(sTag)}[\\s\\S]*?${escapeRegExp(eTag)}`, 'g'), '');
    }
  }

  // 3. 去代码块 / 状态栏代码块
  if (cl.stripCodeBlocks !== false) {
    out = out.replace(/```[\s\S]*?```/g, '');
  }

  // 4. 去 HTML 标签（如前端状态栏样式、details/div/span）
  if (cl.stripHtml !== false) {
    out = out
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<[^>]+>/g, '');
  }

  // 5. 发给副 AI 前简单词替换
  out = applySimpleWordList(out, getPreWordRules(cl));

  // 6. 可选高级正则（只要配置了规则且未显式关闭就生效）
  const regexRules = getRegexRules(cl);
  if (regexRules.length > 0 && cl.regexEnabled !== false) {
    out = applyCustomRegexRules(out, regexRules);
  }

  return out
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 副 AI 返回英文 Tag 后的后置清理
 */
export function cleanAssistantOutput(rawOutput, cfg = getConfig()) {
  if (!rawOutput || typeof rawOutput !== 'string') return '';
  const cl = cfg.cleaner || {};
  let out = stripProtectedTagBlocks(rawOutput, cfg).trim();

  // 去掉副 AI 偶尔包上的 markdown 代码块外壳
  out = out.replace(/^```(?:text|prompt|english)?\s*/i, '').replace(/\s*```$/, '').trim();

  // 去掉已包含的 startTag / endTag 避免双层包裹
  const sTag = cfg.general?.startTag || 'image###';
  const eTag = cfg.general?.endTag || '###';
  if (sTag && eTag) {
    const innerMatch = out.match(new RegExp(`${escapeRegExp(sTag)}([\\s\\S]*?)${escapeRegExp(eTag)}`));
    if (innerMatch) {
      out = innerMatch[1].trim();
    }
  }

  if (cl.enabled !== false) {
    out = applySimpleWordList(out, getPostWordRules(cl));
  }

  return out
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/\s*\n+\s*/g, ', ')
    .replace(/,\s*,+/g, ', ')
    .trim();
}
