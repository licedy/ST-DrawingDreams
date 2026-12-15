/**
 * 「绘梦」场景自动换画风（提示词触发器引擎）
 * - 参考原版 /_legacy/index.js L14171-15033 核心匹配思想
 * - 极简大白话规则：当提示词出现 [关键词] 时 → 切换画风预设 / 追加正面词 / 追加后置词 / 追加负面词
 * - 可选命中后自动删掉暗号词，并返回命中记录写入出图日志
 */

import { getConfig } from './config.js';

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function createTriggerRule(partial = {}) {
  return {
    id: partial.id || `trig_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    enabled: partial.enabled !== false,
    keyword: String(partial.keyword || ''),
    action: partial.action || 'switch_style', // switch_style | append_pos | append_end | append_neg
    value: String(partial.value || ''),
    removeKeyword: Boolean(partial.removeKeyword),
  };
}

/**
 * 评估全部已启用触发规则，返回修改后的提示词、生效画风预设、附加正/后/负词与命中日志
 */
export function applyPromptTriggers(promptText, baseStylePicked, cfg = getConfig()) {
  const trigCfg = cfg.triggers || {};
  const rules = Array.isArray(trigCfg.rules) ? trigCfg.rules : [];

  let cleanedPrompt = String(promptText || '');
  const basePreset = baseStylePicked?.preset && typeof baseStylePicked.preset === 'object' ? baseStylePicked.preset : {};
  let effectiveStyle = {
    id: baseStylePicked?.id || '默认',
    isRandom: Boolean(baseStylePicked?.isRandom),
    preset: {
      ...basePreset,
      fixedPrompt: basePreset.fixedPrompt || '',
      fixedPromptEnd: basePreset.fixedPromptEnd || '',
      negativePrompt: basePreset.negativePrompt || '',
    },
  };

  const extraPos = [];
  const extraEnd = [];
  const extraNeg = [];
  const matchedRules = [];

  if (!trigCfg.enabled || rules.length === 0) {
    return { cleanedPrompt, stylePicked: effectiveStyle, extraPos, extraEnd, extraNeg, matchedRules };
  }

  for (const rule of rules) {
    if (!rule || rule.enabled === false) continue;
    const rawKeywords = String(rule.keyword || '')
      .split(/[|｜,，]/)
      .map((k) => k.trim())
      .filter(Boolean);
    if (rawKeywords.length === 0) continue;

    let hitKeyword = null;
    for (const kw of rawKeywords) {
      const re = new RegExp(escapeRegExp(kw), 'i');
      if (re.test(cleanedPrompt)) {
        hitKeyword = kw;
        break;
      }
    }
    if (!hitKeyword) continue;

    const val = String(rule.value || '').trim();
    if (rule.action === 'switch_style' && val && cfg.styles?.presets?.[val]) {
      const targetPreset = cfg.styles.presets[val];
      effectiveStyle = {
        id: val,
        isRandom: false,
        preset: {
          ...targetPreset,
          fixedPrompt: targetPreset.fixedPrompt || '',
          fixedPromptEnd: targetPreset.fixedPromptEnd || '',
          negativePrompt: targetPreset.negativePrompt || '',
        },
      };
      matchedRules.push(`「${hitKeyword}」→ 切换画风：${val}`);
    } else if (rule.action === 'append_pos' && val) {
      extraPos.push(val);
      matchedRules.push(`「${hitKeyword}」→ 追加正面词`);
    } else if (rule.action === 'append_end' && val) {
      extraEnd.push(val);
      matchedRules.push(`「${hitKeyword}」→ 追加后置词`);
    } else if (rule.action === 'append_neg' && val) {
      extraNeg.push(val);
      matchedRules.push(`「${hitKeyword}」→ 追加负面词`);
    } else {
      continue;
    }

    if (rule.removeKeyword) {
      for (const kw of rawKeywords) {
        cleanedPrompt = cleanedPrompt.replace(new RegExp(`(?:,\\s*)?${escapeRegExp(kw)}(?:\\s*,)?`, 'gi'), (m) =>
          m.startsWith(',') && m.endsWith(',') ? ', ' : ''
        );
      }
      cleanedPrompt = cleanedPrompt.replace(/,\s*,+/g, ', ').replace(/^,\s*|\s*,\s*$/g, '').trim();
    }
  }

  return {
    cleanedPrompt,
    stylePicked: effectiveStyle,
    extraPos,
    extraEnd,
    extraNeg,
    matchedRules,
  };
}
