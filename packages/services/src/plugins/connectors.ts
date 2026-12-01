import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { McpImportCandidate, McpImportResult, McpImportScan, McpImportSelection, McpImportSourceId } from "@openbuddy/protocol/dto";
import type { PluginRecord } from "./registry.js";
import type { PluginService } from "./service.js";

/**
 * MCP 打通 (20261130-buddy B1-9 §7.1.5)：一切 MCP 都属于某个插件。
 * - 连接器页手动添加的服务器合成 `origin: "user"` 的连接器插件（每个服务器一个，id `mcp-<slug>`，已信任）；
 * - 外部客户端配置导入：先列清单让用户勾选，选中的服务器以 disabled 写入连接器，合成 `origin: "import"`
 *   的连接器插件（未信任，信任后启用）；凭据类 env / header 只记键名占位，提示用户在连接器详情里补。
 * 字段转换按 Pi `docs/mcp.md` 的对照表。
 */

export type ImportSourceId = McpImportSourceId;
export type ImportCandidate = McpImportCandidate;
export type ImportScan = McpImportScan;
export type ImportSelection = McpImportSelection;
export type ImportResult = McpImportResult;

/** Where to look; injectable so tests never read the real home directory. */
export interface ImportEnv {
  home: string;
  /** The project whose `.mcp.json` / `.vscode/mcp.json` / `.pi/mcp.json` are offered too. */
  cwd?: string;
  platform?: NodeJS.Platform;
  /** `%APPDATA%` on Windows. */
  appData?: string;
  /** `$CODEX_HOME` (defaults to `~/.codex`). */
  codexHome?: string;
}

type Format = "mcpServers" | "servers" | "codex-toml" | "claude-code";

export interface ImportSource {
  id: ImportSourceId;
  label: string;
  path: string;
  scope: "user" | "project";
  format: Format;
}

/** The slice of McpService the connector plugins need. */
export interface ConnectorMcp {
  list(): Array<{ name: string }>;
  importServers(servers: Array<{ name: string; config: Record<string, unknown> }>): { installed: string[]; skipped: Array<{ name: string; reason: string }> };
}

const NAME = /^[A-Za-z0-9._-]{1,64}$/;
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const CREDENTIAL_KEY = /(?:^|[_-])(?:api[_-]?key|key|token|secret|password|passwd|pwd|auth|authorization|credential|credentials|cookie|session|pat|bearer|private)(?:$|[_-])|apikey|accesskey|secretkey/i;

/** The import sources for this machine, in the order the wizard lists them. */
export function importSources(env: ImportEnv): ImportSource[] {
  const platform = env.platform ?? process.platform;
  const claudeDesktop =
    platform === "darwin"
      ? join(env.home, "Library", "Application Support", "Claude", "claude_desktop_config.json")
      : platform === "win32"
        ? join(env.appData ?? join(env.home, "AppData", "Roaming"), "Claude", "claude_desktop_config.json")
        : join(env.home, ".config", "Claude", "claude_desktop_config.json");
  const out: ImportSource[] = [
    { id: "claude-desktop", label: "Claude Desktop", path: claudeDesktop, scope: "user", format: "mcpServers" },
    { id: "claude-code", label: "Claude Code", path: join(env.home, ".claude.json"), scope: "user", format: "claude-code" },
    { id: "cursor", label: "Cursor", path: join(env.home, ".cursor", "mcp.json"), scope: "user", format: "mcpServers" },
    { id: "codex", label: "Codex", path: join(env.codexHome ?? join(env.home, ".codex"), "config.toml"), scope: "user", format: "codex-toml" },
    { id: "pi", label: "Pi", path: join(env.home, ".pi", "agent", "mcp.json"), scope: "user", format: "mcpServers" },
    { id: "workbuddy", label: "WorkBuddy", path: join(env.home, ".workbuddy", "mcp.json"), scope: "user", format: "mcpServers" },
  ];
  if (env.cwd)
    out.push(
      { id: "claude-code", label: "Claude Code（项目 .mcp.json）", path: join(env.cwd, ".mcp.json"), scope: "project", format: "mcpServers" },
      { id: "cursor", label: "Cursor（项目）", path: join(env.cwd, ".cursor", "mcp.json"), scope: "project", format: "mcpServers" },
      { id: "vscode", label: "VS Code（.vscode/mcp.json）", path: join(env.cwd, ".vscode", "mcp.json"), scope: "project", format: "servers" },
      { id: "pi", label: "Pi（项目 .pi/mcp.json）", path: join(env.cwd, ".pi", "mcp.json"), scope: "project", format: "mcpServers" },
    );
  return out;
}

// ---------- minimal TOML (enough for Codex `[mcp_servers.*]`) ----------

function parseTomlValue(raw: string): unknown {
  const text = raw.trim();
  if (text.startsWith('"""')) return text.slice(3, text.lastIndexOf('"""'));
  if (text.startsWith('"')) return JSON.parse(text.slice(0, closingQuote(text) + 1));
  if (text.startsWith("'")) return text.slice(1, text.indexOf("'", 1));
  if (text.startsWith("[")) return splitTop(text.slice(1, matching(text, 0, "[", "]"))).map(parseTomlValue);
  if (text.startsWith("{")) {
    const out: Record<string, unknown> = {};
    for (const pair of splitTop(text.slice(1, matching(text, 0, "{", "}")))) {
      const eq = pair.indexOf("=");
      if (eq > 0) out[unquoteKey(pair.slice(0, eq))] = parseTomlValue(pair.slice(eq + 1));
    }
    return out;
  }
  if (text === "true" || text === "false") return text === "true";
  const number = Number(text.replace(/_/g, ""));
  return Number.isFinite(number) ? number : text;
}

function closingQuote(text: string): number {
  for (let i = 1; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === '"') return i;
  }
  return text.length - 1;
}

function matching(text: string, start: number, open: string, close: string): number {
  let depth = 0;
  let quote = "";
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\" && quote === '"') i++;
      else if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === open) depth++;
    else if (ch === close && --depth === 0) return i;
  }
  return text.length;
}

/** Split on top-level commas (outside strings / brackets). */
function splitTop(body: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = "";
  let current = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quote) {
      if (ch === "\\" && quote === '"') {
        current += ch + (body[++i] ?? "");
        continue;
      }
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "[" || ch === "{") depth++;
    else if (ch === "]" || ch === "}") depth--;
    else if (ch === "," && depth === 0) {
      if (current.trim()) out.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

const unquoteKey = (key: string) => key.trim().replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");

/** Split a dotted table header, respecting quoted parts (`mcp_servers."my.server"`). */
function headerPath(header: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote = "";
  for (const ch of header) {
    if (quote) {
      if (ch === quote) quote = "";
      else current += ch;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === ".") {
      parts.push(current.trim());
      current = "";
    } else current += ch;
  }
  parts.push(current.trim());
  return parts;
}

/** Strip a `#` comment that is outside strings. */
function stripComment(line: string): string {
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === "\\" && quote === '"') i++;
      else if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "#") return line.slice(0, i);
  }
  return line;
}

/** Parse a TOML document into nested objects (tables, key = value, multi-line arrays / strings). */
export function parseToml(source: string): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  let table = root;
  const lines = source.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    let line = stripComment(lines[i]).trim();
    if (!line) continue;
    const header = /^\[\[?([^\]]+)\]\]?$/.exec(line);
    if (header) {
      table = root;
      for (const part of headerPath(header[1])) {
        if (!isRecord(table[part])) table[part] = {};
        table = table[part] as Record<string, unknown>;
      }
      continue;
    }
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const keyPath = headerPath(line.slice(0, eq));
    let value = line.slice(eq + 1).trim();
    // Multi-line arrays / inline tables / triple-quoted strings.
    const open = () => {
      if (value.startsWith('"""')) return value.length < 6 || !value.slice(3).includes('"""');
      if (value.startsWith("[")) return matching(value, 0, "[", "]") >= value.length;
      if (value.startsWith("{")) return matching(value, 0, "{", "}") >= value.length;
      return false;
    };
    while (open() && i + 1 < lines.length) value += `\n${value.startsWith('"""') ? lines[++i] : stripComment(lines[++i])}`;
    let target = table;
    for (const part of keyPath.slice(0, -1)) {
      if (!isRecord(target[part])) target[part] = {};
      target = target[part] as Record<string, unknown>;
    }
    target[keyPath[keyPath.length - 1]] = parseTomlValue(value);
  }
  return root;
}

// ---------- conversion ----------

/** VS Code `${input:api-key}` → `${API_KEY}` (Pi expands `${NAME}` from the environment). */
const fromVsCodeInput = (value: string) => value.replace(/\$\{input:([^}]+)\}/g, (_, id: string) => `\${${id.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase()}}`);

const stringRecord = (value: unknown): Record<string, string> | undefined => {
  if (!isRecord(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, v] of Object.entries(value)) if (v !== undefined && v !== null) out[key] = String(v);
  return out;
};

/** A value that names a variable (`${X}` / `$X` / `Bearer ${X}` / `env:X`) is not itself a secret. */
const isReference = (value: string) => /^(?:(?:Bearer|Basic|Token)\s+)?(?:\$\{[^}]+\}|\$[A-Za-z_][A-Za-z0-9_]*)$|^env:/i.test(value.trim());

/**
 * Drop credential values: keys that look like secrets, `Authorization`, and long opaque tokens.
 * Returns the masked map and the dropped keys.
 */
function maskCredentials(values: Record<string, string>, header: boolean): { values: Record<string, string>; dropped: string[] } {
  const out: Record<string, string> = {};
  const dropped: string[] = [];
  for (const [key, value] of Object.entries(values)) {
    const opaque = /^[A-Za-z0-9_\-./+=]{24,}$/.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value);
    const credential = (header && /^(?:authorization|cookie|x-api-key|api-key)$/i.test(key)) || CREDENTIAL_KEY.test(key) || opaque;
    if (credential && value && !isReference(value)) {
      out[key] = "";
      dropped.push(key);
    } else out[key] = value;
  }
  return { values: out, dropped };
}

/** Convert one external server entry to OpenBuddy's `mcp.json` shape (按 Pi docs/mcp.md 对照表). */
export function convertServer(raw: unknown, format: Format): { config: Record<string, unknown>; credentials: string[]; notes: string[]; unsupported?: string } {
  const notes: string[] = [];
  const credentials: string[] = [];
  if (!isRecord(raw)) return { config: {}, credentials, notes, unsupported: "配置不是对象" };
  const vscode = format === "servers";
  const str = (value: unknown) => (typeof value === "string" ? (vscode ? fromVsCodeInput(value) : value) : undefined);
  const config: Record<string, unknown> = {};
  const type = typeof raw.type === "string" ? raw.type.toLowerCase() : "";
  const command = str(raw.command);
  const url = str(raw.url) ?? str(raw.serverUrl) ?? (format === "codex-toml" ? undefined : str(raw.httpUrl));
  if (command) {
    config.command = command;
    if (Array.isArray(raw.args)) config.args = raw.args.map((a) => (vscode ? fromVsCodeInput(String(a)) : String(a)));
    const cwd = str(raw.cwd);
    if (cwd) config.cwd = cwd;
    const env = stringRecord(raw.env);
    if (env) {
      const masked = maskCredentials(vscode ? Object.fromEntries(Object.entries(env).map(([k, v]) => [k, fromVsCodeInput(v)])) : env, false);
      config.env = masked.values;
      credentials.push(...masked.dropped.map((key) => `env.${key}`));
    }
    if (format === "codex-toml" && Array.isArray(raw.env_vars) && raw.env_vars.length)
      notes.push(`Codex 透传的环境变量 ${raw.env_vars.join("、")} 需在连接器详情里手动填写`);
    if (raw.envFile) notes.push("envFile 未导入，请把其中的变量填到连接器详情");
  } else if (url) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return { config, credentials, notes, unsupported: `无效的地址：${url}` };
    }
    if (!["http:", "https:"].includes(parsed.protocol)) return { config, credentials, notes, unsupported: `不支持的协议：${parsed.protocol}` };
    if (parsed.username || parsed.password || parsed.search || parsed.hash)
      return { config, credentials, notes, unsupported: "地址里带凭据、查询参数或片段，请改用请求头后手动添加" };
    config.url = url;
    if (type === "sse") notes.push("原配置是 SSE 传输，将按 Streamable HTTP 连接；连不上时请换成服务方的 HTTP 地址");
    const headers = stringRecord(format === "codex-toml" ? (raw.http_headers ?? raw.headers) : raw.headers) ?? {};
    if (format === "codex-toml" && typeof raw.bearer_token_env_var === "string") headers.Authorization = `Bearer \${${raw.bearer_token_env_var}}`;
    if (format === "codex-toml" && isRecord(raw.env_http_headers))
      for (const [key, variable] of Object.entries(raw.env_http_headers)) headers[key] = `\${${String(variable)}}`;
    if (Object.keys(headers).length) {
      const masked = maskCredentials(vscode ? Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, fromVsCodeInput(v)])) : headers, true);
      config.headers = masked.values;
      credentials.push(...masked.dropped.map((key) => `headers.${key}`));
    }
  } else return { config, credentials, notes, unsupported: "缺少 command 或 url" };
  const description = str(raw.description);
  if (description) config.description = description.slice(0, 500);
  const timeout = typeof raw.timeout === "number" ? raw.timeout : typeof raw.startup_timeout_sec === "number" ? raw.startup_timeout_sec * 1000 : undefined;
  if (timeout && timeout > 0) config.timeout = timeout;
  if (raw.disabled === true || raw.enabled === false) notes.push("原客户端里是停用状态");
  return { config, credentials, notes };
}

function serversOf(source: ImportSource, text: string, cwd?: string): Record<string, unknown> {
  if (source.format === "codex-toml") {
    const parsed = parseToml(text);
    return isRecord(parsed.mcp_servers) ? parsed.mcp_servers : {};
  }
  const parsed = JSON.parse(text) as unknown;
  if (!isRecord(parsed)) return {};
  if (source.format === "servers") return isRecord(parsed.servers) ? parsed.servers : {};
  if (source.format === "claude-code") {
    // `~/.claude.json`: user-scope `mcpServers`, plus the current project's `projects[cwd].mcpServers`.
    const user = isRecord(parsed.mcpServers) ? parsed.mcpServers : {};
    const projects = isRecord(parsed.projects) ? parsed.projects : {};
    const project = cwd && isRecord(projects[cwd]) && isRecord((projects[cwd] as Record<string, unknown>).mcpServers) ? ((projects[cwd] as Record<string, unknown>).mcpServers as Record<string, unknown>) : {};
    return { ...project, ...user };
  }
  return isRecord(parsed.mcpServers) ? parsed.mcpServers : {};
}

/** Read every import source and list the servers found (不写任何文件). */
export function scanImports(env: ImportEnv, existing: Iterable<string> = []): ImportScan {
  const have = new Set(existing);
  const result: ImportScan = { sources: [], candidates: [] };
  for (const source of importSources(env)) {
    const entry = { id: source.id, label: source.label, path: source.path, scope: source.scope, found: existsSync(source.path), count: 0 } as ImportScan["sources"][number];
    result.sources.push(entry);
    if (!entry.found) continue;
    let servers: Record<string, unknown>;
    try {
      servers = serversOf(source, readFileSync(source.path, "utf8"), env.cwd);
    } catch (error) {
      entry.error = error instanceof Error ? error.message : String(error);
      continue;
    }
    for (const [name, raw] of Object.entries(servers)) {
      if (result.candidates.some((c) => c.source === source.id && c.path === source.path && c.name === name)) continue;
      const converted = convertServer(raw, source.format);
      const unsupported = converted.unsupported ?? (NAME.test(name) ? undefined : "名称只能包含字母、数字、点、下划线和连字符（最多 64 个字符）");
      result.candidates.push({
        source: source.id,
        sourceLabel: source.label,
        path: source.path,
        scope: source.scope,
        name,
        transport: typeof converted.config.command === "string" ? "stdio" : "streamable_http",
        target: String(converted.config.command ?? converted.config.url ?? ""),
        config: converted.config,
        credentials: converted.credentials,
        exists: have.has(name),
        ...(unsupported ? { unsupported } : {}),
        notes: converted.notes,
      });
      entry.count++;
    }
  }
  return result;
}

// ---------- connector plugins ----------

const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 56) || "server";

/** A free plugin id for the connector plugin of `name` (`mcp-<slug>`, `-2`… on clashes). */
function connectorIdOf(plugins: PluginService, name: string): string {
  const base = `mcp-${slug(name)}`;
  for (let n = 1; n < 100; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    const record = plugins.get(id);
    if (!record || record.mcpRegistered.includes(name)) return id;
  }
  return `${base}-${Date.now().toString(36)}`;
}

/** Connector plugins (手动 / 导入 / 迁移) are linked records: the registry owns nothing on disk. */
const isConnectorPlugin = (record: PluginRecord) => !!record.linked && ["user", "import", "migrated"].includes(record.origin.kind);

/**
 * Import the selected candidates: write them disabled into 连接器 and register one untrusted
 * `origin: "import"` connector plugin per server (信任后启用)。
 */
export function applyImports(plugins: PluginService, mcp: ConnectorMcp, env: ImportEnv, selected: ImportSelection[]): ImportResult {
  const scan = scanImports(env, mcp.list().map((s) => s.name));
  const result: ImportResult = { imported: [], skipped: [] };
  const seen = new Set<string>();
  for (const pick of selected) {
    const candidate = scan.candidates.find((c) => c.source === pick.source && c.name === pick.name && (!pick.path || c.path === pick.path));
    if (!candidate) {
      result.skipped.push({ name: pick.name, reason: "导入源里已经没有这个服务器" });
      continue;
    }
    if (candidate.unsupported) {
      result.skipped.push({ name: pick.name, reason: candidate.unsupported });
      continue;
    }
    if (candidate.exists || seen.has(candidate.name)) {
      result.skipped.push({ name: pick.name, reason: "同名连接器已存在" });
      continue;
    }
    const written = mcp.importServers([{ name: candidate.name, config: candidate.config }]);
    if (!written.installed.length) {
      result.skipped.push(...written.skipped);
      continue;
    }
    seen.add(candidate.name);
    const record = plugins.link({
      id: connectorIdOf(plugins, candidate.name),
      name: candidate.name,
      description: `从 ${candidate.sourceLabel} 导入的连接器`,
      source: "openbuddy",
      origin: { kind: "import", importSource: candidate.source, path: candidate.path },
      mcp: [candidate.name],
      trusted: false,
    });
    result.imported.push({ name: candidate.name, pluginId: record.id, credentials: candidate.credentials });
  }
  return result;
}

/**
 * Keep 连接器 and the registry in step after a manual edit (mcp_upsert / mcp_config_save / mcp_delete):
 * every server without an owner gets a trusted `origin: "user"` connector plugin; servers that are gone
 * leave their connector plugin, and an emptied 手动 / 导入 plugin is removed.
 * Store-installed plugins are left alone (the user deleting their MCP in 连接器 stays deleted).
 */
export function syncManualConnectors(plugins: PluginService, names: string[], mcpPath: string, catalogIds: string[] = []): { adopted: string[]; released: string[] } {
  const present = new Set(names);
  const owners = plugins.mcpOwners();
  const adopted: string[] = [];
  const released: string[] = [];
  for (const name of names) {
    if (owners.has(name)) continue;
    const catalog = catalogIds.includes(name);
    plugins.link({
      id: connectorIdOf(plugins, name),
      name,
      description: catalog ? "来自连接器目录" : "在连接器里手动添加",
      source: "openbuddy",
      origin: catalog ? { kind: "user", path: mcpPath, marketplace: "builtin:connectors", relativePath: name } : { kind: "user", path: mcpPath },
      mcp: [name],
      trusted: true,
    });
    adopted.push(name);
  }
  for (const record of Object.values(plugins.registry.read().plugins)) {
    if (!isConnectorPlugin(record)) continue;
    const gone = record.mcpRegistered.filter((name) => !present.has(name));
    if (!gone.length) continue;
    released.push(...gone);
    const left = record.mcpRegistered.filter((name) => present.has(name));
    const empty = !left.length && !record.linked?.skills.length && !record.linked?.prompts.length && !record.linked?.promptDir && !record.linked?.extensions.length;
    if (empty && (record.origin.kind === "user" || record.origin.kind === "import")) plugins.registry.update((file) => void delete file.plugins[record.id]);
    else plugins.registry.update((file) => void (file.plugins[record.id].mcpRegistered = left));
  }
  return { adopted, released };
}
