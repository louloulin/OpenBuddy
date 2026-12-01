import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ArtifactInfo } from "@openbuddy/client/agent-client";
import { ThemeProvider } from "@openbuddy/ui/ThemeProvider";
import { InlineArtifact } from "../InlineArtifact";
import type { ArtifactsApi } from "../artifact-api";
import { useSessionStore } from "../state/session-store";

vi.mock("@openbuddy/client/ipc", () => ({
  invoke: vi.fn(),
  save: vi.fn(),
  listen: vi.fn(async () => () => {}),
  hasPreloadBridge: () => true,
}));
vi.mock("@openbuddy/client/agent-client", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, checkpointList: vi.fn(async () => []), checkpointRead: vi.fn(), deckExport: vi.fn() };
});
import { invoke } from "@openbuddy/client/ipc";
import { deckExport } from "@openbuddy/client/agent-client";

const deck = JSON.stringify({
  schemaVersion: 1, generatedBy: "ob_pptx", pptx: "pig.pptx", title: "生猪产业深度", subtitle: "周期拐点", asOf: "2026-11-30", sources: [],
  slides: [{ title: "生猪产业深度", layout: "cover", blocks: [] }, { title: "供需", blocks: [{ kind: "bullets", items: ["产能去化"] }] }, { title: "价格", blocks: [] }],
  rubric: { reportType: "industry", checks: [{ id: "a", label: "有数据", pass: true, actual: 3, target: 3 }, { id: "b", label: "有来源", pass: false, actual: 0, target: 2 }], passed: 1, total: 2, passRate: 0.5 },
  missingEvidence: [{ slide: 2, claim: "价格" }, { slide: 3, claim: "成本" }],
});

function files(map: Record<string, string>) {
  vi.mocked(invoke).mockImplementation(async (command: string, args?: unknown) => {
    const path = (args as { path?: string } | undefined)?.path ?? "";
    if (command === "read_text_file" && path in map) return map[path];
    if (command === "read_text_file") throw new Error("ENOENT");
    if (command === "read_file_base64") return "UEsDBA==";
    return null;
  });
}
const item = (path: string): ArtifactInfo => ({ path, status: "created", toolCallIds: ["t1"], added: 0, removed: 0, firstAt: 1, lastAt: 100, exists: true, size: 2048 });
const api = (): ArtifactsApi => ({ all: [], open: vi.fn(), openChanges: vi.fn(), openList: vi.fn(), revert: vi.fn() });
const view = (path: string, a = api()) => render(<ThemeProvider><InlineArtifact item={item(path)} api={a} /></ThemeProvider>);

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  vi.mocked(deckExport).mockReset();
  useSessionStore.setState({ sessionId: "s1" });
});

describe("D-6 聊天内联 deck 卡", () => {
  it("pptx 有同名 deck.json 时显示首页缩略、页数、质检分和缺口数", async () => {
    files({ "/w/pig.deck.json": deck });
    const a = api();
    view("/w/pig.pptx", a);
    expect(await screen.findByTestId("inline-deck")).toBeInTheDocument();
    expect(screen.getByTestId("inline-deck-pages")).toHaveTextContent("3 页");
    expect(screen.getByTestId("inline-deck-rubric")).toHaveTextContent("质检 1/2");
    expect(screen.getByTestId("inline-deck-gaps")).toHaveTextContent("缺口 2");
    expect(screen.getByText("周期拐点")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /打开报告/ }));
    expect(a.open).toHaveBeenCalledWith("/w/pig.pptx");
  });

  it("导出按钮调用 deck_export 并可打开结果", async () => {
    files({ "/w/pig.deck.json": deck });
    vi.mocked(deckExport).mockResolvedValue({ path: "/w/pig.docx", created: true });
    const a = api();
    view("/w/pig.pptx", a);
    fireEvent.click(await screen.findByRole("button", { name: "导出 Word" }));
    expect(deckExport).toHaveBeenCalledWith("s1", "/w/pig.deck.json", "docx");
    fireEvent.click(await screen.findByRole("button", { name: /已导出 pig.docx/ }));
    expect(a.open).toHaveBeenCalledWith("/w/pig.docx");
  });

  it("导出失败时显示原因", async () => {
    files({ "/w/pig.deck.json": deck });
    vi.mocked(deckExport).mockRejectedValue(new Error("path_outside_workspace"));
    view("/w/pig.pptx");
    fireEvent.click(await screen.findByRole("button", { name: "导出 Excel" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("导出失败：path_outside_workspace");
  });

  it(".deck.json 本身也显示 deck 卡，导出用它自己的路径", async () => {
    files({ "/w/pig.deck.json": deck });
    vi.mocked(deckExport).mockResolvedValue({ path: "/w/pig.pptx", created: false });
    view("/w/pig.deck.json");
    fireEvent.click(await screen.findByRole("button", { name: "导出 PPTX" }));
    expect(deckExport).toHaveBeenCalledWith("s1", "/w/pig.deck.json", "pptx");
  });

  it("没有 deck.json 的 pptx 仍是类型缩略卡", async () => {
    files({});
    view("/w/plain.pptx");
    expect(await screen.findByTestId("inline-artifact-thumb")).toBeInTheDocument();
    expect(screen.queryByTestId("inline-deck")).toBeNull();
  });
});
