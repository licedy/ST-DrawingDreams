# 绘梦（ST-DrawingDreams）

**当前版本：`v0.4.0`** ｜ [GitHub 仓库：`licedy/ST-DrawingDreams`](https://github.com/licedy/ST-DrawingDreams) ｜ [查看完整更新日志（CHANGELOG）](./CHANGELOG.md)

「绘梦」是一款专为 **SillyTavern（酒馆）** 打造的纯前端极简 NovelAI 文生图扩展，主打 **360px 窄屏手机优先紧凑体验**（同时自适应电脑宽屏），自动跟随酒馆主题配色并防止透明主题透字，统一使用独立的 `drawing_dreams` 存储命名空间，同时 **100% 无损兼容旧版配置迁移与 `st-chatu8` 历史老缓存图只读浏览**。

---

## 在 SillyTavern 中安装与更新

本仓库根目录即为完整的 SillyTavern 扩展结构，直接粘贴本仓库链接即可安装和后续一键更新：

1. 打开 SillyTavern，点击顶部导航栏 **扩展（方块图标）→ 安装扩展（Install extension）**。
2. 粘贴 GitHub 仓库链接 `https://github.com/licedy/ST-DrawingDreams`，点击安装（或手动放入 `SillyTavern/public/scripts/extensions/third-party/ST-DrawingDreams/`）。
3. 刷新页面后，可通过以下任意方式打开「绘梦」：
   - 顶部 **扩展菜单（魔杖图标）→ 打开绘梦**
   - 左下角 **选项菜单 → 打开绘梦**
   - 屏幕边缘的极简 **悬浮球**
4. **后续更新**：打开 SillyTavern **扩展管理**，找到 **绘梦** 点击 **更新**，刷新页面后打开面板，标题栏旁显示的 `v0.x.x` 即为当前生效版本。

---

## 最近更新（v0.4.0）

- **正式定名 `ST-DrawingDreams` 与仓库大幅瘦身**：正式发布仓库地址 `https://github.com/licedy/ST-DrawingDreams`，清理 33MB 历史归档与临时文件，扩展体积轻巧纯净。
- **统一内部存储命名空间为 `drawing_dreams`（零感知无损自动迁移）**：插件配置键统一升级为 `extension_settings['drawing_dreams']`（自动无损迁移并清理旧 `huimeng` 键），酒馆服务端目录统一升级为 `user/images/drawing_dreams_config/`、`drawing_dreams_data/`、`drawing_dreams_gallery/`（旧 `huimeng_*` 资源与清单启动时自动无损搬家），浏览器 IndexedDB 主库升级为 `drawing_dreams_gallery` / `drawing_dreams_config`（仅当检测到历史 `chatu8_gallery` / `chatu8_config_images` 已存在时只读合并兼容，全新环境零 `chatu8` 数据库残留）。
- **配置备份升级并双格式兼容**：导出配置 JSON 升级为 `drawing-dreams-config` 格式（默认文件名 `drawing-dreams-config-YYYY-MM-DD.json`），导入时同时完整兼容新版与旧版 `huimeng-config` 备份包。

> 完整历史版本请查看 [`CHANGELOG.md`](./CHANGELOG.md)。

---

## 核心功能一览

- **NovelAI 全系列生图**：支持 V3 / V4 / V4.5 / V5（含 V5 省流档）、多套参数档案、画风预设（支持分组管理、自定义预览图与随机抽画风）、词替换表、AI 自主横竖图与串行排队。
- **100% 兼容旧版 `st-chatu8`**：
  - 沿用 `image### ... ###` 标记与一致的 MD5 算法，新图写入独立的 `drawing_dreams_gallery`，同时按需只读兼容读取已存在的旧版浏览器 `chatu8_gallery` 与酒馆服务端老图（含隐写缓存）。
  - 独立命名空间 `drawing_dreams` 保存自身配置，提供「一键从旧版导入设置」与「按分组继承旧版 Vibe」，绝不破坏原版数据。
- **Vibe 滤镜库与方案分组**：滤镜库专注导入/编码/导出管理，方案分组内置「全部滤镜」视图并支持自建多套分组、独立启停与调强度，兼容 `.naiv4vibe` / `.naiv4vibebundle` / 旧版分组 `.json` 与图片在线编码（2 Anlas）。
- **单张图片控制台 & 聊天图交互**：多图楼层支持轻点左右 20% 边缘零抖动翻页；单击中间打开控制台查看完整参数（Seed、步数、CFG、采样器等）并保留元数据下载；右上角 `⋮` 超迷你图标栏支持纯净下载、编辑 Tag、局部重绘与重画。
- **图库管理**：翻页浏览全部缓存图，支持「只看当前角色 / 全部」、多选批量删除、一键设为画风预设预览图。
- **角色与换装 / 副 AI 与清洗**：支持角色外貌与衣柜自动触发、多角色坐标防串色、独立 OpenAI 兼容副 AI 写词与世界书联动、思考链/状态栏防误抓清洗。
- **自动跟随酒馆主题**：读取酒馆 SmartTheme 配色并强制实底兜底，暗黑、浅白、玻璃透明主题均清晰易读。

---

## 仓库目录说明

- `manifest.json` / `index.js` / `style.css` / `core/` / `ui/`：「绘梦」扩展核心代码。
- `public/assets/huimeng-worldbook-2.4.json`：配套文生图世界书预设文件。
- `README.md` / `CHANGELOG.md`：仓库首页说明与版本更新日志。
- `SPEC.md` / `PROGRESS.md`：设计规范与开发进度文档。
