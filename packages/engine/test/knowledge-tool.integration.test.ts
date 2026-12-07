// @vitest-environment node
/**
 * KB-5 真实链路：真实 Pi SDK + 本地 OpenAI 协议 fixture。
 *
 * - 模型依次调用 `ob_knowledge`（search → read）与 `ob_knowledge_propose`（edit）；
 * - 业务实现是真实的 `KnowledgeToolService`（宿主注入），读写真实 `.md` / 提案文件；
 * - 提案批准前笔记不变，批准后才落盘；tool 平面授权由 KB-3 控制。
 */
import { afterEach, describe, expect, it } from "vitest";
import { sdkFixture, until, type FixtureReply, type FixtureRequest } from "./helpers/sdk-fixture";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const lastToolResult = (request: FixtureRequest) => {
  const last = request.messages.at(-1) as { role: string; content?: unknown } | undefined;
  return last?.role === "tool" ? JSON.stringify(last.content) : "";
};

describe("KB-5：模型知识工具（真实 Pi SDK）", () => {
  it("search → read → edit 提案 → 批准落盘；批准前不改笔记", { timeout: 120_000 }, async () => {
    let step = 0;
    const script = (request: FixtureRequest): FixtureReply => {
      const result = lastToolResult(request);
      if (!result) {
        return { toolCalls: [{ id: `search-${++step}`, name: "ob_knowledge", arguments: { action: "search", query: "渠道库存" } }] };
      }
      if (result.includes("命中") && result.includes("view-600519")) {
        return { toolCalls: [{ id: `read-${++step}`, name: "ob_knowledge", arguments: { action: "read", noteId: "view-600519" } }] };
      }
      if (result.includes("hash:")) {
        return {
          toolCalls: [
            {
              id: `edit-${++step}`,
              name: "ob_knowledge_propose",
              arguments: { action: "edit", noteId: "view-600519", find: "2.0 个月", replace: "1.5 个月" },
            },
          ],
        };
      }
      if (result.includes("待审提案")) return { text: "已生成待审提案。" };
      return { text: "done" };
    };

    const f = await sdkFixture(script, cleanups);
    await f.call("permission_mode_set", { mode: "always-approve" });
    // 模型读 / 写授权（KB-3 tool 平面）。
    await f.call("knowledge_mount_grant", { id: "space", plane: "tool", read: true, write: true });
    await f.call("knowledge_note_write", {
      id: "view-600519",
      title: "贵州茅台：渠道库存回落",
      kind: "view",
      body: "## 渠道\n\n渠道库存 2.0 个月，批价企稳。",
      ticker: "600519.SH",
      stance: "bullish",
      source: { title: "渠道调研", page: 12 },
    });

    const sid = (await f.call("agent_new_session", { cwd: f.root, modelId: "fixture" })) as string;
    const ends = () =>
      f.events
        .filter((e) => e.name === "agent://event" && e.payload.sessionId === sid && e.payload.event.type === "tool_execution_end")
        .map((e) => e.payload.event);

    await f.call("agent_send", { sessionId: sid, text: "帮我把渠道库存更新到最新数据" });
    await until(() => ends().length >= 3, 30_000);
    const tools = ends();

    const search = tools.find((e) => e.toolName === "ob_knowledge" && e.result.details.action === "search")!;
    expect(search.isError).toBe(false);
    expect(JSON.stringify(search.result.content)).toContain("[view-600519]");
    expect(JSON.stringify(search.result.content)).toContain("渠道调研");

    const read = tools.find((e) => e.toolName === "ob_knowledge" && e.result.details.action === "read")!;
    expect(read.isError).toBe(false);
    expect(read.result.details.baseHash).toMatch(/^[0-9a-f]{16}$/);

    const edit = tools.find((e) => e.toolName === "ob_knowledge_propose")!;
    expect(edit.isError).toBe(false);
    expect(edit.result.details.action).toBe("edit");
    const proposalId = edit.result.details.proposalId as string;
    expect(proposalId).toMatch(/^prop-/);

    // 批准前：笔记仍是旧内容，提案在 pending。
    const before = (await f.call("knowledge_note_read", { id: "view-600519" })) as { body: string };
    expect(before.body).toContain("2.0 个月");
    const pending = (await f.call("knowledge_proposals_list", { status: "pending" })) as Array<{ id: string; producedBy: string; baseHash?: string }>;
    expect(pending.map((p) => p.id)).toEqual([proposalId]);
    expect(pending[0].producedBy).toBe("model");
    expect(pending[0].baseHash).toMatch(/^[0-9a-f]{16}$/);

    // 批准后才写盘。
    await f.call("knowledge_proposal_approve", { id: proposalId });
    const after = (await f.call("knowledge_note_read", { id: "view-600519" })) as { body: string };
    expect(after.body).toContain("1.5 个月");
    expect(after.body).not.toContain("2.0 个月");

    // 工具结果文本里能读到提案已进入待审队列。
    const proposalText = JSON.stringify(edit.result.content);
    expect(proposalText).toContain("pending");
  });
});
