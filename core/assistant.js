/**
 * 「绘梦」副 AI 非同层出图与世界书引擎
 * - 极简 OpenAI 兼容接口（API 地址 / Key / 模型名 / 一键拉取模型 / 一键测试连接）
 * - 读取最近 N 楼上下文 + 对接 SillyTavern world_names / loadWorldInfo 世界书条目
 * - 公共函数 rewritePromptWithAssistant(originalPrompt, userInstruction) 供「编辑 Tag」与「局部重绘」复用
 */

import { getStContext } from './stBridge.js';
import { getConfig } from './config.js';
import { cleanTextForAssistant, cleanAssistantOutput } from './cleaner.js';
import { getActiveOutfit } from './characters.js';

export const DEFAULT_ASSISTANT_PROMPT = `你是一个专业的 NovelAI Danbooru 英文插图提示词编写助手。
请根据提供的最新剧情正文、最近上下文以及角色/世界书信息，提炼出最有画面感的一个瞬间，只输出一段可直接用于 NovelAI 生图的英文 Danbooru 标签（用英文逗号分隔）。

规则：
1. 只输出纯英文提示词，不要输出任何解释、标题、代码块或中文。
2. 优先描写主体人数、角色外貌与服装、动作姿势、表情神态、环境背景、光影氛围和镜头构图。
3. 若提供了角色暗号（如 $角色名$），请直接保留对应人物外貌或使用给定暗号。
4. 可在末尾附带一个最合适的画幅尺寸（竖图 832x1216、横图 1216x832、方图 1024x1024）。`;

function normalizeOpenAIBaseUrl(rawUrl) {
  let u = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!u) return '';
  u = u.replace(/\/chat\/completions$/i, '').replace(/\/models$/i, '');
  if (!/\/v\d+$/i.test(u)) {
    u = `${u}/v1`;
  }
  return u;
}

function getAssistantEndpoint(cfg, path) {
  const base = normalizeOpenAIBaseUrl(cfg.assistant?.apiUrl);
  if (!base) throw new Error('请先在「副AI」页填写 OpenAI 兼容 API 地址');
  return `${base}${path}`;
}

function getAssistantHeaders(cfg) {
  const key = String(cfg.assistant?.apiKey || '').trim();
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;
  return headers;
}

/**
 * 一键拉取副 AI 模型列表
 */
export async function fetchAssistantModels(cfg = getConfig()) {
  const url = getAssistantEndpoint(cfg, '/models');
  const resp = await fetch(url, {
    method: 'GET',
    headers: getAssistantHeaders(cfg),
  });
  if (!resp.ok) {
    const detail = (await resp.text().catch(() => resp.statusText)).slice(0, 140);
    throw new Error(`拉取模型列表失败（HTTP ${resp.status}）：${detail}`);
  }
  const data = await resp.json();
  const rawList = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : [];
  const ids = rawList
    .map((m) => (typeof m === 'string' ? m : m?.id || m?.name || ''))
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
  if (ids.length === 0) {
    throw new Error('接口连接成功，但未返回任何可用模型');
  }
  return ids;
}

/**
 * 调用 OpenAI 兼容 chat/completions
 */
async function callAssistantChat(messages, cfg = getConfig(), { maxTokens = 450 } = {}) {
  const model = String(cfg.assistant?.model || '').trim();
  if (!model) throw new Error('请先在「副AI」页选择或填写模型名');

  const url = getAssistantEndpoint(cfg, '/chat/completions');
  const resp = await fetch(url, {
    method: 'POST',
    headers: getAssistantHeaders(cfg),
    body: JSON.stringify({
      model,
      temperature: Number(cfg.assistant?.temperature ?? 0.7),
      max_tokens: maxTokens,
      messages,
    }),
  });
  if (!resp.ok) {
    const detail = (await resp.text().catch(() => resp.statusText)).slice(0, 180);
    throw new Error(`副 AI 请求失败（HTTP ${resp.status}）：${detail}`);
  }
  const data = await resp.json();
  const content = data?.choices?.[0]?.message?.content || data?.choices?.[0]?.text || '';
  if (!content || typeof content !== 'string') {
    throw new Error('副 AI 未返回有效文本内容');
  }
  return content.trim();
}

/**
 * 一键测试副 AI 连通性
 */
export async function testAssistantConnection(cfg = getConfig()) {
  const start = Date.now();
  const reply = await callAssistantChat(
    [
      { role: 'system', content: 'Reply with OK only.' },
      { role: 'user', content: 'ping' },
    ],
    cfg,
    { maxTokens: 16 }
  );
  const ms = Date.now() - start;
  return { ok: true, latencyMs: ms, reply: reply.slice(0, 40) };
}

/* ==================== 酒馆世界书对接（参考 /_legacy/index.js L21140-21330） ==================== */

const MOCK_PREVIEW_WORLDS = {
  '演示世界书·夜雨之城': {
    entries: {
      '0': {
        uid: 0,
        comment: '夜雨街景氛围',
        key: ['雨夜', '石板路', '街灯'],
        content: 'neo-classical stone alleyways, glowing amber lanterns, wet cobblestones reflecting warm light, misty night air',
        constant: true,
        disable: false,
      },
      '1': {
        uid: 1,
        comment: '学院制服设定',
        key: ['学院', '制服', '校服'],
        content: 'navy pleated blazer, gold trim collar, crimson ribbon tie',
        constant: false,
        disable: false,
      },
    },
  },
};

export async function getAvailableWorldBooks() {
  const ctx = getStContext();
  try {
    const stCtx = typeof window !== 'undefined' ? window.SillyTavern?.getContext?.() : null;
    const rawNames =
      (typeof window !== 'undefined' && Array.isArray(window.world_names) && window.world_names) ||
      (Array.isArray(stCtx?.worldNames) && stCtx.worldNames) ||
      [];

    if (rawNames.length > 0) {
      const charWorld = stCtx?.characters?.[stCtx?.characterId]?.data?.extensions?.world || '';
      const sorted = [...rawNames].sort((a, b) => a.localeCompare(b, 'zh-CN'));
      if (charWorld && sorted.includes(charWorld)) {
        return [charWorld, ...sorted.filter((x) => x !== charWorld)];
      }
      return sorted;
    }

    if (ctx.isST) {
      const mod = await import('../../../../world-info.js').catch(() => null);
      if (Array.isArray(mod?.world_names)) {
        return [...mod.world_names].sort((a, b) => a.localeCompare(b, 'zh-CN'));
      }
    }
  } catch {
    // 忽略读取异常
  }

  // 非酒馆本地预览台提供一条演示世界书方便测试 UI
  if (!ctx.isST) {
    return Object.keys(MOCK_PREVIEW_WORLDS);
  }
  return [];
}

export async function loadWorldBookEntries(worldName) {
  if (!worldName) return [];
  const ctx = getStContext();
  try {
    const stCtx = typeof window !== 'undefined' ? window.SillyTavern?.getContext?.() : null;
    let info = null;
    if (typeof stCtx?.loadWorldInfo === 'function') {
      info = await stCtx.loadWorldInfo(worldName);
    } else if (ctx.isST) {
      const mod = await import('../../../../world-info.js').catch(() => null);
      if (typeof mod?.loadWorldInfo === 'function') {
        info = await mod.loadWorldInfo(worldName);
      }
    } else if (MOCK_PREVIEW_WORLDS[worldName]) {
      info = MOCK_PREVIEW_WORLDS[worldName];
    }

    if (info && info.entries) {
      const arr = Array.isArray(info.entries) ? info.entries : Object.values(info.entries);
      return arr
        .filter((e) => e && !e.disable)
        .map((e, idx) => ({
          uid: String(e.uid ?? idx),
          title: String(e.comment || (Array.isArray(e.key) ? e.key.join(', ') : '') || `条目 #${idx + 1}`),
          keys: Array.isArray(e.key) ? e.key.filter(Boolean) : [],
          content: String(e.content || '').trim(),
          constant: Boolean(e.constant),
        }));
    }
  } catch (err) {
    console.warn('[绘梦] 读取世界书条目失败:', worldName, err);
  }
  return [];
}

/**
 * 收集与当前上下文匹配的世界书设定文本（支持常开 / 关键词触发）
 */
export async function collectTriggeredWorldBookText(contextText, cfg = getConfig()) {
  const wbCfg = cfg.assistant?.worldBooks;
  if (!wbCfg || !wbCfg.enabled) return '';

  const selectedWorlds = wbCfg.selectedWorlds || {};
  const selectedEntries = wbCfg.selectedEntries || {};
  const enabledWorldNames = Object.keys(selectedWorlds).filter((name) => selectedWorlds[name]);
  if (enabledWorldNames.length === 0) return '';

  const lowerCtx = String(contextText || '').toLowerCase();
  const blocks = [];

  for (const wName of enabledWorldNames) {
    const entries = await loadWorldBookEntries(wName);
    const entryModes = selectedEntries[wName] || {};
    const hitTexts = [];

    for (const entry of entries) {
      if (!entry.content) continue;
      // mode: 'off' | 'keyword' | 'constant'（未设置时默认按原条目常开或关键词）
      const mode = entryModes[entry.uid] || (entry.constant ? 'constant' : 'keyword');
      if (mode === 'off') continue;
      if (mode === 'constant') {
        hitTexts.push(entry.content);
      } else if (mode === 'keyword') {
        const matched = entry.keys.some((k) => k && lowerCtx.includes(String(k).toLowerCase()));
        if (matched) hitTexts.push(entry.content);
      }
    }

    if (hitTexts.length > 0) {
      blocks.push(`[世界书: ${wName}]\n${hitTexts.join('\n')}`);
    }
  }

  return blocks.join('\n\n');
}

function buildActiveCharactersSummary(cfg) {
  const chars = (cfg.characters?.items || []).filter((c) => c && c.enabled !== false);
  if (!cfg.characters?.enabled || chars.length === 0) return '';
  const lines = chars.map((c) => {
    const outfit = getActiveOutfit(c);
    const aliasText = c.aliases ? `（别名：${c.aliases}）` : '';
    const outfitText = outfit?.prompt ? `，当前服装：${outfit.prompt}` : '';
    return `- ${c.name}${aliasText}：外貌=${c.appearance || '未填'}${outfitText}`;
  });
  return `[已启用角色设定]\n${lines.join('\n')}`;
}

/**
 * 读取当前聊天最近 N 楼文本（酒馆 chat 数组或 DOM 兜底）
 */
export function getRecentChatMessages(limit = 3, cfg = getConfig()) {
  const count = Math.max(1, Math.min(12, Number(limit) || 3));
  const stCtx = typeof window !== 'undefined' ? window.SillyTavern?.getContext?.() : null;
  if (Array.isArray(stCtx?.chat) && stCtx.chat.length > 0) {
    return stCtx.chat
      .slice(-count)
      .map((m) => {
        const who = m.name || (m.is_user ? '用户' : '角色');
        const cleaned = cleanTextForAssistant(String(m.mes || ''), cfg);
        return cleaned ? `${who}：${cleaned}` : '';
      })
      .filter(Boolean);
  }

  // DOM 兜底（兼容本地预览台）
  const nodes = Array.from(document.querySelectorAll('.mes_text')).slice(-count);
  return nodes
    .map((el) => cleanTextForAssistant(el.innerText || el.textContent || '', cfg))
    .filter(Boolean);
}

/**
 * 副 AI 非同层生成单条英文画图 Tag
 */
export async function generateTagWithAssistant(targetMessageText, recentMessages = null, cfg = getConfig()) {
  const cleanedTarget = cleanTextForAssistant(targetMessageText, cfg);
  if (!cleanedTarget) {
    throw new Error('本楼正文清洗后为空，无法交给副 AI 写词');
  }

  const recent = Array.isArray(recentMessages)
    ? recentMessages
    : getRecentChatMessages(cfg.assistant?.contextFloors || 3, cfg);

  const combinedContext = [...recent, cleanedTarget].join('\n');
  const worldBookText = await collectTriggeredWorldBookText(combinedContext, cfg);
  const charSummary = buildActiveCharactersSummary(cfg);

  const userParts = [];
  if (charSummary) userParts.push(charSummary);
  if (worldBookText) userParts.push(worldBookText);
  if (recent.length > 0) userParts.push(`[最近剧情上下文]\n${recent.join('\n---\n')}`);
  userParts.push(`[需要配图的本楼正文]\n${cleanedTarget}`);

  const sysPrompt = String(cfg.assistant?.systemPrompt || '').trim() || DEFAULT_ASSISTANT_PROMPT;
  const raw = await callAssistantChat(
    [
      { role: 'system', content: sysPrompt },
      { role: 'user', content: userParts.join('\n\n') },
    ],
    cfg
  );

  const cleanedOut = cleanAssistantOutput(raw, cfg);
  if (!cleanedOut) {
    throw new Error('副 AI 返回内容经清洗后为空');
  }
  return cleanedOut;
}

/**
 * 公共改词函数：用一句话让副 AI 改写原提示词（供「编辑 Tag」与「局部重绘」直接复用）
 */
export async function rewritePromptWithAssistant(originalPrompt, userInstruction, cfg = getConfig()) {
  const instruction = String(userInstruction || '').trim();
  if (!instruction) {
    throw new Error('请输入你想怎么修改的指令');
  }
  const sysPrompt = `你是 NovelAI Danbooru 英文提示词修改专家。
用户会给你一段原始英文画图提示词和一句中文或英文修改要求。
请只输出修改后的完整英文提示词（英文逗号分隔），保留未要求改动的主体、画风与背景细节，不要输出任何解释或代码块。`;

  const userMsg = `原始提示词：\n${originalPrompt || '(空)'}\n\n修改要求：\n${instruction}`;
  const raw = await callAssistantChat(
    [
      { role: 'system', content: sysPrompt },
      { role: 'user', content: userMsg },
    ],
    cfg
  );

  const cleaned = cleanAssistantOutput(raw, cfg);
  if (!cleaned) {
    throw new Error('副 AI 未返回有效改写提示词');
  }
  return cleaned;
}
