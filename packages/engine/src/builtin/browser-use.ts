import type { ExtensionAPI, ExtensionFactory, ToolAnnotations, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { BrowserUsePort, BrowserUseResult } from "@openbuddy/protocol/browser-use";
import { browserUseInputSchema, parseBrowserUseInput } from "@openbuddy/protocol/browser-use";

/**
 * 浏览器操控内置工具 (20261206 BR-2)。能力来自用户 Chrome 里的 OpenBuddy 扩展，
 * 由桌面宿主经 `engine.browserUse` 端口提供；Web / 网关 / 手机宿主没有端口，工具不注册。
 *
 * - 工具名用 `ob_` 保留前缀，磁盘扩展无法冒名顶替。
 * - `alwaysConfirm` 注解让权限门在任何模式下都逐次询问（见 permissions/tool-hints.ts）。
 * - 入参在协议层校验：未知命令、未知字段、非 http(s) 导航目标都在派发前被拒绝。
 * - 模型只看到高层动作与稳定引用，看不到 CDP、native messaging 与扩展内部结构。
 */
export const BROWSER_USE_TOOL = "ob_browser_use";

const PARAMETERS = browserUseInputSchema() as unknown as ToolDefinition["parameters"];
const ANNOTATIONS = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, alwaysConfirm: true } as ToolAnnotations;

/** 工具结果必须带 `details`；这里只记命令名，便于界面与日志定位。 */
type BrowserUseDetails = { command: string };
function failure(command: string, message: string) {
  return { content: [{ type: "text" as const, text: message }], details: { command } satisfies BrowserUseDetails, isError: true };
}

export function createBrowserUseExtension(port: BrowserUsePort | undefined): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    if (!port) return;
    pi.registerTool({
      name: BROWSER_USE_TOOL,
      label: "浏览器操控",
      description:
        "Operate the user's Chrome through the OpenBuddy extension. " +
        "Work in a loop: navigate to a page, snapshot it, act on a ref copied from that snapshot, then snapshot again to verify. " +
        "Refs look like t12.f0.r4 and belong to the snapshot that produced them; a stale ref is rejected, take a new snapshot. " +
        "Claiming a tab the user already opened needs confirmation on this machine, and the page shows a visible overlay the user can stop at any time.",
      promptSnippet: "Operate the user's Chrome through the OpenBuddy browser extension",
      promptGuidelines: [
        "Call ob_browser_use with a single command plus its arguments.",
        "Sequence: navigate or claim, snapshot, act on a ref, snapshot again to verify.",
        "Never guess a ref. If the page changed, take a new snapshot.",
        "Use observe to read console, network or download events instead of guessing page state.",
      ],
      parameters: PARAMETERS,
      annotations: ANNOTATIONS,
      executionMode: "sequential",
      async execute(toolCallId, params, signal, _onUpdate, ctx) {
        let input;
        try {
          input = parseBrowserUseInput(params);
        } catch (error) {
          return failure(String((params as { command?: unknown }).command ?? ""), `浏览器操控参数无效：${error instanceof Error ? error.message : String(error)}`);
        }
        if (!port.isAvailable()) {
          const reason = port.unavailableReason?.();
          return failure(input.command, reason && reason.trim() ? reason : "浏览器扩展未连接。请在「设置 → 设备连接」中确认扩展已加载并已登记本机宿主。");
        }
        const result: BrowserUseResult = await port.execute(input, { sessionId: ctx.sessionManager.getSessionId(), toolCallId, signal });
        return { content: result.content, details: { command: input.command } satisfies BrowserUseDetails, ...(result.isError ? { isError: true } : {}) };
      },
    });
  };
}
