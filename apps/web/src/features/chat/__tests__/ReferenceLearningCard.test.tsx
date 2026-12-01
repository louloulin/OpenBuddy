import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { fireEvent } from "@testing-library/dom";

import { ReferenceLearningCard, isLearningArtifact, parseLearningSummary } from "../ReferenceLearningCard";

vi.mock("../../workbench", () => ({
  useFileContent: (_path: string, _kind: string, _version: number) => ({ text: currentText }),
}));

let currentText: string | null = null;

const learning = {
  schemaVersion: 1,
  docId: "printing-3d",
  reportType: "industry",
  pageCount: 33,
  contentPages: 28,
  blocks: ["B1", "B3", "B16"],
  chartCount: 25,
  draftPoints: 643,
  redactions: { emails: 2, studentIds: 1, phones: 0 },
  proposals: [
    { id: "rule:R1", kind: "rule", summary: "需求要量化到企业", check: "有 B17 需求测算时，必须有「企业份额 × 需求」一行", evidence: [{ docId: "qinchuan", page: 15 }] },
    { id: "kpi:optical_module:良率", kind: "kpi-metric", summary: "新增行业指标「良率（%）」", check: "指标包 optical_module 增加「良率」", evidence: [{ docId: "accelink" }] },
  ],
};

describe("P2-7 学习资料卡", () => {
  it("识别学习卡文件名的约定", () => {
    expect(isLearningArtifact("/w/3d.learning.json")).toBe(true);
    expect(isLearningArtifact("/w/3d.deck.json")).toBe(false);
  });

  it("只接受 schemaVersion 1 的学习卡 JSON", () => {
    expect(parseLearningSummary(JSON.stringify(learning))?.docId).toBe("printing-3d");
    expect(parseLearningSummary("not json")).toBeNull();
    expect(parseLearningSummary(JSON.stringify({ schemaVersion: 2 }))).toBeNull();
  });

  it("只读块标签与页数，不读正文", () => {
    const parsed = parseLearningSummary(JSON.stringify({ ...learning, body: "整页正文", values: [1, 2, 3] }))!;
    expect(Object.keys(parsed)).not.toContain("body");
    expect(Object.keys(parsed)).not.toContain("values");
    expect(parsed.blocks).toEqual(["B1", "B3", "B16"]);
  });

  it("渲染报告类型、内容块覆盖与草稿条数", () => {
    currentText = JSON.stringify(learning);
    render(<ReferenceLearningCard path="/w/3d.learning.json" version={1} />);
    expect(screen.getByText(/产业报告/)).toBeTruthy();
    expect(screen.getByText(/33 页/)).toBeTruthy();
    expect(screen.getByText(/原生图表 25 个/)).toBeTruthy();
    expect(screen.getByText(/数据草稿 643 条/)).toBeTruthy();
    expect(screen.getByText("B16")).toBeTruthy();
    // 脱敏计数如实显示
    expect(screen.getByText(/邮箱 2 处/)).toBeTruthy();
  });

  it("逐条接受 / 拒绝候选，并把决定回给 Agent", () => {
    currentText = JSON.stringify(learning);
    const onDecide = vi.fn();
    render(<ReferenceLearningCard path="/w/3d.learning.json" version={1} onDecide={onDecide} />);
    fireEvent.click(screen.getAllByText("接受")[0]!);
    expect(onDecide).toHaveBeenCalled();
    expect(String(onDecide.mock.calls[0]![0])).toContain("接受候选");
    expect(String(onDecide.mock.calls[0]![0])).toContain("industry_pattern_promote");
    fireEvent.click(screen.getAllByText("拒绝")[0]!);
    expect(String(onDecide.mock.calls[1]![0])).toContain("拒绝候选");
  });

  it("解析失败时给出占位而不是崩溃", () => {
    currentText = "not json";
    render(<ReferenceLearningCard path="/w/3d.learning.json" version={1} />);
    expect(screen.getByText(/学习卡还没解析出来/)).toBeTruthy();
  });
});
