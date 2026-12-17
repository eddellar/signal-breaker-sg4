# ⚡ Signal-Breaker SG4

[![CI](https://github.com/eddellar/signal-breaker-sg4/actions/workflows/ci.yml/badge.svg)](https://github.com/eddellar/signal-breaker-sg4/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/eddellar/signal-breaker-sg4?label=Portable%20ZIP)](https://github.com/eddellar/signal-breaker-sg4/releases/latest)
[![Code License: MIT](https://img.shields.io/badge/Code-MIT-blue.svg)](./LICENSE)
[![Audio & Media License: CC BY-NC-SA 4.0](https://img.shields.io/badge/Audio%20%26%20Media-CC%20BY--NC--SA%204.0-orange.svg)](./LICENSE-CONTENT)
[![Lexical Data: CC BY-SA 4.0](https://img.shields.io/badge/Lexical%20Data-CC%20BY--SA%204.0-green.svg)](./public/data/DATA_LICENSE.md)

面向 **中国初三毕业 → 新加坡中四（GCE O-Level English 1184）** 的高吞吐、极速反馈 FSRS-5 间隔重复刷词小游戏。完整内置 **2,150 个新加坡英式标准词条**（含 650 词初三→中四过渡衔接包）、**42 题自适应水平摸底** 与 **22 张离线英式真人发音雪碧图（`en-GB-SoniaNeural`）**，全键盘热键驱动、零外链、开箱即用。

> **English Overview:** *Signal-Breaker SG4* is a fast, keyboard-first FSRS-5 spaced-repetition vocabulary sprint game tailored for students transitioning from China Grade 9 to Singapore Secondary 4 (GCE O-Level English 1184). It features **2,150 British-English words** across 4 progressive tiers, a **42-item adaptive diagnostic (with LexTALE pseudo-words)**, **Track A/B/C** routing with optional bilingual hints, and **22 offline UK MP3 audio sprites** — completely offline-capable with zero external runtime URLs.

---

## 🚀 立即开始 / Quick Play

- **🌐 在线试玩（手机 & 电脑浏览器即开即玩，本地自动存档）**：
  👉 **https://signal.edde.top**
  *(过渡期并行保留旧入口 `https://signal-breaker-sg4.eddellarus.workers.dev` 供导出本地存档。)*
- **📦 Windows 免安装绿色便携版（免装 Node.js，解压即玩，U 盘带走 `userdata/save.json` 进度）**：
  👉 **[前往 Releases 下载最新便携版 ZIP](https://github.com/eddellar/signal-breaker-sg4/releases/latest)**
- **🦁 剧情升级姊妹篇 ·《狮城转学生：校园大侦探》**：
  如果你想用 **二次元校园推理剧情 + 数理化 STEM 600 词 + 无倒计时模式 + 图书馆全拼听写复习 + 助记轻音乐** 更有代入感地背词，欢迎体验 **[Lion City Transfer Student](https://github.com/eddellar/lion-city-transfer)**（支持直接导入本游戏的 `save.json` 或 `SG4B1:` 转移码，记忆进度 100% 无损继承！）。

---

## 📸 实机界面预览 / Screenshots

| 桌面端主仪表盘（v3.0 分轨 + Bridge + 双语开关） | 桌面端高吞吐刷词对局 | 手机竖屏自适应（`390×844`） |
| :---: | :---: | :---: |
| ![桌面仪表盘](./docs/screenshots/dashboard-desktop.png) | ![刷词对局](./docs/screenshots/active-run-desktop.png) | ![手机端界面](./docs/screenshots/mobile-run.png) |

---

## ✨ 核心特性（v3.0.0）

### 1. 2,150 词 4 档阶梯词库 + 42 题摸底诊断
严格遵循新加坡/英式拼写标准（配 537 组英美变体校验）：

| 词包 | 词量 | 定位与覆盖范围 |
| :--- | :---: | :--- |
| **`Bridge` 过渡衔接包** | 650 | 专为中国初三生补齐到新加坡中四的 B1 → 早 B2 词汇断层（高一/高二 + NGSL 核心） |
| **`P0` 核心生存包** | 500 | O-Level 1184 最高考频学术动词、Paper 2 态度/总结改写与易混词 |
| **`P1` 高分进阶包** | 600 | Paper 1/2/4 叙事描写、地道固定搭配、短语动词与语域区分 |
| **`P2` 冲 A 拔高包** | 400 | C1/C2 文学修辞、深层态度 nuance 与 80 词 Summary 压缩高阶表达 |
| **42 题摸底诊断** | 42 | 38 题四档分层检测 + 4 个 LexTALE 防虚报假词，3 分钟自动分配 Track A / B / C |

### 2. 三轨道学习策略 & 双语提示一键切换
- **Track A（初三→中四衔接）**：顺序 `Bridge → P0 → P1 → P2`，自动开启 **Bridge 650 词** 与 **CN Hints 双语提示**；
- **Track B（标准 O-Level 冲刺）**：顺序 `P0 → P1 → P2`（默认 1,500 核心词，纯英沉浸，可一键开关中文提示）；
- **Track C（拔高冲 A1）**：顺序 `P1 → P2 → P0`，直击高区分度 C1 词与易混陷阱。

### 3. 22 张离线英式 MP3 音频雪碧图 + FSRS-5 引擎
- 内置全部 2,150 词的 `en-GB-SoniaNeural` 真人英音（打包为 22 个单声道 `.mp3` 雪碧图），按需懒加载、断网 `<20ms` 零延迟播报；
- 底层采用 **`ts-fsrs`（FSRS-5）** 科学间隔重复调度，结合 **Stage 1（音义闪认）→ Stage 2（O-Level 语境填空 / Paper 2 改写 / 搭配）→ Stage 3（主动拼写与易混辨析）** 三阶掌握机制；
- 便携版支持 `userdata/save.json` 原子落盘与跨电脑智能合并，网页版支持 IndexedDB 自动存档与 `SG4B1:` 转移码同步。

---

## ⌨️ 快捷键一览 / Keyboard Controls

- `[1 / 2 / 3 / 4]` 或 `[A / S / D / F]`：快速作答
- `[R]`：重听英式发音
- `[K]`：Stage 1 标记「我已掌握」（下局自动出语境核验题）
- `[H]`：查看词根 / 语境提示
- `[Space]`：跳过纠错停留条
- `[Esc]`：暂停 / 返回仪表盘

---

## 🛠️ 本地开发与构建 / Development

环境要求：**Node.js >= 20**（游玩下载的 Windows 便携版无需 Node.js）。

```bash
# 1. 克隆仓库
git clone https://github.com/eddellar/signal-breaker-sg4.git
cd signal-breaker-sg4

# 2. 安装依赖
npm ci

# 3. 启动本地开发服务器 (http://127.0.0.1:4175)
npm run dev

# 4. 类型检查 & 全量词库/音频 Manifest 校验
npm run typecheck
node scripts/validate-schema.mjs --require-audio

# 5. 构建生产静态包 (输出至 dist/)
npm run build

# 6. 打包 Windows 免安装绿色便携版 ZIP (输出至 release/)
npm run build:portable
```

---

## 📁 目录结构 / Project Structure

```text
signal-breaker-sg4/
├── src/
│   ├── engine/       # FSRS-5 调度器、音频雪碧图引擎、存档持久化与跨端合并
│   ├── game/         # 对局状态机、摸底诊断、三阶出题与干扰项引擎
│   └── ui/           # 仪表盘、对局舞台、诊断与备份弹窗 UI 及样式
├── public/
│   ├── data/         # 4 套分层词库 JSON（2,150 词）、42 题摸底、英美映射、干扰项与音频清单
│   └── assets/audio/ # 22 张离线英式语音雪碧图 (.mp3)
├── portable/         # Windows 免 Node.js 便携启动脚本与使用说明
├── scripts/          # Schema 校验、音频雪碧图生成、便携打包、自动化 QA 脚本
└── docs/screenshots/ # README 展示截图
```

---

## ⚖️ 分层开源协议 / Licensing

本项目按 **代码 / 离线音频与展示素材 / 开放词库** 清晰分层授权：

| 内容范围 | 协议 | 说明 |
| :--- | :--- | :--- |
| **源代码与工程脚本**<br>(`src/`、`scripts/`、`portable/`、`serve.mjs`) | **[MIT License](./LICENSE)** | 自由使用、修改、分发与自部署 |
| **离线英音雪碧图与展示截图**<br>(`public/assets/audio/`、`docs/screenshots/`) | **[CC BY-NC-SA 4.0](./LICENSE-CONTENT)** | 欢迎免费学习与非商业分享（需署名并相同方式共享），**禁止用于付费课程、商业 App 或倒卖打包等商业用途** |
| **分层词库 JSON 数据集**<br>(`public/data/*.json`) | **[CC BY-SA 4.0](./public/data/DATA_LICENSE.md)** | 遵循 NGSL / NAWL / Wiktionary / CC-CEDICT 等上游开放语言资源署名与相同方式共享条款 |
