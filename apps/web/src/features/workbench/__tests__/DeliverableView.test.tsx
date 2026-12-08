import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { ThemeProvider } from "@openbuddy/ui/ThemeProvider";
import { DeliverableView } from "../DeliverableView";
import { parseDeliverable } from "../deliverable";

function renderReport(markdown: string) {
  return render(
    <ThemeProvider>
      <DeliverableView report={parseDeliverable(markdown)} />
    </ThemeProvider>,
  );
}

describe("DeliverableView (§5.4 #3)", () => {
  it("按五段渲染并标出缺失段", () => {
    renderReport("## 事实\n营收同比 +8.2%。\n\n## 假设\n出厂价不变。\n");
    const region = screen.getByRole("region", { name: /交付物分段 2\/5/ });
    expect(region).toBeInTheDocument();
    expect(screen.getByText("营收同比 +8.2%。")).toBeInTheDocument();
    expect(screen.getByText("出厂价不变。")).toBeInTheDocument();
    // 未提供的段显式提示，不静默省略
    expect(screen.getAllByText("未提供")).toHaveLength(3);
    expect(screen.getAllByText("这一节没有内容。")).toHaveLength(3);
    expect(screen.getByText("已执行")).toBeInTheDocument();
    expect(screen.getByText("待批准")).toBeInTheDocument();
    expect(screen.getByText("未解决")).toBeInTheDocument();
  });
});
