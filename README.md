<p align="center">
  <img src="src-tauri/icons/icon.png" width="120" alt="Shell 图标" />
</p>

<h1 align="center">Shell</h1>

<p align="center">Warp 风格的开源终端 · Tauri 2 + React 19 + xterm.js</p>

<p align="center">
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-MIT-green.svg" /></a>
  <img alt="Platform" src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-blue.svg" />
  <img alt="Tauri" src="https://img.shields.io/badge/Tauri-2-24C8DB.svg" />
</p>

**无账户、无登录、无遥测。** 不收集任何数据；除你主动配置并使用的 AI 请求外，应用不发起网络连接，所有配置与历史都留在本机。

## 目录

- [特性](#特性)
- [界面预览](#界面预览)
- [平台](#平台)
- [下载与安装](#下载与安装)
- [从源码构建](#从源码构建)
- [AI 配置（可选）](#ai-配置可选)
- [快捷键](#快捷键)
- [数据与隐私](#数据与隐私)
- [项目结构](#项目结构)
- [开发与检查](#开发与检查)
- [CI 与发布](#ci-与发布)
- [常见问题](#常见问题)
- [参与贡献](#参与贡献)
- [License](#license)

## 特性

- **命令块**：通过 OSC 133 精确切分每条命令，记录退出码、耗时与输出。悬停即可复制命令 / 输出、重跑、收藏，或导出为 Markdown。
- **分屏与标签**：左右、上下嵌套分屏（⌘D / ⌘⇧D），多标签，重启后恢复会话与工作目录。
- **会话守护**（可选）：窗格后端运行在 tmux 中，应用重启或改代码后 shell 与正在运行的命令继续存活；未安装 tmux 时自动回落为普通 shell，不影响使用。
- **历史面板**（⌘R）：检索本地命令历史，按目录加权排序；输入时灰字补全（frecency）。
- **工作区**（⌘J）：环境变量一键 `export` 到当前终端；常用命令存成模板，随时插入。
- **AI 助手**（⌘I，可选）：接入任意 OpenAI 兼容端点，自然语言生成命令、解释上一条命令、Agent 自动执行。不配置也能使用全部终端功能。
- **设置**（⌘,）：4 套主题、字号与字体、光标样式、Vi / Emacs 键位、多行粘贴确认、右键行为、复制微调、渲染器（WebGL / DOM）、快捷键自定义。

## 界面预览

**命令块** — 每条命令独立成块，右侧面板记录退出状态与耗时，可复制、重跑或收藏：

![命令块与输出](docs/screenshots/command-blocks.png)

**分屏** — 左右 / 上下嵌套分屏（⌘D / ⌘⇧D），每个窗格独立运行：

![分屏](docs/screenshots/split-panes.png)

**历史面板（⌘R）** — 检索本地命令历史，按目录加权排序：

![历史面板](docs/screenshots/history-panel.png)

**设置（⌘,）** — 主题、字体、字号、光标与快捷键均可自定义：

![设置](docs/screenshots/settings.png)

## 平台

| 平台 | 支持情况 |
| --- | --- |
| **macOS** | 完整支持（Apple Silicon 已实测；Intel 构建配置就绪，未实测） |
| **Linux** | 构建配置就绪，未经实测（终端、分屏、面板；zsh 增强待验证） |
| **Windows** | 构建配置就绪，未经实测（基础终端；无 zsh 增强） |

※ 仅 macOS（Apple Silicon）经过实测；Linux / Windows 为构建配置就绪、未经实测。

## 下载与安装

从本仓库 **Releases** 页面下载对应平台安装包——目前仅发布 macOS 构建；Linux / Windows 构建配置已就绪、尚未提供实测产物；若尚未发布 Release，可[从源码构建](#从源码构建)。

macOS 为 `.dmg`，Linux 为 `.deb` / `.rpm` / `.AppImage`，Windows 为 `.msi` / `.exe`。

**macOS**：安装包未签名/未公证时，首次打开会被 Gatekeeper 拦截。可在「系统设置 → 隐私与安全性」点「仍要打开」，或执行：

```bash
xattr -dr com.apple.quarantine /Applications/Shell.app
```

**Linux**：需要系统安装 WebKitGTK 4.1 运行库（Debian / Ubuntu 上为 `libwebkit2gtk-4.1-0`），以及 `libayatana-appindicator3`、`librsvg2` 等常见依赖。

**Windows**：安装包自带 WebView2 引导，系统缺少时会提示安装。

## 从源码构建

需要 Node.js 22+、Rust 1.85+，以及 [Tauri 2 平台依赖](https://v2.tauri.app/start/prerequisites/)。

```bash
npm install
npm run tauri dev      # 开发模式
npm run tauri build    # 打包安装包
```

## AI 配置（可选）

在 AI 面板点「配置」，填写接口地址、模型与 API Key。默认 DeepSeek：

| 服务 | 接口地址 | 模型 |
| --- | --- | --- |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |
| 任意兼容服务 | 你的地址（自动补 `/chat/completions`） | 你的模型 |

- Key 只保存在本机（WebView localStorage），不经过任何中转。
- 未配置 Key 时，终端与其余功能完全可用。
- Agent 模式开启后，AI 给出的命令会被自动送入终端执行，请自行确认风险。

## 快捷键

| 按键 | 功能 |
| --- | --- |
| ⌘T | 新建终端 |
| ⌘W | 关闭标签 |
| ⌘⇧W | 关闭窗格 |
| ⌘D / ⌘⇧D | 左右 / 上下分屏 |
| ⌘K | 搜索终端 |
| ⌘F | 终端内查找（⌘G / ⌘⇧G 上/下一处） |
| ⌘L | 清屏 |
| ⌘R | 历史命令 |
| ⌘I | AI 助手 |
| ⌘J | 工作区 |
| ⌘, | 设置 |
| ⌘/ | 快捷键帮助 |
| ⌘1–⌘9 | 切换标签 |
| F2 | 重命名标签 |
| → | 接受灰字补全 |

所有快捷键均可在设置中重新绑定。

## 数据与隐私

- 会话、设置、AI 配置：WebView localStorage。
- 命令历史与目录权重：`~/.local/state/warpkit/`（遵循 `XDG_STATE_HOME`）。
- 工作区（环境变量、工作流）：应用配置目录下的 `drive.json`。
- 窗口尺寸与位置：应用配置目录，仅本机。
- 不含统计、崩溃上报或自动更新检查。

## 项目结构

```text
src/                      React 前端
  App.tsx                 布局、窗格树、标签与全局键位
  components/             终端视图与各类面板（AI、设置、历史、工作区、帮助等）
  lib/                    PTY 桥接、设置、滚动缓冲、快捷键、焦点管理等
src-tauri/src/            Rust 后端
  pty.rs                  PTY 生命周期与 tmux 会话守护
  ai.rs                   OpenAI 兼容接口的流式代理
  history.rs              命令历史与目录权重
  drive.rs                工作区（环境变量 / 工作流模板）
  scrollback.rs           会话滚动缓冲持久化
  clipboard.rs            系统剪贴板文件路径读取（拖拽/粘贴）
  opener.rs               终端链接经系统浏览器打开（仅放行 http/https）
shell/shell.zsh           zsh 集成（OSC 133/7/7790、灰字补全、目录加权）
.github/workflows/       CI 与 tag 发布流水线
```

zsh 通过独立的 `ZDOTDIR` 沙盒加载：先执行你的原有配置，再挂载集成脚本，不改动任何 dotfiles。

## 开发与检查

提交前建议跑通以下三项：

```bash
npx tsc -b                                  # 类型检查
npx oxlint                                  # 代码规范
cd src-tauri && cargo check                 # Rust 编译检查
```

## CI 与发布

- **CI**（`.github/workflows/ci.yml`）：PR 与主干推送时，在 Ubuntu 跑 `tsc`、`oxlint` 与前端构建；随后在 ubuntu / macOS / windows 三平台跑 `cargo check`、`cargo test` 与 `clippy`。
- **Release**（`.github/workflows/release.yml`）：推送 `v*` 标签触发，构建 macOS（arm64 / x64）、Linux、Windows 安装包并生成 Release 草稿。

macOS 签名与公证在配置以下仓库 Secrets 后自动生效，未配置时产出未签名包：

| Secret | 用途 |
| --- | --- |
| `APPLE_CERTIFICATE` | Developer ID 证书（base64 编码的 .p12） |
| `APPLE_CERTIFICATE_PASSWORD` | 证书密码 |
| `APPLE_SIGNING_IDENTITY` | 如 `Developer ID Application: …` |
| `APPLE_ID` / `APPLE_PASSWORD` / `APPLE_TEAM_ID` | 公证账号 |

生产构建注入最小 CSP（默认仅同源，另放行 Tauri IPC 与内联样式）；开发模式使用单独的宽松策略以兼容 Vite HMR。

## 常见问题

**macOS 提示「已损坏」或「无法验证开发者」。** 未签名包的正常现象。按上方[下载与安装](#下载与安装)中的方式放行即可。

**Linux 启动失败或缺 WebKitGTK。** 确认已安装 `libwebkit2gtk-4.1-0`；各发行版包名见 [Tauri 依赖说明](https://v2.tauri.app/start/prerequisites/)。

**会话守护需要装 tmux 吗？** 需要，但可选。开启后应用优先使用 tmux（macOS 上会探测 Homebrew / `/usr/local` / `/usr/bin` 路径），未安装时自动回落，不影响终端使用。关闭守护只影响新会话，已有 tmux 会话保留，重新开启后可接回。

**数据存在哪里？如何清除？** 见[数据与隐私](#数据与隐私)。删除 `~/.local/state/warpkit/` 与应用配置目录即可清空本地数据。

**Windows 上为什么没有命令块补全？** 增强依赖 zsh 集成脚本，Windows 使用 PowerShell / pwsh 时仅提供基础终端能力。

**必须配置 AI 才能用吗？** 不必须。终端、分屏、历史、工作区等功能全部离线可用。

## 参与贡献

欢迎 issue 与 PR。提交前请确保上述「开发与检查」中的三项全部通过，并保持「无遥测、无账户」的产品底线。细节见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## License

[MIT](LICENSE)
