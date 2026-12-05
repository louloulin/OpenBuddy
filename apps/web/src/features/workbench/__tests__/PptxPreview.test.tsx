import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { PptxPreview } from "../PptxPreview";
import type { PptxPreview as PptxPreviewModel } from "@openbuddy/protocol/office-preview";

const officePreviewPptx = vi.fn();
vi.mock("@openbuddy/client/api/artifacts", () => ({
  officePreviewPptx: (...args: unknown[]) => officePreviewPptx(...args),
}));
vi.mock("@openbuddy/platform/clipboard", () => ({ copyText: vi.fn() }));

const model: PptxPreviewModel = {
  title: "季度回顾",
  slides: [
    { index: 1, title: "封面", paragraphs: [{ text: "本地可审计", level: 0, bullet: true }], notes: "开场先讲定位", images: 1, charts: 0, tables: 0 },
    { index: 2, title: "要点", paragraphs: [{ text: "收入增长", level: 0, bullet: true }, { text: "华东区领先", level: 1, bullet: false }], images: 0, charts: 1, tables: 0 },
  ],
  theme: {
    background: "FFFFFF", text: "000000", accent1: "4F81BD", accent2: null, accent3: null,
    accent4: null, accent5: null, accent6: null, majorFont: "Calibri Light", minorFont: "Calibri",
  },
  text: "封面\n• 本地可审计\n\n要点\n• 收入增长\n  华东区领先",
  meta: { partCount: 9, slideCount: 2, truncated: false, warnings: ["含 1 张图片，结构预览只显示文字"], hash: "a".repeat(64), width: 12192000, height: 6858000 },
};

describe("PptxPreview (OF-4)", () => {
  beforeEach(() => officePreviewPptx.mockReset().mockResolvedValue(model));

  it("按结构渲染每页的标题、正文层级、备注与媒体提示", async () => {
    render(<PptxPreview path="/w/deck.pptx" />);
    await waitFor(() => expect(screen.getByText("封面")).toBeInTheDocument());
    expect(officePreviewPptx).toHaveBeenCalledWith("/w/deck.pptx");
    expect(screen.getByText("要点")).toBeInTheDocument();
    expect(screen.getByText("本地可审计")).toBeInTheDocument();
    expect(screen.getByText("华东区领先")).toBeInTheDocument();
    // 页码统计与媒体计数。
    expect(screen.getByText("2 页")).toBeInTheDocument();
    expect(screen.getByText("图片 ×1")).toBeInTheDocument();
    expect(screen.getByText("图表 ×1")).toBeInTheDocument();
    // 备注与如实提示。
    expect(screen.getByText("演讲者备注")).toBeInTheDocument();
    expect(screen.getByText("开场先讲定位")).toBeInTheDocument();
    expect(screen.getByText("含 1 张图片，结构预览只显示文字")).toBeInTheDocument();
  });

  it("解析失败时给出可读的错误", async () => {
    officePreviewPptx.mockRejectedValueOnce(new Error("invalid_pptx: 不是有效的 PPTX 文件"));
    render(<PptxPreview path="/w/bad.pptx" />);
    await waitFor(() => expect(screen.getByText("无法预览这个 PPT")).toBeInTheDocument());
  });
});
