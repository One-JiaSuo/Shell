# 参与贡献

感谢你关注 Shell。提 issue、报 bug、改进文档与提交代码都欢迎。

## 环境

- Node.js 22+
- Rust 1.85+（含 `cargo`）
- [Tauri 2 平台依赖](https://v2.tauri.app/start/prerequisites/)

```bash
npm install
npm run tauri dev
```

## 提交前检查

以下三项必须全部通过：

```bash
npx tsc -b                 # 类型检查
npx oxlint                 # 代码规范
cd src-tauri && cargo check
```

CI 还会在 Linux / macOS / Windows 上跑 `cargo test` 与 `cargo clippy`，本地建议一并执行。

## 代码风格

- 前端：React 19 + TypeScript，组件与工具保持小而清晰；避免引入新的运行时依赖。
- 后端：Rust，沿用现有模块划分（`pty.rs` / `ai.rs` / `history.rs` / `drive.rs` 等）。
- 提交信息说明「为什么」，而非仅「做了什么」。

## 产品底线

Shell 的定位是本地优先的终端：

- **不引入遥测、崩溃上报或账户体系。**
- **不增加未经用户主动触发的网络请求。**
- 涉及本机数据的改动，需明确告知存储位置与清除方式。

## Pull Request

1. 一个 PR 聚焦一件事，附上复现步骤或改动动机。
2. UI 改动请附截图或录屏。
3. 确保上述检查三绿，并在 PR 描述中说明验证方式。
