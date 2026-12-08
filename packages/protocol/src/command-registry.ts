/**
 * 命令注册表（20261206 ARCH-4）：IPC 命令的唯一登记处。
 *
 * 以前加一个能力要改四处：协议命令表、桌面原生命令表、手机端拒绝名单、前端 capability
 * store；漏改一处的后果是「桌面能做但手机能做」或「前端按钮永远不出现」。现在每条命令
 * 在这里写清两件事：
 *
 * - `origin`：谁实现它 —— `host`（packages/host 的宿主模块）或 `desktop`（apps/desktop/src/native）。
 * - `mobile`：手机端（pi-bridge）的可达范围 —— `denied` 直接拒绝、`read` 只需读作用域、
 *   `write` 需要写作用域、`approve` 需要审批作用域。
 *
 * 四处都从这里推导：协议命令表 = 全部键；桌面原生命令表 = origin 为 desktop 的子集；
 * 手机端作用域 = mobile 字段；前端 capability store 用 `CommandName` 类型做编译期校验。
 * 缺一条元数据就在 protocol 的注册表测试里报错。
 */
export type CommandOrigin = "host" | "desktop";

/** 手机端可达范围。denied 最严格（连请求都不转发），approve 需要审批作用域。 */
export type MobileAccess = "read" | "write" | "approve" | "denied";

export interface CommandSpec {
  /** 谁实现这个命令：宿主模块（packages/host）或桌面原生（apps/desktop/src/native）。 */
  readonly origin: CommandOrigin;
  /** 手机端（packages/pi-bridge）允许这台设备以什么范围调用。 */
  readonly mobile: MobileAccess;
}

/** 宿主模块实现的命令；mobile 省略即写作用域（默认最宽松但仍需 sessions:write）。 */
const host = (mobile: MobileAccess = "write"): CommandSpec => ({ origin: "host", mobile });
/** 桌面自己实现的命令（原生窗口 / 对话框 / 剪贴板 / 扩展桥等）。 */
const desktop = (mobile: MobileAccess = "write"): CommandSpec => ({ origin: "desktop", mobile });

export const COMMAND_REGISTRY = {
  agent_init: host(), agent_send: host(), agent_cancel: host(), agent_shutdown: host(), agent_auth_status: host(),
  agent_new_session: host(), agent_load_session: host(), agent_list_sessions: host("read"), agent_delete_session: host(),
  agent_rename_session: host(), agent_set_session_pinned: host(), agent_set_session_archived: host(),
  agent_session_info: host("read"), agent_session_usage: host("read"), agent_set_model: host(), agent_list_workspaces: host(),
  // §5.4 #8 长期目标：任务级目标与里程碑（随 config 持久化）。
  agent_goal_get: host("read"), agent_goal_save: host(),
  agent_resolve_permission: host("approve"), agent_resolve_question: host("approve"), folder_trust_respond: host("approve"),
  permission_list: host("read"), permission_save: host(), permission_mode_get: host("read"), permission_mode_set: host(),
  // 待决审批补齐 (20261117-mobile.md §2.4): permission/question cards still waiting, for a client reconnecting.
  permission_pending: host("read"), question_pending: host("read"), trust_pending: host("read"),
  // 受保护路径 (20261116-pii W6.2): 安全中心编辑，权限门强制执行。
  permission_protected_get: host(), permission_protected_set: host(),
  // 沙箱与网络策略 + 安全审计 (G2-3 / G2-5).
  security_policy_get: host(), security_policy_set: host(), security_audit_list: host(),
  // 20261206 §5.4 #1：审计日志哈希链完整性校验（只读，不触发写盘）。
  security_audit_verify: host(),
  providers_list: host("read"), providers_save_provider: host(), providers_save_model: host(), providers_delete_provider: host(),
  providers_delete_model: host(), providers_fetch_models: host(), providers_test: host(), account_get_api_key: host("read"), account_set_api_key: host(),
  // 本地模型 (pii W8): llama.cpp / OpenAI-compatible local server.
  providers_local_get: host(), providers_local_probe: host(), providers_local_set: host(),
  read_text_file: host("read"), write_text_file: host("denied"), read_file_base64: host("read"), export_text_file: desktop("denied"), list_dir: host("read"),
  // 20261206 OF-3: DOCX 内置预览（只读：宿主解析成结构化文档，渲染层只负责显示）。
  office_preview_docx: host("read"),
  // 20261206 OF-4: PPTX 内置结构预览（只读：标题/正文/备注/主题，不做像素级还原）。
  office_preview_pptx: host("read"),
  browse_directory: host("read"), path_stat: host("read"), open_path: host("denied"), open_url: host("denied"), reveal_in_folder: host("denied"),
  // G3-7 产物重命名: workspace-scoped, never overwrites.
  rename_path: host(),
  // 默认打开方式 (G1-6): 按文件类型选择应用内预览或系统应用。
  default_open_get: host(), default_open_set: host(),
  // Git worktree (G4-5): 为代码任务创建隔离工作树。
  worktree_list: host(), worktree_create: host(), worktree_remove: host(),
  // 应用平台 (20261126-upup): UpUp 插件开关 + 会话工具清单（健康检查）。
  apps_list: host(), apps_icon: host(), apps_set_enabled: host(), apps_update: host(), apps_uninstall: host(), upup_plugins_get: host(), upup_plugins_set: host(), agent_session_tools: host(), agent_check_tool: host(), apps_tool_policy_get: host(), apps_tool_policy_set: host(),
  // 默认应用 (2026-11-27)：首次启动从官方 Git 源安装 UpUp（幂等）。
  apps_ensure_default: host(),
  apps_reconcile: host(), apps_install_package: host("denied"),
  // 当前应用 (2026-11-27 U4)：持久化到设置，会话打开时注入身份/边界。
  apps_set_current: host(),
  // 安装来源与回滚 (2026-11-27 U6)：读 {source,version,commit} 记录；按上一份记录重装。
  apps_install_state: host(), apps_rollback: host(),
  // 推荐卡「不用了」与上下文治理 (2026-11-27 U5 / UP-6.2/6.4)。
  apps_recommend_dismiss: host(), apps_hygiene: host(), apps_hygiene_keep: host(),
  mcp_list: host("read"), mcp_upsert: host("denied"), mcp_toggle: host(), mcp_delete: host("denied"), mcp_config_read: host("read"), mcp_config_save: host("denied"),
  mcp_config_path: host("denied"), mcp_test: host(), mcp_auth_trigger: host("denied"), mcp_auth_status: host("read"), mcp_deferred_get: host(), mcp_deferred_set: host(),
  // 授权尝试 (B3a): begin returns an attempt id/expiry; attempt/attempts read it; cancel aborts.
  mcp_auth_begin: host(), mcp_auth_attempt: host(), mcp_auth_attempts: host(), mcp_auth_cancel: host(),
  // 连接器目录 (pii W2.4 P2): real MCP config templates; CLI auth commands stay unimplemented.
  connectors_default_root: host(), connectors_list_roots: host(), connectors_load: host(), connectors_read_mcp_config: host(), connectors_icon: host(),
  // 本任务连接器开关 (pii W2.4 P2): session-scoped enable list.
  session_mcp_get: host(), session_mcp_set: host(),
  // MCP 打通 (20261130-buddy B1-9 §7.1.5): 外部客户端配置导入向导 + 项目级 MCP 来源。
  mcp_import_scan: host("read"), mcp_import_apply: host("denied"), mcp_project_list: host("read"),
  // 通用会话开关表 (20261130-buddy B1-11): MCP / 技能 / 插件，按会话关闭。
  session_toggles_get: host("read"), session_toggles_set: host(),
  skills_list: host("read"), skills_add: host("denied"),
  skills_remove: host("denied"), skills_toggle: host(), commands_list: host("read"), notification_list: host("read"), notification_append: host(),
  notification_mark_read: host(), notification_mark_all_read: host(), notification_clear: host(),
  // 通知渠道 (20261116-pii W4.6): configured in the renderer, sent by the host.
  notify_channels_list: host(), notify_channels_save: host(), notify_channels_delete: host(), notify_channels_test: host(),
  agents_defaults_get: host("read"), agents_defaults_save: host(), usage_snapshot: host(), usage_provider_quota: host(), usage_budgets: host(), usage_budget_save: host(), dialog_open: desktop("denied"), dialog_save: desktop("denied"), dialog_ask: desktop("denied"),
  window_minimize: desktop("denied"), window_toggle_maximize: desktop("denied"), window_close: desktop("denied"), window_is_maximized: desktop("denied"), window_edit: desktop("denied"), clipboard_write_text: desktop("denied"),
  // 窗口与唤起 (20261116-pii W7): independent session windows + global quick input.
  window_open_session: desktop("denied"), window_open_quick: desktop("denied"), quick_shortcut_get: desktop("denied"), quick_shortcut_set: desktop("denied"),
  // G3-3 产物独立窗口: 双屏阅读，关闭不影响主窗口。
  window_open_artifact: desktop("denied"),
  // B0-3 设置独立窗口 (20261130-buddy §8.3): 900×680，不挡主窗口对话。
  window_open_settings: desktop("denied"),
  // 托盘常驻 (20261116-pii W4.4): desktop native, persisted in tray.json.
  tray_get: desktop("denied"), tray_set: desktop("denied"),
  // 手机接入 (20261115-mobile.md §4.4): desktop-only pairing management.
  mobile_pair_start: desktop("denied"), mobile_devices_list: desktop("denied"), mobile_device_revoke: desktop("denied"),
  // 电脑操控 (20261204-cu): desktop-only settings for the imported agent-desktop runtime.
  computer_use_status: desktop("denied"), computer_use_set_enabled: desktop("denied"), computer_use_set_grant: desktop("denied"), computer_use_list_apps: desktop("denied"), computer_use_request_access: desktop("denied"), computer_use_stop: desktop("denied"), computer_use_history: desktop("denied"),
  // 浏览器操控 (20261206 BR-7): 扩展状态、开关、登记本机宿主与停止控制。
  browser_use_status: desktop("denied"), browser_use_set_enabled: desktop("denied"), browser_use_install_host: desktop("denied"), browser_use_stop: desktop("denied"), browser_use_history: desktop("denied"), browser_use_mirror: desktop("denied"),
  // 站点授权与受控下载落地 (20261206 BR-7)：站点白名单开关 / 授权 / 撤销 + 下载归目录开关。
  browser_use_sites_get: desktop("denied"), browser_use_set_site_restriction: desktop("denied"), browser_use_site_grant: desktop("denied"), browser_use_site_revoke: desktop("denied"), browser_use_set_download_policy: desktop("denied"),
  // 执行后端与受管 Chrome (20261207 BR-3 / BR-5)：三档策略 + 多 profile 管理 + 启动/停止。
  // 手机端只读可见后端状态与档案列表，任何会改变执行路径的操作一律拒绝。
  browser_use_backends: desktop("read"), browser_use_set_policy: desktop("denied"),
  browser_use_profiles_list: desktop("read"), browser_use_profiles_create: desktop("denied"),
  browser_use_profiles_rename: desktop("denied"), browser_use_profiles_delete: desktop("denied"),
  browser_use_managed_launch: desktop("denied"), browser_use_managed_stop: desktop("denied"),
  agent_get_model_state: host("read"), agent_set_thinking_level: host(), agent_resolve_ui: host("approve"),
  agent_steer: host(), agent_follow_up: host(), agent_get_queue: host("read"), agent_clear_queue: host(),
  agent_fork_session: host(), agent_extensions_list: host("read"), agent_extensions_inspect: host(), agent_extensions_add: host("denied"),
  agent_extensions_remove: host("denied"), agent_extensions_set_enabled: host(), agent_extensions_set_path_enabled: host(), tasks_list: host("read"), task_kill: host(),
  // 扩展包 (pii W2.6 P2 / S14): Pi DefaultPackageManager — npm / git install, remove, update.
  agent_extensions_packages: host(), agent_extensions_install_package: host(), agent_extensions_remove_package: host(), agent_extensions_update_packages: host(),
  agent_extensions_preview_package: host(), agent_extensions_check_updates: host(),
  // Pi 包市场与包资源 (S15): npm registry search + what each configured package contributes.
  agent_extensions_search_registry: host(), agent_extensions_resources: host(), agent_extensions_package_details: host(),
  // 包资源开关 (S17): Pi object-form package filters (`[]` = load none of that type).
  agent_extensions_set_package_resources: host(),
  rewind_points: host("read"), rewind_execute: host(), agent_regenerate: host(), agent_compact: host(),
  // G1-27 消息级操作: 删除该消息 / 继续生成。
  agent_delete_message: host(), agent_continue: host(),
  // G1-30 会话快捷操作: 清空上下文并新开。
  agent_clear_context: host(),
  // G1-31 快速问答: 一次性会话，不动当前任务的上下文。
  agent_quick_answer: host(),
  // G2-7 工具内容注入审查: 用户明确放行被拦下的工具输出。
  agent_allow_tool_content: host(),
  artifacts_list: host("read"), checkpoint_list: host("read"), checkpoint_read: host("read"), checkpoint_restore: host(), turn_revert: host(), artifact_save: host("denied"), artifact_edit_cells: host("denied"), artifact_edit_docx: host("denied"), deck_export: host("denied"),
  // G3-5 任务成果聚合: 跨会话汇总磁盘上的产物（不要求会话已加载）。
  artifacts_workspace_list: host(),
  agent_export_html: desktop("read"), agent_export_jsonl: host(), agent_import_jsonl: host(), agent_set_mode: host(), agent_abort_retry: host(), clipboard_save_image: desktop("denied"),
  notification_prefs_get: host("read"), notification_prefs_set: host(), agent_set_queue: host(),
  // G4-3 外部会话导入 (WorkBuddy / ChatGPT / Claude → 工作区 Markdown).
  data_import_scan: host(), data_import_apply: host(),
  host_capabilities: host("read"),
  // 资源监控 (20261202-buddy C5-11): 本机内存 / 负载 / 磁盘快照，设置页只读展示。
  host_stats: host(),
  session_search: host("read"),
  // 反馈诊断 (20261116-pii W6.5): local preview only, never uploaded.
  agent_diagnose: host(),
  // 启动自检 (20261127-upup §1.18): local checks, optional one-request model probe; never uploaded.
  agent_self_check: host(),
  // 20261116-pii W1.1 branch switcher, W1.2 `!command`, W1.3 `@` file mention.
  agent_tree: host("read"), agent_navigate: host(), agent_bash: host(), agent_bash_abort: host(), files_search: host("read"),
  // 20261116-pii W1.7 交接到新任务: builds a self-contained draft, never auto-sends.
  agent_handoff: host(),
  // 20261116-pii W0.4 / W1.6 (host module `model`).
  settings_agent_get: host("read"), settings_agent_set: host(), agent_cycle_model: host(),
  // 专家 (20261116-pii W2.1–W2.3): the experts host module.
  agents_list: host("read"), agents_get: host("read"), agents_save: host("denied"), agents_delete: host("denied"), agents_template: host("read"),
  agent_set_session_expert: host(), agent_clear_session_expert: host(),
  experts_default_root: host("read"), experts_list_roots: host("read"), experts_set_roots: host("denied"), experts_load: host("read"), experts_read_agent_prompt: host("read"),
  experts_thumbnail: host("read"), experts_image_bytes: host("read"), experts_link_agents: host("read"), experts_import_workbuddy: host(), teams_list: host(), teams_install: host(),
  // 专家链接 (B3b): preview + idempotent import from an https URL or a local package path.
  experts_link_preview: host(), experts_link_import: host(),
  // 能力包 (B1a): list / 整体启停 / 逐项开关 / 移除 WorkBuddy 包贡献的资源.
  capability_packs_list: host(), capability_packs_set_enabled: host(), capability_packs_set_contribution: host(), capability_packs_remove: host(),
  // 自动化 (20261116-pii W4.1–W4.3): the automation host module.
  automations_snapshot: host("read"), automations_save: host(), automations_delete: host(), automations_set_status: host(), automations_run: host(),
  automation_retry: host(), automation_tick: host(), automation_records_archive: host(), automation_records_delete: host(),
  // 记忆 (20261116-pii W5.1–W5.3): the memory host module.
  memory_list: host("read"), memory_get: host("read"), memory_save: host(), memory_delete: host(), memory_rewrite: host(),
  // 资料库知识源 (pii W5.5): the library host module.
  library_list: host(), library_add: host(), library_remove: host(),
  // 项目 (pii W5.4 / md-R9): host-persisted projects + project instructions.
  projects_snapshot: host(), projects_save: host(), projects_delete: host(), projects_import: host(),
  // 数据导出 / 恢复与快照 (A2): versioned bundle, pre-restore snapshot, snapshot rollback.
  data_export: host(), data_restore: host(), data_snapshots: host(), data_snapshot_restore: host(),
  // 更新检查 (A3): fetch the release manifest; installing stays a user action.
  update_check: host(), update_download: host(),
  // 运行日志 (O1): list and read the host's own JSONL log files for the in-app viewer.
  logs_list: host(), logs_read: host(),
  // 技能目录 + 我的指令 (20261116-pii W2.7): the skills host module.
  skills_catalog_default_root: host(), skills_catalog_list_roots: host(), skills_catalog_load: host(), skills_catalog_read_skill: host(),
  // 技能市场安装与导出 (B1c): copy into <pi>/skills, export a portable ZIP.
  skills_install_from_catalog: host(), skills_export_zip: host(),
  // Skills 打通 (20261130-buddy B1-10): 同名技能选用哪一份、原地导入 Claude Code 技能目录。
  skills_set_preferred: host(), skills_import_claude: host(),
  prompts_list: host("read"), prompts_get: host(), prompts_save: host(), prompts_delete: host(),
  // 统一插件体系 (20261130-buddy B1-1/B1-4): 一个注册表管理六种来源的插件 + 插件市场源。
  plugins_list: host("read"), plugins_action: host("denied"), plugins_inspect: host("read"), marketplace_list: host("read"), marketplace_action: host("denied"),
  // 使用遥测 (20261130-buddy B1-13): 本机 <plugins>/usage.json 里某插件的计数。
  plugins_usage_get: host("read"),
  // 插件分享 (20261130-buddy B4-2): 门禁通过后导出带 ed25519 签名的 zip。
  plugins_export: host("denied"),
  // 自我进化 (20261130-buddy B3-1/B3-2): 信号落盘、画像 (evolution.ts).
  evolution_signal_record: host(), evolution_signals_list: host("read"), memory_profile_get: host("read"), memory_profile_save: host(),
  // 进化中心 (20261130-buddy B3-4–B3-7): 候选、采纳/拒绝、历史与撤销、手动蒸馏 (evolution.ts).
  evolution_candidates_list: host("read"), evolution_candidate_decide: host(), evolution_history_list: host("read"), evolution_revert: host(), evolution_distill_run: host(),
  // 记忆导入与撤销 (20261130-buddy B3-8/B3-9, memory-import.ts).
  memory_import_prompt: host("read"), memory_import_apply: host(), memory_remember_undo: host(),
  // 插件工作室 (20261130-buddy B2-6, plugin-studio.ts): 只读写 plugins/drafts/<id>/。
  plugin_drafts_list: host("read"), plugin_draft_create: host(), plugin_draft_get: host("read"), plugin_draft_read: host("read"), plugin_draft_write: host("denied"), plugin_draft_validate: host("read"),
  // 对话中推荐「不再推荐」(B2-8)、发现页 (B4-4)、MCP 反向暴露开关 (B4-6)，见 discover.ts。
  recommend_dismiss: host(), discover_feed: host("read"), mcp_expose_get: host("read"), mcp_expose_set: host(),
  // 知识空间 (20261206 KB-1)：真相源是真实 .md，索引可全量重建；读接口手机端可用，写接口只在桌面端。
  knowledge_notes_list: host("read"), knowledge_note_read: host("read"), knowledge_stats: host("read"),
  knowledge_search: host("read"), knowledge_note_backlinks: host("read"), knowledge_index_rebuild: host(),
  knowledge_sources_list: host("read"), knowledge_sources_search: host("read"),
  knowledge_note_write: host("denied"), knowledge_note_remove: host("denied"),
  knowledge_sources_add: host("denied"), knowledge_sources_remove: host("denied"), knowledge_sources_rebuild: host(),
  // 知识访问控制 (20261206 KB-3)：挂载 / 授权 / 撤销 / 诊断手机端只读可见；
  // 授权与撤销会改变「模型能读什么」，因此手机端一律拒绝——授权只能在桌面端做。
  knowledge_mounts_list: host("read"), knowledge_access_status: host("read"),
  knowledge_mount_grant: host("denied"), knowledge_mount_revoke: host("denied"), knowledge_session_privacy: host("denied"),
  // 资料舱与编译提案 (20261206 KB-4)：原始资料与笔记隔离；提案批准前不落盘。
  // 读接口手机端可用；导入 / 刷新 / 删除 / 提案创建与审批只在桌面端（会改写知识空间）。
  knowledge_vault_list: host("read"), knowledge_vault_get: host("read"), knowledge_vault_read: host("read"),
  knowledge_vault_diff: host("read"), knowledge_vault_stats: host("read"),
  knowledge_vault_import: host("denied"), knowledge_vault_refresh: host("denied"), knowledge_vault_remove: host("denied"),
  knowledge_proposals_list: host("read"), knowledge_proposal_get: host("read"), knowledge_proposal_preview: host("read"),
  knowledge_proposal_create: host("denied"), knowledge_proposal_approve: host("denied"), knowledge_proposal_reject: host("denied"),
  // Obsidian 式知识库 (20261206 KB-6)：用户自选目录是唯一真相源（路径即笔记身份）。
  // 读接口手机端可达；选库 / 写 / 删 / 移动 / 导入会改写用户文件，只在桌面端。
  knowledge_library_status: host("read"), knowledge_library_tree: host("read"), knowledge_library_read: host("read"),
  knowledge_library_backlinks: host("read"), knowledge_library_outgoing: host("read"), knowledge_library_search: host("read"),
  knowledge_library_set_root: host("denied"), knowledge_library_clear_root: host("denied"),
  knowledge_library_write: host("denied"), knowledge_library_create: host("denied"), knowledge_library_remove: host("denied"),
  knowledge_library_move: host("denied"), knowledge_library_import_legacy: host("denied"),
  // 知识页内对话 (20261206 UI-3)：一次性会话回答当前笔记的问题；工具面收窄到只读知识工具，
  // 不写文件（落盘由用户在界面确认后走 knowledge_library_write）。
  knowledge_assistant: host(),
} as const satisfies Record<string, CommandSpec>;

/** 命令名：注册表的键。加一个命令 = 在上面加一行。 */
export type CommandName = keyof typeof COMMAND_REGISTRY;

/** 全部命令（协议命令表）。 */
export const commandNames = (): CommandName[] => Object.keys(COMMAND_REGISTRY) as CommandName[];

/** 某个实现方负责的命令子集（桌面原生命令表 = `commandsWithOrigin("desktop")`）。 */
export const commandsWithOrigin = (origin: CommandOrigin): CommandName[] =>
  commandNames().filter((name) => COMMAND_REGISTRY[name].origin === origin);

/** 手机端可达范围；未知命令按最严格处理（fail closed）。 */
export const mobileAccessOf = (command: string): MobileAccess =>
  command in COMMAND_REGISTRY ? COMMAND_REGISTRY[command as CommandName].mobile : "denied";
