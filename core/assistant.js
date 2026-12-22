/**
 * 「绘梦」副 AI 非同层出图与世界书引擎
 * - 三种接入模式：
 *   1) 复用酒馆当前 API（st_current）：免填地址密码，直接复刻酒馆 /api/backends/chat-completions/* 原生通路
 *   2) Google AI Studio（gemini）：支持官方直连与本地反代，默认走酒馆后端转发（chat_completion_source: 'makersuite' + reverse_proxy + proxy_password），彻底解决本地反代跨域 Failed to fetch
 *   3) OpenAI 兼容（openai）：同样支持酒馆后端转发（chat_completion_source: 'custom'）与浏览器直连
 * - 支持一键读取酒馆当前反代配置与反代预设列表
 * - 非同层出图前先预判本楼出现的已建档角色，只定向告知出场角色（并区分“仅换外貌/发型不锁服装” vs “锁定服装”）
 * - 对接 SillyTavern world_names / loadWorldInfo 世界书条目
 */

import { getStContext } from './stBridge.js';
import { getConfig } from './config.js';
import { cleanTextForAssistant, cleanAssistantOutput } from './cleaner.js';
import { detectCharactersInText, expandCharacterPrompts } from './characters.js';

export const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com';

export const DEFAULT_ASSISTANT_PROMPT = `你是一个专业的 NovelAI Danbooru 英文插图提示词编写助手。
请根据提供的最新剧情正文、最近上下文以及角色/世界书信息，提炼出本幕最具表现力的一个定格瞬间，只输出一段可直接用于 NovelAI 生图的英文 Danbooru 标签（用英文逗号分隔）。

规则：
1. 纯净格式底座：只输出纯英文标签（或允许使用给定的 $角色名$ 暗号），不输出解释、标题、代码块或抽象评价词（如 beautiful, nice pose），不写通用画质词（masterpiece 等由外部画风预设统一接管）；权重统一使用 NAI 双冒号语法（如 0.35::tag::），严禁使用 (tag:1.2)。
2. 情境与多人空间站位锚点（防默认贴身叠放）：景别机位、人物距离、肢体互动与情绪浓度完全由当前剧情决定。凡 2 人及以上同框，必须在全局标签中明确写出相对方位与距离——无肢体接触时写明空间关系（如 side by side, standing apart, sitting across from each other, back-to-back），防止底模按情侣海报惯性把两人强行贴身叠放；有接触或亲密互动时如实写出具体互动标签。
3. 底模词义与动作朝向校准：
   - 身材修辞：常规匀称身材用 tall, slender, lean, athletic, curvy 等整体词，避免将中文夸赞机械直译为专指极端畸形比例的 broad shoulders + narrow waist 或 size difference；衣物遮挡处不写被遮盖的肌肉纹理。
   - 动作隐含朝向：注意 Danbooru 标签的真实体态，例如 leaning on railing / leaning on table 在训练集中默认是“面朝物体俯身前趴撅臀”，若正文是“背靠/侧靠栏杆或墙面”，必须写明朝向（如 leaning back, back against railing, leaning against wall）；looking back 仅用于 from behind 背影机位，正/侧面转头看人用 looking at another / looking to the side。
4. 单帧肢体守恒与动态权重：只截取同一瞬间可成立的姿态，严格核算“每人只有两只手与一个重心”（例如一手插兜 + 一手拿杯子时双手已满，不可再叠需用手臂支撑的泛化倚靠词）；微表情与轻度状态适当降权（0.25~0.5::tag::）防颜艺，强烈情绪正常释放权重。
5. 角色暗号规则：若【本段已识别角色】列出了出场角色，请直接写 $角色名$，禁止重复其固定发色/瞳色/发型；标注「仅锁外貌，不锁服装」时按正文写出当前衣着配饰，标注「已锁服装」时不重复写固定服装；未建档人物可用 $人物名|简短英文发色发型$ 或直接用英文描述。
6. 自主画幅尺寸（必选一项放在末尾）：根据画面几何结构在末尾固定附带一个尺寸标签——多人并排/隔桌同框或开阔横展大场景用 1216x832（横图）；单人立像或明显纵向构图用 832x1216（竖图）；对称半身/特写近景用 1024x1024（方图）。`;

const SOURCE_LABELS = {
  makersuite: 'Google AI Studio',
  vertexai: 'Google Vertex AI',
  openai: 'OpenAI',
  claude: 'Claude',
  openrouter: 'OpenRouter',
  custom: '自定义 OpenAI',
  deepseek: 'DeepSeek',
  mistralai: 'Mistral',
  groq: 'Groq',
  cohere: 'Cohere',
  perplexity: 'Perplexity',
  xai: 'xAI',
  moonshot: 'Moonshot',
};

export function getAssistantProvider(cfg = getConfig()) {
  const p = cfg.assistant?.provider;
  if (p === 'gemini' || p === 'st_current' || p === 'openai') return p;
  return 'openai';
}

export function getAssistantTransport(cfg = getConfig()) {
  return cfg.assistant?.transport === 'direct' ? 'direct' : 'st_proxy';
}

export function isOfficialGeminiUrl(rawUrl) {
  const u = String(rawUrl || '').trim();
  return !u || /generativelanguage\.googleapis\.com/i.test(u);
}

/**
 * 清理本地反代根地址（供 SillyTavern reverse_proxy 使用，如 http://127.0.0.1:8080）
 */
export function normalizeGeminiProxyRoot(rawUrl) {
  let u = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!u) return '';
  u = u
    .replace(/\/models(?:\/[^?]+)?(?::[a-zA-Z]+)?$/i, '')
    .replace(/\/chat\/completions$/i, '')
    .replace(/\/v\d+(?:beta|alpha\d*)?$/i, '')
    .replace(/\/+$/, '');
  return u;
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

function getDomInputVal(selector) {
  try {
    if (typeof document === 'undefined') return '';
    const el = document.querySelector(selector);
    return el && typeof el.value === 'string' ? el.value.trim() : '';
  } catch {
    return '';
  }
}

function getDomSelectOptions(selector) {
  try {
    if (typeof document === 'undefined') return [];
    const el = document.querySelector(selector);
    if (!el || !el.options) return [];
    return Array.from(el.options)
      .map((opt) => String(opt.value || '').replace(/^models\//, '').trim())
      .filter((v) => v && v !== 'custom');
  } catch {
    return [];
  }
}

/**
 * 读取 SillyTavern 当前正在使用的聊天补全来源、反代地址、代理密码、模型与反代预设列表
 */
export function readSillyTavernActiveApi() {
  const ctx = getStContext();
  const stCtx = typeof window !== 'undefined' ? window.SillyTavern?.getContext?.() : null;
  const oai =
    stCtx?.chatCompletionSettings ||
    (typeof window !== 'undefined' ? window.oai_settings : null) ||
    null;

  const source = String(
    oai?.chat_completion_source || getDomInputVal('#chat_completion_source') || ''
  ).trim();

  const reverseProxy = String(
    oai?.reverse_proxy || getDomInputVal('#openai_reverse_proxy') || ''
  ).trim();

  const proxyPassword = String(
    oai?.proxy_password || getDomInputVal('#openai_proxy_password') || ''
  ).trim();

  const customUrl = String(
    oai?.custom_url || getDomInputVal('#custom_api_url_text') || ''
  ).trim();

  const customIncludeHeaders = String(oai?.custom_include_headers || '').trim();

  const proxyPresetName = String(
    oai?.proxy_preset || getDomInputVal('#openai_proxy_preset') || ''
  ).trim();

  const proxies = Array.isArray(oai?.proxies)
    ? oai.proxies
        .filter((p) => p && typeof p === 'object' && (p.name || p.url))
        .map((p) => ({
          name: String(p.name || p.url || '').trim(),
          url: String(p.url || '').trim(),
          password: String(p.password || '').trim(),
        }))
    : [];

  let model = '';
  if (source === 'makersuite') {
    model = String(oai?.google_model || getDomInputVal('#model_google_select') || '').trim();
  } else if (source === 'custom') {
    model = String(oai?.custom_model_id || getDomInputVal('#custom_model_id') || '').trim();
  } else if (source === 'openai') {
    model = String(oai?.openai_model || getDomInputVal('#model_openai_select') || '').trim();
  } else if (source === 'claude') {
    model = String(oai?.claude_model || getDomInputVal('#model_claude_select') || '').trim();
  } else if (source === 'openrouter') {
    model = String(oai?.openrouter_model || getDomInputVal('#model_openrouter_select') || '').trim();
  } else if (source === 'deepseek') {
    model = String(oai?.deepseek_model || getDomInputVal('#model_deepseek_select') || '').trim();
  } else if (source === 'vertexai') {
    model = String(oai?.vertexai_model || getDomInputVal('#model_vertexai_select') || '').trim();
  } else {
    model = String(
      oai?.google_model ||
        oai?.custom_model_id ||
        oai?.openai_model ||
        getDomInputVal('#model_google_select') ||
        ''
    ).trim();
  }

  model = model.replace(/^models\//, '');

  const domGoogleModels = getDomSelectOptions('#model_google_select');
  const detected = Boolean(ctx.isST && (source || reverseProxy || customUrl || model));

  return {
    isST: ctx.isST,
    detected,
    source: source || 'makersuite',
    sourceLabel: SOURCE_LABELS[source] || source || '未知来源',
    reverseProxy,
    proxyPassword,
    customUrl,
    customIncludeHeaders,
    model,
    proxyPresetName,
    proxies,
    domGoogleModels,
  };
}

export function getActiveAssistantModel(cfg = getConfig()) {
  const aCfg = cfg.assistant || {};
  const provider = getAssistantProvider(cfg);
  if (provider === 'st_current') {
    const ov = String(aCfg.stModelOverride || '').trim();
    if (ov) return ov;
    return readSillyTavernActiveApi().model || '(沿用酒馆当前模型)';
  }
  if (provider === 'gemini') {
    return String(aCfg.geminiModel || '').trim();
  }
  return String(aCfg.model || '').trim();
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

function buildStProxyIncludeHeaders(apiKey) {
  const key = String(apiKey || '').trim();
  if (!key) return '';
  return `Authorization: "Bearer ${key.replace(/"/g, '\\"')}"`;
}

function parseModelListPayload(data) {
  if (!data) return [];
  const rawList = Array.isArray(data?.data)
    ? data.data
    : Array.isArray(data?.models)
      ? data.models
      : Array.isArray(data)
        ? data
        : [];
  const ids = rawList
    .filter((m) => {
      if (!m || typeof m !== 'object') return Boolean(m);
      if (Array.isArray(m.supportedGenerationMethods)) {
        return m.supportedGenerationMethods.includes('generateContent');
      }
      return true;
    })
    .map((m) => {
      const raw = typeof m === 'string' ? m : m?.id || m?.name || m?.model || '';
      return String(raw).replace(/^models\//, '').trim();
    })
    .filter(Boolean);
  return Array.from(new Set(ids)).sort((a, b) => a.localeCompare(b));
}

function formatBackendError(status, payloadOrText, prefix = '副 AI 请求失败') {
  if (payloadOrText && typeof payloadOrText === 'object') {
    if (payloadOrText.error === true) {
      return `${prefix}：酒馆后端连接目标地址失败（请检查反代是否已启动、地址端口或代理密码是否正确）`;
    }
    const msg =
      payloadOrText?.error?.message ||
      (typeof payloadOrText?.error === 'string' ? payloadOrText.error : '') ||
      payloadOrText?.message ||
      JSON.stringify(payloadOrText);
    return `${prefix}（HTTP ${status}）：${String(msg).slice(0, 220)}`;
  }
  const txt = String(payloadOrText || '').trim();
  return `${prefix}（HTTP ${status}）：${txt.slice(0, 220) || '目标服务无响应'}`;
}

function extractTextFromBackendResponse(data) {
  if (!data || typeof data !== 'object') return '';

  // 1) OpenAI 标准格式（兼容数组分段与思考模型 thinking/reasoning 片段过滤）
  const msgContent = data?.choices?.[0]?.message?.content;
  if (typeof msgContent === 'string' && msgContent.trim()) {
    return msgContent.trim();
  }
  if (Array.isArray(msgContent)) {
    const nonThink = msgContent
      .filter((part) => !(part && typeof part === 'object' && (part.type === 'thinking' || part.type === 'reasoning' || part.thought)))
      .map((part) => (typeof part === 'string' ? part : part?.text || ''));
    const joined = nonThink.join('\n').trim();
    if (joined) return joined;
  }
  if (typeof data?.choices?.[0]?.text === 'string' && data.choices[0].text.trim()) {
    return data.choices[0].text.trim();
  }
  if (typeof data?.output_text === 'string' && data.output_text.trim()) {
    return data.output_text.trim();
  }

  // 2) Gemini 原生格式（过滤 Gemini 2.5 / 4 思考模型的 thought=true 片段）
  const cand = data?.candidates?.[0];
  if (cand && Array.isArray(cand?.content?.parts)) {
    const parts = cand.content.parts;
    const nonThought = parts
      .filter((p) => p && typeof p.text === 'string' && !p.thought)
      .map((p) => p.text);
    const text = nonThought.join('\n').trim();
    if (text) return text;
  }

  // 3) Claude / 兼容代理格式（过滤 thinking block）
  if (Array.isArray(data?.content)) {
    const joined = data.content
      .filter((c) => c && c.type !== 'thinking' && (c.type === 'text' || typeof c.text === 'string'))
      .map((c) => c.text || '')
      .join('\n')
      .trim();
    if (joined) return joined;
  }
  if (typeof data?.content === 'string' && data.content.trim()) return data.content.trim();
  if (typeof data?.text === 'string' && data.text.trim()) return data.text.trim();
  return '';
}

function formatEmptyAiReplyError(data, prefix = '副 AI 未返回有效文本内容') {
  const choice = data?.choices?.[0];
  const msg = choice?.message;
  const finishReason = String(
    choice?.finish_reason || data?.candidates?.[0]?.finishReason || data?.stop_reason || ''
  ).trim();
  const hasReasoning = Boolean(
    (typeof msg?.reasoning_content === 'string' && msg.reasoning_content.trim()) ||
      (typeof msg?.reasoning === 'string' && msg.reasoning.trim()) ||
      (Array.isArray(data?.candidates?.[0]?.content?.parts) &&
        data.candidates[0].content.parts.some((p) => p && p.thought && p.text)) ||
      (Array.isArray(data?.content) && data.content.some((c) => c && c.type === 'thinking'))
  );
  const isLengthCut = /length|max_tokens/i.test(finishReason);
  if (hasReasoning || isLengthCut) {
    const reasonTag = finishReason ? `（finish_reason: ${finishReason}）` : '';
    return `${prefix}${reasonTag}：模型仅输出了思考过程就把本次最大输出 Token 用完了，未能输出正文结果。请将「副 AI 与清洗 → 最大输出 Token」调大至 8192 以上，或换用快速非思考模型。`;
  }
  return finishReason ? `${prefix}（finish_reason: ${finishReason}）` : prefix;
}

function wrapFetchError(err, isDirect, urlHint = '') {
  const msg = String(err?.message || err || '');
  if (isDirect && /failed to fetch|networkerror|load failed|cors/i.test(msg)) {
    return new Error(
      `浏览器直连失败（${msg}）：本地反代通常受浏览器跨域(CORS)限制，请把「请求通道」切为「酒馆后端转发」即可与酒馆一样正常连通${urlHint ? `（目标：${urlHint}）` : ''}`
    );
  }
  return err instanceof Error ? err : new Error(msg);
}

/**
 * 通过酒馆原生后端 /api/backends/chat-completions/status 拉取模型列表（无 CORS，与酒馆 100% 同通路）
 */
async function postStChatStatus(payload) {
  const ctx = getStContext();
  const resp = await fetch('/api/backends/chat-completions/status', {
    method: 'POST',
    headers: ctx.getRequestHeaders(),
    body: JSON.stringify(payload),
  });
  const text = await resp.text().catch(() => '');
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!resp.ok) {
    throw new Error(formatBackendError(resp.status, data || text || resp.statusText, '酒馆后端拉取模型失败'));
  }
  if (data && data.error) {
    throw new Error(formatBackendError(resp.status, data, '酒馆后端拉取模型失败'));
  }
  return data;
}

/**
 * 通过酒馆原生后端 /api/backends/chat-completions/generate 发起文本补全（无 CORS，与酒馆 100% 同通路）
 */
async function postStChatGenerate(payload) {
  const ctx = getStContext();
  const resp = await fetch('/api/backends/chat-completions/generate', {
    method: 'POST',
    headers: ctx.getRequestHeaders(),
    body: JSON.stringify(payload),
  });
  const text = await resp.text().catch(() => '');
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!resp.ok) {
    throw new Error(formatBackendError(resp.status, data || text || resp.statusText, '酒馆后端请求副 AI 失败'));
  }
  if (data && data.error) {
    throw new Error(formatBackendError(resp.status, data, '酒馆后端请求副 AI 失败'));
  }
  if (data?.promptFeedback?.blockReason) {
    throw new Error(`Gemini 拦截了本次请求（原因：${data.promptFeedback.blockReason}）`);
  }
  const content = extractTextFromBackendResponse(data);
  if (!content) {
    throw new Error(formatEmptyAiReplyError(data, '副 AI 未返回有效文本内容'));
  }
  return content;
}

/**
 * 一键拉取副 AI 模型列表
 * - st_current：复刻酒馆当前聊天补全通路拉取模型
 * - gemini：默认走酒馆后端转发（makersuite + reverse_proxy + proxy_password），兼容 custom /v1/models 二次探测与 DOM 模型表兜底
 * - openai：默认走酒馆后端转发（custom + custom_url + Authorization），也可切换浏览器直连
 */
export async function fetchAssistantModels(cfg = getConfig()) {
  const provider = getAssistantProvider(cfg);
  const transport = getAssistantTransport(cfg);
  const aCfg = cfg.assistant || {};
  const ctx = getStContext();
  const useStProxy = provider === 'st_current' || (transport === 'st_proxy' && ctx.isST);

  // 1) 复用酒馆当前 API
  if (provider === 'st_current') {
    if (!ctx.isST) {
      throw new Error('「复用酒馆当前 API」需在 SillyTavern 酒馆内运行');
    }
    const stInfo = readSillyTavernActiveApi();
    const payload = { chat_completion_source: stInfo.source };
    if (stInfo.reverseProxy) payload.reverse_proxy = normalizeGeminiProxyRoot(stInfo.reverseProxy);
    if (stInfo.proxyPassword) payload.proxy_password = stInfo.proxyPassword;
    if (stInfo.source === 'custom' && stInfo.customUrl) {
      payload.custom_url = stInfo.customUrl.replace(/\/+$/, '');
      if (stInfo.customIncludeHeaders) payload.custom_include_headers = stInfo.customIncludeHeaders;
    }

    let firstErr = null;
    try {
      const data = await postStChatStatus(payload);
      const ids = parseModelListPayload(data);
      if (ids.length > 0) return ids;
    } catch (err) {
      firstErr = err;
    }

    // makersuite 反代二次探测（部分反代在 /v1/models 暴露列表）
    if (stInfo.source === 'makersuite' && stInfo.reverseProxy) {
      try {
        const customData = await postStChatStatus({
          chat_completion_source: 'custom',
          custom_url: `${normalizeGeminiProxyRoot(stInfo.reverseProxy)}/v1`,
          custom_include_headers: buildStProxyIncludeHeaders(stInfo.proxyPassword),
        });
        const ids = parseModelListPayload(customData);
        if (ids.length > 0) return ids;
      } catch {
        // 忽略二次探测异常，继续回落
      }
      if (stInfo.domGoogleModels.length > 0) {
        return stInfo.domGoogleModels;
      }
    }

    if (firstErr) throw firstErr;
    throw new Error('酒馆后端连接成功，但未返回可用模型列表（可直接手动填写模型名）');
  }

  // 2) Google AI Studio（原生 / 本地反代）
  if (provider === 'gemini') {
    const rawUrl = String(aCfg.geminiApiUrl || DEFAULT_GEMINI_BASE_URL).trim();
    const keyOrPwd = String(aCfg.geminiApiKey || '').trim();
    const official = isOfficialGeminiUrl(rawUrl);

    if (useStProxy && (!official || !keyOrPwd)) {
      const proxyRoot = official ? '' : normalizeGeminiProxyRoot(rawUrl);
      const payload = { chat_completion_source: 'makersuite' };
      if (proxyRoot) payload.reverse_proxy = proxyRoot;
      if (keyOrPwd) payload.proxy_password = keyOrPwd;

      let firstErr = null;
      try {
        const data = await postStChatStatus(payload);
        const ids = parseModelListPayload(data);
        if (ids.length > 0) return ids;
      } catch (err) {
        firstErr = err;
      }

      // 部分本地 AI Studio 反代（如兼容 OpenAI /v1/models）用 custom 探测模型列表更稳
      if (proxyRoot) {
        try {
          const customData = await postStChatStatus({
            chat_completion_source: 'custom',
            custom_url: `${proxyRoot}/v1`,
            custom_include_headers: buildStProxyIncludeHeaders(keyOrPwd),
          });
          const ids = parseModelListPayload(customData);
          if (ids.length > 0) return ids;
        } catch {
          // 忽略二次探测异常
        }
      }

      const stInfo = readSillyTavernActiveApi();
      if (stInfo.domGoogleModels.length > 0) {
        return stInfo.domGoogleModels;
      }

      if (firstErr) throw firstErr;
      throw new Error('反代连接成功，但未返回模型列表（可直接手填如 gemini-2.5-flash 后点测试连接）');
    }

    // 浏览器直连
    const base = normalizeGeminiBaseUrl(rawUrl);
    const url = buildGeminiUrl(base, '/models?pageSize=100', keyOrPwd);
    let resp;
    try {
      resp = await fetch(url, { method: 'GET' });
    } catch (err) {
      throw wrapFetchError(err, true, base);
    }
    if (!resp.ok) {
      const detail = (await resp.text().catch(() => resp.statusText)).slice(0, 180);
      throw new Error(`拉取 Google AI Studio 模型失败（HTTP ${resp.status}）：${detail}`);
    }
    const data = await resp.json();
    const ids = parseModelListPayload(data);
    if (ids.length === 0) {
      throw new Error('接口连接成功，但未返回支持文本生成的 Gemini 模型');
    }
    return ids;
  }

  // 3) OpenAI 兼容
  const openAiBase = normalizeOpenAIBaseUrl(aCfg.apiUrl);
  if (!openAiBase) throw new Error('请先在「副AI」页填写 OpenAI 兼容 API 地址');

  if (useStProxy) {
    const data = await postStChatStatus({
      chat_completion_source: 'custom',
      custom_url: openAiBase,
      custom_include_headers: buildStProxyIncludeHeaders(aCfg.apiKey),
    });
    const ids = parseModelListPayload(data);
    if (ids.length === 0) {
      throw new Error('酒馆后端连接成功，但未返回任何可用模型');
    }
    return ids;
  }

  const url = getOpenAIEndpoint(cfg, '/models');
  let resp;
  try {
    resp = await fetch(url, {
      method: 'GET',
      headers: getOpenAIHeaders(cfg),
    });
  } catch (err) {
    throw wrapFetchError(err, true, openAiBase);
  }
  if (!resp.ok) {
    const detail = (await resp.text().catch(() => resp.statusText)).slice(0, 160);
    throw new Error(`拉取模型列表失败（HTTP ${resp.status}）：${detail}`);
  }
  const data = await resp.json();
  const ids = parseModelListPayload(data);
  if (ids.length === 0) {
    throw new Error('接口连接成功，但未返回任何可用模型');
  }
  return ids;
}

function parseDataUrl(url) {
  const m = String(url || '').match(/^data:([^;]+);base64,([\s\S]+)$/i);
  if (!m) return null;
  return { mimeType: m[1].trim(), data: m[2].trim() };
}

function convertOpenAiContentToGeminiParts(content) {
  if (typeof content === 'string') {
    return content ? [{ text: content }] : [];
  }
  if (!Array.isArray(content)) {
    const s = String(content || '');
    return s ? [{ text: s }] : [];
  }
  const parts = [];
  for (const item of content) {
    if (!item) continue;
    if (typeof item === 'string') {
      if (item) parts.push({ text: item });
      continue;
    }
    if (item.type === 'text' && typeof item.text === 'string' && item.text) {
      parts.push({ text: item.text });
      continue;
    }
    if (item.type === 'image_url') {
      const rawUrl = typeof item.image_url === 'string' ? item.image_url : item.image_url?.url || '';
      const parsed = parseDataUrl(rawUrl);
      if (parsed) {
        parts.push({
          inline_data: {
            mime_type: parsed.mimeType,
            data: parsed.data,
          },
        });
      }
    }
  }
  return parts;
}

/**
 * 将多模态消息列表降级为纯文本消息（当目标副 AI 模型不支持识图时自动回退）
 */
export function stripImagesFromMessages(messages) {
  return (messages || []).map((m) => {
    if (!m || !Array.isArray(m.content)) return m;
    const textOnly = m.content
      .filter((p) => p && (typeof p === 'string' || p.type === 'text'))
      .map((p) => (typeof p === 'string' ? p : p.text || ''))
      .join('\n')
      .trim();
    return { ...m, content: textOnly };
  });
}

/**
 * 将任意图片地址（data URL / blob URL / 酒馆服务端路径）压缩转为轻量 JPEG Data URL，
 * 以便稳定附带给副 AI 识图（避免 PNG 过大触发反代/接口请求体超限）
 */
export async function prepareVisionImageDataUrl(src, { maxSide = 768, quality = 0.86 } = {}) {
  const raw = String(src || '').trim();
  if (!raw) return '';
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return raw.startsWith('data:image/') ? raw : '';
  }

  return await new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width || 1;
        const h = img.naturalHeight || img.height || 1;
        const scale = Math.min(1, maxSide / Math.max(w, h));
        const tw = Math.max(1, Math.round(w * scale));
        const th = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement('canvas');
        canvas.width = tw;
        canvas.height = th;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(raw.startsWith('data:image/') ? raw : '');
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, tw, th);
        ctx.drawImage(img, 0, 0, tw, th);
        const out = canvas.toDataURL('image/jpeg', quality);
        resolve(out && out.startsWith('data:image/') ? out : raw.startsWith('data:image/') ? raw : '');
      } catch {
        resolve(raw.startsWith('data:image/') ? raw : '');
      }
    };
    img.onerror = () => resolve(raw.startsWith('data:image/') ? raw : '');
    img.src = raw;
  });
}

/**
 * 调用复用酒馆当前 API（100% 复刻酒馆聊天补全后端通路）
 */
async function callSillyTavernCurrent(messages, cfg, { maxTokens = 1024 } = {}) {
  const ctx = getStContext();
  if (!ctx.isST) {
    throw new Error('「复用酒馆当前 API」需在 SillyTavern 酒馆内运行');
  }
  const aCfg = cfg.assistant || {};
  const stInfo = readSillyTavernActiveApi();
  const model = String(aCfg.stModelOverride || stInfo.model || '').trim().replace(/^models\//, '');
  if (!model) {
    throw new Error('未读取到酒馆当前模型，请先在酒馆选好模型或在此处手填模型名');
  }

  const payload = {
    messages,
    model,
    temperature: Number(aCfg.temperature ?? 0.7),
    max_tokens: Math.max(Number(maxTokens) || 1024, 128),
    stream: false,
    chat_completion_source: stInfo.source,
  };
  if (stInfo.reverseProxy) payload.reverse_proxy = normalizeGeminiProxyRoot(stInfo.reverseProxy);
  if (stInfo.proxyPassword) payload.proxy_password = stInfo.proxyPassword;
  if (stInfo.source === 'custom' && stInfo.customUrl) {
    payload.custom_url = stInfo.customUrl.replace(/\/+$/, '');
    if (stInfo.customIncludeHeaders) payload.custom_include_headers = stInfo.customIncludeHeaders;
  }
  if (stInfo.source === 'makersuite') {
    payload.use_makersuite_sysprompt = true;
  }

  return await postStChatGenerate(payload);
}

/**
 * 调用原生 Google AI Studio (Gemini REST API 或 酒馆后端转发 makersuite)
 */
async function callGeminiNative(messages, cfg, { maxTokens = 1024 } = {}) {
  const aCfg = cfg.assistant || {};
  const ctx = getStContext();
  const transport = getAssistantTransport(cfg);
  const model = String(aCfg.geminiModel || '').trim().replace(/^models\//, '');
  if (!model) throw new Error('请先在「副AI」页选择或填写 Gemini 模型名（如 gemini-2.5-flash）');

  const rawUrl = String(aCfg.geminiApiUrl || DEFAULT_GEMINI_BASE_URL).trim();
  const keyOrPwd = String(aCfg.geminiApiKey || '').trim();
  const official = isOfficialGeminiUrl(rawUrl);

  // 酒馆后端转发（与酒馆 Google AI Studio 反向代理 100% 同一通路，零 CORS）
  if (transport === 'st_proxy' && ctx.isST && (!official || !keyOrPwd)) {
    const proxyRoot = official ? '' : normalizeGeminiProxyRoot(rawUrl);
    const payload = {
      messages,
      model,
      temperature: Number(aCfg.temperature ?? 0.7),
      max_tokens: Math.max(Number(maxTokens) || 1024, 256),
      stream: false,
      chat_completion_source: 'makersuite',
      use_makersuite_sysprompt: true,
    };
    if (proxyRoot) payload.reverse_proxy = proxyRoot;
    if (keyOrPwd) payload.proxy_password = keyOrPwd;
    return await postStChatGenerate(payload);
  }

  // 浏览器直连原生 Gemini REST API（完整支持纯文本与多模态 image_url 识图消息）
  const base = normalizeGeminiBaseUrl(rawUrl);
  const url = buildGeminiUrl(base, `/models/${encodeURIComponent(model)}:generateContent`, keyOrPwd);

  const sysTexts = [];
  const contents = [];
  for (const m of messages || []) {
    if (!m || !m.content) continue;
    if (m.role === 'system') {
      if (typeof m.content === 'string') {
        sysTexts.push(m.content);
      } else if (Array.isArray(m.content)) {
        const txt = m.content
          .filter((p) => p && (typeof p === 'string' || p.type === 'text'))
          .map((p) => (typeof p === 'string' ? p : p.text || ''))
          .join('\n')
          .trim();
        if (txt) sysTexts.push(txt);
      }
    } else {
      const parts = convertOpenAiContentToGeminiParts(m.content);
      if (parts.length > 0) {
        contents.push({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts,
        });
      }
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

  let resp;
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw wrapFetchError(err, true, base);
  }
  if (!resp.ok) {
    const detail = (await resp.text().catch(() => resp.statusText)).slice(0, 220);
    throw new Error(`Google AI Studio 请求失败（HTTP ${resp.status}）：${detail}`);
  }
  const data = await resp.json();
  if (data?.promptFeedback?.blockReason) {
    throw new Error(`Gemini 拦截了本次请求（原因：${data.promptFeedback.blockReason}）`);
  }

  const content = extractTextFromBackendResponse(data);
  if (!content) {
    throw new Error(formatEmptyAiReplyError(data, 'Gemini 未返回有效文本内容'));
  }
  return content;
}

/**
 * 调用 OpenAI 兼容 chat/completions（支持酒馆后端转发与浏览器直连）
 */
async function callOpenAICompat(messages, cfg, { maxTokens = 1024 } = {}) {
  const ctx = getStContext();
  const transport = getAssistantTransport(cfg);
  const model = String(cfg.assistant?.model || '').trim();
  if (!model) throw new Error('请先在「副AI」页选择或填写模型名');

  const openAiBase = normalizeOpenAIBaseUrl(cfg.assistant?.apiUrl);
  if (!openAiBase) throw new Error('请先在「副AI」页填写 OpenAI 兼容 API 地址');

  if (transport === 'st_proxy' && ctx.isST) {
    return await postStChatGenerate({
      chat_completion_source: 'custom',
      custom_url: openAiBase,
      custom_include_headers: buildStProxyIncludeHeaders(cfg.assistant?.apiKey),
      model,
      temperature: Number(cfg.assistant?.temperature ?? 0.7),
      max_tokens: Number(maxTokens) || 1024,
      stream: false,
      messages,
    });
  }

  const url = `${openAiBase}/chat/completions`;
  let resp;
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers: getOpenAIHeaders(cfg),
      body: JSON.stringify({
        model,
        temperature: Number(cfg.assistant?.temperature ?? 0.7),
        max_tokens: Number(maxTokens) || 1024,
        messages,
      }),
    });
  } catch (err) {
    throw wrapFetchError(err, true, openAiBase);
  }
  if (!resp.ok) {
    const detail = (await resp.text().catch(() => resp.statusText)).slice(0, 220);
    throw new Error(`副 AI 请求失败（HTTP ${resp.status}）：${detail}`);
  }
  const data = await resp.json();
  const content = extractTextFromBackendResponse(data);
  if (!content) {
    throw new Error(formatEmptyAiReplyError(data, '副 AI 未返回有效文本内容'));
  }
  return content;
}

/**
 * 统一调用当前配置的副 AI（自动按 provider 路由：复用酒馆 / Google AI Studio / OpenAI 兼容）
 */
export async function callAssistantChat(messages, cfg = getConfig(), options = {}) {
  const maxTokens = options.maxTokens ?? Number(cfg.assistant?.maxTokens || 1024);
  const provider = getAssistantProvider(cfg);
  if (provider === 'st_current') {
    return await callSillyTavernCurrent(messages, cfg, { maxTokens });
  }
  if (provider === 'gemini') {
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
    { maxTokens: provider === 'openai' ? 32 : 256 }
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

export async function generateTagWithAssistant(targetMessageText, recentMessages = null, cfg = getConfig()) {
  const start = Date.now();
  const cleanedTarget = cleanTextForAssistant(targetMessageText, cfg);
  if (!cleanedTarget) {
    throw new Error('本楼正文清洗后为空，无法交给副 AI 写词');
  }

  const recent = Array.isArray(recentMessages)
    ? recentMessages
    : getRecentChatMessages(cfg.assistant?.contextFloors || 3, cfg);

  const detectedHits = detectCharactersInText(cleanedTarget, cfg);
  const charDirective = buildDetectedCharactersDirective(detectedHits);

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
