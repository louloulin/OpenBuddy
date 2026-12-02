// 插件工作室 (20261130-buddy B2-6)、推荐「不再推荐」(B2-8)、发现页 (B4-4)、MCP 反向暴露 (B4-6)。
import type { PluginStudioDraft, PluginStudioDraftSummary, PluginStudioFile, PluginStudioTemplate } from "@openbuddy/protocol/plugin-studio";
import type { DiscoverFeed, McpExposeStatus, RecommendKind } from "@openbuddy/protocol/discover";
import { invoke } from "../ipc";

export type { PluginStudioDraft, PluginStudioDraftSummary, PluginStudioFile, PluginStudioTemplate, DiscoverFeed, McpExposeStatus, RecommendKind };

export interface PluginDraftValidation {
  ok: boolean;
  path: string;
  manifest?: { name: string; version?: string; description?: string } & Record<string, unknown>;
  errors: Array<{ file?: string; message: string }>;
  warnings: Array<{ file?: string; message: string }>;
  findings: Array<{ file: string; line: number; rule: string; severity: "block" | "warn"; excerpt: string }>;
  executable: { mcpServers: string[]; hookCount: number; extensions: string[] };
  needsTrust: boolean;
}

/** Drafts under `<appData>/plugins/drafts/`. */
export async function pluginDraftsList(): Promise<PluginStudioDraftSummary[]> {
  return (await invoke<{ drafts: PluginStudioDraftSummary[] }>("plugin_drafts_list")).drafts;
}

/** 开发者面板：从模板脚手架一个新草稿（只写 `<appData>/plugins/drafts/`）。 */
export async function pluginDraftCreate(input: {
  name: string;
  template: PluginStudioTemplate;
  description?: string;
  overwrite?: boolean;
}): Promise<PluginStudioDraftSummary> {
  return invoke<PluginStudioDraftSummary>("plugin_draft_create", input);
}

/** One draft with its file tree; `draft` is the plugin id or the absolute draft path. */
export async function pluginDraftGet(draft: string): Promise<PluginStudioDraft> {
  return invoke<PluginStudioDraft>("plugin_draft_get", { draft });
}

export async function pluginDraftRead(draft: string, path: string): Promise<PluginStudioFile> {
  return invoke<PluginStudioFile>("plugin_draft_read", { draft, path });
}

export async function pluginDraftWrite(draft: string, path: string, content: string): Promise<{ path: string; size: number; draft: PluginStudioDraftSummary }> {
  return invoke("plugin_draft_write", { draft, path, content });
}

export async function pluginDraftValidate(draft: string): Promise<PluginDraftValidation> {
  return invoke<PluginDraftValidation>("plugin_draft_validate", { draft });
}

/** 「不再推荐」: never recommend `<kind>:<id>` again. */
export async function recommendDismiss(kind: RecommendKind, id: string): Promise<{ dismissed: string[] }> {
  return invoke<{ dismissed: string[] }>("recommend_dismiss", { kind, id });
}

/** 发现页数据：进化周报（有数据时）+ 精选工作流 + 本机常用。 */
export async function discoverFeed(days?: number): Promise<DiscoverFeed> {
  return invoke<DiscoverFeed>("discover_feed", days ? { days } : {});
}

export async function mcpExposeGet(): Promise<McpExposeStatus> {
  return invoke<McpExposeStatus>("mcp_expose_get");
}

export async function mcpExposeSet(enabled: boolean): Promise<McpExposeStatus> {
  return invoke<McpExposeStatus>("mcp_expose_set", { enabled });
}
