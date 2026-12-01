# OpenBuddy 未来开发文档

> 本文面向**准备长期参与 OpenBuddy 开发的工程师**，回答三件事：这套代码现在长什么样、要改某个能力该动哪里、接下来该往哪儿走。
>
> 定位说明：产品主张见 [VISION.md](VISION.md)，当前可用性以 [FEATURE-STATUS.md](FEATURE-STATUS.md)（唯一事实来源）为准，实现边界见 [architecture.md](architecture.md)。本文是它们之上的「开发者导航 + 演进规划」，不做完成度承诺。

---

## 1. 一句话定位

OpenBuddy 是**本地优先的桌面 AI 工作台**：Electron 承载、Pi SDK（`@earendil-works/pi-coding-agent`）驱动，BYOK、工具调用必过审批、产物落到右侧工作台、会话与快照都在本机。同一套 IPC 契约可被 Electron、浏览器 H5、手机（经自托管 Gateway）三种外壳复用。

关键版本约束（改动前先确认）：

| 依赖 | 版本 | 说明 |
| :--- | :--- | :--- |
| Node.js | `>= 22.19.0`（建议 24） | `package.json` engines |
| pnpm | `10.29.3` | workspace 管理器 |
| Electron | `45.3.0` | 精确固定 |
| Pi SDK | `@earendil-works/pi-coding-agent` `1.6.0` | 精确固定，升级需过兼容矩阵 |

---

## 2. 全景分层

```mermaid
flowchart TD
  subgraph Renderer[渲染进程 apps/web]
    UI[features/* + shared/*]
  end
  subgraph Bridge[受限桥]
    CB[window.openbuddy / packages/client]
  end
  subgraph Desktop[Electron 主进程 apps/desktop]
    IPC[ipc/register.ts 校验与路由]
    NATIVE[native/* 桌面专属命令]
  end
  subgraph Host[packages/host]
    H[modules/* 命令处理器]
  end
  subgraph Engine[packages/engine]
    E[会话池 / 权限 / 检查点 / 产物 / 内置工具]
  end
  subgraph Services[packages/services]
    S[settings / providers / mcp / skills / office / preview / agents / automation]
  end
  Pi[Pi SDK 1.6.0]
  Store[(userData/pi 配置与会话)]

  UI --> CB --> IPC --> H
  IPC --> NATIVE
  H --> E --> Pi
  H --> S
  S --> Store
  E --> Store
```

依赖方向由 `tools/check-boundaries.mjs` 强制：Electron API 只能在 `apps/desktop`；`protocol`、`client`、`chat-core` 不得依赖 Node/React，以便被 Web 与移动端复用。

---

## 3. 仓库结构地图

```text
apps/
  desktop/   Electron 宿主：main/ preload/ ipc/ native/ scripts/（构建与真机走查）
  web/       React 渲染层：src/app（外壳/路由/状态）、src/features/*、src/shared/*
  mobile/    Expo(React Native) 伴侣端：app/ 路由、src/core 纯逻辑、src/stores、src/transport
packages/
  protocol/  IPC 契约：命令、事件、DTO、Payload 校验（纯 TS，无 node/DOM）
  kernel/    宿主端口（events/shell/secrets/clock/logger）与基础校验
  services/  Node 业务：settings/persistence/providers/mcp/skills/office/preview/agents/apps/automation/memory/usage/update
  engine/    Pi 编排：session-pool、event-pipeline、permissions、checkpoints、artifacts、builtin 工具
  host/      命令路由：modules/*、security/file-access、workspace-access
  gateway/   手机自托管网关（Hono/Bun）：pairing、relay、push、openai 兼容、H5
  pi-bridge/ 桌面侧 HTTP/SSE 桥：把同一 IPC 契约透给网关隧道，并按手机能力裁剪
  chat-core/ 无 UI 会话逻辑：回合分组、工具摘要、diff、导出、错误文案、ai2ui
  client/    渲染层 IPC 客户端：ipc/transport/gateway-transport/agent-client + api/*
  platform/  平台工具：平台探测、剪贴板
  ui/        共享 UI：图标/Toast/Lightbox/ThemeProvider/设计 token
  markdown/  Markdown 渲染与代码块/表格操作
tools/       质量门禁与验证脚本
docs/        文档（本文 + 架构/愿景/功能状态/计划）
```

> 包内**没有构建产物**：`tsconfig.base.json` 的 paths、Vite alias、esbuild 都直接引用 `packages/*/src`。新增包时三处别名都要登记。

---

## 4. 一次对话的完整链路

理解这条链，就理解了 80% 的改动入口：

1. **输入**：`apps/web/src/features/composer` 收集文本/附件 → `packages/client/src/api/*` → `invoke('turn_*')`。
2. **桥接**：`apps/desktop/src/preload/preload.cjs` 暴露冻结的 `window.openbuddy`；`ipc/register.ts` 的 `openbuddy:invoke` 做 `assertSender`（来源窗口 + 可信 URL）→ `isCommand` → `validateCommandPayload` → 工作区/附件授权。
3. **路由**：`packages/host/src/handlers.ts` 装配 settings→`PiEngine`→各 module，`modules/index.ts` 是命令处理器顺序表。
4. **引擎**：`engine/src/session-pool.ts` 打开会话（`createAgentSession` + `DefaultResourceLoader`），按序注册扩展：**permissions → checkpoints → mcp → builtin → 用户扩展**，因此任何工具都过权限门。
5. **事件回流**：`engine/src/event-pipeline.ts` 把 Pi 事件翻译成 `agent://*` 事件；`emit` 经 IPC 广播到渲染层；`chat-core` 负责把 transcript 归并成回合与工具摘要。
6. **产物**：`engine/src/artifacts/collect.ts` 从 history + `checkpoints/store.ts` 聚合 write/edit 与 `ob_docx|xlsx|pptx`，落到工作台（`features/workbench`）。
7. **远程**：同一命令经 `pi-bridge`（`POST /cmd/:command` + SSE `/events`）透给 `gateway`，手机端 `apps/mobile` 用 `GatewayTransport` 消费。

---

## 5. 关键子系统要点

### 5.1 IPC 契约（protocol / kernel / host）
- 命令/事件清单是**数据**：`protocol/src/commands.ts`、`events.ts`；DTO 按域拆分（`mcp.ts`、`experts.ts`、`apps.ts`、`branches.ts` 等）。
- 两层校验：`validatePayload` 保护结构化克隆边界（原型、深度≤20、节点≤10 万、字符串≤8MB、禁 `__proto__`），`validateCommandPayload` 按命令逐字段校验。
- `tools/audit-contract.mjs`（`pnpm audit:ipc`）保证「命令已注册 ↔ 有 handler ↔ DTO 对齐」。

### 5.2 引擎（engine）
- 会话生命周期：`session-pool` → `session-runtime`（send/status/图片校验）。
- 安全：`permissions/permissions.ts`（审批/模式/受保护路径/平台红线）+ `command-risk.ts` + `sandbox-policy.ts` + `audit-log.ts`。
- 记忆与回退：`checkpoints/store.ts`（内容寻址 blob）、`features/rewind|branches|fork|handoff|compact`。
- 内置工具：`builtin/index.ts` 的 `BUILTIN_EXTENSIONS`（mode/persona/todo/memory/subagent/office/app-recommend），工具名必须 `ob_` 前缀。

### 5.3 服务层（services）
- 配置持久化：`settings/settings.ts` 的 `JsonStore`（版本化、原子写、快照自愈）+ `persistence/schema.ts` 迁移。
- 模型：`providers/provider-presets.ts` + `providers.ts` + `auth-status.ts`。
- 连接器/MCP：`mcp/mcp.ts`（`McpService`）、`mcp-auth.ts`（OAuth）、`catalog.ts`（模板）。
- 办公产物：`office/index.ts` 基于 `officegen` 纯函数产出 docx/xlsx/pptx 字节。
- 预览：`preview/preview.ts` 管理特权 `ob-preview://` 协议与 CSP。

### 5.4 前端（apps/web）
- 外壳：`app/App.tsx` 在 Home / Chat / Placeholder 间切换；**不用 react-router**，`#/session/:id` 等由 `use-session-navigation.ts` 手工解析。
- 状态：**统一 Zustand**。`app/state/capabilities-store.ts` 是能力发现的中心（`host_capabilities` 决定入口显隐）；`ui-prefs-store.ts` 存设备偏好。
- 功能域：`features/{chat,composer,workbench,settings,automation,sessions,projects,library,models,apps,assistant,agent-resources,approvals,experts}`。
- 复用：`shared/{agent-ui,i18n,sandbox,security,markdown-host,auth,telemetry,ui}`。沙箱预览统一走 `shared/sandbox/SandboxFrame`（`ob-preview://` + `allow-scripts`）。

### 5.5 桌面安全边界（apps/desktop）
- `contextIsolation:true`、`sandbox:true`、`nodeIntegration:false`、`webviewTag:false`。
- 导航/弹窗拦截（外链仅 http/https/mailto），CSP 双通道（构建 meta + `onHeadersReceived`）。
- 稳定性：`main/stability.ts`（渲染崩溃预算重载、卡死看门狗、内存监控）。
- 构建：`scripts/build-electron.mjs` 用 esbuild 把 main + workspace 源码打成 `dist-electron/main.js`，npm 依赖 external，并注入命令/事件白名单。

### 5.6 远程与移动（gateway / pi-bridge / mobile）
- `gateway`（Hono/Bun）负责 pairing、relay（WS 多路复用 + 背压）、push（expo/fcm）、OpenAI 兼容端点、H5。
- `pi-bridge` 只做契约透传 + `scopes.ts` 能力裁剪（`DENIED_COMMANDS`/`READ_COMMANDS`）。
- `apps/mobile`（Expo 58 / RN 0.88 / React 19）扫码配对 → SecureStore 存 token → `POST /api/cmd/:command` + SSE `/api/events?since=seq`，离线消息进 outbox。

---

## 6. 扩展指南（改哪里）

| 我要… | 改动路径（按顺序） |
| :--- | :--- |
| **新增一个内置工具** | `engine/src/builtin/<x>.ts` 实现 `BuiltinExtension`，工具名 `ob_*` → 注册进 `builtin/index.ts`；若需权限/产物跟踪，改 `permissions/permissions.ts` 或 `artifacts/collect.ts` 的 `TRACKED`。 |
| **新增一个 IPC 命令** | `protocol/src/commands.ts` 加名 + `protocol/src/validate.ts` 加校验（+ `dto`）→ `host/src/modules/<module>.ts` 实现（新模块登记进 `modules/index.ts`）→ `client/src/api/<module>.ts` 封装 → 手机可见性改 `pi-bridge/src/scopes.ts`。 |
| **新增模型提供商** | `services/src/providers/provider-presets.ts` + `providers.ts` 校验 + `auth-status.ts`；`providers_save_*` 命令已通用，宿主 `host/src/modules/providers.ts`、客户端 `client/src/api/providers.ts`。 |
| **新增 MCP 连接器** | 用户配置走 `services/src/mcp/mcp.ts`（`mcp.json`）；模板加 `mcp/catalog.ts`；OAuth 在 `mcp-auth.ts`；会话注入见 `session-pool.ts` 的 `mcp.extension`。 |
| **新增前端功能页** | `apps/web/src/features/<domain>/` 建组件 + `app/state/<x>-store.ts`（Zustand）；需要宿主数据就加命令并在 `capabilities-store` 判断可用性。 |
| **新增移动端点** | 通常只改 `gateway/src/app.ts` 路由（`pi-bridge` 已透传 `/api/*`）；若涉及命令，先确认 `scopes.ts` 授权。 |
| **新增桌面专属命令** | `apps/desktop/src/native/<域>.ts` 实现并在 `native/index.ts` 注册；构建脚本会自动纳入白名单。 |

> 任何新增命令都要跑 `pnpm audit:ipc` 与 `pnpm check:boundaries`，否则 CI 会拦。

---

## 7. 工程质量门禁与验证闭环

改动提交前的最小闭环：

```sh
pnpm typecheck          # 渲染层 + 主进程类型
pnpm test               # 单元 + 边界 + 契约（vitest）
pnpm audit:ipc          # IPC 契约审计
pnpm check:docs         # 文档链接与结构
pnpm check:boundaries   # 分层/循环/不可达/超长文件
pnpm build:electron && pnpm test:electron-ui   # 真实 Electron 走查（本地 fixture）
```

门禁脚本一览：

| 命令 | 作用 |
| :--- | :--- |
| `check:boundaries` | 分层越界、禁用依赖、renderer 直连 bridge、feature 深依赖/DAG、循环、不可达、文件行数预算（对比 `tools/boundaries-baseline.json`） |
| `audit:ipc` | 命令/事件注册与 handler/DTO 对齐 |
| `check:docs` | 必需文档存在、相对链接可解析、表格格式 |
| `check:perf` | 构建体积预算；mermaid/katex/cytoscape 等重依赖必须懒加载 |
| `check:deps` | lockfile 完整性、禁 http 明文、importer 可解析 |
| `check:repro` | `dist/` + `dist-electron/` 重建哈希一致（可复现构建） |
| `check:ui-tokens` | 设计令牌强制，裸 px 不得超基线 |
| `gen:sbom` | 由 lockfile 生成确定性 CycloneDX SBOM |
| `audit:compat` | Pi 版本兼容矩阵 `pi-matrix.json` |
| `verify:e2e` | 截图回归对比 |

真机验证补充：`test:electron-ui` 会启动真实 Electron + 独立 userData + 本地 HTTP fixture，验证模型选择、思考、提问、图片、队列、分叉；它**不使用真实凭据**。需要真实模型流式时用 `pnpm verify:real-model`（依赖已保存的服务商凭据）。

---

## 8. 当前成熟度与已知边界

- **已跑通**：对话/流式/Markdown、会话管理、工具审批与分级授权、受保护路径、BYOK 与本地模型、产物工作台与检查点、专家/技能/自动化（依赖宿主命令，属条件可用）、办公产物 `ob_docx/xlsx/pptx`、手机接入（需自配网关）、自动更新检查与下载（默认 GitHub Release，安装需确认）。
- **部分可用**：连接器与 MCP（CLI 登录暂缓）。
- **暂缓**：自定义 TUI 组件、云存储/团队云协作、应用内静默自动更新（不静默替换自身）。
- **未完成**：macOS 签名/公证、Windows 代码签名；Linux 只跑 CI 验证、不产安装包。
- **工程债**：Electron 版体积与内存高于旧 Rust 外壳；打包未签名。

> 以上以 `docs/FEATURE-STATUS.md` 为准，本文只做索引。

---

## 9. 未来路线图

按「先底座、再体验、后生态」推进，每阶段完成后回写 FEATURE-STATUS。

### 阶段一：底座收口（进行中）
- 发布链路：macOS 签名/公证 + Gatekeeper 真机验证；Windows NSIS 安装验证；冷启动/包体积/内存基线。
- 可靠性：崩溃转储与卡死看门狗（`stability.ts`）已在，补齐自愈与可观测上报（脱敏）。
- 迁移：旧 ACP → Pi 会话迁移脚本；packaged 下 Pi 技能/主题/WASM 路径校验。
- 对应来源：`TODO.md`、`docs/plan/20261118.md`、`20261119.md`。

### 阶段二：体验重建（近期重点）
- **设计系统统一（M0）**：合并现有 6 份 CSS / 5 套变量前缀为单一 token 体系。
- **回合呈现（M1）**：工具卡就地展开、内联产物、统一 `SandboxFrame`（部分已落地）。
- **AI2UI（M2）**：`chat-core/src/ai2ui/{normalize,validate}` 驱动结构化卡片；补齐校验与降级。
- **输入框（M3）/ 产物工作区 2.0（M4）/ 性能（M5）**。
- 对应来源：`docs/plan/20261128-ui.md`、`20261121-ui-gap.md`、`20261124.md`。

### 阶段三：应用生态（UpUp 收口）
- 「装完即用」：全局 `extensionsEnabled` 自举、信任引导、安装完成提示、应用健康状态（M0）。
- 应用级 prompt、更新与回滚、卸载清理、安装错误可读化（M1）。
- 校验进链路 + 样例 + SDK（M2）；数据卡/推荐闭环/市场/审计（P2）。
- 对应来源：`docs/plan/20261127-upup2.md`、`20261127-upup.md`、`20261126-upup.md`。

### 阶段四：分享与协作（更远期）
- Buddy 包导出/导入、一键分享链接、社区模板榜（增长飞轮的「分享」环节）。
- 多 Buddy 团队、跨设备同步（可选、显式授权）；团队画布与云分享 ACL（需 C2 服务）。
- 用量/预算面板收口（估算/上游账户/预算三块），逐次权威成本评估。
- 对应来源：`VISION.md` 路线图、`20261122-cu.md`、`20261128-ui.md` §16。

---

## 10. 开发规范与协作约定

- **分层红线**：渲染层不碰 Node/Electron API；跨包只走 `@openbuddy/*` 别名；新增 Electron API 只能进 `apps/desktop`。
- **契约优先**：先定 protocol 命令/DTO/校验，再写 host handler 与 client api，最后接 UI；`audit:ipc` 是硬门。
- **包以源码引用**：无独立构建；新增包要同步 `tsconfig.base.json`、Vite alias、`apps/desktop/tsconfig.json`。
- **能力发现**：UI 入口必须经 `capabilities-store` 判定，浏览器预览隐藏入口属预期。
- **安全默认**：工具调用必过权限门；受保护路径（`.env`/`.ssh`/`*.pem`）任何模式拒绝写入；日志与导入导出不得含密钥。
- **文档口径**：FEATURE-STATUS 是唯一事实来源；计划文档放 `docs/plan/YYYYMMDD-*.md`，完成后回写状态并归档。

## 11. 风险登记

| 风险 | 影响 | 缓解 |
| :--- | :--- | :--- |
| Pi SDK / Electron 精确固定版本 | 升级即可能破契约 | 依赖 `audit:compat` 矩阵，升级前跑全量 `test` + `test:electron-ui` |
| 未签名分发的信任问题 | 用户首次打开受阻 | 阶段一完成签名/公证与真机文档 |
| 渲染层权限面过大 | XSS 可触达宿主 | 双层校验 + 受限桥 + CSP + 命令白名单，勿绕过 |
| 重依赖体积 | 启动慢、包大 | `check:perf` 预算 + 懒加载 |
| 并行开发的文件冲突 | 旧会话被覆盖 | 小步精确提交，改动集中在本域目录 |
| 云协作引入的数据面 | 隐私边界模糊 | 保持「本地优先」，云能力显式授权、可关 |

---

## 12. 快速上手（新同学）

```sh
pnpm install --frozen-lockfile
pnpm dev:electron        # 原生桌面开发（需要文件/对话框/密钥时用这个，而非 pnpm dev）
pnpm test                # 先确认基线全绿
```

第一个改动建议从**小闭环**入手：新增一个内置工具（`engine/src/builtin/`）或一个只读 IPC 命令（protocol → host → client → UI），完整走一遍「契约 → 校验 → handler → 客户端 → 界面 → 门禁」，即可掌握全链路。

---

_本文随代码演进更新；若与 FEATURE-STATUS 冲突，以 FEATURE-STATUS 为准。_
