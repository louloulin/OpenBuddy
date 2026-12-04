import type { ExtensionAPI, ExtensionFactory, ToolAnnotations, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { ComputerUsePort, ComputerUseResult } from "@openbuddy/protocol/computer-use";
import { computerUseInputSchema, parseComputerUseInput } from "@openbuddy/protocol/computer-use";

/**
 * 电脑操控内置工具 (20261204-cu)。原生能力来自导入的 `native/agent-desktop`，
 * 由桌面宿主经 `engine.computerUse` 端口提供；Web / 网关宿主没有端口，工具不会注册。
 *
 * - 工具名用 `ob_` 保留前缀，磁盘扩展无法冒名顶替。
 * - `alwaysConfirm` 注解让权限门在任何模式下都逐次询问（见 permissions/tool-hints.ts）。
 * - 入参在协议层校验：未知命令、宿主参数、输出路径与裸 ref 都在派发前被拒绝。
 */
export const COMPUTER_USE_TOOL = "ob_computer_use";

const PARAMETERS = computerUseInputSchema() as unknown as ToolDefinition["parameters"];
const ANNOTATIONS = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false, alwaysConfirm: true } as ToolAnnotations;

/** 工具结果必须带 `details`；这里只记命令名，便于界面与日志定位。 */
type ComputerUseDetails = { command: string };
function failure(command: string, message: string) {
  return { content: [{ type: "text" as const, text: message }], details: { command } satisfies ComputerUseDetails, isError: true };
}

export function createComputerUseExtension(port: ComputerUsePort | undefined): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    if (!port) return;
    pi.registerTool({
      name: COMPUTER_USE_TOOL,
      label: "电脑操控",
      description:
        "Observe and operate applications on this computer through the native desktop engine. " +
        "Observe first (snapshot with --app), then act on qualified refs copied from that snapshot (for example @s8f3k2p9:e8), then observe again to verify. " +
        "Refs belong to the snapshot that produced them; a bare ref is rejected. Every targeted command needs --app, --window-id or a qualified ref. " +
        "Applications must be authorized in Settings › Device connections, and every call is confirmed by the user on this machine.",
      promptSnippet: "Observe and operate authorized desktop applications through the native desktop engine",
      promptGuidelines: [
        "Call ob_computer_use with { command, args }: args is an argv array, never a shell string.",
        "Work in a loop: snapshot --app <name> -i, act on a ref from that snapshot, snapshot again to verify.",
        "Use batch for several known actions against one app; a batch stops at the first error and is never retried.",
        "Do not guess refs or coordinates. If the UI changed, take a new snapshot.",
      ],
      parameters: PARAMETERS,
      annotations: ANNOTATIONS,
      executionMode: "sequential",
      async execute(toolCallId, params, signal, _onUpdate, ctx) {
        let input;
        try {
          input = parseComputerUseInput(params);
        } catch (error) {
          return failure(String((params as { command?: unknown }).command ?? ""), `电脑操控参数无效：${error instanceof Error ? error.message : String(error)}`);
        }
        if (!port.isAvailable()) return failure(input.command, "电脑操控未启用或本机组件不可用。请在「设置 → 设备连接」中启用并授权应用。");
        const result = await port.execute(input, { sessionId: ctx.sessionManager.getSessionId(), toolCallId, signal });
        return { content: result.content, details: { command: input.command } satisfies ComputerUseDetails, ...(result.isError ? { isError: true } : {}) };
      },
    });
  };
}
