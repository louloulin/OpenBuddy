/**
 * 知识工具注册与入参校验（20261206 KB-5）。
 *
 * 只验证引擎侧：工具名、动作面收窄、未知字段 / 越权动作在派发前拒绝；
 * 真正的知识读写由 services 的 KnowledgeToolService 测试覆盖。
 */
import { describe, expect, it } from "vitest";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import {
  KNOWLEDGE_PROPOSE_TOOL,
  KNOWLEDGE_READ_TOOL,
  createKnowledgeProposeExtension,
  createKnowledgeReadExtension,
} from "../src/builtin/knowledge-use";
import type { KnowledgeToolInput, KnowledgeUsePort } from "@openbuddy/protocol/knowledge-use";

function capture(port: KnowledgeUsePort | undefined, propose = false) {
  const tools = new Map<string, ToolDefinition>();
  const factory = propose ? createKnowledgeProposeExtension(port) : createKnowledgeReadExtension(port);
  factory({ registerTool: (tool: ToolDefinition) => tools.set(tool.name, tool) } as never);
  return tools;
}

const port = (calls: KnowledgeToolInput[]): KnowledgeUsePort => ({
  isAvailable: () => true,
  async execute(input) {
    calls.push(input);
    return { content: [{ type: "text", text: "ok" }], details: { action: input.action } };
  },
});

const ctx = { sessionManager: { getSessionId: () => "s1" } };

describe("知识工具（KB-5）", () => {
  it("没有端口时不注册", () => {
    expect(capture(undefined).size).toBe(0);
    expect(capture(undefined, true).size).toBe(0);
  });

  it("注册只读与提案两个工具，且动作面收窄", async () => {
    const calls: KnowledgeToolInput[] = [];
    const read = capture(port(calls));
    const propose = capture(port(calls), true);
    expect([...read.keys()]).toEqual([KNOWLEDGE_READ_TOOL]);
    expect([...propose.keys()]).toEqual([KNOWLEDGE_PROPOSE_TOOL]);

    const readonly = read.get(KNOWLEDGE_READ_TOOL)!;
    const ok = await readonly.execute("t1", { action: "search", query: "渠道" }, undefined, undefined, ctx as never);
    expect(ok.isError).toBeFalsy();
    expect(calls.map((c) => c.action)).toEqual(["search"]);

    // 只读工具不能创建提案。
    const denied = await readonly.execute("t2", { action: "create", note: { id: "x" } }, undefined, undefined, ctx as never);
    expect(denied.isError).toBe(true);
    expect(String((denied.content[0] as { text: string }).text)).toContain("该工具不支持动作");
  });

  it("未知动作 / 未知字段在派发前拒绝", async () => {
    const calls: KnowledgeToolInput[] = [];
    const read = capture(port(calls)).get(KNOWLEDGE_READ_TOOL)!;
    const unknownAction = await read.execute("t1", { action: "delete" }, undefined, undefined, ctx as never);
    expect(unknownAction.isError).toBe(true);
    const unknownField = await read.execute("t2", { action: "search", query: "x", path: "/etc/passwd" }, undefined, undefined, ctx as never);
    expect(unknownField.isError).toBe(true);
    expect(String((unknownField.content[0] as { text: string }).text)).toContain("未知字段");
    expect(calls).toHaveLength(0);
  });

  it("提案工具接收 create / edit / link，并把结果原样带回", async () => {
    const calls: KnowledgeToolInput[] = [];
    const tool = capture(port(calls), true).get(KNOWLEDGE_PROPOSE_TOOL)!;
    const created = await tool.execute(
      "t1",
      { action: "create", note: { id: "x", title: "t", kind: "view", body: "b", tags: [], entities: [], links: [], source: { title: "s", page: 1 } } },
      undefined,
      undefined,
      ctx as never,
    );
    expect(created.isError).toBeFalsy();
    const edited = await tool.execute(
      "t2",
      { action: "edit", noteId: "x", find: "a", replace: "b" },
      undefined,
      undefined,
      ctx as never,
    );
    expect(edited.isError).toBeFalsy();
    expect(calls.map((c) => c.action)).toEqual(["create", "edit"]);
  });
});
