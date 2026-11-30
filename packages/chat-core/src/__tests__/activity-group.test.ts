import { describe, expect, it } from "vitest";
import { formatSummary, groupParts, type ActivityGroup } from "../activity-group";
import type { MessagePart, ToolCallView } from "../transcript";

function tool(kind: string, status: ToolCallView["status"] = "completed", durationMs?: number): ToolCallView {
  return { toolCallId: `t-${kind}-${status}-${durationMs ?? 0}`, title: kind, kind, status, content: [], durationMs };
}
const thought = (text: string): MessagePart => ({ kind: "thought", text });
const text = (value: string): MessagePart => ({ kind: "text", text: value });
const call = (tc: ToolCallView): MessagePart => ({ kind: "tool_call", toolCall: tc });

function groups(parts: MessagePart[]): ActivityGroup[] {
  return groupParts(parts).filter((segment): segment is ActivityGroup => segment.kind === "activity");
}

describe("groupActivity", () => {
  it("merges consecutive steps and lets body text break the group", () => {
    const segments = groupParts([
      thought("先看看"),
      call(tool("read")),
      call(tool("bash")),
      text("中间说明"),
      call(tool("edit")),
    ]);
    expect(segments.map((s) => s.kind)).toEqual(["activity", "text", "activity"]);
    expect(groups([thought("a"), call(tool("read")), call(tool("bash")), text("x"), call(tool("edit"))])).toHaveLength(2);
    const first = segments[0] as ActivityGroup;
    expect(first.steps.map((s) => s.kind)).toEqual(["thought", "tool", "tool"]);
    expect(segments[1]).toMatchObject({ kind: "text", text: "中间说明" });
  });

  it("counts failed steps and marks the group as error", () => {
    const [group] = groups([call(tool("read")), call(tool("bash", "failed")), call(tool("edit", "failed"))]);
    expect(group.status).toBe("error");
    expect(group.failedCount).toBe(2);
  });

  it("a running tool keeps the group running", () => {
    const [group] = groups([call(tool("bash", "in_progress"))]);
    expect(group.status).toBe("running");
  });

  it("returns only text segments when there are no activity parts", () => {
    const segments = groupParts([text("只有正文")]);
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({ kind: "text", text: "只有正文" });
    expect(groups([text("只有正文")])).toHaveLength(0);
  });

  it("handles empty parts", () => {
    expect(groupParts([])).toEqual([]);
  });

  it("sums step durations", () => {
    const [group] = groups([call(tool("read", "completed", 1200)), call(tool("bash", "completed", 800))]);
    expect(group.durationMs).toBe(2000);
  });

  it("keeps first-seen order in the summary and reuses tool-renderer categories", () => {
    const [group] = groups([
      call(tool("read")),
      thought("想一下"),
      call(tool("bash")),
      call(tool("read")),
      call(tool("task")),
      call(tool("web_search")),
    ]);
    expect(group.summary.map((item) => item.action)).toEqual(["read", "thought", "command", "task", "search"]);
    expect(group.summary.map((item) => item.text)).toEqual([
      "读取 2 个文件",
      "思考 1 次",
      "运行 1 条命令",
      "委派 1 个子任务",
      "搜索 1 次",
    ]);
    expect(formatSummary(group.summary)).toBe("读取 2 个文件 · 思考 1 次 · 运行 1 条命令 · 委派 1 个子任务 · 搜索 1 次");
  });
});
