import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { PluginRecord } from "./registry.js";
import type { PluginService } from "./service.js";

/**
 * MCP 反向暴露 (20261130-buddy §7.1.5 / B4-6, 可选，默认关闭)。
 *
 * 把已启用插件里的技能与命令整理成一张只读工具表，经 stdio 的 MCP server 交给外部客户端
 * （Claude Code / Codex / Cursor …）。工具名沿用 `openbuddy_<plugin>__<item>`；调用技能返回
 * SKILL.md 正文，调用命令返回 prompt 正文，都不执行任何本机代码。
 *
 * 这里只读注册表与文件；开关在宿主 `mcp_expose_set`，运行脚本在打开时写到 `<appData>/mcp/`，
 * 外部客户端用返回的 `launch`（command + args + env）启动。
 */
export interface ExposeTool {
  /** `openbuddy_<plugin>__<item>`，已按 MCP 允许字符集清洗。 */
  name: string;
  pluginId: string;
  kind: "skill" | "command";
  item: string;
  description: string;
  /** Absolute path of SKILL.md / command markdown. */
  path: string;
}

const TOOL_NAME = /[^A-Za-z0-9_-]/g;
const sanitize = (value: string) => value.replace(TOOL_NAME, "-");

function frontMatter(text: string, key: string): string | undefined {
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
  if (!head) return undefined;
  const line = head.split(/\r?\n/).find((entry) => entry.startsWith(`${key}:`));
  return line?.slice(key.length + 1).trim().replace(/^["']|["']$/g, "") || undefined;
}

function describe(file: string, fallback: string): string {
  try {
    if (!statSync(file).isFile() || statSync(file).size > 64_000) return fallback;
    return frontMatter(readFileSync(file, "utf8"), "description") ?? fallback;
  } catch {
    return fallback;
  }
}

const off = (record: PluginRecord, kind: "skills" | "commands", name: string) => (record.disabledComponents ?? []).includes(`${kind}/${name}`);

/** Skill directories → SKILL.md; command dirs → each `*.md`. Every path is checked for existence. */
function toolsOf(record: PluginRecord, service: PluginService, plugins: Record<string, PluginRecord>): ExposeTool[] {
  const out: ExposeTool[] = [];
  const add = (kind: ExposeTool["kind"], item: string, path: string) => {
    if (!existsSync(path)) return;
    const name = sanitize(`openbuddy_${record.id}__${item}`);
    out.push({ name, pluginId: record.id, kind, item, description: describe(path, kind === "skill" ? `技能：${item}` : `命令：/${item}`), path });
  };
  if (record.linked) {
    for (const skill of record.linked.skills) if (!off(record, "skills", skill.name)) add("skill", skill.name, skill.path);
    for (const prompt of record.linked.prompts ?? []) if (!off(record, "commands", prompt.name)) add("command", prompt.name, prompt.path);
    const dir = record.linked.promptDir;
    if (dir && existsSync(dir)) {
      try {
        for (const entry of readdirSync(dir)) if (entry.endsWith(".md") && !off(record, "commands", entry.slice(0, -3))) add("command", entry.slice(0, -3), join(dir, entry));
      } catch {
        /* unreadable prompt dir */
      }
    }
    return out;
  }
  let manifest: ReturnType<PluginService["manifestOf"]>;
  const root = service.rootOf(record);
  if (!root) return out;
  try {
    manifest = service.manifestOf(record, plugins);
  } catch {
    return out;
  }
  manifest.skillNames.forEach((name, index) => {
    if (off(record, "skills", name)) return;
    const rel = manifest.skills[index];
    if (rel) add("skill", name, resolve(root, rel, "SKILL.md"));
  });
  for (const rel of manifest.commandDirs) {
    const dir = resolve(root, rel);
    if (!existsSync(dir)) continue;
    try {
      for (const entry of readdirSync(dir)) if (entry.endsWith(".md") && !off(record, "commands", entry.slice(0, -3))) add("command", entry.slice(0, -3), join(dir, entry));
    } catch {
      /* unreadable command dir */
    }
  }
  return out;
}

/** Every enabled plugin's skills and commands as MCP tools (deduplicated, stable order). */
export function buildExposeTools(service: PluginService): ExposeTool[] {
  const plugins = service.registry.read().plugins;
  const seen = new Set<string>();
  const out: ExposeTool[] = [];
  for (const record of Object.values(plugins)) {
    if (!record.enabled) continue;
    for (const tool of toolsOf(record, service, plugins)) {
      if (seen.has(tool.name)) continue;
      seen.add(tool.name);
      out.push(tool);
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

const result = (id: Rpc["id"], value: unknown) => ({ jsonrpc: "2.0", id: id ?? null, result: value });
const error = (id: Rpc["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

/**
 * One JSON-RPC message of the MCP stdio protocol (`initialize` / `tools/list` / `tools/call` / `ping`).
 * Returns `null` for notifications (no `id`). Pure: takes the catalog, reads only the mapped files.
 */
export function handleExposeRpc(message: unknown, tools: ExposeTool[]): unknown {
  if (Array.isArray(message)) return message.map((item) => handleExposeRpc(item, tools)).filter((item) => item !== null);
  const request = message as Rpc;
  if (!request || typeof request !== "object" || typeof request.method !== "string") return error(request?.id, -32600, "Invalid Request");
  const isNotification = request.id === undefined || request.id === null;
  switch (request.method) {
    case "initialize":
      return result(request.id, {
        protocolVersion: String(request.params?.protocolVersion ?? "2024-11-05"),
        capabilities: { tools: {} },
        serverInfo: { name: "openbuddy", version: "1" },
      });
    case "notifications/initialized":
    case "notifications/cancelled":
      return null;
    case "ping":
      return result(request.id, {});
    case "tools/list":
      return result(request.id, {
        tools: tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: { type: "object", properties: {}, additionalProperties: true },
        })),
      });
    case "tools/call": {
      const name = typeof request.params?.name === "string" ? request.params.name : "";
      const tool = tools.find((entry) => entry.name === name);
      if (!tool) return error(request.id, -32602, `Unknown tool: ${name}`);
      let text: string;
      try {
        text = readFileSync(tool.path, "utf8");
      } catch (cause) {
        return result(request.id, { content: [{ type: "text", text: `无法读取 ${tool.item}：${String((cause as Error).message)}` }], isError: true });
      }
      // Only the documented protocol methods carry results; notifications never get one.
      return isNotification ? null : result(request.id, { content: [{ type: "text", text }] });
    }
    default:
      return isNotification ? null : error(request.id, -32601, `Method not found: ${request.method}`);
  }
}

/**
 * 写到 `<appData>/mcp/` 的自包含 stdio server：不依赖仓库代码，只用 node 内置模块读工具表与文件。
 * 收到 `tools/call` 原样返回 SKILL.md / 命令正文；只读，不执行任何插件代码。
 */
export const EXPOSE_SERVER_SOURCE = `import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const toolsFile = process.argv[2];
let tools = [];
try {
  tools = JSON.parse(readFileSync(toolsFile, "utf8"));
} catch (error) {
  process.stderr.write("openbuddy-mcp: cannot read tool catalog: " + String(error) + "\\n");
  process.exit(1);
}

const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
const ok = (id, value) => send({ jsonrpc: "2.0", id: id ?? null, result: value });
const fail = (id, code, message) => send({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

function handle(request) {
  if (!request || typeof request !== "object" || typeof request.method !== "string") return fail(request && request.id, -32600, "Invalid Request");
  const notification = request.id === undefined || request.id === null;
  switch (request.method) {
    case "initialize":
      return ok(request.id, {
        protocolVersion: String((request.params && request.params.protocolVersion) || "2024-11-05"),
        capabilities: { tools: {} },
        serverInfo: { name: "openbuddy", version: "1" },
      });
    case "notifications/initialized":
    case "notifications/cancelled":
      return undefined;
    case "ping":
      return ok(request.id, {});
    case "tools/list":
      return ok(request.id, {
        tools: tools.map((tool) => ({
          name: tool.name,
          description: tool.description || tool.name,
          inputSchema: { type: "object", properties: {}, additionalProperties: true },
        })),
      });
    case "tools/call": {
      const name = request.params && typeof request.params.name === "string" ? request.params.name : "";
      const tool = tools.find((entry) => entry.name === name);
      if (!tool) return fail(request.id, -32602, "Unknown tool: " + name);
      let text;
      try {
        text = readFileSync(tool.path, "utf8");
      } catch (error) {
        return notification ? undefined : ok(request.id, { content: [{ type: "text", text: "无法读取 " + (tool.item || name) + "：" + String(error) }], isError: true });
      }
      return notification ? undefined : ok(request.id, { content: [{ type: "text", text }] });
    }
    default:
      return notification ? undefined : fail(request.id, -32601, "Method not found: " + request.method);
  }
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const text = line.trim();
  if (!text) return;
  let request;
  try {
    request = JSON.parse(text);
  } catch (error) {
    return fail(null, -32700, "Parse error: " + String(error));
  }
  if (Array.isArray(request)) {
    for (const item of request) handle(item);
    return;
  }
  handle(request);
});

process.stderr.write("openbuddy-mcp: " + tools.length + " tool(s) ready\\n");
`;

export interface ExposeLaunch {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

/**
 * Write the stdio server + tool catalog to `<appData>/mcp/` and return how an MCP client launches it.
 * `ELECTRON_RUN_AS_NODE=1` makes the packaged app's binary behave as node for external clients.
 */
export function writeExposeRuntime(appData: string, tools: ExposeTool[]): ExposeLaunch {
  const dir = join(appData, "mcp");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const toolsPath = join(dir, "expose-tools.json");
  const serverPath = join(dir, "expose-server.mjs");
  writeFileSync(toolsPath, `${JSON.stringify(tools.map(({ name, description, path, kind, item }) => ({ name, description, path, kind, item })), null, 2)}\n`, { mode: 0o600 });
  writeFileSync(serverPath, EXPOSE_SERVER_SOURCE, { mode: 0o600 });
  return { command: process.execPath, args: [serverPath, toolsPath], env: { ELECTRON_RUN_AS_NODE: "1" } };
}
