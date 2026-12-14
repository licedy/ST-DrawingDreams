# 「绘梦」(`huimeng`) 开发进度记录

## 一、五个积木总进度

| 积木阶段 | 模块内容 | 状态 | 说明 |
| :--- | :--- | :--- | :--- |
| **积木 1（实战 Demo / MVP）** | 总控与出图 + 画室（NAI v3/v4/v4.5/v5 全参数、多档案、画风预设、词替换、串行排队）+ 兼容旧版缓存图库 + 消息与同源 iframe 扫描渲染 + 记录与备份 + 一键导入旧版配置 + 360px 本地预览台 | **已完成** | 已自测通过 MD5 一致性、ZIP 解压（Stored/Deflate）、NAI v3/v4/v4.5/v5 请求体与语法构建检查，可直接装入 SillyTavern 真实出图 |
| **积木 2（角色与换装）** | 角色外貌库、多套服装档案、别名匹配替换、分角色站位编辑 | 待开发 | 6 页导航入口与配置 Schema `characters` 字段已就绪 |
| **积木 3（非同层与副 AI）** | 独立副 AI 写画图词、世界书联动、非同层正文定位插入 | 待开发 | 6 页导航入口与配置 Schema `assistant` 字段已就绪 |
| **积木 4（参考图工坊与触发器）** | 场景关键词自动换画风触发器、Vibe 氛围转移、角色参考、局部重绘 Inpaint | 待开发 | 画室提示位与配置 Schema `triggers` / `references` 字段已就绪 |
| **积木 5（正文清洗与进阶体验）** | 正文前后正则清洗、敏感词替换、云端排队防 429、长按编辑 Tag | 待开发 | 预留于副 AI 与清洗页及配置 Schema `assistant.regexProfiles` |

---

## 二、第 1 阶段实战 Demo 新建文件与主要导出

- `/huimeng/SPEC.md`：总规范、6 页蓝图、统一配置 Schema 与原版 `/index.js` 参考行号对照表。
- `/huimeng/PROGRESS.md`：本进度与交付清单文档。
- `/huimeng/manifest.json`：SillyTavern 扩展清单（`display_name: "绘梦"`、`js: "index.js"`、`css: "style.css"`）。
- `/huimeng/index.js`：扩展主入口；导出 `bootstrapHuimeng`，并在 `window.Huimeng` 暴露控制接口；自动注册酒馆扩展菜单与选项菜单按钮「打开绘梦」、挂载悬浮球并启动消息扫描。
- `/huimeng/style.css`：全作用域隔离的 360px 手机优先 + ≥768px 电脑宽屏自适应样式。
- `/huimeng/core/stBridge.js`：SillyTavern 环境桥接层；导出 `initStBridge`、`isSillyTavernEnv`、`getStContext`。
- `/huimeng/core/md5.js`：无依赖纯 JS UTF-8 小写 32 位 MD5；导出 `md5`（已验证与原版 `CryptoJS.MD5(str).toString()` 100% 一致）。
- `/huimeng/core/zip.js`：无依赖 NovelAI 响应/ZIP 单图提取器；导出 `extractImageBase64FromResponse`、`uint8ToBase64`、`base64ToUint8`。
- `/huimeng/core/config.js`：统一配置与迁移引擎；导出 `getConfig`、`saveConfig`、`onConfigChange`、`getActiveNaiProfile`、`getActiveStylePreset`、`pickEffectiveStylePreset`、`appendGenLog`、`clearGenLogs`、`exportConfigJson`、`importConfigJson`、`getLegacyChatu8Settings`、`importFromLegacyChatu8`。
- `/huimeng/core/storage.js`：双端图库缓存层（100% 兼容 `chatu8_gallery` v6 `tupianhuancun` 与酒馆 `jiuguanStorage` / `/api/images/upload`）；导出 `openGalleryDB`、`normalizeTagForKey`、`computeTagMd5`、`getMergedImagesByMd5`、`getCachedImageByTag`、`setActiveImageIndex`、`saveImageToCache`、`listAllCachedImages`、`getStorageStats`、`deleteCachedImage`、`pruneCacheOlderThanDays`、`convertDataUrlToJpeg`。
- `/huimeng/core/novelai.js`：NovelAI 真实生图引擎；导出 `buildNovelAIRequest`、`cleanAndValidateNaiParameters`、`calculateSkipCfgAboveSigma`、`extractAndStripPromptSize`、`applyWordReplacements`、`testNovelAIConnection`、`generateImageWithNovelAI`、`isTagGenerating`。
- `/huimeng/core/chatRunner.js`：消息与同源 `iframe` 扫描渲染引擎；导出 `startChatRunner`、`scanAllMessages`、`scanElementForImageTags`、`refreshAllRenderedSlotsDisplay`、`setChatRunnerCallbacks`。
- `/huimeng/ui/panel.js`：6 页紧凑自适应主面板、全屏灯箱与 Toast；导出 `createHuimengPanel`、`showToast`。
- `/huimeng/ui/fab.js`：极简纯图标可拖拽悬浮球；导出 `mountFab`。
- `/server.js`（仅改本地预览台）：访问 `/` 直接加载「绘梦」面板、悬浮球、**「360px 手机模拟 / 电脑宽屏」**一键切换与模拟聊天消息测试区。

---

## 三、实装 SillyTavern 方法

1. 将整个 `/huimeng/` 文件夹复制到 SillyTavern 目录：
   `SillyTavern/public/scripts/extensions/third-party/huimeng/`
2. 刷新 SillyTavern 页面（无需额外安装任何 npm 依赖或第三方脚本）。
3. 点击酒馆扩展菜单（魔杖图标）或选项菜单里的 **「打开绘梦」**，或直接点击屏幕边缘的极简画板悬浮球即可打开面板。
4. 首次使用建议：
   - 若之前装过旧版 `st-chatu8`：打开 **「记录」→「从旧版 st-chatu8 一键导入设置」**，即可直接复用旧版 Key、模型参数与画风预设，并且聊天中的老图会自动从 `chatu8_gallery` 或酒馆缓存秒出。
   - 若全新使用：打开 **「画室」** 粘贴 NovelAI Persistent API Token，点 **「一键测试连接」** 验证后即可开始聊天出图。
