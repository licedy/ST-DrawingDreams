const express = require('express');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const ROOT_DIR = __dirname;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function collectFilesRecursive(dir, basePrefix) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    const rel = basePrefix ? `${basePrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursive(abs, rel));
    } else if (entry.isFile()) {
      results.push({ abs, rel });
    }
  }
  return results;
}

const HUIMENG_CORE_ENTRIES = ['manifest.json', 'index.js', 'style.css', 'core', 'ui'];

function collectHuimengCoreFiles(rootDir, rootFolderName) {
  const results = [];
  for (const name of HUIMENG_CORE_ENTRIES) {
    const abs = path.join(rootDir, name);
    if (!fs.existsSync(abs)) continue;
    const stat = fs.statSync(abs);
    const rel = rootFolderName ? `${rootFolderName}/${name}` : name;
    if (stat.isDirectory()) {
      results.push(...collectFilesRecursive(abs, rel));
    } else if (stat.isFile()) {
      results.push({ abs, rel });
    }
  }
  return results;
}

function buildZipBuffer(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const raw = fs.readFileSync(file.abs);
    const compressed = zlib.deflateRawSync(raw);
    const nameBuf = Buffer.from(file.rel, 'utf8');
    const crc = crc32(raw);

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    lfh.writeUInt16LE(8, 8); // Deflate
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compressed.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, compressed);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(8, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(compressed.length, 20);
    cdh.writeUInt32LE(raw.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);

    centralParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + compressed.length;
  }

  const centralDirSize = centralParts.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDirSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

// 本地预览台模拟 SillyTavern 服务端正常存储空间（user/images/<ch_name>/<filename>.<format>）
const previewUserImages = new Map();

function guessPreviewMime(filePath) {
  const lower = String(filePath || '').toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.json')) return 'application/json; charset=utf-8';
  return 'image/png';
}

app.use(express.json({ limit: '60mb' }));

app.post('/api/images/upload', (req, res) => {
  const { image, format = 'png', ch_name = 'default', filename } = req.body || {};
  if (!image || typeof image !== 'string') {
    return res.status(400).json({ error: 'Missing base64 image data' });
  }
  const safeFolder = String(ch_name || 'default')
    .trim()
    .replace(/[\\/:*?"<>|..]+/g, '_') || 'default';
  const safeExt = String(format || 'png')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '') || 'png';
  const baseName = String(filename || `${Date.now()}`)
    .trim()
    .replace(/[\\/:*?"<>|..]+/g, '_') || `${Date.now()}`;

  let finalName = baseName;
  let relPath = `user/images/${safeFolder}/${finalName}.${safeExt}`;
  let suffix = 1;
  while (previewUserImages.has(relPath)) {
    finalName = `${baseName}_${suffix++}`;
    relPath = `user/images/${safeFolder}/${finalName}.${safeExt}`;
  }

  const rawB64 = image.includes(',') ? image.split(',')[1] : image;
  const buf = Buffer.from(rawB64, 'base64');
  previewUserImages.set(relPath, {
    buffer: buf,
    mimeType: guessPreviewMime(relPath),
    updatedAt: Date.now(),
  });
  return res.json({ path: relPath });
});

app.post('/api/images/delete', (req, res) => {
  const rawPath = String(req.body?.path || '').trim().replace(/^\/+/, '');
  if (!rawPath || !rawPath.startsWith('user/images/')) {
    return res.status(400).json({ error: 'Invalid path' });
  }
  previewUserImages.delete(rawPath);
  return res.json({ ok: true });
});

app.get(/^\/user\/images\/(.+)$/, (req, res) => {
  let subPath = req.params[0] || '';
  try {
    subPath = decodeURIComponent(subPath);
  } catch {
    // 保持原路径
  }
  const key = `user/images/${subPath}`;
  const entry = previewUserImages.get(key);
  if (!entry) {
    return res.status(404).type('text/plain').send('Not found');
  }
  res.setHeader('Content-Type', entry.mimeType || 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  return res.send(entry.buffer);
});

app.use('/scripts/extensions/third-party/ST-DrawingDreams', express.static(ROOT_DIR));
app.use('/scripts/extensions/third-party/huimeng', express.static(ROOT_DIR));
app.use(express.static(ROOT_DIR));

app.get('/api/download-huimeng', (_req, res) => {
  const files = collectHuimengCoreFiles(ROOT_DIR, 'ST-DrawingDreams');
  if (!files.length) {
    return res.status(404).type('text/plain').send('ST-DrawingDreams core files not found');
  }
  const zipBuf = buildZipBuffer(files);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="ST-DrawingDreams.zip"');
  res.setHeader('Content-Length', zipBuf.length);
  return res.send(zipBuf);
});

app.get('/api/download-worldbook', (_req, res) => {
  const wbPath = path.join(ROOT_DIR, 'public', 'assets', 'huimeng-worldbook-2.4.json');
  if (!fs.existsSync(wbPath)) {
    return res.status(404).type('text/plain').send('worldbook json not found');
  }
  const buf = fs.readFileSync(wbPath);
  const utf8Name = encodeURIComponent('喵喵文生图2.3.0-绘梦变量版.json');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `attachment; filename="huimeng-worldbook-2.3.0-var.json"; filename*=UTF-8''${utf8Name}`);
  res.setHeader('Content-Length', buf.length);
  return res.send(buf);
});

app.get('/', (_req, res) => {
  const wbPath = path.join(ROOT_DIR, 'public', 'assets', 'huimeng-worldbook-2.4.json');
  const embeddedWbRaw = fs.existsSync(wbPath) ? fs.readFileSync(wbPath, 'utf8') : '';
  const safeEmbeddedWb = embeddedWbRaw.replace(/<\//g, '<\\/');
  const page = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>绘梦 · SillyTavern 文生图插件预览台</title>
  <link rel="stylesheet" href="/style.css" />
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      min-height: 100%;
      background: #0d0e11;
      color: #f3f4f6;
      font-family: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, sans-serif;
    }
    .wb-topbar {
      position: sticky;
      top: 0;
      z-index: 9000;
      min-height: 52px;
      padding: 6px 14px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      background: #17191e;
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    }
    .wb-controls {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }
    .wb-brand {
      font-size: 15px;
      font-weight: 700;
      color: #f3f4f6;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .wb-modes {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 3px;
      border-radius: 10px;
      background: #111216;
      border: 1px solid rgba(255, 255, 255, 0.08);
    }
    .wb-mode-btn {
      min-height: 32px;
      padding: 0 10px;
      border-radius: 7px;
      border: none;
      background: transparent;
      color: #b8bec9;
      font-size: 12.5px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
    }
    .wb-mode-btn.is-active {
      background: #e06c4e;
      color: #ffffff;
    }
    body.wb-theme-light {
      background: #eceff5;
      color: #1f2430;
    }
    body.wb-theme-glass {
      background: radial-gradient(circle at 20% 20%, #ffd1e6 0%, #c9b6ff 45%, #8ec5fc 100%);
      color: #2c1e2a;
    }
    .wb-stage {
      padding: 18px 16px 88px;
      display: flex;
      justify-content: center;
    }
    .wb-shell {
      width: 100%;
      max-width: 1240px;
      display: grid;
      grid-template-columns: minmax(0, 1.35fr) minmax(300px, 0.85fr);
      gap: 18px;
      align-items: start;
    }
    .wb-shell.is-mobile {
      width: 360px;
      max-width: 360px;
      grid-template-columns: 360px;
      gap: 14px;
    }
    .wb-panel-host {
      width: 100%;
      height: 740px;
      border-radius: 16px;
      overflow: hidden;
      border: 1px solid rgba(255, 255, 255, 0.1);
      background: #131417;
      box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45);
    }
    .wb-shell.is-mobile .wb-panel-host {
      width: 360px;
      height: 680px;
      border-radius: 22px;
      border: 1px solid rgba(255, 255, 255, 0.16);
    }
    .wb-chat-card {
      width: 100%;
      border-radius: 16px;
      border: 1px solid rgba(255, 255, 255, 0.09);
      background: #17191e;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }
    .wb-chat-head {
      padding: 12px 14px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .wb-chat-title {
      font-size: 14px;
      font-weight: 600;
      color: #f3f4f6;
    }
    .wb-chat-body {
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .wb-mes {
      padding: 12px;
      border-radius: 12px;
      background: #1f2229;
      border: 1px solid rgba(255, 255, 255, 0.06);
      font-size: 13.5px;
      line-height: 1.65;
      color: #e5e7eb;
    }
    .wb-mes-name {
      font-size: 12px;
      font-weight: 600;
      color: #e06c4e;
      margin-bottom: 6px;
    }
    .wb-chat-tools {
      padding: 10px 14px 14px;
      border-top: 1px solid rgba(255, 255, 255, 0.06);
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .wb-btn {
      min-height: 36px;
      padding: 0 11px;
      border-radius: 8px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: #23262d;
      color: #e5e7eb;
      font-size: 12.5px;
      cursor: pointer;
      white-space: nowrap;
    }
    .wb-btn:hover {
      background: #2c303a;
      border-color: rgba(224, 108, 78, 0.55);
    }
    .wb-sim-send-form {
      padding: 8px 14px;
      border-top: 1px solid rgba(255, 255, 255, 0.06);
      background: rgba(15, 17, 22, 0.48);
    }
    .wb-sim-qr-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }
    .wb-sim-qr-hint {
      font-size: 11.5px;
      color: #8b93a7;
      white-space: nowrap;
    }
    .wb-sim-qr-bar .qr--buttons {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }
    .wb-dummy-qr,
    .wb-sim-qr-bar .qr--button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      min-height: 26px;
      padding: 2px 10px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: #23262d;
      color: #cbd5e1;
      font-size: 12px;
      cursor: pointer;
      user-select: none;
    }
    .wb-dummy-qr:hover,
    .wb-sim-qr-bar .qr--button:hover {
      background: #2c303a;
    }
    .wb-sim-qr-bar .qr--button.is-pure-on {
      border-color: var(--hm-accent);
      background: var(--hm-accent-soft);
      color: var(--hm-accent);
    }
    @media (max-width: 960px) {
      .wb-shell:not(.is-mobile) {
        grid-template-columns: 1fr;
      }
    }
  </style>
</head>
<body>
  <header class="wb-topbar">
    <div class="wb-brand">绘梦预览台</div>
    <div class="wb-controls">
      <div class="wb-modes" role="tablist" aria-label="视图宽度切换">
        <button type="button" class="wb-mode-btn is-active" id="wb-btn-mobile" data-view="mobile">360px 手机</button>
        <button type="button" class="wb-mode-btn" id="wb-btn-desktop" data-view="desktop">电脑宽屏</button>
      </div>
      <div class="wb-modes" role="tablist" aria-label="模拟酒馆主题">
        <button type="button" class="wb-mode-btn is-active" data-theme="dark">暗黑酒馆</button>
        <button type="button" class="wb-mode-btn" data-theme="light">浅白酒馆</button>
        <button type="button" class="wb-mode-btn" data-theme="glass-pink">透明玻璃粉</button>
      </div>
      <button type="button" class="wb-btn" id="wb-dl-plugin" style="display:inline-flex;align-items:center;background:#e06c4e;border-color:#e06c4e;color:#fff;font-weight:600;">下载插件包</button>
      <button type="button" class="wb-btn" id="wb-dl-worldbook" style="display:inline-flex;align-items:center;background:#2f6f5e;border-color:#2f6f5e;color:#fff;font-weight:600;">下载世界书 2.3.0 变量版 (.json)</button>
    </div>
  </header>

  <div class="wb-stage">
    <div class="wb-shell is-mobile" id="wb-shell">
      <div class="wb-panel-host hm-force-mobile" id="wb-panel-host"></div>

      <section class="wb-chat-card" aria-label="模拟酒馆聊天消息测试区">
        <div class="wb-chat-head">
          <span class="wb-chat-title">模拟酒馆聊天区（标记与 ⋮ 菜单验证）</span>
          <span style="font-size:12px;color:#848b99;">.mes_text</span>
        </div>
        <div class="wb-chat-body" id="hm-preview-chat">
          <div class="wb-mes">
            <div class="wb-mes-name">角色对话示例</div>
            <div class="mes_text" id="wb-sample-mes">&lt;thinking&gt;思考链防误抓演示：image###ignored_inside_thinking###&lt;/thinking&gt;<br/>雨后的石板路映着暖黄街灯，她撑起透明雨伞回过头看向你。<br/>image###1girl, silver hair, transparent umbrella, rainy night street, warm lantern glow, 832x1216###</div>
          </div>
        </div>
        <div id="send_form" class="wb-sim-send-form">
          <div id="qr--bar" class="wb-sim-qr-bar flex-container flexGap5">
            <span class="wb-sim-qr-hint">酒馆快速回复栏：</span>
            <div class="qr--buttons">
              <button type="button" class="qr--button menu_button interactable wb-dummy-qr" id="wb-dummy-qr-btn">继续剧情</button>
            </div>
          </div>
        </div>
        <div class="wb-chat-tools">
          <button type="button" class="wb-btn" id="wb-btn-rescan">扫描测试消息</button>
          <button type="button" class="wb-btn" id="wb-seed-cache">写入一张演示缓存图（可连点测多版本）</button>
          <button type="button" class="wb-btn" id="wb-reset-mes">重置示例消息</button>
          <button type="button" class="wb-btn" id="wb-seed-legacy">模拟旧版 st-chatu8 配置</button>
        </div>
      </section>
    </div>
  </div>

  <script id="wb-embedded-worldbook" type="application/json">${safeEmbeddedWb}</script>
  <script>
    window.__HUIMENG_MANUAL_BOOT__ = true;
  </script>
  <script type="module">
    import { bootstrapHuimeng } from '/index.js';
    import { saveImageToCache } from '/core/storage.js';
    import { getStContext } from '/core/stBridge.js';
    import { applyPreviewThemePreset } from '/ui/themeSync.js';

    const SAMPLE_TAG = '1girl, silver hair, transparent umbrella, rainy night street, warm lantern glow, 832x1216';
    const SAMPLE_HTML = '&lt;thinking&gt;思考链防误抓演示：image###ignored_inside_thinking###&lt;/thinking&gt;<br/>雨后的石板路映着暖黄街灯，她撑起透明雨伞回过头看向你。<br/>image###' + SAMPLE_TAG + '###';

    const host = document.getElementById('wb-panel-host');
    const shell = document.getElementById('wb-shell');
    const btnMobile = document.getElementById('wb-btn-mobile');
    const btnDesktop = document.getElementById('wb-btn-desktop');
    let demoSeedCount = 0;

    const api = await bootstrapHuimeng({
      mountTarget: host,
      embedded: true,
      mountFab: true,
      onFabClick: () => {
        host.scrollIntoView({ behavior: 'smooth', block: 'center' });
        api.showToast('悬浮球已响应：装进酒馆后可一键展开/收起面板');
      },
    });

    applyPreviewThemePreset('dark', api.panel.el);

    function setViewMode(mode) {
      const isMob = mode === 'mobile';
      shell.classList.toggle('is-mobile', isMob);
      host.classList.toggle('hm-force-mobile', isMob);
      btnMobile.classList.toggle('is-active', isMob);
      btnDesktop.classList.toggle('is-active', !isMob);
    }

    btnMobile.addEventListener('click', () => setViewMode('mobile'));
    btnDesktop.addEventListener('click', () => setViewMode('desktop'));

    document.querySelectorAll('[data-theme]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const theme = btn.dataset.theme;
        document.querySelectorAll('[data-theme]').forEach((b) => b.classList.toggle('is-active', b === btn));
        document.body.classList.toggle('wb-theme-light', theme === 'light');
        document.body.classList.toggle('wb-theme-glass', theme === 'glass-pink');
        applyPreviewThemePreset(theme, api.panel.el);
        api.showToast(
          theme === 'glass-pink'
            ? '已切换透明玻璃粉酒馆主题（自动实底防透明）'
            : theme === 'light'
              ? '已切换浅白酒馆主题'
              : '已切换暗黑酒馆主题'
        );
      });
    });

    function triggerBlobDownload(blob, filename) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 15000);
    }

    document.getElementById('wb-dl-worldbook').addEventListener('click', async () => {
      try {
        let rawJson = (document.getElementById('wb-embedded-worldbook')?.textContent || '').trim();
        if (!rawJson) {
          const resp = await fetch('/api/download-worldbook?t=' + Date.now(), {
            cache: 'no-store',
            credentials: 'same-origin',
          });
          rawJson = await resp.text();
        }
        const parsed = JSON.parse(rawJson);
        if (!parsed || typeof parsed.entries !== 'object') {
          throw new Error('世界书 JSON 结构校验未通过');
        }
        const cleanBytes = JSON.stringify(parsed);
        const blob = new Blob([cleanBytes], { type: 'application/json;charset=utf-8' });
        triggerBlobDownload(blob, '喵喵文生图2.3.0-绘梦变量版.json');
        api.showToast('原版 2.3.0 变量版世界书已下载（仅接入 $角色名$ 变量，原提示词零改动）', 'success');
      } catch (err) {
        api.showToast('下载世界书失败：' + (err?.message || err), 'error');
      }
    });

    document.getElementById('wb-dl-plugin').addEventListener('click', async () => {
      try {
        const resp = await fetch('/api/download-huimeng?t=' + Date.now(), {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        const ab = await resp.arrayBuffer();
        const u8 = new Uint8Array(ab);
        if (u8.length < 4 || u8[0] !== 0x50 || u8[1] !== 0x4b) {
          throw new Error('下载被浏览器 Cookie 安全策略拦截，请刷新页面后重试');
        }
        const blob = new Blob([ab], { type: 'application/zip' });
        triggerBlobDownload(blob, 'ST-DrawingDreams.zip');
        api.showToast('绘梦插件包 (.zip) 已开始下载', 'success');
      } catch (err) {
        api.showToast('下载插件包失败：' + (err?.message || err), 'error');
      }
    });

    document.getElementById('wb-dummy-qr-btn')?.addEventListener('click', () => {
      api.showToast('这是模拟的酒馆快速回复按钮；点旁边的「纯净模式」即可一键屏蔽所有图片与折叠条');
    });

    document.getElementById('wb-btn-rescan').addEventListener('click', async () => {
      await api.scanAllMessages();
      api.showToast('已完成消息标记扫描（已自动跳过 <thinking> 内标记）', 'success');
    });

    document.getElementById('wb-reset-mes').addEventListener('click', async () => {
      const mes = document.getElementById('wb-sample-mes');
      mes.innerHTML = SAMPLE_HTML;
      await api.scanAllMessages();
    });

    document.getElementById('wb-seed-cache').addEventListener('click', async () => {
      demoSeedCount += 1;
      const palettes = [
        ['#1d2433', '#3b2c35', '#e06c4e'],
        ['#182848', '#4b6cb7', '#92fe9d'],
        ['#2c1654', '#8e3b8e', '#f794a4'],
      ];
      const pal = palettes[(demoSeedCount - 1) % palettes.length];
      const canvas = document.createElement('canvas');
      canvas.width = 416;
      canvas.height = 608;
      const ctx = canvas.getContext('2d');
      const g = ctx.createLinearGradient(0, 0, 416, 608);
      g.addColorStop(0, pal[0]);
      g.addColorStop(0.55, pal[1]);
      g.addColorStop(1, pal[2]);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 416, 608);
      ctx.fillStyle = 'rgba(255,255,255,0.14)';
      ctx.beginPath();
      ctx.arc(208, 220, 96, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f9fafb';
      ctx.font = '600 22px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('绘梦 · 演示图 #' + demoSeedCount, 208, 226);
      ctx.fillStyle = 'rgba(255,255,255,0.8)';
      ctx.font = '14px sans-serif';
      ctx.fillText('点右上角 ⋮ 测历史切换/纯净下载/重绘', 208, 258);
      const dataUrl = canvas.toDataURL('image/png');
      await saveImageToCache(SAMPLE_TAG, dataUrl, {
        genParams: { engine: 'DemoCache', model: 'nai-diffusion-4-5-full', width: 832, height: 1216 },
      });
      const mes = document.getElementById('wb-sample-mes');
      mes.innerHTML = SAMPLE_HTML;
      await api.scanAllMessages();
      api.refreshPanel();
      api.showToast('已写入第 ' + demoSeedCount + ' 张演示缓存图，可点右上角 ⋮ 测试菜单', 'success');
    });

    document.getElementById('wb-seed-legacy').addEventListener('click', async () => {
      const stCtx = getStContext();
      const { saveConfigText } = await import('/core/references.js');
      const mockVibeJson = {
        identifier: 'novelai-vibe-transfer',
        version: 1,
        name: '旧版水彩光影',
        type: 'encoding',
        encodings: {
          'v4-5full': {
            legacy_demo_key: {
              encoding: 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU2Nzg5',
              params: { information_extracted: 1 },
            },
          },
        },
        importInfo: {
          model: 'nai-diffusion-4-5-full',
          information_extracted: 1,
          strength: 0.65,
        },
      };
      const mockVibeId = await saveConfigText(JSON.stringify(mockVibeJson), 'legacy_vibe_demo_1');
      const mockLegacy = {
        novelaiApi: 'pst-demo-legacy-key-sample',
        client: 'browser',
        novelaimode: 'nai-diffusion-4-5-full',
        novelai_width: '832',
        novelai_height: '1216',
        novelai_steps: '28',
        nai3Scale: '5.5',
        startTag: 'image###',
        endTag: '###',
        yushe: {
          '旧版厚涂': {
            fixedPrompt: 'impasto, rich brushwork, warm cinematic light',
            fixedPrompt_end: 'masterpiece',
            negativePrompt: 'flat color, lowres',
          },
        },
        yusheid_novelai: '旧版厚涂',
        prompt_replace: { '默认': { text: '黑发=替换|black hair\\n雨夜=替换|rainy night' } },
        prompt_replace_id: '默认',
        vibePresets: {
          '旧版水彩光影': {
            model: 'nai-diffusion-4-5-full',
            infoExtract: 1,
            strength: 0.65,
            vibeDataId: mockVibeId,
          },
        },
        vibeGroups: {
          '常用画风组': {
            name: '常用画风组',
            vibes: [
              {
                presetName: '旧版水彩光影',
                vibeDataId: mockVibeId,
                strength: 0.65,
              },
            ],
          },
        },
        vibeGroupId: '常用画风组',
        characters: [
          {
            name: '林晚',
            aliases: '晚晚|Lin Wan',
            appearance: '1girl, silver hair, long hair, blue eyes',
            outfits: [
              { name: '日常风衣', prompt: 'beige trench coat, white sweater, pleated skirt' },
              { name: '雨夜睡衣', prompt: 'white silk pajamas, cardigan' },
            ],
          },
        ],
      };
      stCtx.extensionSettings['st-chatu8'] = mockLegacy;
      try { localStorage.setItem('drawing_dreams_mock_legacy_st_chatu8', JSON.stringify(mockLegacy)); } catch {}
      api.openPanel('logs');
      api.showToast('已注入模拟旧版 st-chatu8 配置（含角色、画风与 Vibe），可一键导入', 'success');
    });
  </script>
</body>
</html>`;

  res.type('text/html; charset=utf-8').send(page);
});

app.listen(PORT, HOST, () => {
  console.log(`huimeng preview server listening on http://${HOST}:${PORT}`);
});
