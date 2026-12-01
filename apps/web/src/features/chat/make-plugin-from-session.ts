import type { ChatMessage } from "@openbuddy/chat-core/transcript";

/**
 * 做成插件 (20261130-buddy §7.2 入口 B / B2-5)：把当前会话整理成给 plugin-creator 的需求句。
 * 只取用户的要求、最后的结果摘录和用到的能力，不带内部工具名；结果预填到输入框，用户可改后再发。
 */
const MAX_REQUESTS = 6;
const MAX_REQUEST_CHARS = 200;
const MAX_RESULT_CHARS = 400;

/** 工具 kind → 用户能看懂的能力名；没列出的（含内部工具）不写进需求句。 */
const CAPABILITY: Record<string, string> = {
  read: "读写文件",
  write: "读写文件",
  edit: "读写文件",
  ls: "读写文件",
  find: "读写文件",
  grep: "读写文件",
  bash: "运行命令",
  web_search: "联网搜索",
  web_fetch: "读取网页",
};

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function textOf(message: ChatMessage): string {
  return message.parts
    .filter((part): part is Extract<typeof part, { kind: "text" }> => part.kind === "text")
    .map((part) => part.text)
    .join("\n")
    .trim();
}

/** 会话为空（没有任何用户要求）时返回 null。 */
export function buildMakePluginPrompt(title: string, messages: readonly ChatMessage[]): string | null {
  const requests = messages.filter((m) => m.role === "user").map(textOf).filter(Boolean);
  if (!requests.length) return null;

  const lastReply = [...messages].reverse().find((m) => m.role === "assistant" && textOf(m));
  const capabilities = new Set<string>();
  for (const m of messages) {
    for (const part of m.parts) {
      if (part.kind === "tool_call" && CAPABILITY[part.toolCall.kind]) capabilities.add(CAPABILITY[part.toolCall.kind]);
    }
  }

  const shown = requests.slice(-MAX_REQUESTS);
  const lines = [
    "把这个任务做成一个插件，以后能一键重复使用。",
    title.trim() ? `任务：${clip(title, 80)}` : "",
    "我提过的要求：",
    ...shown.map((r, i) => `${i + 1}. ${clip(r, MAX_REQUEST_CHARS)}`),
    requests.length > shown.length ? `（前面还有 ${requests.length - shown.length} 条，略）` : "",
    lastReply ? `最后的结果：${clip(textOf(lastReply), MAX_RESULT_CHARS)}` : "",
    capabilities.size ? `用到的能力：${[...capabilities].join("、")}` : "",
    "请先帮我定插件名称和要包含的部分，做好草稿后校验并试跑一次。",
  ];
  return lines.filter(Boolean).join("\n");
}
