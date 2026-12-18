# 「绘梦」(`ST-DrawingDreams`) 开发进度记录

## 一、五个积木总进度（全部完工 · 当前 `v0.4.15`）

| 积木阶段 | 模块内容 | 状态 | 说明 |
| :--- | :--- | :--- | :--- |
| **积木 1（实战 Demo / MVP）** | 总控与出图 + 画室（NAI v3/v4/v4.5/v5 全参数、多档案、画风预设、词替换、串行排队）+ 双端独立图库（`drawing_dreams_gallery`）+ 消息与同源 iframe 扫描渲染 + 记录与备份 + 一键导入旧版配置 + 360px 本地预览台 | **已完成** | 100% 兼容 `image###...###`、MD5、按需只读兼容 `chatu8_gallery` 与 `jiuguanStorage` |
| **积木 2（角色与换装）** | 角色外貌卡片 + 专属衣柜 + 三重触发（`$角色$` / `$角色:服装$` / 自动匹配名字 / 正文自动感应）+ 一键复制同层提示词规则 + NAI v4/v4.5/v5 分角色防串色（含 `A1..E5` 坐标）+ 旧版角色导入 | **已完成** | 已完整集成进 `/core/characters.js`、`/core/novelai.js` 与 Page 5 `/ui/tabs/characters.js` |
| **积木 3（非同层与副 AI）** | 独立 OpenAI 兼容 / Gemini 副 AI 写词（拉取模型/测试连接/最近 N 楼上下文）+ 酒馆世界书联动（搜索/关闭/关键词/常开）+ 非同层楼层配图按钮与自动配图 | **已完成** | 已完整集成进 `/core/assistant.js`、`/core/chatRunner.js` 与 Page 6 `/ui/tabs/assistant.js` |
| **积木 4（参考图工坊、触发器与局部重绘）** | 场景关键词自动换画风触发器 + Vibe Transfer 编码缓存（主落盘 `drawing_dreams_config/`，按需兼容 `chatu8_config_images`）+ NAI v4.5/v5 人物长相参考 + 手机触屏局部重绘（8px 网格对齐 + `infill`） | **已完成** | 已完整集成进 `/core/triggers.js`、`/core/references.js`、`/core/novelai.js`、`/ui/tabs/studioExtras.js`、`/ui/inpaintModal.js` |
| **积木 5（主题重做、极简 `⋮` 交互、正文清洗与纯净下载）** | 自动跟随酒馆 SmartTheme 配色 + ≥96% 实底防透明兜底 + 聊天图右上角 `⋮` 极简菜单与折叠小条 + 单图下载清除元数据与 NAI Alpha LSB 隐写 + 编辑 Tag 弹窗（含副 AI 一句话改词）+ 正文清洗引擎（思考链/状态栏防误抓 + 实时测试框） | **已完成** | 已完整集成进 `/ui/themeSync.js`、`/style.css`、`/core/sanitizer.js`、`/core/cleaner.js`、`/ui/editModal.js` |

### 近期迭代维护记录
- **`v0.4.15` 画风收藏星星 + 虚拟收藏分组 + 仅收藏随机 + 预览卡左右翻页 + 全插件改名排查统一**：
  - `core/config.js` 新增 `STYLE_FAV_GROUP`、`preset.favorite`、`styles.randomFavoritesOnly`、`getFavoriteStylePresetNames`、`toggleStyleFavorite` 及统一改名工具 `renameObjectKeyInPlace` / `renameStyleGroupInConfig` / `renameStylePresetInConfig`（解除「默认分组」改名限制），并在 `pickEffectiveStylePreset` 支持仅在收藏画风中随机抽取。
  - `ui/panel.js`、`ui/tabs/studioExtras.js`、`ui/presetAuditModal.js` 与 `style.css` 完成全插件可命名项排查：画风分组与 Vibe 分组常驻「改名」按钮（虚拟视图下弹出目标选择器）、Vibe 单条模式支持直接改名、预览整理器支持卡片星星收藏/改名与弹窗内建组/改名、画室预览卡名称前新增金/灰实心星收藏与底部「‹ 上一个 / 下一个 ›」翻页器、全插件内联改名统一支持回车保存与 Esc 取消。
- **`v0.4.14` 画风对比与调优工作台闭环升级 + 本地清洗引擎真修复（语法/权重/SD 转 NAI/负权防误报）**：
  - `core/presetAuditor.js` 升级 `splitPromptTokensPreserveWeights`、`extractTagAtoms`（区分正面负权抑制块消除 `[正反冲突]` 误报）并新增 `repairNaiWeightSyntaxAndClamp`，使 `localCleanStylePreset` 可自动修复奇数/残缺 `::`、相邻块缺逗号、SD `(tag:1.4)` 转 `1.4::tag::` 与 `|w| ≥ 3` 极端权重收敛；同时新增 `looksLikeApiErrorText` 识别代理 503 报错、`generateAuditTestScenesWithAI`（走副 AI）与多组带图 `followUpStyleDiagnosisWithAI`。
  - `ui/presetAuditModal.js` 与 `style.css` 新增「任意两套 PK 对比」、双方案并排实时编辑/清洗/恢复/保存（每次出图永远跟随最新编辑状态）、3 模式多维度具体测试词工作台（全维度随机 0 消耗 / 手动输入多行 / 中文生成队列）+ 每组图下测试词与中文对照、同会话累计多轮对比图与每组胜负打分、多选附带多组图追问副 AI，以及全场景 AI 输出「重新生成 / 重试」按钮。
- **`v0.4.13` 独立专注的「当前对比」动态页签**：
  - `ui/presetAuditModal.js` 与 `style.css` 将原先在「快速体检」长列表内就地展开的相似对/问题预设对比改为动态独立的「当前对比 ×」页签：进入对比后只专注展示当前这一组，顶部支持随时返回列表或一键结束对比，完成留删/保存决策后自动回到体检列表并保持原滚动位置。
- **`v0.4.12` 画风四入口拆分与弹窗三页签独立 + 预设诊断常驻提示词与对比 + 多图连测防限流模式**：
  - `ui/panel.js` 将画风预设顶部入口由「AI 体检整理 / 整理预览」拆分为「体检 / 诊断 / 整理 / 预览」四按键，与弹窗三独立页签及预览整理器一一对应。
  - `ui/presetAuditModal.js` 将弹窗拆分为「快速体检」「整理助手」「预设诊断」三个精简独立页签（去除多余附注）；「预设诊断」默认常驻展示当前选中画风的正/后/负面提示词（含翻译对照）、手动编辑区与实时试画对比工作台，无需先调 AI 即可直接打磨单个画师串。
  - `ui/presetAuditModal.js` 与 `style.css` 新增多图连测模式（1–4 组）与安全防限流冷却间隔（2.5s–8s，保底 ≥ 2s，支持实时倒计时、随时「停止连测」、关窗自动中止与 NAI 限流错误自动熔断），并支持看图器跨多组翻页与追问副 AI 自由选择附带哪一组对比图。
- **`v0.4.11` 带对比图多轮追问副 AI 迭代调优 + 体检全场景词条/画师串中英翻译对照 + 最小改动保真规则**：
  - `core/assistant.js` 升级支持全通路多模态识图（含 Gemini 原生 `inline_data` 转换、`prepareVisionImageDataUrl` 轻量压缩与不支持识图时的 `stripImagesFromMessages` 自动纯文本降级）。
  - `core/presetAuditor.js` 强化首轮 AI 诊断的画风保真与负面画师反推词保护，新增本地秒翻词典 `getLocalTagTranslation`、副 AI 批量词条/画师翻译 `translateAuditTagsWithAI`，以及多轮多模态视觉追问引擎 `followUpStyleDiagnosisWithAI`。
  - `ui/presetAuditModal.js` 与 `style.css` 在全部对比工作台加入「译 · 中文翻译」中英双行芯片切换与「带对比图追问副 AI」多轮交互面板（支持快捷追问、一键采用修订版并复左图同种子重画对比、撤回上一版）。
- **`v0.4.10` 诊断对比图自动归档至图库独立「诊断对比」专区 + 修复看图器被诊断弹窗遮挡的层级顺序**：
  - `core/storage.js` 新增 `isAuditGalleryItem` 与独立服务端目录 `drawing_dreams_audit`，`core/novelai.js` `generateTestPreviewWithNovelAI` 生成诊断图后自动写入 `category: 'audit'` 缓存且不触碰画风自动预览；`ui/panel.js` 图库页将正常插图与诊断对比图严格分流，新增独立「诊断对比」分区标签。
  - 提升 `style.css` 中 `.hm-viewer-backdrop` 层级至 `99998`（高于 `.hm-modal-backdrop` `99996`），并在 `ui/presetAuditModal.js` 与 `ui/imageViewerModal.js` 支持从诊断页直接全屏放大并按 `←/→` 秒切左右对比图，关闭看图器无缝返回诊断弹窗。
- **`v0.4.9` 修复高度相似对无法展开 + 默认每轮随机同种子 + 仅改正面/仅改负面/都修改对比切换**：
  - 修复 `ui/presetAuditModal.js` 中 `data-sim-key` 含 `\u0000` 被浏览器 HTML5 解析器替换为 `\uFFFD` 导致相似对无法展开的问题，改用 `encodeURIComponent` 安全键。
  - 将对比试画种子默认设为自动随机（每轮「同种子双图对比」自动生成新种子并让左右共享，填数字才固定），并在对比区新增「正负都改 / 只改正面 / 只改负面」范围切换（保存时亦按所选范围精确写入）。
- **`v0.4.8` 思考模型空回复修复 + 正/负面全量体检与左右异色对比/同种子试画工作台 + 顶部按需保存条**：
  - 修复思考模型在 AI 诊断中因 2000+ 思考 Token 耗尽 `max_tokens` 导致的空回复问题（`core/assistant.js` 过滤 reasoning/thought 块并给出明确超限提示，`core/presetAuditor.js` 自动预留 `≥ 8192` Token 额度并剥离 `<think>` 标签）。
  - 升级 `core/presetAuditor.js` 新增正面误贴负面词、负面误排性别/画质词、中文字符、连写年份与正+负联合相似度检测，新增 `computeTagDiff` 与 `core/novelai.js` 纯内存不写图库的 `generateTestPreviewWithNovelAI`；将 `ui/presetAuditModal.js` 升级为宽屏左右异色高亮对比 + 自定义试画词同种子双图对比工作台，支持看图直接决定去留或保存。
  - 将画风预设、参数档案、Vibe 方案与角色设定的重复保存/还原控件统一收敛为仅在有改动时按需出现在顶部的精简提示条。
- **`v0.4.7` 修复 `presetAuditModal` 断链导致扩展加载失败 + 实战级出图异常诊断 + 手动预览图高清无损保留**：
  - 修复 `ui/presetAuditModal.js` 误引用不存在的 `./toast.js` 导致的 `Failed to fetch dynamically imported module: index.js` 问题，改为由调用方传入 `showToast`，并在自动化验证中加入完整 `import('./index.js')` ESM 依赖图加载检查。
  - 在 `core/presetAuditor.js` 与 `ui/presetAuditModal.js` 新增极端权重（`|w| ≥ 3`）、残留引号、性别/体型/特定 IP 偏置词、冲突年份与异常 `Artist:`/`(delete)` 本地体检规则，以及「附带最近一次真实出图记录 + 快捷症状点选 + AI 问题根因诊断」工作流。
  - 将手动上传与看图器推送的画风预览图升级为 3MB 以内原样无损保留（超大图 `2048px` / `0.98`），自动预览图维持轻量 `768px` 压缩。
- **`v0.4.6` 同步分屏改纯悬浮贴边 + 预设串本地体检/AI 整理助手 + 宽屏自定义列数预览整理 + 画风自动预览图**：
  - **同步分屏纯悬浮修复**：彻底移除 `style.css` / `ui/panel.js` 对 `#sheld` 与 `#top-settings-holder` 的排版挤压规则，同步分屏改为纯悬浮侧栏停靠于页面左右边缘之上，聊天界面零错位且同步可操作。
  - **新增 `/core/presetAuditor.js` 与 `/ui/presetAuditModal.js`**：提供毫秒级纯本地全库体检（括号/权重语法、全角标点、重复词、正反冲突、Vibe 断链、完全重复组与 Jaccard ≥ 78% 高度相似对 + 一键本地清洗）以及复用「副 AI」的单套深度纠错（一键填入实时草稿试画，不直接覆盖）与全库整理顾问。
  - **宽屏画风预览整理器 + 自动跟随最新出图预览**：`openStylePreviewOrganizerModal` 升级为宽屏（`min(94vw, 1520px)`）并新增搜索、状态筛选、持久化列数选择（`自动/3/4/5/6/8/10` 列原地切换零重绘）与 `IntersectionObserver` 缩略图懒加载；`core/novelai.js` 新增非阻塞 `maybeAutoUpdateStylePreview`，对未手动设图的画风自动将最新出图压缩覆写为预览图，手动上传/推送/锁定后永久固定不覆盖。
- **`v0.4.5` 全部方案与预设区域新增「实时试画 + 手动保存 / 还原」草稿工作流**：
  - 在 `core/config.js` 引入基于 `WeakMap` 的已提交基线快照管理器与不可枚举 `toJSON()` 序列化隔离护盾：用户修改参数档案、画风预设（含画风专属 Vibe）、Vibe 方案分组 / 单条 / 全部滤镜或角色与换装卡片时，改动即时生效于内存以便直接点重画看效果，但任何后台自动存盘（含切换无关开关或酒馆自身保存 `extension_settings`）均只落盘已提交基线，彻底杜绝未确认改动被意外覆写。
  - 在 `ui/panel.js`、`ui/tabs/studioExtras.js`、`ui/tabs/characters.js` 与 `style.css` 为上述四大预设区域统一加入「保存 / 还原」按钮与未保存草稿状态条（`.hm-draft-bar` / `.hm-draft-mark`），输入与滑块实时就地刷新状态不丢焦点；封面图与参考立绘等服务端文件字段（含看图器 `ui/imageViewerModal.js` 设为画风预览）自动同步基线，防止点击还原时产生孤儿文件。
- **`v0.4.4` 新增电脑端「同步分屏模式」（侧栏双栏联动操作）**：
  - 在 `core/config.js` 新增持久化偏好 `panelSyncMode` / `panelSyncSide` / `panelSyncWidth`，并在主面板顶栏与「总控与出图 → 面板显示与快捷入口」提供一键切换「同步分屏 / 居中窗口」与「左侧停靠 / 右侧停靠」入口；侧栏内缘新增可拖拽调整宽度的 `.hm-dock-resizer`（`340px–720px`，双击恢复 `440px`）。
  - 停靠开启时动态探测 `#sheld` 与 `#top-settings-holder` 定位模式，将其平滑推入剩余可视区域并移除全屏阻塞遮罩，同时更新 `ui/overlayShield.js` 放行聊天区键盘/点击/滑动操作、保留侧栏内部防冒泡与高优先级看图器/子弹窗/下拉菜单护盾；窄屏（`< 860px`）自动回退常规全屏面板，保证手机与电脑跨端同步安全。
- **`v0.4.3` 全系统内部深度排查与跨模块状态同步加固**：
  - 修复画风预设改名/删除时场景触发器 `switch_style` 目标（`rule.value`）未同步更新、看图器「设为画风预览」默认读取旧字段 `cfg.styles.active`（修正为 `activePresetId`），以及看图器删除图片后点击「撤销」仍持有旧缓存路径导致二次删除失败的问题（`restoreDeletedImages` 现返回含最新 `source` 与 `path` 的 `restoredEntries`）。
  - 为全面板所有文本输入与多行框（API Key、固定正反画风词、词替换表、角色外貌与衣柜、触发器、副 AI 指令与清洗词表）补齐 `input` 实时同步防抖保存，并为所有异步测试/拉取/编码/世界书加载补齐页签在位校验，消除切页丢字与异步跨页覆盖竞态。
  - 修复词替换表/清洗词表 `$` 符号被 JS `replace` 特殊模式篡改、同句重复角色名重复展开两遍 `1girl` 外貌、`scale = 0` 被 `|| 5` 强制重置、AI 自动尺寸无 `2048` 上限、V3/V4/V4.5 空 `reference_*` 数组残留、配置导入 `assetPaths` 被本地旧路径反盖，以及 `importFromLegacyChatu8` 空服装角色未默认设为 `NO_OUTFIT_LOCK_ID` 等边界隐患。
- **`v0.4.2` 修复自定义/多条 Vibe 强度锁定回弹问题 & 全插件下拉框与展开列表滚动位置记忆**：
  - 修复 `ui/panel.js` 专属自定义 Vibe 列表逐行初始化时克隆覆盖 `stylePreset.vibeOverride` 造成闭包引用脱节、强度修改丢失并在切页后回弹初始强度的问题；同时修复 `core/references.js` `resolveVibePayloadForModel` 在取消勾选「自动归一化」时误触发前端 `s / total` 比例缩放的问题，并加固单条/分组 Vibe 滑块松手即时落盘。
  - 新增 `/ui/dropdownMemory.js`：将全部 `.hm-select` 升级为自适应 SmartTheme 且支持滚动位置记忆（长列表带快速筛选）的自定义下拉菜单，并为「+ 挑入滤镜」展开列表、世界书条目列表、画风预览整理弹窗及主面板 6 页签同步记住上次滚动位置，合上再开直接停在原处。
- **`v0.4.1` 修复翻页与重新生成时触发 `File not found` 后端错误弹窗**：
  - 移除 `flushManifestNow` 每次保存清单时对已迁移完毕的 `huimeng_data/<name>.png` 旧路径的无条件删除调用，并为 `deleteServerFile` 增加会话级路径存在性缓存与 `serverFileExists` 静态预检，确保绝不向 `/api/images/delete` 请求删除不存在的文件。
- **`v0.4.0` 正式定名 `ST-DrawingDreams`、仓库瘦身与 `drawing_dreams` 全链路命名空间统一升级**：
  - **仓库正式版清理瘦身**：彻底移除 33MB 的 `/_legacy/` 历史参考归档目录、`server.js` 中的 `_legacy` 静态挂载与废弃 `/api/tab` 路由，以及 `/public/assets/aistudio/` 下的临时截图废文件（完整保留 `/public/assets/huimeng-worldbook-2.4.json` 世界书）；`manifest.json` 更新作者为 `licedy`、主页为 `https://github.com/licedy/ST-DrawingDreams`、版本升至 `0.4.0`，打包下载统一输出 `ST-DrawingDreams.zip`。
  - **配置命名空间无损自动迁移**：`EXTENSION_ID` 升级为 `'drawing_dreams'`；启动时自动检测并将旧版 `extension_settings['huimeng']` 完整深拷贝迁入 `extension_settings['drawing_dreams']` 后清理旧键并即时保存（预览台 `localStorage` 同步升级为 `drawing_dreams_local_settings_v1` 并回退兼容旧键）；配置备份格式升级为 `'drawing-dreams-config'`，导入同时兼容 `'drawing-dreams-config'` 与 `'huimeng-config'`。
  - **酒馆服务端目录无损自动搬家**：服务端目录统一升级为 `drawing_dreams_config`、`drawing_dreams_data`、`drawing_dreams_gallery`；`loadServerManifest` 与 `syncConfigAssetsToServer` 自动检测旧 `/huimeng_data/` 与 `/huimeng_config/` 下的清单与配置资源（Vibe 预览图、编码、画风封面、角色立绘），自动迁入新目录、更新路径引用并清理旧 `/huimeng_*` 文件（严格保护 `/chatu8List/` 与 `/chatu8_config/`）。
  - **浏览器 IndexedDB 主库独立 + 历史旧库按需只读兼容**：主聊天图库与配置离线兜底库统一升级为 `drawing_dreams_gallery` 与 `drawing_dreams_config`；仅当 `indexedDB.databases()` 检测到浏览器原本已存在 `'chatu8_gallery'` 或 `'chatu8_config_images'` 时才按需只读合并读取（历史缓存图标识 `source: 'legacy-db'`，支持正常显示、图库主动删除与迁入服务端），全新环境绝不创建任何 `chatu8` 数据库。
- **看图与插件全浮层键盘/滑动防穿透护盾 + 悬浮窗吸附零方块修复**：
  - 新增 `/ui/overlayShield.js` 全局窗口捕获期（`window` capture）+ 浮层根节点冒泡边界双层护盾：当看图器、主面板、编辑/局部重绘子弹窗、`⋮` 菜单或 `?` 说明弹窗开启时，`ArrowLeft`/`ArrowRight`/`Escape` 等键盘事件与触屏左右滑动（含 `swiped-left`/`swiped-right`）严格限制在最顶层绘梦界面内生效（看图器左右切图、图库页左右翻页、输入框内正常打字与移动光标），彻底杜绝穿透到底层酒馆导致对话左右 Swipe 翻页。
  - 修复悬浮窗松手贴边吸附瞬间出现矩形方块底色：将 `#huimeng-fab-btn` 改为 `<div role="button">` 彻底免疫酒馆主题全局 `button` 样式污染，移除外层容器 `background` / `box-shadow` 过渡动画使吸附态 0ms 透明化，并将 `drop-shadow` 仅投射于内层 SVG 史莱姆曲面上。
- **同楼多图吞正文修复 + 看图器撤销胶囊避让 + TauriTavern 跨端配置同步 + 史莱姆吸附悬浮窗**：
  - **修复同一楼层多张插图吞没中间正文**：针对 SillyTavern Showdown 将独立成行的闭合 `###` 转译为 `<h2>#</h2>`（`textContent` 仅剩单个 `#`）导致正则跨段吞噬整段剧情并命中下一张 `image###` 的问题，在 `buildDomTextMap` 中识别纯 `#` 标题节点并精准还原逻辑 `\n###\n` 映射、排除 `<think>`/`<imgthink>`/`<status>` 受保护 DOM 区块，并以 `findSafeTagMatches` 替代裸跨行正则，严禁跨 `startTag` 或吞噬多段中文叙事正文，同时从原始消息无损回溯下划线 `_`。
  - **消除看图器「已删撤销」与顶部「几 / 几」页码重叠**：大图查看器打开期间将 `.hm-toast-stack` 动态停靠至 `#hm-v-stage` 画布区顶部（严守 `#hm-v-top` 工具栏与页码胶囊下方，兼容原生全屏与 90° 横屏旋转），关闭看图器无缝归位至 `body`；主面板开启时自动沉底避让面板顶栏与 6 页签导航。
  - **TauriTavern 手机/电脑跨端配置与 Vibe 预览图无缝同步（保留聊天图库浏览器/服务端自由选择）**：聊天出图缓存继续完整保留「存到浏览器 (`IndexedDB`) / 存到酒馆服务端」双端可选；插件配置资源（画风串封面、Vibe 预览图、`.naiv4vibe` 编码、角色参考立绘）统一通过 `/api/images/upload` 落盘至 `user/images/huimeng_config/`，并在 `settings.json` 的 `references.assetPaths` 中仅记录约 70B 真实相对路径（零 Base64 膨胀），跟随 TauriTavern 自带同步在电脑与手机间直接继承。
  - **史莱姆液滴弯月面贴边悬浮球**：重绘贴边态为连续 S 型三次贝塞尔曲线 SVG 史莱姆吸附轮廓，无缝紧贴屏幕边缘并带晶莹高光弧与 Q 弹按压形变，拖离边缘平滑还原正圆悬浮球。
- **画风专属自定义 Vibe 覆盖修复 + 轻透缩略图合并式撤销删除胶囊**：
  - 修复 `applyPromptTriggers`（含未启用触发器及 `switch_style` 自动换画风分支）构造 `effectiveStyle.preset` 时丢失 `vibeOverride` 字段导致出图始终回退全局 Vibe 的问题；补齐画风复用分组缺省回退与 Vibe 分组改名/删除时的画风引用同步，并在出图记录中明确标注 `Vibe(画风专属)`。
  - 重做顶部 Toast 与撤销删除交互：连续删除多张图片不再堆叠多排实心大横幅，自动合并为单条高通透（~44% 轻烟玻璃底）微缩胶囊，内置被删图片微缩预览图与 `#序号` 角标，支持点击任意缩略图单张精准恢复、「撤上张」或「全撤(N)」一键顺序恢复。
- **渲染修复 + 视口懒加载 + 自动生图防误触锁 + 极窄圆滑贴边悬浮签**：
  - 未缓存的启用生图标记（含 Markdown 吞 `#` 兜底路径）在流式结束后不再裸露原始代码，统一替换为紧凑的「点击生成插图」按钮 / 高度稳定的「绘梦生图中…」状态胶囊 / 失败「点击重试」条（流式输出期间仍保持不改动 DOM 防抖动，跨格式兼容项仍维持仅命中缓存才替换）。
  - 引入 `IntersectionObserver`（`rootMargin: '600px 0px'`）视口懒加载：默认仅立即处理最新 3 楼及视口缓冲区楼层，其余楼层随滚动即时水合，消除百楼长聊天卡顿。
  - 严格锁定 `autoGenerate` 仅在刚收到最新 AI 回复完成时针对最新一楼 AI 消息触发；切换历史聊天、滚动旧楼层、切换 Swipe、编辑消息及手动点「立即扫描当前聊天」（全量强制重扫与槽位自愈）均严禁自动扣点生图。
  - 彻底移除贴边悬浮球 `::before`/`::after` 反向外翻凹弧伪元素，收窄贴边宽度至约 `18~20px`，改用柔和 `11px` 内侧圆角、轻薄阴影与微缩半透明图标，拖离边缘时恢复正圆悬浮球形态。

---

## 二、全套文件清单与主要导出（位于仓库根目录）

### 核心引擎 (`/core/`)
- `/core/stBridge.js`：SillyTavern 桥接层；导出 `initStBridge`、`isSillyTavernEnv`、`getStContext`。
- `/core/serverFiles.js`：酒馆服务端文件上传/读取/外置 JSON 清单工具（适配 TauriTavern 跨端同步路径回写）；导出 `uploadServerFile`、`deleteServerFile`、`fetchServerBytes`、`fetchServerText`、`loadServerManifest`、`saveServerManifest`、`registerManifestPathHooks`。
- `/core/md5.js`：纯 JS UTF-8 小写 32 位 MD5；导出 `md5`。
- `/core/zip.js`：无依赖 NovelAI 响应/ZIP 单图提取；导出 `extractImageBase64FromResponse`、`uint8ToBase64`、`base64ToUint8`。
- `/core/config.js`：统一配置 Schema（`extension_settings['drawing_dreams']`）与旧版无损自动迁移；导出 `EXTENSION_ID`、`LEGACY_HUIMENG_EXTENSION_ID`、`LEGACY_EXTENSION_ID`、`getConfig`、`saveConfig`、`onConfigChange`、`createDefaultNaiProfile`、`getActiveNaiProfile`、`getActiveStylePreset`、`pickEffectiveStylePreset`、`appendGenLog`、`clearGenLogs`、`initServerLogsStorage`、`exportConfigJson`、`exportFullConfigBundleJson`、`importConfigJson`、`getLegacyChatu8Settings`、`importFromLegacyChatu8`。
- `/core/storage.js`：双端图库缓存（支持浏览器 `drawing_dreams_gallery` 与酒馆服务端 `drawing_dreams_gallery` 双模式自由选择，按需只读兼容 `chatu8_gallery` 与旧版 `jiuguanStorage`）；导出 `IDB_NAME`、`LEGACY_IDB_NAME`、`DRAWING_DREAMS_GALLERY_FALLBACK_FOLDER`、`openGalleryDB`、`initServerGalleryStorage`、`normalizeTagForKey`、`computeTagMd5`、`getMergedImagesByMd5`、`getCachedImageByTag`、`setActiveImageIndex`、`saveImageToCache`、`listAllCachedImages`、`getStorageStats`、`deleteCachedImage`、`pruneCacheOlderThanDays`、`convertDataUrlToJpeg`、`formatBytes`。
- `/core/sanitizer.js`：单图纯净下载防扒引擎（Canvas 白底重绘 + Alpha=255 销毁 PNG 元数据与 NovelAI LSB 隐写）；导出 `sanitizeImageToCleanPngBlob`、`downloadCleanImage`。
- `/core/cleaner.js`：双模式正文清洗与同层受保护区块防误抓引擎；导出 `DEFAULT_STRIP_TAGS`、`getConfiguredStripTags`、`stripProtectedTagBlocks`、`findProtectedTagRanges`、`cleanTextForAssistant`、`cleanAssistantOutput`。
- `/core/characters.js`：角色与衣柜、三重触发、分角色防串色（含 `A1~E5` 坐标）与旧版角色导入；导出 `createCharacterItem`、`getCharacterAliasList`、`getActiveOutfit`、`expandCharacterPrompts`、`buildInlinePromptRulesCopy`、`parseCoordinateCenter`、`parseMultiCharacterPrompt`、`importLegacyCharacters`。
- `/core/triggers.js`：场景自动换画风触发器引擎；导出 `createTriggerRule`、`applyPromptTriggers`。
- `/core/references.js`：参考图工坊引擎（配置资源统一落盘 `user/images/drawing_dreams_config/` + `references.assetPaths` 跨端同步，自动迁移旧 `huimeng_config/`，按需只读兼容 `chatu8_config_images`）；导出 `CONFIG_IDB_NAME`、`LEGACY_CONFIG_IDB_NAME`、`openConfigImagesDB`、`saveConfigImage`、`getConfigImage`、`saveConfigText`、`getConfigText`、`deleteConfigImage`、`syncConfigAssetsToServer`、`processReferenceImageForNai`、`getVibeEncodingKeyForModel`、`encodeVibeWithNovelAI`、`resolveVibePayloadForModel`、`resolveDirectorRefPayloadForModel`。
- `/core/assistant.js`：独立副 AI 写词/改词 + 酒馆世界书联动引擎；导出 `DEFAULT_ASSISTANT_PROMPT`、`fetchAssistantModels`、`testAssistantConnection`、`getAvailableWorldBooks`、`loadWorldBookEntries`、`collectTriggeredWorldBookText`、`getRecentChatMessages`、`generateTagWithAssistant`、`rewritePromptWithAssistant`。
- `/core/novelai.js`：NovelAI 完整生图与局部重绘引擎（串联角色、触发器、Vibe、人物参考、`infill`）；导出 `buildNovelAIRequest`、`buildNovelAIInpaintRequest`、`resolveInpaintModel`、`cleanAndValidateNaiParameters`、`calculateSkipCfgAboveSigma`、`extractAndStripPromptSize`、`applyWordReplacements`、`testNovelAIConnection`、`generateImageWithNovelAI`、`inpaintImageWithNovelAI`、`isTagGenerating`。
- `/core/chatRunner.js`：聊天消息与同源 `iframe` 扫描渲染引擎（极简图片 + 右上角 `⋮` 悬浮菜单 + 折叠小条 + Markdown `<h2>#</h2>` 还原与 `findSafeTagMatches` 防吞文 + 受保护区块防误抓 + 副 AI 非同层出图）；导出 `startChatRunner`、`scanAllMessages`、`scanElementForImageTags`、`findSafeTagMatches`、`refreshAllRenderedSlotsDisplay`、`refreshSlotByElement`、`closeActiveImageMenu`、`setChatRunnerCallbacks`。

### 界面与交互 (`/ui/` 与根目录)
- `/manifest.json` & `/index.js`：SillyTavern 扩展入口（`display_name: "绘梦"`，author: `licedy`，v0.4.3）。
- `/ui/themeSync.js`：自动跟随酒馆 SmartTheme 配色 + ≥96% 实底防透明兜底 + 对比度校验；导出 `parseCssColor`、`getRelativeLuminance`、`getContrastRatio`、`syncHuimengTheme`、`applyPreviewThemePreset`、`getCurrentThemeInfo`。
- `/ui/dropdownMemory.js`：全插件自定义记忆滚动下拉框与展开列表滚动位置记忆组件；导出 `enhanceSelectDropdowns`、`bindScrollableMemory`、`closeActiveDropdown`、`hasRememberedScroll`、`getRememberedScroll`、`setRememberedScroll`。
- `/style.css`：全作用域隔离的现代主题适配样式（360px 手机零溢出 + ≥768px 电脑宽屏）。
- `/ui/panel.js`：6 页紧凑自适应主面板、全屏纯净下载灯箱与自适应避让 Toast；导出 `createHuimengPanel`、`showToast`。
- `/ui/imageViewerModal.js`：单图全屏高清查看器（双指/滚轮缩放、拖拽、90° 横屏旋转、左右切图、非重叠撤销删除停靠）；导出 `openImageViewerModal`、`closeImageViewerModal`。
- `/ui/fab.js`：史莱姆弯月面贴边吸附悬浮球（拖离还原正圆）；导出 `mountFab`。
- `/ui/editModal.js`：编辑 Tag 弹窗（手改 + 副 AI 一句话改词 + 立即重画）；导出 `openEditTagModal`、`closeEditTagModal`。
- `/ui/inpaintModal.js`：手机防滚动触屏涂抹局部重绘弹窗（8px 网格对齐）；导出 `openInpaintModal`、`closeInpaintModal`、`applyMaskGridAlignment`。
- `/ui/tabs/characters.js`：Page 5「角色与换装」面板；导出 `renderCharactersTab`。
- `/ui/tabs/assistant.js`：Page 6「副 AI 与清洗」面板；导出 `renderAssistantTab`。
- `/ui/tabs/studioExtras.js`：画室页「场景自动换画风」与「参考图工坊」面板；导出 `renderStudioExtras`。
- `/server.js`：本地预览台（360px/宽屏切换 + 模拟暗黑/浅白/透明玻璃粉酒馆主题切换 + 核心文件打包下载 `/api/download-huimeng` 输出 `ST-DrawingDreams.zip`）。

---

## 三、实装 SillyTavern 方法

1. **GitHub 一键安装与更新（推荐）**：SillyTavern 顶部 **扩展 → 安装扩展** → 粘贴 `https://github.com/licedy/ST-DrawingDreams` 即可；后续点 **更新** 即可拉取最新版。
2. **离线 ZIP 安装**：在本地预览台点击右上角 **「下载插件包」**，解压后将 `ST-DrawingDreams` 文件夹放入 `SillyTavern/public/scripts/extensions/third-party/ST-DrawingDreams/`，刷新即可。
