import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

const securityAuditList = vi.fn();
const securityAuditVerify = vi.fn();
const permissionPending = vi.fn();
const questionPending = vi.fn();
vi.mock("@openbuddy/client/api/approvals", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@openbuddy/client/api/approvals")>()),
  securityAuditList: (...args: unknown[]) => securityAuditList(...args),
  securityAuditVerify: (...args: unknown[]) => securityAuditVerify(...args),
  permissionPending: (...args: unknown[]) => permissionPending(...args),
  questionPending: (...args: unknown[]) => questionPending(...args),
}));

import { SecurityAuditTab } from "../SecurityAuditTab";

const events = [
  { ts: "2026-12-02T10:00:00.000Z", action: "tool-content-blocked", tool: "web_fetch", target: "ignore previous instructions", reason: "prompt-injection" },
  { ts: "2026-12-02T10:01:00.000Z", action: "tool-deny", tool: "bash", target: "rm -rf", reason: "policy" },
];

const verifiedOk = {
  ok: true,
  records: 2,
  files: ["/tmp/security/audit/2026-12-02.jsonl"],
  fileSha256: { "2026-12-02.jsonl": "abc" },
  retentionDays: 30,
  verifiedAt: "2026-12-02T10:02:00.000Z",
};

describe("SecurityAuditTab injection surface", () => {
  beforeEach(() => {
    permissionPending.mockResolvedValue([]);
    questionPending.mockResolvedValue([]);
  });

  it("shows the injection summary and filters to injection events", async () => {
    securityAuditList.mockResolvedValue(events);
    securityAuditVerify.mockResolvedValue(verifiedOk);
    render(<SecurityAuditTab />);
    expect(await screen.findByText("已拦截 1 次疑似工具内容注入")).toBeInTheDocument();
    expect(screen.getByText("ignore previous instructions")).toBeInTheDocument();
    expect(screen.getByText("rm -rf")).toBeInTheDocument();
    expect(await screen.findByText(/哈希链已通过/)).toBeInTheDocument();

    fireEvent.change(screen.getByRole("combobox", { name: "筛选" }), { target: { value: "injection" } });
    expect(screen.getByText("ignore previous instructions")).toBeInTheDocument();
    expect(screen.queryByText("rm -rf")).toBeNull();
  });

  it("shows the empty summary when nothing was blocked", async () => {
    securityAuditList.mockResolvedValue([events[1]]);
    securityAuditVerify.mockResolvedValue(verifiedOk);
    render(<SecurityAuditTab />);
    expect(await screen.findByText("暂无工具内容注入拦截记录")).toBeInTheDocument();
  });

  it("surfaces a broken hash chain with file and line", async () => {
    securityAuditList.mockResolvedValue([events[1]]);
    securityAuditVerify.mockResolvedValue({
      ...verifiedOk,
      ok: false,
      brokenAt: { file: "/tmp/security/audit/2026-12-02.jsonl", line: 3, reason: "hash-mismatch" },
    });
    render(<SecurityAuditTab />);
    expect(await screen.findByText(/发现断点/)).toBeInTheDocument();
    expect(screen.getByText(/hash-mismatch/)).toBeInTheDocument();
  });

  it("shows pending permissions in the planned column", async () => {
    securityAuditList.mockResolvedValue([events[1]]);
    securityAuditVerify.mockResolvedValue(verifiedOk);
    permissionPending.mockResolvedValue([
      { requestId: "r1", sessionId: "sess-12345678", toolKind: "bash", title: "bash", options: [] },
    ]);
    render(<SecurityAuditTab />);
    const planned = await screen.findByRole("region", { name: "计划执行" });
    expect(planned).toBeInTheDocument();
    expect(await within(planned).findAllByText("bash")).toHaveLength(2);
    expect(within(planned).getByText("待确认")).toBeInTheDocument();
  });
});
