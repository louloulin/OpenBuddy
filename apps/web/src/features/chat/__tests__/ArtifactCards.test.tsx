import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import type { ArtifactInfo } from "@openbuddy/client/agent-client";
import { ThemeProvider } from "@openbuddy/ui/ThemeProvider";
import { ArtifactCards, isInlineCard } from "../ArtifactCards";
import type { ArtifactsApi } from "../artifact-api";

function item(path: string, over: Partial<ArtifactInfo> = {}): ArtifactInfo {
  return { path, status: "created", toolCallIds: ["t1"], added: 0, removed: 0, firstAt: 1, lastAt: 100, exists: true, size: 10, ...over };
}
const api = (): ArtifactsApi => ({ all: [], open: vi.fn(), openChanges: vi.fn(), openList: vi.fn(), addToChat: vi.fn(), export: vi.fn(), revert: vi.fn() });

describe("§10.1 ArtifactCards 接线", () => {
  it("treats modified text files and office documents as inline cards", () => {
    expect(isInlineCard(item("/w/notes.md", { status: "modified", added: 1, removed: 1 }))).toBe(true);
    expect(isInlineCard(item("/w/deck.pptx"))).toBe(true);
    expect(isInlineCard(item("/w/report.pdf"))).toBe(true);
    expect(isInlineCard(item("/w/app.bin"))).toBe(false);
    expect(isInlineCard(item("/w/gone.md", { exists: false }))).toBe(false);
  });

  it("keeps the >3 rule: only the first two inline cards, the rest stay rows", () => {
    const items = [
      item("/w/a.md", { status: "modified" }),
      item("/w/b.pptx"),
      item("/w/c.md"),
      item("/w/d.md"),
      item("/w/e.md"),
    ];
    const { container } = render(
      <ThemeProvider>
        <ArtifactCards items={items} total={items.length} api={api()} onAskFix={() => {}} />
      </ThemeProvider>,
    );
    expect(container.querySelectorAll(".inline-artifact")).toHaveLength(2);
    expect(container.querySelectorAll(".artifact-card")).toHaveLength(1);
    expect(container.textContent).toContain("还有 2 个");
  });
});
