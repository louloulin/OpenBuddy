import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { TurnFooter, formatTurnFooterStats } from "../TurnFooter";

describe("§7.3 TurnFooter", () => {
  it("summarises changed files, artifacts and duration", () => {
    expect(formatTurnFooterStats({ changedFiles: 2, artifacts: 1, durationMs: 72_000 })).toBe(
      "改动 2 个文件 · 产物 1 份 · 用时 1m 12s",
    );
    const { container } = render(<TurnFooter stats={{ changedFiles: 2, artifacts: 1, durationMs: 72_000 }} />);
    expect(container.querySelector(".turn-footer__stats")).toHaveTextContent(
      "改动 2 个文件 · 产物 1 份 · 用时 1m 12s",
    );
  });

  it("omits zero counts and clicks open the matching panel tabs", () => {
    const onOpenChanges = vi.fn();
    const onOpenArtifacts = vi.fn();
    render(<TurnFooter stats={{ changedFiles: 2, artifacts: 1, durationMs: 0, onOpenChanges, onOpenArtifacts }} />);
    expect(screen.queryByText(/用时/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "改动 2 个文件" }));
    fireEvent.click(screen.getByRole("button", { name: "产物 1 份" }));
    expect(onOpenChanges).toHaveBeenCalledTimes(1);
    expect(onOpenArtifacts).toHaveBeenCalledTimes(1);
  });

  it("renders the action row passed as children", () => {
    render(
      <TurnFooter stats={{}}>
        <div className="turn__actions">操作条</div>
      </TurnFooter>,
    );
    expect(screen.getByText("操作条")).toBeInTheDocument();
  });
});
