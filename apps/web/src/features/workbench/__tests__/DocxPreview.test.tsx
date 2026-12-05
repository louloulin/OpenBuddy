import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DocxPreview } from "../DocxPreview";
import { ArtifactPreview } from "../ArtifactPreview";
import type { DocxPreview as DocxPreviewModel } from "@openbuddy/protocol/office-preview";

const officePreviewDocx = vi.fn();
const artifactEditDocx = vi.fn();
const invoke = vi.fn();
vi.mock("@openbuddy/client/api/artifacts", () => ({
  officePreviewDocx: (...args: unknown[]) => officePreviewDocx(...args),
  artifactEditDocx: (...args: unknown[]) => artifactEditDocx(...args),
}));
vi.mock("@openbuddy/client/ipc", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  save: vi.fn(),
}));
vi.mock("@openbuddy/ui/ThemeProvider", () => ({ useTheme: () => ({ theme: "light" }) }));

const model: DocxPreviewModel = {
  title: "季度报告",
  blocks: [
    { kind: "heading", level: 1, runs: [{ text: "一级标题" }], title: true, paragraph: 0 },
    { kind: "paragraph", runs: [
      { text: "普通" },
      { text: "粗体", bold: true },
      { text: "斜体", italic: true },
    ], paragraph: 1 },
    { kind: "paragraph", runs: [{ text: "编号项" }], list: { ordered: true, level: 0 } },
    { kind: "paragraph", runs: [{ text: "项目符号项" }], list: { ordered: false, level: 0 } },
    { kind: "table", rows: [
      [{ blocks: [{ kind: "paragraph", runs: [{ text: "表头 A" }] }], header: true, background: "EEEEEE" },
       { blocks: [{ kind: "paragraph", runs: [{ text: "表头 B" }] }], header: true }],
      [{ blocks: [{ kind: "paragraph", runs: [{ text: "A1" }] }] },
       { blocks: [{ kind: "paragraph", runs: [{ text: "B1" }] }] }],
    ] },
    { kind: "image", src: "data:image/png;base64,AAA", width: 200, height: 133, alt: "示例图片" },
    { kind: "pagebreak" },
    { kind: "paragraph", runs: [{ text: "链接", link: "https://example.com/openbuddy" }], paragraph: 2 },
  ],
  text: "一级标题\n普通粗体斜体",
  meta: { partCount: 7, imageCount: 1, truncated: false, warnings: ["包含批注，预览未展开"], hash: "a".repeat(64) },
};

describe("DocxPreview (OF-3)", () => {
  beforeEach(() => {
    officePreviewDocx.mockReset().mockResolvedValue(model);
    artifactEditDocx.mockReset().mockResolvedValue({ changes: [{ paragraph: 1, before: "普通粗体斜体", after: "新段落" }] });
    invoke.mockReset().mockResolvedValue("");
  });

  it("渲染标题、行内样式、列表、表格、图片与超链接", async () => {
    render(<DocxPreview path="/w/report.docx" />);
    await waitFor(() => expect(screen.getByText("一级标题")).toBeInTheDocument());
    expect(screen.getByText("粗体").tagName).toBe("STRONG");
    expect(screen.getByText("斜体").tagName).toBe("EM");
    expect(screen.getByRole("link", { name: "链接" }).getAttribute("href")).toBe("https://example.com/openbuddy");
    expect(screen.getByText("表头 A").closest("th")).toBeTruthy();
    expect(screen.getByText("A1").closest("td")).toBeTruthy();
    const image = screen.getByAltText("示例图片") as HTMLImageElement;
    expect(image.getAttribute("src")).toBe("data:image/png;base64,AAA");
    // 离线：图片是内联 data URI，不发网络请求。
    expect(officePreviewDocx).toHaveBeenCalledWith("/w/report.docx");
  });

  it("列表按有序/无序分开渲染，并显示不支持的内容提示", async () => {
    const { container } = render(<DocxPreview path="/w/report.docx" />);
    await waitFor(() => expect(screen.getByText("编号项")).toBeInTheDocument());
    expect(container.querySelector("ol")).toBeTruthy();
    expect(container.querySelector("ul")).toBeTruthy();
    expect(screen.getByText("包含批注，预览未展开")).toBeInTheDocument();
    expect(screen.getByText(/7 个部件/)).toBeInTheDocument();
  });

  it("解析失败时给出可读的错误", async () => {
    officePreviewDocx.mockRejectedValueOnce(new Error("invalid_docx: 不是有效的 DOCX 文件"));
    render(<DocxPreview path="/w/bad.docx" />);
    await waitFor(() => expect(screen.getByText("无法预览这个 Word 文档")).toBeInTheDocument());
  });

  it("有 sessionId 时可编辑正文段落：用预览的 hash 做版本校验后保存", async () => {
    const onSaved = vi.fn();
    const onToast = vi.fn();
    render(<DocxPreview path="/w/report.docx" sessionId="s1" onSaved={onSaved} onToast={onToast} />);
    await waitFor(() => expect(screen.getByText("普通")).toBeInTheDocument());
    // 只有正文里带 paragraph 序号的段落可编辑；表格里的段落没有入口。
    fireEvent.click(screen.getByRole("button", { name: "编辑第 2 段" }));
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(textarea.value).toBe("普通粗体斜体");
    fireEvent.change(textarea, { target: { value: "新段落" } });
    fireEvent.click(screen.getByRole("button", { name: "保存段落" }));
    await waitFor(() => expect(artifactEditDocx).toHaveBeenCalledWith({
      sessionId: "s1",
      path: "/w/report.docx",
      edits: [{ paragraph: 1, text: "新段落" }],
      expectedHash: "a".repeat(64),
    }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(onToast).toHaveBeenCalledWith("已保存段落");
  });

  it("只读情况下不显示段落编辑入口", async () => {
    render(<DocxPreview path="/w/report.docx" />);
    await waitFor(() => expect(screen.getByText("普通")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: /编辑第/ })).toBeNull();
  });

  it("ArtifactPreview 把 .docx 分流到新的 DOCX 预览器（不再按 base64 文本抽取）", async () => {
    render(<ArtifactPreview path="/w/report.docx" version={0} mode="rendered" onModeChange={() => {}} />);
    await waitFor(() => expect(officePreviewDocx).toHaveBeenCalledWith("/w/report.docx"));
    expect(screen.getByText("一级标题")).toBeInTheDocument();
    // 旧的整文件 base64 读取不再发生。
    expect(invoke).not.toHaveBeenCalledWith("read_file_base64", expect.anything());
  });

  it("其它格式仍走原来的预览器，不受影响", async () => {
    invoke.mockImplementation((command: string) => {
      if (command === "read_file_base64") return Promise.resolve("AAAA");
      return Promise.resolve("");
    });
    render(<ArtifactPreview path="/w/data.xlsx" version={0} mode="rendered" onModeChange={() => {}} />);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("read_file_base64", expect.anything()));
    expect(officePreviewDocx).not.toHaveBeenCalled();
  });
});
