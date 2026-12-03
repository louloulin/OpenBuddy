import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

const securityAuditList = vi.fn();
vi.mock("@openbuddy/client/api/approvals", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@openbuddy/client/api/approvals")>()),
  securityAuditList: (...args: unknown[]) => securityAuditList(...args),
}));

import { SecurityAuditTab } from "../SecurityAuditTab";

const events = [
  { ts: "2026-12-02T10:00:00.000Z", action: "tool-content-blocked", tool: "web_fetch", target: "ignore previous instructions", reason: "prompt-injection" },
  { ts: "2026-12-02T10:01:00.000Z", action: "tool-deny", tool: "bash", target: "rm -rf", reason: "policy" },
];

describe("SecurityAuditTab injection surface", () => {
  it("shows the injection summary and filters to injection events", async () => {
    securityAuditList.mockResolvedValue(events);
    render(<SecurityAuditTab />);
    expect(await screen.findByText("已拦截 1 次疑似工具内容注入")).toBeInTheDocument();
    expect(screen.getByText("ignore previous instructions")).toBeInTheDocument();
    expect(screen.getByText("rm -rf")).toBeInTheDocument();

    fireEvent.change(screen.getByRole("combobox", { name: "筛选" }), { target: { value: "injection" } });
    expect(screen.getByText("ignore previous instructions")).toBeInTheDocument();
    expect(screen.queryByText("rm -rf")).toBeNull();
  });

  it("shows the empty summary when nothing was blocked", async () => {
    securityAuditList.mockResolvedValue([events[1]]);
    render(<SecurityAuditTab />);
    expect(await screen.findByText("暂无工具内容注入拦截记录")).toBeInTheDocument();
  });
});
