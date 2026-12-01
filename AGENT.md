# AGENT.md — OpenBuddy 工程宪法

> 本文件是仓库的硬性约定，约束所有 AI Agent 与协作者。冲突时：**本文件 > 任何默认习惯**；**CI 门禁 > 本文件**（本文件是门禁的说明书，不是绕过门禁的理由）。
> 每条规则都能在仓库里找到对应工具或代码；写作时以“工具实际怎么判”为准。

## 0. 项目速览

- Electron + React 桌面应用：`apps/desktop`（主进程/预加载）、`apps/web`（渲染层）、`apps/mobile`（Expo）。
- 核心纯逻辑包：`packages/{protocol,kernel,services,engine,host,client,chat-core,platform,ui,markdown}`。
- 手机端链路：`packages/pi-bridge`（主进程内的 HTTP/WS 桥，`main.ts` 也可独立启动）、`packages/gateway`（独立部署的 Bun 中继，桌面只引用 `agentCore.ts`）。
- 发布目标：macOS DMG、Windows NSIS。产品名 OpenBuddy，Bundle ID `app.openbuddy.desktop`，版本以根 `package.json` 为唯一来源。

## 1. 常用命令

| 目的 | 命令 |
| --- | --- |
| 类型检查（web + electron） | `pnpm typecheck` |
| 单元测试（vitest） | `pnpm test` |
| 模块边界 | `pnpm check:boundaries` |
| IPC 合约审计 | `pnpm audit:ipc` |
| UI 令牌 | `pnpm check:ui-tokens` |
| 依赖策略 | `pnpm check:deps` |
| 性能预算 | `pnpm check:perf` |
| 真机走查（Electron） | `pnpm build:electron` 后 `pnpm test:electron-ui` |
| 打包 DMG | `pnpm dist:mac` |
| 发布前置校验 | `pnpm verify:release` |

---

# 第一编 架构与边界

## 第 1 条 分层依赖方向（`tools/check-boundaries.mjs` 的 `LAYERS`）

依赖只能沿下列方向**单向**流动，反向或越级引用即 `layer` 违规：

```
protocol ← kernel ← services ← engine ← host ← desktop
protocol ← gateway ← pi-bridge ← desktop（desktop 同时直接依赖 gateway）
protocol ← client ← chat-core
protocol ← platform
ui, protocol ← markdown
chat-core, client, platform, ui, markdown, protocol ← web
protocol, client, chat-core ← mobile
```

- **MUST** 遵守每层 `allow` 白名单；`allow: []` 表示只依赖同层/自身。
- **MUST NOT** 在 `protocol`/`client`/`chat-core`/`platform` 引入 `node:`、`react`、`electron`；`ui`/`markdown`/`web`/`mobile` 禁 `node:`、`electron`；`desktop` 禁 `react`；`gateway`/`pi-bridge` 禁 `react`、`electron`。
- 入口：渲染层 `apps/web/src/app/main.tsx`、主进程 `apps/desktop/src/main/index.ts`、`apps/mobile/app/**`，以及 gateway（`src/index.ts`、`src/agent.ts`、`src/generated/index.embedded.ts`）与 pi-bridge（`src/main.ts`、`src/index.ts`）的独立启动入口。
- **MUST NOT** 在渲染层直接 `import` `electron` 或自建 IPC 通道；渲染层只能通过 `packages/client` 的 `ipc.ts`（`invoke`/`hasPreloadBridge`）访问桥。仅 `client`、`platform`（`BRIDGE_OK`）可触碰 `window.openbuddy`。
- **MUST NOT** 留下 `unreachable`（没有任何入口可达）的源文件——新增文件必须被真实入口引用。

## 第 2 条 跨 feature 依赖（`FEATURE_EDGES`）

- **MUST** 跨 feature 引用只走目标 feature 的 `apps/web/src/features/<name>/index.ts(x)`；直接深链到对方内部文件即 `feature-deep` 违规。
- **MUST** 新增 feature → feature 依赖时，在 `tools/check-boundaries.mjs` 的 `FEATURE_EDGES` 里**显式登记**并写清原因；未登记的边即 `feature-edge` 违规。**MUST NOT** 为省事删边或反向连边。

## 第 3 条 文件体量（`SIZE_BUDGET` / `SIZE_CEILING`）

- **MUST** 新建源文件 ≤ **600 行**（`SIZE_BUDGET`，测试与配置除外）。
- **MUST NOT** 让已登记 `SIZE_CEILING` 的文件超出其上限；新文件**不得**加入 `SIZE_CEILING` 来逃避拆分。
- **MUST** 重命名受 `SIZE_CEILING` 约束的文件时同步更新该表（否则上限丢失、会再次报错）。

---

# 第二编 契约与安全

## 第 4 条 IPC 合约（`packages/protocol` + `tools/audit-contract.mjs`）

- **MUST** 在 `packages/protocol/src/commands.ts` 的 `COMMANDS` 声明新命令，事件加入 `EVENTS`；`CommandName` 由此推导。
- **MUST** 只经 preload 白名单暴露：`apps/desktop/src/preload/preload.cjs` 的 commands/events 集合由 `build-electron.mjs` 从 `COMMANDS`/`EVENTS` 注入；未声明命令在 preload 直接抛 `not_implemented: <cmd>`。
- **MUST** 只暴露 `invoke / listen / dialog / window / getPathForFile`；**MUST NOT** 暴露 `ipcRenderer`、`node`、`process` 等全量能力。
- **MUST** 新增/改命令后跑 `pnpm audit:ipc`；报告写 `release/contract-matrix.json`，门禁要求命令均已声明、preload 已暴露、handler 已注册。

## 第 5 条 安全红线

- **MUST** 所有 HTML 渲染经 `apps/web/src/shared/sandbox/SandboxFrame.tsx`：`sandbox="allow-scripts"`、`referrerPolicy="no-referrer"`，且只接受 `event.source === iframe` 的消息。
- **MUST** 文件预览走 `ob-preview://`（`packages/services/src/preview/preview.ts`）：`previewPath` 拒绝 `..`、`.`、`/`、`\`、`\0` 段；`allowedPreviewPath` 对目标与根都做 `realpath` 后校验 `inside(root)`，防符号链接逃逸；CSP 为 `default-src 'none'`。
- **MUST** Markdown 经 `rehypeSanitize`（`packages/markdown`）渲染；**MUST NOT** 裸渲染用户 HTML。
- **MUST** 原生文件访问走 `getPathForFile` + `openbuddy:grant-file` 授权链；**MUST NOT** 绕过授权直接把任意路径交给引擎。

---

# 第三编 前端约定

## 第 6 条 设计系统与 UI 令牌（`tools/check-ui-tokens.mjs`）

- **MUST** 用 `packages/ui/src/styles/tokens.css` 的 `--wb-*` 令牌（radius / control / numeric 等）；**MUST NOT** 新增裸 `px` 值。
- 门禁扫描 `apps/web/src/styles` 与 `packages/ui/src/styles`：新样式表裸 `px > 0` 直接失败；`REQUIRED` 令牌必须存在。
- 全局样式在 `apps/web/src/app/main.tsx` 统一按序引入（当前：`global → app → automation-wb → chat → polish → grok → composer-wb-align`）；同权重下**后引入者覆盖前者**，调整顺序要谨慎。
- 组件专属样式可就近放在组件目录（如 `features/chat/turn.css`），但必须用类名限定作用域、**不得**污染全局选择器；沿用现有前缀（`wb-` / `app__` / `bench-` / `pd-` / `myfiles-`）。
- **MUST** 弹窗用 `role="dialog"|"alertdialog"` + `aria-modal` + `aria-labelledby`，Esc 可关；关闭后焦点回到触发元素。

## 第 7 条 国际化（`apps/web/src/shared/i18n`）

- **MUST** 用户可见文案走 `t(key, vars)` / `useLocale()` / `tOptional()`；**MUST NOT** 在组件里硬编码中/英文文案。
- 字典在 `shared/i18n/dicts/*.ts`，key 采用点分命名（如 `nav.newTask`）；zh-CN 为权威回退。

## 第 8 条 状态管理（zustand）

- **MUST** 用 `create<State>()((set, get) => ({ ... }))` 定义，并从 `features/<feature>/state/<name>-store.ts` 导出 `useXxxStore`。
- **MUST** 纯选择器写成函数导出；命令式读取用 `useXxxStore.getState()`；State 接口与字段加 JSDoc。

## 第 9 条 错误处理（`packages/protocol/src/errors.ts`）

- **MUST** 对可预期的失败抛 `ProtocolError` / `protocolError(code, detail)`，`code` 取 `PROTOCOL_ERROR_CODES` 里的 snake_case。
- **MUST** 让错误码以 `code: detail` 前缀随 `message` 传输（Electron 会丢弃自定义字段），接收端用 `parseProtocolError` 还原。
- **MUST** 前端把失败经 `showToast(friendlyError(e))` 呈现。**注意**：`Logger` 端口存在但未接线，不要假设有统一 logger。

---

# 第四编 代码质量

## 第 10 条 TypeScript 与文件命名

- **MUST** 保持 `strict`；根开启 `noUnusedLocals` / `noUnusedParameters` / `noFallthroughCasesInSwitch`，mobile 额外 `noUncheckedIndexedAccess`。
- **MUST** 类型专用导入用 `import type`；字面量元组/码表用 `as const`。
- **MUST** 用别名 `@/`（→ `apps/web/src`）与 `@openbuddy/<pkg>[/sub]`；**MUST NOT** 输出编译产物（`noEmit`）。
- 命名：React 组件 PascalCase（`UserBubble.tsx`）；store/工具 kebab-case（`session-store.ts`）。
- **注意**：仓库**没有** ESLint/Prettier/Biome 门禁；**MUST NOT** 声称有 lint/format 自动检查，也不要臆造 import 排序规则；**MUST NOT** 写 `eslint-disable` 注释（没有 lint 时它们不生效），需要说明意图时写普通注释。

## 第 11 条 测试

- **MUST** 单测放在被测代码旁 `__tests__/<name>.test.ts(x)`；从仓库根 `pnpm test`（`vitest run`）运行。
- 根配置默认 `globals: true` + `environment: "jsdom"` + `apps/web/src/test-setup.ts`；Node/Electron 测试首行加 `// @vitest-environment node`。
- **MUST NOT** 把 `gateway`/`pi-bridge` 放进 vitest——它们被排除，用 Bun 跑（`pnpm test:bridge` / `test:gateway`）。
- 组件测试用 `@testing-library/react`，异步更新用 `await act(async () => …)`；store 测试在 `beforeEach` 用 `useXxxStore.setState({...})` 复位；原生依赖用 `vi.hoisted` + `vi.mock`。
- 高负载下 vitest 可能成批超时：降并发（`--minWorkers=1 --maxWorkers=4`）重跑，**不要**改断言迁就。

## 第 12 条 注释与文档

- 允许中文行内注释；导出 API 用英文 JSDoc（可中英混排）。
- 计划文档放 `docs/plan/`，命名 `YYYYMMDD[-topic].md`。
- 源码里**不得**留裸 `TODO` / `FIXME`（当前仓库一处都没有）。

---

# 第五编 协作与发布

## 第 13 条 提交与协作边界

- **MUST** 提交前先问用户；小步、精确 `git add <file>`，**MUST NOT** `git add -A`。
- **MUST** 提交信息用 Conventional Commits + 中文主题 + 可选 scope：`feat(workbench): …`、`fix: …`、`chore(tools): …`、`docs: …`、`test(mobile): …`。
- `docs/` 在 `.gitignore` 中，文档入库需 `git add -f docs/...`。
- **MUST NOT** 碰或提交其它并行会话正在改的文件。
- 真机走查要 `pnpm build:electron` 后再跑；并行 E2E 用非默认端口，避免抢占。

## 第 14 条 发布前置校验（发布前必须通过）

**一句话规则：任何对外分发的产物，必须先跑 `pnpm verify:release` 并得到 `RELEASE_OK`。门禁失败一律不得发布。**

校验脚本：`tools/verify-release.mjs`，镜像 `.github/workflows/release.yml` 的 verify 作业。

```bash
pnpm verify:release                    # 源码门禁 + build:electron + 性能预算 + SBOM
pnpm verify:release:e2e                # 额外跑 Electron 真机走查（发布签核建议加）
RELEASE_SKIP_BUILD=1 pnpm verify:release:dmg   # 复用 dist，再校验 release/ 当前版本 DMG
node tools/verify-release.mjs --dmg release/OpenBuddy-1.0.1-mac-arm64.dmg
node tools/verify-release.mjs --tag v1.0.1
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm release:mac   # 门禁 → dist:mac → 校验 DMG（仅 macOS）
node tools/verify-release.mjs --dmg-auto --require-signed   # 公网分发：要求签名+公证
```

**门禁顺序（任一失败即中止，不可跳过）**：
`typecheck → test → check:boundaries → audit:ipc → check:ui-tokens → check:deps → check:docs → build:electron → check:perf → gen:sbom`。
`verify-release.mjs` 只是把它们按 CI 顺序串起来，**不是新增的替代品**；CI 仍是最终权威。

**DMG 产物校验项**：存在且 > 40MB；打印 `sha256`；`hdiutil attach` 可挂载且含 `.app`；`Info.plist` 版本（Short/Bundle）与 `package.json` 一致；`CFBundleIdentifier == app.openbuddy.desktop`；可执行文件存在且架构正确；`Contents/Resources/app.asar` 已打包；`codesign -dvvv` / `spctl --assess` 读取签名/公证状态。

**签名与公证**：
- 默认仅**报告**签名状态，未签名不判失败（内部/评审分发）。
- 无 `Developer ID Application` 证书时用 `CSC_IDENTITY_AUTO_DISCOVERY=false` 产出未签名/adhoc 产物。
- 公网分发必须 `Developer ID Application` 签名 + Apple 公证 + `spctl` 通过；加 `--require-signed`，任一缺失即 `RELEASE_FAIL`。
- 证书/密码只走 CI secrets，**MUST NOT** 入库。

**能否发布**：

| 分发范围 | 结论 | 条件 |
| --- | --- | --- |
| 内部 / 评审 | 可以（未签名亦可） | `verify:release` + `--dmg-auto` 得 `RELEASE_OK` |
| 公网 / 官网 | 需签名+公证 | 配置 Developer ID + 公证 secrets，`--require-signed` 通过 |

## 第 15 条 基线维护（性能预算 / UI 令牌 / 边界）

- `check:ui-tokens`：功能确属预期增长时用 `node tools/check-ui-tokens.mjs --update` 重记 `tools/ui-token-baseline.json`。
- `check:perf`：手工调整 `tools/perf-budget.json`（膨胀需说明来源）。
- `check:boundaries`：`--check` 要求各分类计数**不增长**；**MUST NOT** 改 `tools/boundaries-baseline.json` 放水（新跨 feature 边应登记到 `FEATURE_EDGES`，不是改基线计数）。
- 以上任何基线更新都必须在提交说明里写明原因；不得为过门禁而无脑放宽。
