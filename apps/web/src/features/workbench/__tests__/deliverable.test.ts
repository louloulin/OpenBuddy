import { describe, expect, it } from "vitest";
import { parseDeliverable } from "../deliverable";

const full = `# 贵州茅台 2026Q3 交付物

## 事实
- 2026Q3 营收同比 +8.2%，来源：三季报。
- 直销渠道占比 46%。

## 假设
- 假设 2027 年出厂价不变。
- 假设渠道库存继续去化。

## 已执行
- 已拉取近 8 个季度报表并入库。
- 已完成同业毛利率对比。

## 待批准
- 待批准：把估值模型写入知识库。

## 未解决
- 未解决：批价数据缺少 9 月样本。
`;

describe("交付物五段式解析 (§5.4 #3)", () => {
  it("识别出五段并按固定顺序返回", () => {
    const report = parseDeliverable(full);
    expect(report.found).toBe(5);
    expect(report.total).toBe(5);
    expect(report.hasStructure).toBe(true);
    expect(report.sections.map((section) => section.title)).toEqual(["事实", "假设", "已执行", "待批准", "未解决"]);
    expect(report.sections[0].body).toContain("营收同比 +8.2%");
    expect(report.sections[3].body).toContain("估值模型");
    expect(report.sections.every((section) => section.present)).toBe(true);
  });

  it("缺失的段保留为空并标记未提供", () => {
    const report = parseDeliverable("## 事实\n只有事实。\n\n## 假设\n只有假设。");
    expect(report.found).toBe(2);
    expect(report.hasStructure).toBe(true);
    const pending = report.sections.find((section) => section.key === "pending");
    expect(pending?.present).toBe(false);
    expect(pending?.body).toBe("");
  });

  it("少于两段时不视为结构化交付物", () => {
    const report = parseDeliverable("# 普通报告\n\n## 事实\n只有一段。\n");
    expect(report.found).toBe(1);
    expect(report.hasStructure).toBe(false);
  });

  it("支持子标题、别名与带序号标题", () => {
    const report = parseDeliverable(`## 一、事实依据
正文一。

### 数据来源
三季报。

## 2. Assumptions
假设内容。

## 待确认
待确认内容。
`);
    expect(report.found).toBe(3);
    const facts = report.sections.find((section) => section.key === "facts");
    expect(facts?.body).toContain("正文一。");
    expect(facts?.body).toContain("### 数据来源");
    expect(report.sections.find((section) => section.key === "assumptions")?.body).toContain("假设内容");
    expect(report.sections.find((section) => section.key === "pending")?.body).toContain("待确认内容");
  });

  it("同级普通标题会结束当前段，不把后续内容混入", () => {
    const report = parseDeliverable(`## 事实
事实内容。

## 附录
附录内容。

## 假设
假设内容。
`);
    const facts = report.sections.find((section) => section.key === "facts");
    expect(facts?.body).toBe("事实内容。");
  });
});
