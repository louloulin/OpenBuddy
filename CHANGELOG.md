# 更新日志 (Changelog)

> 以下历史版本保留原始记录。Electron 迁移尚未发布，当前 CI 仅生成审核安装包。

## 自动更新接入 GitHub Release（2026-12-01）

- 发布流水线新增 `latest.json`：汇总各平台安装包的版本、sha256 与大小，随 Release 一同上传（预发布标记为 beta 通道）。
- 客户端默认从本项目 GitHub Release 检查更新：正式通道读 `releases/latest/download/latest.json`，测试通道解析最新预发布；`OPENBUDDY_UPDATE_FEED` 仍可覆盖为本地镜像。
- 启动后延迟后台检查，发现新版本时在侧栏设置入口显示红点，点击直达「关于」；设置页可选择通道、关闭自动检查、忽略某个版本。
- 下载仍走 HTTPS + sha256/size 校验并保存到 `<userData>/updates`，由用户点击「打开安装包」安装；不引入静默替换。

## v1.0.0（未发布，Electron + Pi 迁移）

- 桌面外壳迁移到 Electron，保留 React 界面；引擎改为进程内 Pi SDK。
- 精确固定已核实可安装的 Electron 45.3.0、Pi 1.6.0，要求构建 Node >=22.19.0。
- 将 Pi SDK（`pi-coding-agent` / `pi-mcp`）升级到 1.6.0，同步兼容矩阵与文档，并通过类型检查和全量测试。
- 增加隔离 preload、IPC 命令/事件白名单、sender 与参数校验、CSP、导航和外链限制。
- 删除旧 Rust/Tauri 后端、Grok vendor 子模块和旧构建工具，增加 Electron DMG/NSIS 构建配置。
- 应用数据迁移到 Electron userData/pi；旧 ACP 会话尚无自动转换。
- 专家/自动化/连接器/插件/云存储/团队/子代理/计划模式/rewind 暂缓，Electron 包体积和内存占用上升。
- 模型按完整 provider/model 身份选择和恢复，实际思考等级、Pi 扩展输入/选择/确认/编辑、steering/follow-up 队列、会话分叉与显式可信扩展接入桌面。
- 附件经原生选择/真实 File 私有授权，增加身份、大小、魔数和解码校验；图片进入真实 SDK 图片请求，非法图片不会静默降为成功。
- 新增可复跑命令覆盖矩阵及隔离 Electron 功能脚本，以本地 fixture 验证真实界面操作；项目云协作等演示动作明确暂缓。
- 当前配置不自动发布或公证；真实 BYOK、macOS 公证与 Windows 安装验证需分别执行。

## v0.15.0（2026-08-25）

### 🔧 内核升级
- **grok-build 升级到 c2ad97f8**（0.14 的 5163763 → 上游 6 个同步批次；xai-grok-shell 维持 1.0.4）
  - ACP 协议层（xai-acp-lib）零变化，OpenBuddy 零适配直接通过编译与冒烟测试 —— 团队工具 MCP 化的红利
  - 上游亮点：auth 刷新链重构（refresh_chain）、子代理并发采样限制、worktree 自动 GC 策略增强

### 🖼️ 工具卡片支持图片输出
- grok 读取图片 / PDF 文件时，工具卡片现在直接渲染图片（此前静默丢失为空白）
- resource_link / 内嵌资源类输出降级为可读文本，不再无声丢弃；token 估算同步覆盖图片

### 🗂️ 切换工作目录即时刷新侧栏
- 在顶栏/Composer 切换工作空间后，立即加载该目录的会话列表并展开对应空间节点（此前需手动展开）
- 切回收件箱目录时同步刷新任务分组

### 🐛 修复
- **任务列表勾选状态丢失**：rehype-sanitize 默认剥离 checkbox 的 `checked` 属性，导致 `- [x]` 与 `- [ ]` 渲染相同 —— 已在 sanitize 白名单放行（新增 markdown 渲染回归测试覆盖高亮/表格/任务列表/公式/安全）

### ✅ 质量
- 新增 14 个前端测试（markdown 渲染 8 例 + 工具内容归一化 6 例），全量 908 测试通过
- Rust 冒烟测试（spawn → initialize → new_session → MCP 连接）在新内核上回归通过

---

## v0.14.0（2026-08-17）

### 🔧 内核升级
- **grok-build 升级到 5163763**（xai-grok-shell 1.0.0 → 1.0.4，上游 8 个同步批次）
  - 新能力：ask_user_question 非交互模式优化、网页搜索域名过滤、工具协议帧扩展
  - 适配：内存开关配置项合并（`memory_enabled_override`），语义完全兼容

### 🏗️ 架构重构：团队工具零补丁化
- `create_team` / `team_status` / `team_delete` 从「修改 grok 源码注入」迁移到**内嵌 MCP 服务器**
  （标准协议、监听本机 127.0.0.1），对 grok 内核**零侵入** —— 以后升级 grok 不再需要运行时补丁
- 工具名称变为 `openbuddy__create_team` 等（旧会话历史仍正常显示）
- **团队数据持久化**到 `~/.grok/openbuddy-teams.json`：agent 崩溃重启、应用重启后团队不再丢失
- 修复一个隐蔽的 Windows 网络问题（socket 未设非阻塞导致连接无响应）

### 🍎 macOS 修复
- **顶部标签栏区域现在可以拖动窗口、双击放大**（红绿灯右侧的标签条空白处）
- 修复多个符号在 macOS 显示为方块/异常的问题（✓ ✗ ⏸ ⌄ ⌕ ▾ ● ○ ⚠ → 全部改为矢量图标/CSS 绘制）

### ✅ 质量
- 新增端到端冒烟测试：启动 → 握手 → 建会话 → MCP 连接全链路验证（后续升级 grok 一条命令回归）
- 全量测试通过：Rust 105+ 单测 / 前端 813 测试

---

## v0.13.0（2026-08-16）

- 修复团队工具注入（两步注册：实现 + 启用集，模型可真正调用）
- grok-build 升级（0.2.120）
- 子代理面板 / 网页搜索 GUI

## v0.12.0（2026-08-10）

- 修复工具/团队报错
- 团队 GUI（TeamStatusView）

## v0.11.0（2026-08-08）

- 实时子代理运行时（live 进度面板）
- BYOK 模型隔离（跳过 grok 内置模型，修复 401）
- 错误提示 UX

## v0.10.x（2026-08-06）

- 统一 diff 视图 + 13 个 diff 算法测试

## v0.9.0（2026-08-02）

- 33 个占位图标全部落地（lucide-react）
- UI 打磨 + 35+ 项功能差距关闭
