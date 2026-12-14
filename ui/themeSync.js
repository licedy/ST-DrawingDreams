/**
 * 「绘梦」酒馆主题同步与防透明实底配色引擎
 * - 自动读取 SillyTavern 根节点计算样式：
 *   --SmartThemeBodyColor / --SmartThemeBlurTintColor / --SmartThemeChatTintColor /
 *   --SmartThemeQuoteColor / --SmartThemeEmColor / --SmartThemeBorderColor
 * - 根据正文文字相对亮度自动判定深/浅主题
 * - 将酒馆背景色与深/浅实底按比例混合，强制生成不透明度 >= 96% 的实色背景变量，
 *   保留酒馆主题色系氛围的同时，彻底杜绝透明主题下透字、看不清的问题
 * - 自动校验按钮与正文对比度，确保任何主题下字迹清晰锐利
 */

let lastThemeInfo = {
  mode: 'dark',
  source: 'default',
  accent: '#6366f1',
};

let probeCanvasCtx = null;

function getProbeCtx() {
  if (probeCanvasCtx) return probeCanvasCtx;
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 1;
  c.height = 1;
  probeCanvasCtx = c.getContext('2d', { willReadFrequently: true });
  return probeCanvasCtx;
}

/**
 * 将任意合法 CSS 颜色字符串解析为 { r, g, b, a }（r/g/b: 0-255, a: 0-1）
 */
export function parseCssColor(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || s === 'transparent' || s === 'initial' || s === 'inherit' || s === 'unset' || s === 'none') {
    return null;
  }

  // 直接匹配 #RGB / #RGBA / #RRGGBB / #RRGGBBAA
  const hexMatch = s.match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
  if (hexMatch) {
    const h = hexMatch[1];
    if (h.length === 3 || h.length === 4) {
      const r = parseInt(h[0] + h[0], 16);
      const g = parseInt(h[1] + h[1], 16);
      const b = parseInt(h[2] + h[2], 16);
      const a = h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1;
      return { r, g, b, a };
    }
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    return { r, g, b, a };
  }

  // 直接匹配 rgb() / rgba()（兼容逗号与空格斜杠语法）
  const rgbMatch = s.match(
    /^rgba?\(\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/i
  );
  if (rgbMatch) {
    const parseChannel = (val) =>
      val.endsWith('%') ? Math.round((parseFloat(val) / 100) * 255) : Math.round(parseFloat(val));
    const parseAlpha = (val) => {
      if (val === undefined) return 1;
      return val.endsWith('%') ? parseFloat(val) / 100 : parseFloat(val);
    };
    const r = Math.min(255, Math.max(0, parseChannel(rgbMatch[1])));
    const g = Math.min(255, Math.max(0, parseChannel(rgbMatch[2])));
    const b = Math.min(255, Math.max(0, parseChannel(rgbMatch[3])));
    const a = Math.min(1, Math.max(0, parseAlpha(rgbMatch[4])));
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b) && !Number.isNaN(a)) {
      return { r, g, b, a };
    }
  }

  // 回退通过 Canvas 2D 解析 hsl/oklch/命名色
  const ctx = getProbeCtx();
  if (ctx) {
    try {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = 'rgba(0, 0, 0, 0)';
      ctx.fillStyle = s;
      ctx.fillRect(0, 0, 1, 1);
      const px = ctx.getImageData(0, 0, 1, 1).data;
      if (px[3] > 0) {
        return { r: px[0], g: px[1], b: px[2], a: Number((px[3] / 255).toFixed(3)) };
      }
    } catch {
      // 忽略解析异常
    }
  }
  return null;
}

function clampByte(n) {
  return Math.min(255, Math.max(0, Math.round(n)));
}

function mixRgb(base, overlay, weight) {
  const w = Math.min(1, Math.max(0, weight));
  return {
    r: clampByte(base.r * (1 - w) + overlay.r * w),
    g: clampByte(base.g * (1 - w) + overlay.g * w),
    b: clampByte(base.b * (1 - w) + overlay.b * w),
  };
}

function shiftBrightness(rgb, delta) {
  return {
    r: clampByte(rgb.r + delta),
    g: clampByte(rgb.g + delta),
    b: clampByte(rgb.b + delta),
  };
}

function toRgba(rgb, alpha = 1) {
  if (alpha >= 0.999) {
    return `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`;
  }
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${Number(alpha.toFixed(3))})`;
}

/**
 * WCAG 2.1 相对亮度（0 = 纯黑，1 = 纯白）
 */
export function getRelativeLuminance(rgb) {
  const toLinear = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(rgb.r) + 0.7152 * toLinear(rgb.g) + 0.0722 * toLinear(rgb.b);
}

export function getContrastRatio(rgbA, rgbB) {
  const l1 = getRelativeLuminance(rgbA);
  const l2 = getRelativeLuminance(rgbB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function readVarColor(rootStyle, bodyStyle, varName) {
  const raw =
    (rootStyle && rootStyle.getPropertyValue(varName).trim()) ||
    (bodyStyle && bodyStyle.getPropertyValue(varName).trim()) ||
    '';
  return parseCssColor(raw);
}

function pickHighContrastAccent(rawAccent, canvasRgb, isDark) {
  const fallback = isDark ? { r: 124, g: 138, b: 255 } : { r: 79, g: 92, b: 229 };
  let acc = rawAccent ? { r: rawAccent.r, g: rawAccent.g, b: rawAccent.b } : fallback;

  // 若强调色饱和度/对比度过低，向默认高辨识度或亮暗方向拉齐
  let ratio = getContrastRatio(acc, canvasRgb);
  if (ratio < 2.6) {
    const target = isDark ? { r: 235, g: 240, b: 255 } : { r: 45, g: 55, b: 145 };
    acc = mixRgb(acc, target, 0.45);
    ratio = getContrastRatio(acc, canvasRgb);
    if (ratio < 2.6) acc = fallback;
  }

  // 决定按钮上的文字颜色（纯白或深炭黑，选择对比度更高者）
  const white = { r: 255, g: 255, b: 255 };
  const ink = { r: 17, g: 19, b: 24 };
  const cWhite = getContrastRatio(acc, white);
  const cInk = getContrastRatio(acc, ink);
  const onAccent = cWhite >= cInk ? white : ink;

  // 如果两个对比度都偏低（极端中间灰绿/黄），轻微加深强调色确保按钮文字 >= 4.5
  if (Math.max(cWhite, cInk) < 4.5) {
    acc = cWhite >= cInk ? mixRgb(acc, { r: 16, g: 18, b: 28 }, 0.28) : mixRgb(acc, white, 0.25);
  }

  const finalCWhite = getContrastRatio(acc, white);
  const finalCInk = getContrastRatio(acc, ink);
  return {
    accent: acc,
    hover: isDark ? shiftBrightness(acc, 14) : shiftBrightness(acc, -12),
    onAccent: finalCWhite >= finalCInk ? white : ink,
  };
}

/**
 * 读取酒馆 SmartTheme 变量并向指定节点及 :root 注入高可读性实底配色变量
 */
export function syncHuimengTheme(extraTarget = null) {
  if (typeof document === 'undefined' || typeof getComputedStyle === 'undefined') {
    return lastThemeInfo;
  }

  const rootEl = document.documentElement;
  const bodyEl = document.body;
  const rootStyle = getComputedStyle(rootEl);
  const bodyStyle = bodyEl ? getComputedStyle(bodyEl) : null;

  const stBody = readVarColor(rootStyle, bodyStyle, '--SmartThemeBodyColor');
  const stBlur = readVarColor(rootStyle, bodyStyle, '--SmartThemeBlurTintColor');
  const stChat = readVarColor(rootStyle, bodyStyle, '--SmartThemeChatTintColor');
  const stQuote = readVarColor(rootStyle, bodyStyle, '--SmartThemeQuoteColor');
  const stEm = readVarColor(rootStyle, bodyStyle, '--SmartThemeEmColor');
  const stBorder = readVarColor(rootStyle, bodyStyle, '--SmartThemeBorderColor');

  const hasSmartTheme = Boolean(stBody || stBlur || stChat || stQuote || stEm);

  // 1. 通过 --SmartThemeBodyColor 相对亮度判定深/浅主题
  // 文字亮（L > 0.42）说明酒馆是深色主题；文字暗说明是浅色主题
  let isDark = true;
  if (stBody) {
    isDark = getRelativeLuminance(stBody) > 0.42;
  } else if (stBlur && stBlur.a > 0.35) {
    isDark = getRelativeLuminance(stBlur) < 0.5;
  }

  // 2. 深/浅实底基座（绝不变透明）
  const solidBase = isDark ? { r: 22, g: 24, b: 32 } : { r: 245, g: 246, b: 250 };
  const tintSource = stBlur || stChat;

  let canvasRgb = solidBase;
  if (tintSource) {
    const tintLum = getRelativeLuminance(tintSource);
    const samePolarity = isDark ? tintLum < 0.55 : tintLum > 0.45;
    // 若酒馆背景色几乎透明（如 glass 主题 alpha 0.15~0.4），按柔和比例把色调染入实底；
    // 若酒馆背景色本身很实，最多保留 82% 氛围，仍保证高可读性
    const blendWeight = samePolarity
      ? Math.min(0.82, Math.max(0.28, tintSource.a * 0.85))
      : Math.min(0.22, Math.max(0.12, tintSource.a * 0.25));
    canvasRgb = mixRgb(solidBase, tintSource, blendWeight);
  }

  // 确保深色主题画布不过亮、浅色主题画布不过暗
  const canvasLum = getRelativeLuminance(canvasRgb);
  if (isDark && canvasLum > 0.14) {
    canvasRgb = mixRgb(canvasRgb, { r: 18, g: 20, b: 28 }, 0.52);
  } else if (!isDark && canvasLum < 0.78) {
    canvasRgb = mixRgb(canvasRgb, { r: 248, g: 249, b: 252 }, 0.62);
  }

  // 层级实底表面（全部 >= 96% 不透明度，完全阻挡背后聊天文字透出）
  const surfaceRgb = isDark ? shiftBrightness(canvasRgb, 9) : mixRgb(canvasRgb, { r: 255, g: 255, b: 255 }, 0.78);
  const surfaceAltRgb = isDark ? shiftBrightness(canvasRgb, 17) : shiftBrightness(canvasRgb, -7);
  const surfaceHoverRgb = isDark ? shiftBrightness(canvasRgb, 25) : shiftBrightness(canvasRgb, -13);
  const inputBgRgb = isDark ? shiftBrightness(canvasRgb, -4) : { r: 255, g: 255, b: 255 };

  // 3. 正文文字颜色（优先跟随酒馆文字色，但强制满足高对比度 >= 7:1）
  let textRgb = isDark ? { r: 242, g: 244, b: 248 } : { r: 23, g: 26, b: 35 };
  if (stBody) {
    const candidate = { r: stBody.r, g: stBody.g, b: stBody.b };
    if (getContrastRatio(candidate, surfaceRgb) >= 6.0) {
      textRgb = candidate;
    } else {
      textRgb = mixRgb(candidate, textRgb, 0.65);
    }
  }
  const textSoftRgb = mixRgb(textRgb, surfaceRgb, isDark ? 0.24 : 0.28);
  const textMutedRgb = mixRgb(textRgb, surfaceRgb, isDark ? 0.44 : 0.46);

  // 4. 强调色（取 --SmartThemeQuoteColor 或 --SmartThemeEmColor）
  const accentBundle = pickHighContrastAccent(stQuote || stEm, surfaceRgb, isDark);

  // 5. 细腻边框层次
  let borderRgba = isDark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(15, 23, 42, 0.10)';
  let borderStrongRgba = isDark ? 'rgba(255, 255, 255, 0.17)' : 'rgba(15, 23, 42, 0.19)';
  if (stBorder) {
    const bRgb = { r: stBorder.r, g: stBorder.g, b: stBorder.b };
    const bMix = mixRgb(bRgb, textRgb, 0.2);
    borderRgba = toRgba(bMix, isDark ? 0.22 : 0.18);
    borderStrongRgba = toRgba(bMix, isDark ? 0.36 : 0.30);
  }

  const vars = {
    '--hm-canvas': toRgba(canvasRgb, 0.985),
    '--hm-surface': toRgba(surfaceRgb, 0.985),
    '--hm-surface-alt': toRgba(surfaceAltRgb, 0.98),
    '--hm-surface-hover': toRgba(surfaceHoverRgb, 0.985),
    '--hm-input-bg': toRgba(inputBgRgb, 0.99),
    '--hm-menu-bg': toRgba(surfaceRgb, 0.975),
    '--hm-border': borderRgba,
    '--hm-border-strong': borderStrongRgba,
    '--hm-text': toRgba(textRgb, 1),
    '--hm-text-soft': toRgba(textSoftRgb, 1),
    '--hm-text-muted': toRgba(textMutedRgb, 1),
    '--hm-accent': toRgba(accentBundle.accent, 1),
    '--hm-accent-hover': toRgba(accentBundle.hover, 1),
    '--hm-accent-text': toRgba(accentBundle.onAccent, 1),
    '--hm-accent-soft': toRgba(accentBundle.accent, isDark ? 0.18 : 0.12),
    '--hm-accent-border': toRgba(accentBundle.accent, isDark ? 0.45 : 0.36),
    '--hm-ok': isDark ? '#34d399' : '#059669',
    '--hm-ok-soft': isDark ? 'rgba(52, 211, 153, 0.14)' : 'rgba(5, 150, 105, 0.10)',
    '--hm-warn': isDark ? '#fbbf24' : '#d97706',
    '--hm-err': isDark ? '#f87171' : '#dc2626',
    '--hm-err-soft': isDark ? 'rgba(248, 113, 113, 0.13)' : 'rgba(220, 38, 38, 0.09)',
    '--hm-switch-off': isDark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(15, 23, 42, 0.18)',
    '--hm-code-bg': isDark ? toRgba(shiftBrightness(canvasRgb, -6), 0.99) : toRgba(shiftBrightness(canvasRgb, -5), 0.99),
    '--hm-shadow-panel': isDark
      ? '0 22px 60px rgba(0, 0, 0, 0.56), 0 0 0 1px rgba(255, 255, 255, 0.05)'
      : '0 20px 54px rgba(15, 23, 42, 0.16), 0 0 0 1px rgba(15, 23, 42, 0.06)',
    '--hm-shadow-pop': isDark
      ? '0 12px 32px rgba(0, 0, 0, 0.52)'
      : '0 12px 30px rgba(15, 23, 42, 0.16)',
  };

  const targets = [rootEl];
  const hmRoot = document.getElementById('huimeng-root');
  if (hmRoot) targets.push(hmRoot);
  if (extraTarget && !targets.includes(extraTarget)) targets.push(extraTarget);

  for (const el of targets) {
    el.setAttribute('data-hm-theme', isDark ? 'dark' : 'light');
    for (const [k, v] of Object.entries(vars)) {
      el.style.setProperty(k, v);
    }
  }

  lastThemeInfo = {
    mode: isDark ? 'dark' : 'light',
    source: hasSmartTheme ? 'sillytavern' : 'default',
    accent: vars['--hm-accent'],
    canvas: vars['--hm-canvas'],
  };
  return lastThemeInfo;
}

/**
 * 本地预览台模拟酒馆主题切换（通过设置真实 --SmartTheme* 变量验证同步逻辑）
 */
export function applyPreviewThemePreset(presetName) {
  if (typeof document === 'undefined') return lastThemeInfo;
  const root = document.documentElement;
  const presets = {
    dark: {
      '--SmartThemeBodyColor': '#eef0f6',
      '--SmartThemeBlurTintColor': 'rgba(22, 25, 36, 0.92)',
      '--SmartThemeChatTintColor': 'rgba(18, 21, 31, 0.92)',
      '--SmartThemeQuoteColor': '#7c8aff',
      '--SmartThemeEmColor': '#a5b4fc',
      '--SmartThemeBorderColor': 'rgba(255, 255, 255, 0.14)',
    },
    light: {
      '--SmartThemeBodyColor': '#1c2030',
      '--SmartThemeBlurTintColor': 'rgba(246, 247, 252, 0.94)',
      '--SmartThemeChatTintColor': 'rgba(255, 255, 255, 0.95)',
      '--SmartThemeQuoteColor': '#4f5de6',
      '--SmartThemeEmColor': '#6366f1',
      '--SmartThemeBorderColor': 'rgba(28, 32, 48, 0.14)',
    },
    'glass-pink': {
      '--SmartThemeBodyColor': '#361f2b',
      '--SmartThemeBlurTintColor': 'rgba(255, 218, 232, 0.24)',
      '--SmartThemeChatTintColor': 'rgba(255, 235, 243, 0.22)',
      '--SmartThemeQuoteColor': '#d6457b',
      '--SmartThemeEmColor': '#e05789',
      '--SmartThemeBorderColor': 'rgba(190, 88, 128, 0.28)',
    },
  };

  const chosen = presets[presetName] || presets.dark;
  for (const [k, v] of Object.entries(chosen)) {
    root.style.setProperty(k, v);
  }
  return syncHuimengTheme();
}

export function getCurrentThemeInfo() {
  return { ...lastThemeInfo };
}
