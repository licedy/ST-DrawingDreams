# 「绘梦」(`huimeng`) 插件总规范与架构蓝图

## 1. 产品定位与核心原则

- **插件名称**：绘梦（扩展 ID：`huimeng`，UI 标题不附加引擎名）
- **目录结构与安装方式**：扩展本体直接位于本仓库根目录（`/manifest.json`、`/index.js`、`/style.css`、`/core/`、`/ui/`），零构建依赖纯 ESM，**支持直接在 SillyTavern「扩展 → 安装扩展」粘贴本 GitHub 仓库链接一键安装与后续一键更新**；亦可打包核心文件手动放入 `scripts/extensions/third-party/huimeng/`。
- **核心目标**：聚焦 NovelAI 文生图核心体验，360px 窄屏手机优先紧凑自适应（同时优雅展开到 ≥768px 电脑宽屏），所有界面文字坚持大白话中文 + 简短提示。
- **生态兼容红线**：
  1. **严禁修改归档于 `/_legacy/` 的原版 `st-chatu8` 参考文件**。
  2. **配置命名空间隔离**：绘梦自身配置写入 `extension_settings['huimeng']`（非酒馆环境回退到 `localStorage['huimeng_settings']`），绝不覆盖或破坏 `extension_settings['st-chatu8']`。
  3. **100% 兼容旧版缓存**：
     - 默认标记沿用 `startTag: "image###"`、`endTag: "###"`。
     - 标签规范化与 MD5 缓存键算法与原版 `CryptoJS.MD5(tag).toString()` 100% 一致（UTF-8 小写 32 位十六进制）。
     - 浏览器缓存直连原版 IndexedDB 数据库 `chatu8_gallery`（版本 `6`，store `tupianhuancun`，`keyPath: "id"`，索引键 `id: "tupianshuju"`），严禁破坏原库中的 `vocabularies`、`groups`、`subgroups`、`tags` 等 store。
     - 服务端缓存兼容读取 `extension_settings['st-chatu8']?.jiuguanStorage` 与绘梦自身 `serverStorage`，并通过酒馆 `/api/images/upload`、`/api/images/delete` 读写图片。

---

## 2. 六页导航架构蓝图

| 页签 | 手机简称 | 电脑全称 | 核心职责 | 接入阶段 |
| :--- | :--- | :--- | :--- | :--- |
| `general` | 总控 | 总控与出图 | 总开关、同层/非同层模式、生图标记、流式预生成、自动生图、AI 自主横竖图、间隔与显示样式、悬浮球开关 | 实战 Demo（非同层标注积木 3 接入） |
| `studio` | 画室 | 画室参数 | NovelAI 账号连接与测试、客户端通道（浏览器直连/酒馆后端）、模型与完整参数、多套参数档案、画风预设与随机抽画风、两列式词替换表；预留场景触发器与参考图工坊入口 | 实战 Demo（触发器与参考图留待后续积木） |
| `gallery` | 图库 | 图库与缓存 | 缓存概览（张数/占用空间）、存储位置切换（浏览器/酒馆服务端）、转 JPEG 压缩、按天数清理、360px 两列画廊、大图预览/原词查看/下载/单张删除 | 实战 Demo |
| `logs` | 记录 | 记录与备份 | 最近 50 条生图日志（时间/状态/最终发送给 NAI 的提示词/报错详情）、配置 JSON 导出导入、一键从旧版 `st-chatu8` 导入配置 | 实战 Demo |
| `characters` | 角色 | 角色与换装 | 角色外貌设定、多套服装档案、触发词匹配、分角色坐标管理 | 积木 2 接入（已建入口页） |
| `assistant` | 副AI | 副 AI 与清洗 | 独立副 AI 写画图词、世界书与上下文注入、非同层插入原文、正文清洗正则与防屏蔽替换 | 积木 3/4 接入（已建入口页） |

---

## 3. 五个积木路线图

1. **积木 1（第 1 阶段实战 Demo / MVP）**：总控 + 画室（NAI v3/v4/v4.5/v5 全参数、多档案、画风预设、词替换、排队）+ 兼容老缓存图库 + 聊天与 iframe 扫描渲染 + 记录备份 + 一键导入旧版配置 + 360px 预览台。
2. **积木 2（角色与换装）**：角色库、服装库、聊天自动匹配替换、角色卡/聊天绑定、NAI 分角色坐标编辑器。
3. **积木 3（非同层与副 AI）**：独立 LLM 写词引擎、非同层前端正文定位插入、历史保留策略、世界书资料库联动。
4. **积木 4（参考图工坊与触发器）**：场景提示词触发器（按关键词自动换画风）、NAI3/4/4.5 Vibe 组转移、NAI4.5/5 角色参考与精准角色/服装参考、局部重绘 Inpaint 画板。
5. **积木 5（正文清洗与进阶体验）**：发送前/后正则清洗、敏感词替换档案、云端排队防 429、长按编辑 Tag 弹窗与高级灯箱工具。

---

## 4. 统一配置 Schema（`extension_settings['huimeng']`）

所有后续积木字段均已提前占位，保证版本演进不改字段名：

```json
{
  "schemaVersion": 1,
  "general": {
    "enabled": true,
    "insertMode": "inline",
    "startTag": "image###",
    "endTag": "###",
    "autoGenerate": false,
    "pregenEnabled": true,
    "aiAutoResolution": true,
    "genIntervalMs": 800,
    "imageAlign": "center",
    "imageScale": "100",
    "collapseByDefault": false,
    "clickToPreview": true,
    "dblClickRegen": true,
    "showFab": true,
    "fabPos": { "right": 14, "bottom": 76 }
  },
  "novelai": {
    "apiKey": "",
    "apiKeySecretId": "",
    "client": "browser",
    "siteMode": "official",
    "customSiteUrl": "",
    "activeProfileId": "默认",
    "profiles": {
      "默认": {
        "model": "nai-diffusion-4-5-full",
        "width": 832,
        "height": 1216,
        "steps": 28,
        "scale": 5,
        "cfgRescale": 0,
        "sampler": "k_euler_ancestral",
        "noiseSchedule": "karras",
        "v5Schedule": "none",
        "v5Effort": "high",
        "seed": 0,
        "aqtEnabled": true,
        "ucpPreset": "Heavy",
        "addFurryDataset": false,
        "sm": true,
        "smDyn": true,
        "decrisper": false,
        "variety": false,
        "aiDefaultCoords": true,
        "straightAlpha": false
      }
    }
  },
  "styles": {
    "activePresetId": "默认",
    "randomEnabled": false,
    "presets": {
      "默认": { "fixedPrompt": "", "fixedPromptEnd": "", "negativePrompt": "" }
    },
    "replacements": []
  },
  "storage": {
    "target": "browser",
    "convertToJpeg": false,
    "serverStorage": {}
  },
  "triggers": { "enabled": false, "profiles": {} },
  "references": { "vibeEnabled": false, "charRefEnabled": false, "preciseCharRefEnabled": false, "groups": {} },
  "characters": { "enabled": false, "items": [], "bindings": {} },
  "assistant": { "enabled": false, "profiles": {}, "activeProfileId": "默认", "regexProfiles": {} },
  "logs": []
}
```

---

## 5. 原版 `st-chatu8` (`/_legacy/index.js`) 关键参考行号

| 功能模块 | 原版 `/_legacy/index.js` 行号（未改动） | 关键参考点 |
| :--- | :--- | :--- |
| 默认配置与字段定义 | `L2445-2665`（及 `L2666-3212`） | `startTag`/`endTag`、`yushe`、`novelai_profiles`、`imageAlignment`、`imageSizeScale`、`collapseImage` |
| 图库缓存与 IndexedDB / 服务端存图 | `L3976-7188` | `chatu8_gallery` v6、`tupianhuancun`、`tupianshuju`、`/api/images/upload`、`/api/images/delete`、`jiuguanStorage` |
| 配置图库与资源库 | `L7190-8525` | 配置库扩展结构与独立 store 管理 |
| 提示词触发器 | `L14171-15033` | 关键词命中自动切换画风预设（积木 4 接入） |
| 角色匹配与服装替换 | `L36576-37380` | 角色外貌/服装匹配与多别名支持（积木 2 接入） |
| 局部重绘 Inpaint UI | `L44481-45251` | 画板遮罩与局部重绘交互（积木 4 接入） |
| 消息与 iframe 扫描 | `L57738-57890`（及 `L57307-57737`） | `.mes_text` 与同源 `iframe` 扫描、跳过代码块、Range 替换与缓存挂载 |
| NovelAI 生图与参数构建 | `L84344-91475`（核心 `L89599-91045`） | `params_version`、`v4_prompt`/`v4_negative_prompt`、AQT/UCP 映射、`straight_alpha`、`skip_cfg_above_sigma`、ZIP 解压与酒馆后端代理 |
