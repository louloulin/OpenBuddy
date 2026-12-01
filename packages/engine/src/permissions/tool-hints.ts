/**
 * 工具注解进权限 (20261130-buddy B1-9 §7.1.5)：MCP 工具的 `readOnlyHint` / `destructiveHint`
 * 由服务器作者声明、未经核实。插件运行时扩展在会话开始和每回合开始时从 `pi.getAllTools()`
 * 记下当前会话的注解，权限门据此决定：只读免询问（与内置只读工具同等，仅 auto 模式），
 * 破坏性必询问（允许规则、本会话允许、完全访问模式都不放行；拒绝规则与自动化完全访问照常生效）。
 */
export interface ToolHint {
  readOnly?: boolean;
  destructive?: boolean;
}

interface AnnotatedTool {
  name: string;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
}

const bySession = new Map<string, Map<string, ToolHint>>();

/** Replace the hints known for a session with those of its current tool set. */
export function recordToolHints(sessionId: string, tools: readonly AnnotatedTool[]): void {
  const hints = new Map<string, ToolHint>();
  for (const tool of tools) {
    const annotations = tool.annotations;
    if (!annotations) continue;
    const hint: ToolHint = {};
    if (annotations.readOnlyHint === true) hint.readOnly = true;
    // MCP: destructiveHint is meaningful only when the tool is not read-only.
    else if (annotations.destructiveHint === true) hint.destructive = true;
    if (hint.readOnly || hint.destructive) hints.set(tool.name, hint);
  }
  if (hints.size) bySession.set(sessionId, hints);
  else bySession.delete(sessionId);
}

export function toolHint(sessionId: string, toolName: string): ToolHint | undefined {
  return bySession.get(sessionId)?.get(toolName);
}

export function clearToolHints(sessionId?: string): void {
  if (sessionId === undefined) bySession.clear();
  else bySession.delete(sessionId);
}
