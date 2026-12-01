/**
 * MCP 测试连接 (pii W2.4). Kept out of `dto.ts` so that file stays within its size ceiling; the
 * type is re-exported from `dto.ts` for existing importers.
 */

/** 测试连接: one real connect + tool listing, or the error and how long it took. */
export interface McpTestResult {
  name: string;
  ok: boolean;
  /** Milliseconds from connect start to tools listed (or to the failure). */
  ms: number;
  transport: "stdio" | "streamable_http";
  serverInfo?: { name?: string; version?: string };
  tools?: Array<{ name: string; description?: string }>;
  error?: string;
}

/**
 * `agent://connector-needed` event payload (pii W2.5): an MCP tool failed because its server is
 * not authorized. The composer shows a 连接 X card; authorizing posts 「已连接 X，继续」.
 */
export interface ConnectorNeededEvent {
  sessionId: string;
  /** The configured server name (mcp.json key). */
  server: string;
  /** The MCP tool the model tried to call. */
  tool?: string;
  /** The error text the tool returned (already redacted by the service). */
  reason?: string;
}
/** One MCP server config entry surfaced to the UI. */
export interface McpServerEntry {
  name: string;
  /** "stdio" | "streamable_http". */
  transport?: string;
  /** For stdio: command. For http: URL. */
  target?: string;
  enabled: boolean;
  /** "user" | "project" | "bundled" | ... */
  source?: string;
  disabledReason?: string;
  vendor?: string;
  /** A URL server with no static Authorization header whose OAuth token is missing/expired (W2.4). */
  needsAuth?: boolean;
  /** 归属插件 (20261130-buddy B1-9)：一切 MCP 都属于某个插件；`source` 此时为 `plugin:<id>`。 */
  pluginId?: string;
  /** The owning plugin is not trusted yet: the server stays off until the user trusts it. */
  untrusted?: boolean;
}

/** Frontend payload for creating/updating an MCP server. */
export interface McpUpsertRequest {
  name: string;
  /** "stdio" or "http". */
  transport: string;
  /** stdio: command. http: URL. */
  target: string;
  args?: string[];
  env?: Record<string, string>;
  headers?: Record<string, string>;
  enabled?: boolean;
}


export interface McpAuthTriggerResult {
  /** "authenticated" | "failed" | "setup_required". */
  status: string;
  error?: string;
}

/** 授权尝试 (B3a): the host-held id, expiry and state the modal renders. */
export type McpAuthAttemptStatus = "pending" | "authorized" | "failed" | "expired" | "cancelled";

export interface McpAuthAttempt {
  id: string;
  sessionId: string;
  serverName: string;
  status: McpAuthAttemptStatus;
  startedAt: number;
  /** Epoch ms; the modal counts down to this and the host expires the attempt at it. */
  expiresAt: number;
  error?: string;
}


export interface McpAuthStatusEntry {
  serverName: string;
  status: "authenticated" | "needs_auth";
  expiresAt?: number;
}

/** 本任务连接器开关 (pii W2.4 P2): the globally enabled servers, with each one's per-session state. */
export interface SessionMcpState {
  servers: Array<{ name: string; enabled: boolean }>;
}


// ---------- 20261130-buddy B1-9: 导入外部客户端的 MCP 配置 ----------

export type McpImportSourceId = "claude-desktop" | "claude-code" | "cursor" | "vscode" | "codex" | "pi" | "workbuddy";

/** One server found in an external client config, converted to OpenBuddy's `mcp.json` shape. */
export interface McpImportCandidate {
  source: McpImportSourceId;
  sourceLabel: string;
  /** The config file it came from. */
  path: string;
  scope: "user" | "project";
  name: string;
  transport: "stdio" | "streamable_http";
  target: string;
  config: Record<string, unknown>;
  /** `env.X` / `headers.X` whose values were left as placeholders (凭据请在连接器详情里补). */
  credentials: string[];
  /** A server with this name is already in 连接器. */
  exists: boolean;
  unsupported?: string;
  notes: string[];
}

/** `mcp_import_scan` result: every looked-at file and the servers found (先列清单让用户勾选). */
export interface McpImportScan {
  sources: Array<{ id: McpImportSourceId; label: string; path: string; scope: "user" | "project"; found: boolean; count: number; error?: string }>;
  candidates: McpImportCandidate[];
}

/** `mcp_import_apply` payload item. `path` picks user vs project scope of the same client. */
export interface McpImportSelection {
  source: McpImportSourceId;
  name: string;
  path?: string;
}

/** `mcp_import_apply` result: imported servers sit disabled in an untrusted connector plugin. */
export interface McpImportResult {
  imported: Array<{ name: string; pluginId: string; credentials: string[] }>;
  skipped: Array<{ name: string; reason: string }>;
}

/** `mcp_project_list`: project `.pi/mcp.json` / `.mcp.json` servers; loaded only when the project is trusted. */
export interface McpProjectServers {
  cwd: string;
  trusted: boolean;
  servers: Array<{ name: string; transport: "stdio" | "streamable_http"; target: string; source: string; shadowed: boolean }>;
  errors: string[];
}

// ---------- 20261130-buddy B1-11: 通用会话开关表 ----------

export type SessionToggleKind = "mcp" | "skill" | "plugin";

/**
 * `session_toggles_get` / `session_toggles_set`: what one session can switch off (MCP / 技能 / 插件).
 * 技能与插件下一回合即生效（不 reload）；MCP 沿用 `session_mcp_*`，切换时重载这一个会话。
 */
export interface SessionTogglesState {
  sessionId: string;
  mcp: Array<{ name: string; enabled: boolean }>;
  skills: Array<{ name: string; description?: string; enabled: boolean }>;
  plugins: Array<{ id: string; name: string; enabled: boolean }>;
}
