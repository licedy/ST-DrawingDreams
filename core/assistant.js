/**
 * 「绘梦」副 AI 非同层出图与世界书引擎
 * - 双接口原生支持：
 *   1) OpenAI 兼容接口（/v1/models、/v1/chat/completions，支持中转站/DeepSeek/硅基流动/Ollama 等）
 *   2) 原生 Google AI Studio (Gemini REST API) 接口（/v1beta/models、/v1beta/models/{model}:generateContent，完整支持自定义本地反代地址）
 * - 非同层出图前先预判本楼出现的已建档角色，只定向告知出场角色（并区分“仅换外貌/发型不锁服装” vs “锁定服装”），从源头防打架
 * - 对接 SillyTavern world_names / loadWorldInfo 世界书条目
 * - 公共函数 rewritePromptWithAssistant(originalPrompt, userInstruction) 供「编辑 Tag」与「局部重绘」复用
 */

import { getStContext } from './stBridge.js';
import { getConfig } from './config.js';
import { cleanTextForAssistant, cleanAssistantOutput } from './cleaner.js';
import { detectCharactersInText, expandCharacterPrompts } from './characters.js';

export const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com';

export const DEFAULT_ASSISTANT_PROMPT = `你是一个专业的 NovelAI Danbooru 英文插图提示词编写助手。
请根据提供的最新剧情正文、最近上下文以及角色/世界书信息，提炼出最有画面感的一个瞬间，只输出一段可直接用于 NovelAI 生图的英文 Danbooru 标签（用英文逗号分隔）。

规则：
1. 只输出纯英文标签（或允许使用给定的 $角色名$ 暗号），不要输出任何解释、标题、代码块或多余中文。
2. 优先描写主体人数、动作姿势、表情神态、当前穿着的服装与首饰、环境背景、光影氛围和镜头构图。
3. 若下方【本段已识别角色】列出了出场角色：
   - 请直接写入对应 $角色名$，禁止再重复写他们的发色、瞳色、发型等固定外貌；
   - 若标注「仅锁外貌，不锁服装」，请按剧情正文正常用英文写出他们此刻的服装与首饰；
   - 若标注「已锁服装」，则无需重复写服装，只写动作、表情、互动与场景。
4. 若画面中出现未列出的其他人物/路人，请用 $人物名|简短英文外貌$ 或直接用英文写出他们的外貌与衣着。
5. 可在末尾附带一个最合适的画幅尺寸（竖图 832x1216、横图 1216x832、方图 1024x1024）。`;

export function getAssistantProvider(cfg = getConfig()) {
  return cfg.assistant?.provider === 'gemini' ? 'gemini' : 'openai';
}

export function getActiveAssistantModel(cfg = getConfig()) {
  const aCfg = cfg.assistant || {};
  return getAssistantProvider(cfg) === 'gemini'
    ? String(aCfg.geminiModel || '').trim()
    : String(aCfg.model || '').trim();
}

export function normalizeOpenAIBaseUrl(rawUrl) {
  let u = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!u) return '';
  u = u.replace(/\/chat\/completions$/i, '').replace(/\/models$/i, '');
  if (!/\/v\d+(?:alpha|beta)?$/i.test(u)) {
    u = `${u}/v1`;
  }
  return u;
}

export function normalizeGeminiBaseUrl(rawUrl) {
  let u = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!u) u = DEFAULT_GEMINI_BASE_URL;
  // 去掉误粘贴的 /models/... 或 :generateContent 尾巴
  u = u.replace(/\/models(?:\/[^?]+)?(?::[a-zA-Z]+)?$/i, '').replace(/\/+$/, '');
  if (!/\/v\d+(?:beta|alpha\d*)?$/i.test(u)) {
    u = `${u}/v1beta`;
  }
  return u;
}

function buildGeminiUrl(base, path, apiKey) {
  const sep = path.includes('?') ? '&' : '?';
  const key = String(apiKey || '').trim();
  if (!key) return `${base}${path}`;
  return `${base}${path}${sep}key=${encodeURIComponent(key)}`;
}

function getOpenAIEndpoint(cfg, path) {
  const base = normalizeOpenAIBaseUrl(cfg.assistant?.apiUrl);
  if (!base) throw new Error('请先在「副AI」页填写 OpenAI 兼容 API 地址');
  return `${base}${path}`;
}

function getOpenAIHeaders(cfg) {
  const key = String(cfg.assistant?.apiKey || '').trim();
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;
  return headers;
}

/**
 * 一键拉取副 AI 模型列表（同时支持 OpenAI 兼容 & 原生 Google AI Studio / 反代）
 */
export async function fetchAssistantModels(cfg = getConfig()) {
  const provider = getAssistantProvider(cfg);
  const aCfg = cfg.assistant || {};

  if (provider === 'gemini') {
    const base = normalizeGeminiBaseUrl(aCfg.geminiApiUrl);
    const url = buildGeminiUrl(base, '/models?pageSize=100', aCfg.geminiApiKey);
    const resp = await fetch(url, { method: 'GET' });
    if (!resp.ok) {
      const detail = (await resp.text().catch(() => resp.statusText)).slice(0, 180);
      throw new Error(`拉取 Google AI Studio 模型失败（HTTP ${resp.status}）：${detail}`);
    }
    const data = await resp.json();
    const rawList = Array.isArray(data?.models) ? data.models : Array.isArray(data?.data) ? data.data : [];
    const ids = rawList
      .filter((m) => {
        if (!m || typeof m !== 'object') return Boolean(m);
        if (Array.isArray(m.supportedGenerationMethods)) {
          return m.supportedGenerationMethods.includes('generateContent');
        }
        return true;
      })
      .map((m) => {
        const raw = typeof m === 'string' ? m : m?.name || m?.id || '';
        return String(raw).replace(/^models\//, '').trim();
      })
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
    if (ids.length === 0) {
      throw new Error('接口连接成功，但未返回支持文本生成的 Gemini 模型');
    }
    return ids;
  }

  const url = getOpenAIEndpoint(cfg, '/models');
  const resp = await fetch(url, {
    method: 'GET',
    headers: getOpenAIHeaders(cfg),
  });
  if (!resp.ok) {
    const detail = (await resp.text().catch(() => resp.statusText)).slice(0, 160);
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
 * 调用原生 Google AI Studio (Gemini REST API) generateContent
 */
async function callGeminiNative(messages, cfg, { maxTokens = 1024 } = {}) {
  const aCfg = cfg.assistant || {};
  const model = String(aCfg.geminiModel || '').trim().replace(/^models\//, '');
  if (!model) throw new Error('请先在「副AI」页选择或填写 Gemini 模型名（如 gemini-2.5-flash）');

  const base = normalizeGeminiBaseUrl(aCfg.geminiApiUrl);
  const url = buildGeminiUrl(base, `/models/${encodeURIComponent(model)}:generateContent`, aCfg.geminiApiKey);

  const sysTexts = [];
  const contents = [];
  for (const m of messages || []) {
    if (!m || !m.content) continue;
    if (m.role === 'system') {
      sysTexts.push(String(m.content));
    } else {
      contents.push({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: String(m.content) }],
      });
    }
  }
  if (contents.length === 0) {
    contents.push({ role: 'user', parts: [{ text: 'ping' }] });
  }

  const body = {
    contents,
    generationConfig: {
      temperature: Number(aCfg.temperature ?? 0.7),
      maxOutputTokens: Math.max(Number(maxTokens) || 1024, 256),
    },
    safetySettings: [
      { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE' },
      { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE' },
      { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_NONE' },
      { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE' },
    ],
  };

  if (sysTexts.length > 0) {
    body.systemInstruction = {
      parts: [{ text: sysTexts.join('\n\n') }],
    };
  }

  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!resp.ok) {
    const detail = (await resp.text().catch(() => resp.statusText)).slice(0, 220);
    throw new Error(`Google AI Studio 请求失败（HTTP ${resp.status}）：${detail}`);
  }
  const data = await resp.json();
  if (data?.promptFeedback?.blockReason) {
    throw new Error(`Gemini 拦截了本次请求（原因：${data.promptFeedback.blockReason}）`);
  }

  const cand = data?.candidates?.[0];
  const parts = Array.isArray(cand?.content?.parts) ? cand.content.parts : [];
  // 跳过 Gemini 2.5 思考模型的 thought=true 内部思考片段，只保留最终输出文本
  const nonThoughtTexts = parts
    .filter((p) => p && typeof p.text === 'string' && !p.thought)
    .map((p) => p.text);
  const allTexts = parts
    .filter((p) => p && typeof p.text === 'string')
    .map((p) => p.text);
  const content = (nonThoughtTexts.length > 0 ? nonThoughtTexts : allTexts).join('\n').trim();

  if (!content) {
    const finishReason = cand?.finishReason ? `（finishReason: ${cand.finishReason}）` : '';
    throw new Error(`Gemini 未返回有效文本内容${finishReason}`);
  }
  return content;
}

/**
 * 调用 OpenAI 兼容 chat/completions
 */
async function callOpenAICompat(messages, cfg, { maxTokens = 1024 } = {}) {
  const model = String(cfg.assistant?.model || '').trim();
  if (!model) throw new Error('请先在「副AI」页选择或填写模型名');

  const url = getOpenAIEndpoint(cfg, '/chat/completions');
  const resp = await fetch(url, {
    method: 'POST',
    headers: getOpenAIHeaders(cfg),
    body: JSON.stringify({
      model,
      temperature: Number(cfg.assistant?.temperature ?? 0.7),
      max_tokens: Number(maxTokens) || 1024,
      messages,
    }),
  });
  if (!resp.ok) {
    const detail = (await resp.text().catch(() => resp.statusText)).slice(0, 220);
    throw new Error(`副 AI 请求失败（HTTP ${resp.status}）：${detail}`);
  }
  const data = await resp.json();
  const msgContent = data?.choices?.[0]?.message?.content;
  let content = '';
  if (typeof msgContent === 'string') {
    content = msgContent;
  } else if (Array.isArray(msgContent)) {
    content = msgContent
      .map((part) => (typeof part === 'string' ? part : part?.text || ''))
      .join('\n');
  } else if (typeof data?.choices?.[0]?.text === 'string') {
    content = data.choices[0].text;
  }
  if (!content || !content.trim()) {
    throw new Error('副 AI 未返回有效文本内容');
  }
  return content.trim();
}

/**
 * 统一调用当前配置的副 AI（自动按 provider 路由 OpenAI 兼容 / 原生 Google AI Studio）
 */
async function callAssistantChat(messages, cfg = getConfig(), options = {}) {
  const maxTokens = options.maxTokens ?? Number(cfg.assistant?.maxTokens || 1024);
  if (getAssistantProvider(cfg) === 'gemini') {
    return await callGeminiNative(messages, cfg, { maxTokens });
  }
  return await callOpenAICompat(messages, cfg, { maxTokens });
}

/**
 * 一键测试副 AI 连通性
 */
export async function testAssistantConnection(cfg = getConfig()) {
  const provider = getAssistantProvider(cfg);
  const model = getActiveAssistantModel(cfg) || '(未填模型)';
  const start = Date.now();
  const reply = await callAssistantChat(
    [
      { role: 'system', content: 'Reply with OK only.' },
      { role: 'user', content: 'ping' },
    ],
    cfg,
    { maxTokens: provider === 'gemini' ? 256 : 32 }
  );
  const latencyMs = Date.now() - start;
  return {
    ok: true,
    provider,
    model,
    latencyMs,
    reply: reply.slice(0, 60),
  };
}

/* ==================== 酒馆世界书对接 ==================== */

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

export function normalizeWorldBooksConfig(cfg = getConfig()) {
  if (!cfg.assistant) cfg.assistant = {};
  if (!cfg.assistant.worldBooks || typeof cfg.assistant.worldBooks !== 'object') {
    cfg.assistant.worldBooks = { enabled: false, selectedWorlds: {}, selectedEntries: {} };
  }
  const wb = cfg.assistant.worldBooks;
  if (!wb.selectedWorlds || typeof wb.selectedWorlds !== 'object') wb.selectedWorlds = {};
  if (!wb.selectedEntries || typeof wb.selectedEntries !== 'object') wb.selectedEntries = {};

  // 兼容旧版 UI 写入的 selectedBooks / entryModes
  if (Array.isArray(wb.selectedBooks)) {
    for (const name of wb.selectedBooks) {
      if (name) wb.selectedWorlds[name] = true;
    }
    delete wb.selectedBooks;
  }
  if (wb.entryModes && typeof wb.entryModes === 'object') {
    for (const [wName, modes] of Object.entries(wb.entryModes)) {
      wb.selectedEntries[wName] = { ...(wb.selectedEntries[wName] || {}), ...modes };
    }
    delete wb.entryModes;
  }
  return wb;
}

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
        .map((e, idx) => {
          const title = String(
            e.comment || (Array.isArray(e.key) ? e.key.join(', ') : '') || `条目 #${idx + 1}`
          );
          return {
            uid: String(e.uid ?? idx),
            title,
            comment: title,
            keys: Array.isArray(e.key) ? e.key.filter(Boolean) : [],
            content: String(e.content || '').trim(),
            constant: Boolean(e.constant),
          };
        });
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
  const wbCfg = normalizeWorldBooksConfig(cfg);
  if (!wbCfg.enabled) return { text: '', hitCount: 0 };

  const selectedWorlds = wbCfg.selectedWorlds || {};
  const selectedEntries = wbCfg.selectedEntries || {};
  const enabledWorldNames = Object.keys(selectedWorlds).filter((name) => selectedWorlds[name]);
  if (enabledWorldNames.length === 0) return { text: '', hitCount: 0 };

  const lowerCtx = String(contextText || '').toLowerCase();
  const blocks = [];
  let hitCount = 0;

  for (const wName of enabledWorldNames) {
    const entries = await loadWorldBookEntries(wName);
    const entryModes = selectedEntries[wName] || {};
    const hitTexts = [];

    for (const entry of entries) {
      if (!entry.content) continue;
      const mode = entryModes[entry.uid] || (entry.constant ? 'constant' : 'keyword');
      if (mode === 'off') continue;
      if (mode === 'constant') {
        hitTexts.push(entry.content);
        hitCount++;
      } else if (mode === 'keyword') {
        const matched = entry.keys.some((k) => k && lowerCtx.includes(String(k).toLowerCase()));
        if (matched) {
          hitTexts.push(entry.content);
          hitCount++;
        }
      }
    }

    if (hitTexts.length > 0) {
      blocks.push(`[世界书: ${wName}]\n${hitTexts.join('\n')}`);
    }
  }

  return { text: blocks.join('\n\n'), hitCount };
}

/**
 * 非同层专用：根据预判到的出场角色生成精简指令，只告诉副 AI 实际出场的角色
 */
function buildDetectedCharactersDirective(detectedHits) {
  if (!Array.isArray(detectedHits) || detectedHits.length === 0) return '';
  const lines = detectedHits.map((h) => {
    const c = h.char;
    const aliasText = c.aliases ? `（别名：${c.aliases}）` : '';
    if (h.hasLockedOutfit) {
      return `- 暗号：$${c.name}$${aliasText} →【已锁外貌与服装】请直接写 $${c.name}$，不要再重复描写其发色/瞳色/发型或固定服装，只写动作、表情与场景。`;
    }
    return `- 暗号：$${c.name}$${aliasText} →【仅锁外貌/发型，不锁服装】请直接写 $${c.name}$，不要再重复描写其发色/瞳色/发型，但请按正文正常用英文写出 TA 此刻穿的衣服和首饰。`;
  });
  return `[本段已识别角色（请务必使用对应 $角色名$ 暗号）]\n${lines.join('\n')}`;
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

  if (typeof document === 'undefined') return [];
  const nodes = Array.from(document.querySelectorAll('.mes_text')).slice(-count);
  return nodes
    .map((el) => cleanTextForAssistant(el.innerText || el.textContent || '', cfg))
    .filter(Boolean);
}

/**
 * 抓取最新一条 AI 消息正文（供「副 AI 调试台」一键抓取）
 */
export function grabLatestChatMessageText() {
  const stCtx = typeof window !== 'undefined' ? window.SillyTavern?.getContext?.() : null;
  if (Array.isArray(stCtx?.chat) && stCtx.chat.length > 0) {
    for (let i = stCtx.chat.length - 1; i >= 0; i--) {
      const m = stCtx.chat[i];
      if (m && !m.is_user && m.mes) return String(m.mes);
    }
    return String(stCtx.chat[stCtx.chat.length - 1]?.mes || '');
  }
  if (typeof document === 'undefined') return '';
  const nodes = Array.from(document.querySelectorAll('.mes_text')).filter((el) => {
    const root = el.closest('.mes');
    return !root || root.getAttribute('is_user') !== 'true';
  });
  const latest = nodes[nodes.length - 1];
  return latest ? (latest.innerText || latest.textContent || '').trim() : '';
}

/**
 * 副 AI 非同层生成单条英文画图 Tag（返回完整结构，含预判角色与调试数据）
 */
export async function generateTagWithAssistant(targetMessageText, recentMessages = null, cfg = getConfig()) {
  const start = Date.now();
  const cleanedTarget = cleanTextForAssistant(targetMessageText, cfg);
  if (!cleanedTarget) {
    throw new Error('本楼正文清洗后为空，无法交给副 AI 写词');
  }

  const recent = Array.isArray(recentMessages)
    ? recentMessages
    : getRecentChatMessages(cfg.assistant?.contextFloors || 3, cfg);

  // ① 非同层先预判：先扫描本楼正文（含少量上下文兜底）是否命中已建档角色
  const detectedHits = detectCharactersInText(cleanedTarget, cfg);
  const charDirective = buildDetectedCharactersDirective(detectedHits);

  // ② 收集命中的世界书条目
  const combinedContext = [...recent, cleanedTarget].join('\n');
  const wbRes = await collectTriggeredWorldBookText(combinedContext, cfg);

  const userParts = [];
  if (charDirective) userParts.push(charDirective);
  if (wbRes.text) userParts.push(wbRes.text);
  if (recent.length > 0) userParts.push(`[最近剧情上下文]\n${recent.join('\n---\n')}`);
  userParts.push(`[需要配图的本楼正文]\n${cleanedTarget}`);

  const sysPrompt = String(cfg.assistant?.systemPrompt || '').trim() || DEFAULT_ASSISTANT_PROMPT;
  const rawOutput = await callAssistantChat(
    [
      { role: 'system', content: sysPrompt },
      { role: 'user', content: userParts.join('\n\n') },
    ],
    cfg
  );

  const cleanedOut = cleanAssistantOutput(rawOutput, cfg);
  if (!cleanedOut) {
    throw new Error('副 AI 返回内容经清洗后为空');
  }

  const expanded = expandCharacterPrompts(cleanedOut, { messageText: cleanedTarget, cfg });

  return {
    tag: cleanedOut,
    expandedPrompt: expanded.prompt,
    matchedAfterExpand: expanded.matchedCharacters,
    rawOutput,
    cleanedText: cleanedTarget,
    detectedCharacters: detectedHits.map((h) => ({
      name: h.char.name,
      matchedAlias: h.matchedAlias,
      hasLockedOutfit: h.hasLockedOutfit,
      outfitName: h.activeOutfit?.name || '',
    })),
    worldBookHitCount: wbRes.hitCount,
    worldBookText: wbRes.text,
    provider: getAssistantProvider(cfg),
    model: getActiveAssistantModel(cfg),
    latencyMs: Date.now() - start,
  };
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
