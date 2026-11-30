import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ArtifactInfo } from "@openbuddy/client/agent-client";
import { ThemeProvider } from "@openbuddy/ui/ThemeProvider";
import { InlineArtifact } from "../InlineArtifact";
import type { ArtifactsApi } from "../artifact-api";
import { useSessionStore } from "../state/session-store";

vi.mock("@openbuddy/client/agent-client", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, checkpointList: vi.fn(), checkpointRead: vi.fn() };
});
import { checkpointList, checkpointRead } from "@openbuddy/client/agent-client";
const listMock = vi.mocked(checkpointList);
const readMock = vi.mocked(checkpointRead);

function item(over: Partial<ArtifactInfo> = {}): ArtifactInfo {
  return {
    path: "/w/notes.md",
    status: "created",
    toolCallIds: ["t1"],
    added: 0,
    removed: 0,
    firstAt: 1,
    lastAt: 100,
    exists: true,
    size: 12,
    ...over,
  };
}

function api(): ArtifactsApi {
  return { all: [], open: vi.fn(), openChanges: vi.fn(), openList: vi.fn(), addToChat: vi.fn(), export: vi.fn(), revert: vi.fn() };
}

const renderCard = (artifact: ArtifactInfo, a: ArtifactsApi, onAskFix?: (p: string) => void) =>
  render(<ThemeProvider><InlineArtifact item={artifact} api={a} onAskFix={onAskFix} /></ThemeProvider>);

beforeEach(() => {
  listMock.mockReset().mockResolvedValue([]);
  readMock.mockReset();
  useSessionStore.setState({ sessionId: "s1" });
});

describe("§10.1 内联产物剩余能力", () => {
  it("多版本时显示当前 vN 与「已有新版本」提示，点击切到最新", async () => {
    listMock.mockResolvedValue([
      { id: "c1", path: "/w/notes.md", before: null, after: "h1", at: 100, source: "tool" },
      { id: "c2", path: "/w/notes.md", before: "h1", after: "h2", at: 200, source: "tool" },
      { id: "c3", path: "/w/notes.md", before: "h2", after: "h3", at: 300, source: "tool" },
    ] as never);
    const a = api();
    renderCard(item({ lastAt: 100 }), a);
    const badge = await screen.findByTestId("inline-artifact-version");
    expect(badge).toHaveTextContent("v1");
    const jump = screen.getByTestId("inline-artifact-newer");
    expect(jump).toHaveTextContent("已有新版本 v3");
    fireEvent.click(jump);
    expect(a.open).toHaveBeenCalledWith("/w/notes.md");
  });

  it("没有版本数据时隐藏版本提示", async () => {
    listMock.mockResolvedValue([]);
    renderCard(item(), api());
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    expect(screen.queryByTestId("inline-artifact-version")).toBeNull();
  });

  it("修改文件可就地展开 diff（复用 workbench DiffBlock）", async () => {
    listMock.mockResolvedValue([
      { id: "c1", path: "/w/notes.md", before: "hb", after: "ha", at: 300, source: "tool" },
    ] as never);
    readMock.mockImplementation(async (_sid: string, hash: string) => ({ text: hash === "hb" ? "line one\nold" : "line one\nnew", binary: false, size: 10 }));
    renderCard(item({ status: "modified", added: 1, removed: 1, lastAt: 300 }), api());
    fireEvent.click(await screen.findByRole("button", { name: "展开 diff" }));
    const panel = await screen.findByTestId("inline-artifact-diff");
    await waitFor(() => expect(panel.querySelector(".diff, .bench-diff__empty")).toBeTruthy());
    expect(panel).toHaveTextContent("new");
  });

  it("全屏：打开模态，Esc 关闭并把焦点还给触发按钮", async () => {
    renderCard(item(), api());
    const trigger = screen.getByRole("button", { name: /全屏预览/ });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: /全屏预览/ });
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: /全屏预览/ })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("更多菜单包含四项，无错误时「让 AI 修复」禁用", async () => {
    const a = api();
    renderCard(item(), a);
    fireEvent.click(screen.getByRole("button", { name: "更多操作" }));
    const menu = await screen.findByRole("menu", { name: "更多操作" });
    expect(within(menu).getByRole("menuitem", { name: "在工作区打开" })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "下载" })).toBeEnabled();
    expect(within(menu).getByRole("menuitem", { name: "复制路径" })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "让 AI 修复" })).toBeDisabled();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "在工作区打开" }));
    expect(a.open).toHaveBeenCalledWith("/w/notes.md");
  });

  it("pptx/pdf/docx/xlsx 渲染类型缩略卡", () => {
    const { rerender } = renderCard(item({ path: "/w/deck.pptx", status: "created" }), api());
    expect(screen.getByTestId("inline-artifact-thumb")).toHaveAttribute("data-kind", "pptx");
    rerender(<ThemeProvider><InlineArtifact item={item({ path: "/w/表.xlsx" })} api={api()} /></ThemeProvider>);
    expect(screen.getByTestId("inline-artifact-thumb")).toHaveAttribute("data-kind", "sheet");
  });
});
