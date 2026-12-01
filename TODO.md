# Electron + Pi 发布前检查

以下为待验证事项，不表示已经发布或完成公证。当前路线图见 `docs/plan/20261130-buddy.md`（B0–B5）。

- 在 macOS/Windows 安装打包产物，验证首次启动、文件对话框和窗口操作。
- 配置真实 BYOK，验证流式文本、工具权限允许/拒绝、停止和会话恢复（`pnpm verify:real-model`，用已保存的服务商凭据）。
- 检查 packaged Pi 技能、主题、WASM 与动态加载路径，无系统 Node/Pi 依赖。
- 配置 macOS Developer ID、hardened runtime 签名和公证，并独立验证 Gatekeeper（`node tools/verify-release.mjs --dmg-auto --require-signed`）。
- 配置 Windows 代码签名并验证 NSIS 安装/卸载。
- 记录冷启动、安装包体积和内存；与旧版基线比较（静态预算 `tools/perf-budget.json`，`pnpm check:perf`）。
- 设计旧 ACP 会话到 Pi 会话的迁移方案，当前不自动导入。
- 已恢复、在迭代中：专家、自动化、连接器（MCP）、插件与市场、计划模式。仍暂缓：云存储（入口标 offline）、团队/子代理、rewind。
