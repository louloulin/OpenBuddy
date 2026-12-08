// @vitest-environment node
// 20261206 UI-3 知识页内对话：一次性会话、工具面收窄到只读知识工具。
import { afterEach, describe, expect, it } from "vitest";
import { sdkFixture, until, type FixtureRequest } from "./helpers/sdk-fixture";
import { buildKnowledgeAssistantPrompt } from "../src/features/knowledge-assistant.js";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** 从 fixture 请求里取出工具名（chat_completions 是 {type,function:{name}}）。 */
function toolNames(request: FixtureRequest | undefined): string[] {
  const tools = (request?.tools as Array<Record<string, unknown>> | undefined) ?? [];
  return tools.map((tool) => {
    const fn = tool?.function as { name?: unknown } | undefined;
    return String(fn?.name ?? tool?.name ?? "");
  });
}

describe("buildKnowledgeAssistantPrompt (UI-3)", () => {
  it("把当前笔记、哈希、历史与改写协议拼进上下文", () => {
    const prompt = buildKnowledgeAssistantPrompt({
      prompt: "帮我润色",
      notePath: "研报/茅台.md",
      noteContent: "# 贵州茅台\n\n渠道库存偏低。",
      noteHash: "hash-123",
      history: "用户：这篇讲什么\n助手：讲渠道库存",
    });
    expect(prompt).toContain("知识库助手");
    expect(prompt).toContain("研报/茅台.md");
    expect(prompt).toContain("hash-123");
    expect(prompt).toContain("渠道库存偏低");
    expect(prompt).toContain("用户：这篇讲什么");
    expect(prompt).toContain("帮我润色");
    // 改写协议：要求完整正文放进 ```markdown 代码块，便于界面一键应用。
    expect(prompt).toContain("```markdown");
    // 明确不能直接改文件。
    expect(prompt).toContain("不能");
  });

  it("没有打开笔记时说明需要先打开", () => {
    const prompt = buildKnowledgeAssistantPrompt({ prompt: "改写一下" });
    expect(prompt).toContain("没有打开任何笔记");
  });
});

describe("knowledge_assistant (UI-3)", () => {
  it("在隐藏会话里回答，工具面只留只读知识工具", async () => {
    const f = await sdkFixture(() => ({ text: "好的，这是改写后的正文。" }), cleanups);
    // 选一个库，命令层的读权限闸门才放行。
    await f.call("knowledge_library_set_root", { path: f.root });
    const sessionsBefore = (await f.call("agent_list_sessions", { cwd: f.root })) as unknown[];

    const result = (await f.call("knowledge_assistant", {
      prompt: "帮我改写这篇笔记",
      notePath: "a.md",
      noteContent: "# 标题\n\n旧内容需要替换。",
      noteHash: "abc123",
      modelId: "fixture",
    })) as { sessionId: string };
    expect(typeof result.sessionId).toBe("string");

    await until(() => f.requests.length >= 1);
    const request = f.requests.at(-1) as FixtureRequest;
    const text = JSON.stringify(request.messages);
    expect(text).toContain("知识库助手");
    expect(text).toContain("旧内容需要替换");
    expect(text).toContain("abc123");
    expect(text).toContain("帮我改写这篇笔记");

    // 工具面收窄：只有只读知识工具，提案 / 写 / 内建工具全部关掉。
    const names = toolNames(request);
    expect(names).toContain("ob_knowledge");
    expect(names).not.toContain("ob_knowledge_propose");
    for (const other of ["read", "write", "edit", "bash", "grep", "find", "ls"]) {
      expect(names).not.toContain(other);
    }

    // 一次性会话不落盘、不进任务列表。
    const sessionsAfter = (await f.call("agent_list_sessions", { cwd: f.root })) as unknown[];
    expect(sessionsAfter.length).toBe(sessionsBefore.length);
  });
});
