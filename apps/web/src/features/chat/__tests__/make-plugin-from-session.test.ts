import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@openbuddy/chat-core/transcript";
import { buildMakePluginPrompt } from "../make-plugin-from-session";

const user = (id: string, text: string): ChatMessage => ({ id, role: "user", complete: true, parts: [{ kind: "text", text }] });
const assistant = (id: string, text: string, tools: string[] = []): ChatMessage => ({
  id,
  role: "assistant",
  complete: true,
  parts: [
    ...tools.map((kind, i) => ({ kind: "tool_call" as const, toolCall: { toolCallId: `${id}-${i}`, title: kind, kind, status: "completed" as const, content: [] } })),
    { kind: "text" as const, text },
  ],
});

describe("buildMakePluginPrompt (B2-5)", () => {
  it("拼出任务、要求、结果和能力", () => {
    const prompt = buildMakePluginPrompt("周报整理", [
      user("u1", "把本周的 git 提交整理成周报"),
      assistant("a1", "好的，先看提交记录", ["bash", "ob_plugin_validate"]),
      user("u2", "按项目分组"),
      assistant("a2", "周报已生成：\n- 项目 A 3 条", ["write"]),
    ]);
    expect(prompt).toBe(
      [
        "把这个任务做成一个插件，以后能一键重复使用。",
        "任务：周报整理",
        "我提过的要求：",
        "1. 把本周的 git 提交整理成周报",
        "2. 按项目分组",
        "最后的结果：周报已生成： - 项目 A 3 条",
        "用到的能力：运行命令、读写文件",
        "请先帮我定插件名称和要包含的部分，做好草稿后校验并试跑一次。",
      ].join("\n"),
    );
  });

  it("不写内部工具名", () => {
    const prompt = buildMakePluginPrompt("", [user("u", "做点事"), assistant("a", "完成", ["ob_memory_write", "pi/skill"])]) ?? "";
    expect(prompt).not.toMatch(/ob_|pi\/|SKILL\.md|agent/i);
    expect(prompt).not.toContain("任务：");
    expect(prompt).not.toContain("用到的能力");
  });

  it("只保留最近 6 条要求并截断长文本", () => {
    const msgs = Array.from({ length: 8 }, (_, i) => user(`u${i}`, i === 7 ? "长".repeat(300) : `要求${i}`));
    const prompt = buildMakePluginPrompt("t", msgs) ?? "";
    expect(prompt).toContain("1. 要求2");
    expect(prompt).not.toContain("要求1\n");
    expect(prompt).toContain("（前面还有 2 条，略）");
    expect(prompt).toContain(`6. ${"长".repeat(200)}…`);
  });

  it("没有用户要求时返回 null", () => {
    expect(buildMakePluginPrompt("空", [assistant("a", "你好")])).toBeNull();
  });
});
