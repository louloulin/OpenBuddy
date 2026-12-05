import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { invoke } from "@openbuddy/client/ipc";
import { ThemeProvider } from "@openbuddy/ui/ThemeProvider";
import { ArtifactPreview } from "../ArtifactPreview";
import { deckSidecarFor } from "../deck-sidecar";

vi.mock("@openbuddy/client/ipc", () => ({
  invoke: vi.fn(),
  save: vi.fn(),
  listen: vi.fn(async () => () => {}),
  hasPreloadBridge: () => true,
}));
vi.mock("../MermaidView", () => ({ MermaidView: () => null }));
vi.mock("../FilePreview", () => ({ FilePreview: ({ filename }: { filename: string }) => <div data-testid="file-preview">{filename}</div> }));

const deck = JSON.stringify({
  schemaVersion: 1, generatedBy: "ob_pptx", pptx: "pig.pptx", title: "生猪产业", asOf: "2026-11-30", theme: "business", agenda: true, sources: [],
  slides: [{ title: "生猪产业", layout: "cover", blocks: [] }, { title: "供需", layout: "content", blocks: [{ kind: "bullets", items: ["产能去化"] }] }],
});

const externalPreview = {
  title: "外部演示",
  slides: [{ index: 1, title: "外部首页", paragraphs: [{ text: "外部要点", level: 0, bullet: true }], images: 0, charts: 0, tables: 0 }],
  theme: { background: "FFFFFF", text: "000000", accent1: "4F81BD", accent2: null, accent3: null, accent4: null, accent5: null, accent6: null, majorFont: null, minorFont: null },
  text: "外部首页\n• 外部要点",
  meta: { partCount: 5, slideCount: 1, truncated: false, warnings: [], hash: "b".repeat(64), width: 12192000, height: 6858000 },
};

function mockFiles(files: Record<string, string>) {
  vi.mocked(invoke).mockImplementation(async (command: string, args?: unknown) => {
    const path = (args as { path?: string } | undefined)?.path ?? "";
    if (command === "read_file_base64") return "UEsDBA==";
    if (command === "office_preview_pptx") return externalPreview;
    if (command === "read_text_file" && path in files) return files[path];
    if (command === "read_text_file") throw new Error("ENOENT");
    return null;
  });
}
const view = (path: string) => render(<ThemeProvider><ArtifactPreview path={path} version={0} mode="rendered" onModeChange={() => {}} /></ThemeProvider>);

describe("D-2 pptx 优先用同名 .deck.json 版式预览", () => {
  beforeEach(() => vi.mocked(invoke).mockReset());

  it("同名路径只替换 .pptx 后缀", () => {
    expect(deckSidecarFor("/w/报告.pptx")).toBe("/w/报告.deck.json");
    expect(deckSidecarFor("C:\\w\\A.PPTX")).toBe("C:\\w\\A.deck.json");
    expect(deckSidecarFor("/w/a.docx")).toBeNull();
  });

  it("有 deck.json 时显示版式，可切到原文文字", async () => {
    mockFiles({ "/w/pig.deck.json": deck });
    view("/w/pig.pptx");
    expect(await screen.findByRole("heading", { name: "生猪产业" })).toBeInTheDocument();
    expect(invoke).toHaveBeenCalledWith("read_text_file", expect.objectContaining({ path: "/w/pig.deck.json" }));
    fireEvent.click(screen.getByRole("tab", { name: "看原文文字" }));
    expect(await screen.findByTestId("file-preview")).toHaveTextContent("pig.pptx");
    fireEvent.click(screen.getByRole("tab", { name: "版式" }));
    expect(await screen.findByRole("heading", { name: "生猪产业" })).toBeInTheDocument();
  });

  it("没有 deck.json 或内容无效时回落到外部 PPTX 结构预览", async () => {
    mockFiles({});
    const first = view("/w/pig.pptx");
    expect(await screen.findByText("外部首页")).toBeInTheDocument();
    expect(screen.getByText("外部要点")).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "看原文文字" })).toBeNull();
    first.unmount();

    mockFiles({ "/w/pig.deck.json": '{"schemaVersion":2}' });
    view("/w/pig.pptx");
    await waitFor(() => expect(screen.getByText("外部首页")).toBeInTheDocument());
  });
});
