import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DECISION_VARIANT_LABEL,
  DecisionCard,
  DecisionRecord,
  PendingDecisionMarker,
  type DecisionVariant,
} from "../DecisionCard";
import { useDecisionLog } from "../decision-log";

beforeEach(() => {
  useDecisionLog.setState({ entries: [] });
});

function renderCard(actions: { id: string; label: string; kind?: "primary" | "secondary" | "danger" | "ghost"; onSelect: () => void }[]) {
  return render(
    <DecisionCard
      variant="question"
      title="选择方式"
      subtitle="需要你选一个"
      detail={<p>详情正文</p>}
      actions={actions}
      autoFocus
    />,
  );
}

describe("DecisionCard 统一外壳", () => {
  it("renders the icon block, title, sunken detail and actions", () => {
    const view = renderCard([{ id: "allow", label: "允许", kind: "primary", onSelect: vi.fn() }]);
    const card = screen.getByTestId("decision-card");
    expect(card).toHaveAttribute("data-variant", "question");
    expect(card).toHaveAttribute("aria-label", `等待回答：选择方式`);
    expect(screen.getByText("选择方式")).toBeInTheDocument();
    expect(screen.getByText("详情正文")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "允许" })).toBeInTheDocument();
    expect(card.querySelector(".decision-card__icon")).not.toBeNull();
    view.unmount();
  });

  it("maps every variant to a stable label and data-variant", () => {
    const variants: DecisionVariant[] = ["permission", "question", "plan", "app-install", "high-risk", "ai2ui-confirm"];
    for (const variant of variants) {
      const view = render(<DecisionCard variant={variant} title={variant} />);
      expect(screen.getByTestId("decision-card")).toHaveAttribute("data-variant", variant);
      expect(screen.getByTestId("decision-card").getAttribute("aria-label")).toContain(DECISION_VARIANT_LABEL[variant]);
      view.unmount();
    }
  });

  it("Enter runs the primary action", () => {
    const primary = vi.fn();
    renderCard([{ id: "secondary", label: "稍后", onSelect: vi.fn() }, { id: "primary", label: "继续", kind: "primary", onSelect: primary }]);
    fireEvent.keyDown(screen.getByTestId("decision-card"), { key: "Enter" });
    expect(primary).toHaveBeenCalledTimes(1);
  });

  it("Escape runs the deny action", () => {
    const deny = vi.fn();
    renderCard([{ id: "allow", label: "允许", kind: "primary", onSelect: vi.fn() }, { id: "deny", label: "拒绝", onSelect: deny }]);
    fireEvent.keyDown(screen.getByTestId("decision-card"), { key: "Escape" });
    expect(deny).toHaveBeenCalledTimes(1);
  });

  it("Cmd/Ctrl+Enter runs allow-always", () => {
    const always = vi.fn();
    renderCard([
      { id: "allow", label: "允许", kind: "primary", onSelect: vi.fn() },
      { id: "allow-always", label: "始终允许", onSelect: always },
    ]);
    fireEvent.keyDown(screen.getByTestId("decision-card"), { key: "Enter", metaKey: true });
    expect(always).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByTestId("decision-card"), { key: "Enter", ctrlKey: true });
    expect(always).toHaveBeenCalledTimes(2);
  });

  it("does not steal Enter while typing in a field", () => {
    const primary = vi.fn();
    render(
      <DecisionCard
        variant="question"
        title="输入"
        detail={<input aria-label="答案" />}
        actions={[{ id: "submit", label: "提交", kind: "primary", onSelect: primary }]}
      />,
    );
    fireEvent.keyDown(screen.getByLabelText("答案"), { key: "Enter" });
    expect(primary).not.toHaveBeenCalled();
  });
});

describe("PendingDecisionMarker / DecisionRecord", () => {
  it("renders the one-line pending marker", () => {
    render(<PendingDecisionMarker title="写入文件需要确认" detail="report.xlsx" />);
    const marker = screen.getByTestId("pending-decision-marker");
    expect(marker).toHaveTextContent("等待你的决定");
    expect(marker).toHaveTextContent("写入文件需要确认");
    expect(marker).toHaveTextContent("report.xlsx");
  });

  it("renders a static record after the reply", () => {
    render(<DecisionRecord outcome="allow" text="report.xlsx" />);
    const record = screen.getByTestId("decision-record");
    expect(record).toHaveTextContent("已允许");
    expect(record).toHaveTextContent("report.xlsx");
    expect(record).toHaveAttribute("data-outcome", "allow");
  });
});
