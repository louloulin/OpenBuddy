// @vitest-environment node
// 一切 MCP 都属于某个插件 + 导入向导 + 项目级 MCP (20261130-buddy B1-9 §7.1.5)。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createSettings } from "../src/settings/settings";
import { McpService } from "../src/mcp/mcp";
import { PluginService } from "../src/plugins/service";
import { applyImports, convertServer, parseToml, scanImports, syncManualConnectors, type ImportEnv } from "../src/plugins/connectors";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ob-connectors-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const safe = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() };
const put = (path: string, content: string | object) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
};

function setup() {
  const settings = createSettings(join(dir, "data"), safe);
  const mcp = new McpService(settings, async () => {}, () => {});
  const plugins = new PluginService(join(dir, "plugins"), mcp);
  const home = join(dir, "home");
  const cwd = join(dir, "repo");
  mkdirSync(home, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  const env: ImportEnv = { home, cwd, platform: "linux" };
  return { settings, mcp, plugins, env, home, cwd };
}

const enabledOf = (mcp: McpService, name: string) => mcp.list().find((s) => s.name === name)?.enabled;

describe("导入源解析 (B1-9)", () => {
  it("Codex TOML: tables, arrays, inline tables, comments", () => {
    const parsed = parseToml(`
# comment
model = "x"
[mcp_servers.github]
command = "npx" # trailing
args = [
  "-y",
  "@modelcontextprotocol/server-github",
]
env = { GITHUB_TOKEN = "ghp_secret", LOG = "info" }
[mcp_servers."remote.api"]
url = "https://api.example.com/mcp"
bearer_token_env_var = "API_TOKEN"
`);
    const servers = parsed.mcp_servers as Record<string, Record<string, unknown>>;
    expect(servers.github.command).toBe("npx");
    expect(servers.github.args).toEqual(["-y", "@modelcontextprotocol/server-github"]);
    expect(servers.github.env).toEqual({ GITHUB_TOKEN: "ghp_secret", LOG: "info" });
    expect(servers["remote.api"].url).toBe("https://api.example.com/mcp");
    const remote = convertServer(servers["remote.api"], "codex-toml");
    expect(remote.config.headers).toEqual({ Authorization: "Bearer ${API_TOKEN}" });
    expect(remote.credentials).toEqual([]);
  });

  it("credentials become empty placeholders; references and plain values stay", () => {
    const stdio = convertServer({ command: "node", args: ["s.js"], env: { API_KEY: "sk-live-123", HOME_DIR: "/x", TOKEN: "${MY_TOKEN}" } }, "mcpServers");
    expect(stdio.config.env).toEqual({ API_KEY: "", HOME_DIR: "/x", TOKEN: "${MY_TOKEN}" });
    expect(stdio.credentials).toEqual(["env.API_KEY"]);
    const http = convertServer({ type: "http", url: "https://h.example/mcp", headers: { Authorization: "Bearer abc", "X-Team": "t" } }, "mcpServers");
    expect(http.config.headers).toEqual({ Authorization: "", "X-Team": "t" });
    expect(http.credentials).toEqual(["headers.Authorization"]);
    // VS Code `${input:...}` becomes an environment reference, not a secret.
    const vscode = convertServer({ type: "stdio", command: "npx", env: { API_KEY: "${input:api-key}" } }, "servers");
    expect(vscode.config.env).toEqual({ API_KEY: "${API_KEY}" });
    expect(convertServer({ url: "https://u:p@h.example/mcp" }, "mcpServers").unsupported).toBeTruthy();
    expect(convertServer({ url: "ftp://h.example" }, "mcpServers").unsupported).toBeTruthy();
    expect(convertServer({}, "mcpServers").unsupported).toBeTruthy();
  });

  it("scans Claude Desktop, Claude Code (user + project), Cursor, VS Code servers, Codex and Pi", () => {
    const { env, home, cwd } = setup();
    put(join(home, ".config", "Claude", "claude_desktop_config.json"), { mcpServers: { fs: { command: "npx", args: ["fs"] } } });
    put(join(home, ".claude.json"), { mcpServers: { cc: { command: "cc" } }, projects: { [cwd]: { mcpServers: { ccproj: { type: "http", url: "https://p.example/mcp" } } } } });
    put(join(home, ".cursor", "mcp.json"), { mcpServers: { "bad name": { command: "x" } } });
    put(join(cwd, ".vscode", "mcp.json"), { servers: { vs: { type: "stdio", command: "vs-server" } } });
    put(join(home, ".codex", "config.toml"), `[mcp_servers.codexsrv]\ncommand = "codex-mcp"\n`);
    put(join(home, ".pi", "agent", "mcp.json"), "{ broken");
    const scan = scanImports(env, ["fs"]);
    const byName = Object.fromEntries(scan.candidates.map((c) => [c.name, c]));
    expect(Object.keys(byName).sort()).toEqual(["bad name", "cc", "ccproj", "codexsrv", "fs", "vs"]);
    expect(byName.fs.exists).toBe(true);
    expect(byName.ccproj.transport).toBe("streamable_http");
    expect(byName.vs.source).toBe("vscode");
    expect(byName["bad name"].unsupported).toBeTruthy();
    const pi = scan.sources.find((s) => s.id === "pi" && s.scope === "user");
    expect(pi?.found).toBe(true);
    expect(pi?.error).toBeTruthy();
  });
});

describe("连接器插件 (B1-9)", () => {
  it("imports are written disabled under an untrusted connector plugin; trusting enables, uninstall removes", () => {
    const { mcp, plugins, env, home, settings } = setup();
    put(join(home, ".cursor", "mcp.json"), { mcpServers: { gh: { command: "npx", env: { GITHUB_TOKEN: "ghp_x", LEVEL: "1" } }, other: { command: "o" } } });
    const result = applyImports(plugins, mcp, env, [{ source: "cursor", name: "gh" }, { source: "cursor", name: "missing" }]);
    expect(result.imported).toEqual([{ name: "gh", pluginId: "mcp-gh", credentials: ["env.GITHUB_TOKEN"] }]);
    expect(result.skipped.map((s) => s.name)).toEqual(["missing"]);
    expect(enabledOf(mcp, "gh")).toBe(false);
    expect(enabledOf(mcp, "other")).toBeUndefined();
    // The credential value was never copied: only an empty placeholder is kept.
    expect(settings.secrets.get("mcp:gh:env:GITHUB_TOKEN")).toBeFalsy();
    const record = plugins.get("mcp-gh")!;
    expect(record.trusted).toBe(false);
    expect(record.origin).toMatchObject({ kind: "import", importSource: "cursor" });
    expect(plugins.mcpOwners().get("gh")).toBe("mcp-gh");
    // Importing again is skipped (同名连接器已存在).
    expect(applyImports(plugins, mcp, env, [{ source: "cursor", name: "gh" }]).skipped[0].reason).toMatch(/已存在/);
    plugins.setTrusted("mcp-gh", true);
    expect(enabledOf(mcp, "gh")).toBe(true);
    plugins.uninstall("mcp-gh");
    expect(enabledOf(mcp, "gh")).toBeUndefined();
    expect(plugins.get("mcp-gh")).toBeUndefined();
  });

  it("导入 Claude Desktop 配置后连接器出现、未信任、处于停用", () => {
    const { mcp, plugins, env, home } = setup();
    put(join(home, ".config", "Claude", "claude_desktop_config.json"), { mcpServers: { filesystem: { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"] } } });
    const scan = scanImports(env, []);
    const candidate = scan.candidates.find((c) => c.source === "claude-desktop" && c.name === "filesystem");
    expect(candidate).toBeTruthy();
    const result = applyImports(plugins, mcp, env, [{ source: "claude-desktop", name: "filesystem" }]);
    expect(result.imported.map((i) => i.name)).toEqual(["filesystem"]);
    // 连接器出现，且处于停用。
    const server = mcp.list().find((s) => s.name === "filesystem");
    expect(server).toBeTruthy();
    expect(server!.enabled).toBe(false);
    // 归属的连接器插件未信任，来源记为 Claude Desktop 导入。
    const owner = plugins.get(plugins.mcpOwners().get("filesystem")!)!;
    expect(owner.trusted).toBe(false);
    expect(owner.origin).toMatchObject({ kind: "import", importSource: "claude-desktop" });
  });

  it("manual servers get a trusted origin:user plugin; deleting the server releases it", () => {
    const { mcp, plugins } = setup();
    mcp.upsert({ name: "hand", transport: "stdio", target: "node" });
    mcp.upsert({ name: "github", transport: "stdio", target: "npx" });
    const names = () => mcp.list().map((s) => s.name);
    const first = syncManualConnectors(plugins, names(), mcp.path, ["github"]);
    expect(first.adopted.sort()).toEqual(["github", "hand"]);
    const hand = plugins.get(plugins.mcpOwners().get("hand")!)!;
    expect(hand.trusted).toBe(true);
    expect(hand.origin.kind).toBe("user");
    expect(plugins.get(plugins.mcpOwners().get("github")!)!.origin).toMatchObject({ marketplace: "builtin:connectors" });
    // Idempotent.
    expect(syncManualConnectors(plugins, names(), mcp.path).adopted).toEqual([]);
    mcp.delete("hand");
    const second = syncManualConnectors(plugins, names(), mcp.path);
    expect(second.released).toEqual(["hand"]);
    expect(plugins.mcpOwners().has("hand")).toBe(false);
    expect(plugins.get(hand.id)).toBeUndefined();
  });
});

describe("项目级 MCP (B1-9)", () => {
  it("lists project servers with their source; loads them only once the project is trusted", () => {
    const { mcp, settings, cwd } = setup();
    put(join(cwd, ".mcp.json"), { mcpServers: { proj: { command: "p" }, shared: { command: "s" } } });
    put(join(cwd, ".pi", "mcp.json"), { mcpServers: { pi: { url: "https://pi.example/mcp" }, "bad name": { command: "x" } } });
    const before = mcp.projectServers(cwd);
    expect(before.trusted).toBe(false);
    expect(before.servers.map((s) => [s.name, s.source])).toEqual([
      ["pi", join(cwd, ".pi", "mcp.json")],
      ["proj", join(cwd, ".mcp.json")],
      ["shared", join(cwd, ".mcp.json")],
    ]);
    settings.config.write({ ...settings.config.read(), trustedFolders: [cwd] });
    expect(mcp.projectServers(cwd).trusted).toBe(true);
    expect(mcp.projectServers("").servers).toEqual([]);
  });
});
