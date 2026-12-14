# 绘梦（Huimeng）— SillyTavern 极简文生图插件

「绘梦」是一款专为 **SillyTavern** 打造的极简 NovelAI 文生图扩展，主打 **360px 窄屏手机优先紧凑体验**（同时自适应电脑宽屏），零构建依赖、开箱即用，并 **100% 兼容旧版 `st-chatu8` 的缓存图库与配置迁移**。

---

## 在 SillyTavern 中一键安装与更新

本仓库根目录即为完整的 SillyTavern 扩展结构，可直接通过 GitHub 链接安装：

1. 打开 SillyTavern，点击顶部导航栏 **扩展（方块图标）→ 安装扩展（Install extension）**。
2. 在输入框粘贴本仓库的 GitHub 链接（例如 `https://github.com/<你的用户名>/<你的仓库名>`），点击安装。
3. 安装完成后刷新页面，即可在酒馆扩展菜单（魔杖图标）、左下角选项菜单找到 **「打开绘梦」**，或直接点击屏幕边缘的极简悬浮球打开面板。
4. 后续有新版本时，直接在 SillyTavern 的扩展管理中点击 **更新** 即可一键升级。

---

## 核心特性

- **完整 NovelAI 生图引擎**：支持 NAI v3 / v4 / v4.5 / v5 全系列参数、浏览器直连与酒馆后端代理切换、多套参数档案、画风预设与随机抽画风、两列式词替换表、AI 自主横竖图分辨率解析与串行排队。
- **100% 兼容旧版 `st-chatu8` 生态**：
  - 默认沿用 `image### ... ###` 生图标记与一致的 MD5 缓存键算法。
  - 直接读取并复用浏览器 IndexedDB（`chatu8_gallery` / `tupianhuancun`）与酒馆服务端存图（`jiuguanStorage`），聊天老图秒出不重复扣费。
  - 自身配置隔离保存在 `extension_settings['huimeng']`，并提供 **「记录 → 从旧版 st-chatu8 一键导入设置」**，不破坏原版数据。
- **消息与同源 iframe 扫描**：支持流式预生成、历史多图切换、对齐/缩放/折叠显示、单击全屏预览、双击重新生成。

---

## 目录说明

- `manifest.json` / `index.js` / `style.css` / `core/` / `ui/`：「绘梦」扩展核心代码。
- `SPEC.md` / `PROGRESS.md`：架构规范与开发进度文档。
- `_legacy/`：原版 `st-chatu8` 参考文件归档（仅作参考，不影响扩展加载）。
