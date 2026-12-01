import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { McpImportScan, McpProjectServers } from "@openbuddy/protocol/dto";

const api = vi.hoisted(() => ({
  mcpImportScan: vi.fn(),
  mcpImportApply: vi.fn(),
  mcpProjectList: vi.fn(),
  folderTrustRespond: vi.fn(),
}));
vi.mock("@openbuddy/client/agent-client", () => api);

import { McpImportWizard } from "../McpImportWizard";
import { ProjectMcpList } from "../ProjectMcpList";

const candidate = (name: string, extra: Partial<McpImportScan["candidates"][number]> = {}): McpImportScan["candidates"][number] => ({
  source: "claude-desktop", sourceLabel: "Claude Desktop", path: "/u/claude.json", scope: "user", name,
  transport: "stdio", target: `npx ${name}`, config: {}, credentials: [], exists: false, notes: [], ...extra,
});

const scan: McpImportScan = {
  sources: [
    { id: "claude-desktop", label: "Claude Desktop", path: "/u/claude.json", scope: "user", found: true, count: 3 },
    { id: "cursor", label: "Cursor", path: "/u/.cursor/mcp.json", scope: "user", found: false, count: 0 },
  ],
  candidates: [
    candidate("files"),
    candidate("github", { credentials: ["env.GITHUB_TOKEN"] }),
    candidate("legacy-sse", { unsupported: "不支持 SSE 传输" }),
  ],
};

describe("McpImportWizard (B1-9)", () => {
  beforeEach(() => { vi.clearAllMocks(); api.mcpImportScan.mockResolvedValue(scan); });

  it("lists candidates, explains unsupported ones and imports the ticked servers as untrusted", async () => {
    api.mcpImportApply.mockResolvedValue({
      imported: [{ name: "files", pluginId: "mcp-import", credentials: [] }, { name: "github", pluginId: "mcp-import", credentials: ["env.GITHUB_TOKEN"] }],
      skipped: [],
    });
    const onImported = vi.fn();
    render(<McpImportWizard cwd="/proj" onClose={vi.fn()} onImported={onImported} />);
    await screen.findByText("files");
    expect(api.mcpImportScan).toHaveBeenCalledWith("/proj");
    expect(screen.getByText("无法导入：不支持 SSE 传输")).toBeTruthy();
    expect((screen.getByLabelText("legacy-sse") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText("已选 2 个")).toBeTruthy();
    expect(screen.getAllByText("需要补填凭据：env.GITHUB_TOKEN").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "导入所选" }));
    await screen.findByText("导入完成");
    expect(api.mcpImportApply).toHaveBeenCalledWith([
      { source: "claude-desktop", name: "files", path: "/u/claude.json" },
      { source: "claude-desktop", name: "github", path: "/u/claude.json" },
    ], "/proj");
    expect(screen.getAllByText(/未信任，默认停用/)).toHaveLength(2);
    expect(onImported).toHaveBeenCalled();
  });

  it("only sends the servers that stay ticked", async () => {
    api.mcpImportApply.mockResolvedValue({ imported: [], skipped: [{ name: "github", reason: "已存在" }] });
    render(<McpImportWizard onClose={vi.fn()} />);
    fireEvent.click(await screen.findByLabelText("files"));
    fireEvent.click(screen.getByRole("button", { name: "导入所选" }));
    await screen.findByText("跳过 github：已存在");
    expect(api.mcpImportApply).toHaveBeenCalledWith([{ source: "claude-desktop", name: "github", path: "/u/claude.json" }], undefined);
  });

  it("traps Tab inside the dialog and restores focus on close (B5-1)", async () => {
    const opener = document.createElement("button");
    document.body.appendChild(opener);
    opener.focus();

    const { unmount } = render(<McpImportWizard onClose={vi.fn()} />);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.contains(document.activeElement)).toBe(true);

    const focusables = dialog.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled]), a[href]");
    expect(focusables.length).toBeGreaterThan(1);
    const tail = focusables[focusables.length - 1];
    tail.focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(dialog.contains(document.activeElement)).toBe(true);

    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});

describe("ProjectMcpList (B1-9)", () => {
  beforeEach(() => vi.clearAllMocks());
  const project = (trusted: boolean): McpProjectServers => ({
    cwd: "/proj", trusted, errors: [],
    servers: [
      { name: "db", transport: "stdio", target: "node db.js", source: "/proj/.mcp.json", shadowed: false },
      { name: "files", transport: "streamable_http", target: "https://x", source: "/proj/.mcp.json", shadowed: true },
    ],
  });

  it("shows source files, shadowed servers and the untrusted-folder hint with a trust button", async () => {
    api.mcpProjectList.mockResolvedValueOnce(project(false)).mockResolvedValueOnce(project(true));
    api.folderTrustRespond.mockResolvedValue(undefined);
    render(<ProjectMcpList cwd="/proj" />);
    await screen.findByText("db");
    expect(screen.getAllByText("来自 .mcp.json")).toHaveLength(2);
    expect(screen.getByText("被同名服务覆盖")).toBeTruthy();
    expect(screen.getByText(/还没被信任/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "信任此文件夹" }));
    await waitFor(() => expect(api.folderTrustRespond).toHaveBeenCalledWith("/proj", true));
    await waitFor(() => expect(screen.queryByText(/还没被信任/)).toBeNull());
  });

  it("renders nothing for a project without servers", async () => {
    api.mcpProjectList.mockResolvedValue({ cwd: "/proj", trusted: true, servers: [], errors: [] });
    const { container } = render(<ProjectMcpList cwd="/proj" />);
    await waitFor(() => expect(api.mcpProjectList).toHaveBeenCalled());
    expect(container.innerHTML).toBe("");
  });
});
