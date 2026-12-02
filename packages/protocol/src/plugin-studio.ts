/**
 * 插件工作室 (20261130-buddy §7.2 入口 C, B2-6) wire types and payload rules.
 *
 * Every command only touches `<appData>/plugins/drafts/<draft>/`. `draft` is a plugin id (or the
 * absolute draft path the draft card carries); `path` is relative to the draft. The host rejects
 * `..`, absolute paths and symlinks; this module only bounds the payload shape.
 *
 * Pure TS: no node/DOM imports.
 */

export const PLUGIN_STUDIO_COMMANDS = [
  "plugin_drafts_list", "plugin_draft_create", "plugin_draft_get", "plugin_draft_read", "plugin_draft_write", "plugin_draft_validate",
] as const;
export type PluginStudioCommand = (typeof PLUGIN_STUDIO_COMMANDS)[number];
export const isPluginStudioCommand = (value: string): value is PluginStudioCommand => (PLUGIN_STUDIO_COMMANDS as readonly string[]).includes(value);

/**
 * 开发者面板可选模板，与 `packages/services/src/plugins/templates.ts` 的 `PLUGIN_TEMPLATES` 一一对应。
 * 协议不依赖 services，这里只保留 id 白名单；服务端 scaffold 会再次校验。
 */
export const PLUGIN_STUDIO_TEMPLATES = ["blank", "skill", "expert", "team", "connector", "command", "workflow", "app", "assistant"] as const;
export type PluginStudioTemplate = (typeof PLUGIN_STUDIO_TEMPLATES)[number];

export interface PluginStudioFileEntry {
  path: string;
  kind: "file" | "dir" | "symlink";
  size?: number;
}

export interface PluginStudioDraftSummary {
  id: string;
  name: string;
  version?: string;
  description?: string;
  path: string;
  updatedAt: string;
  fileCount: number;
}

export interface PluginStudioDraft extends PluginStudioDraftSummary {
  files: PluginStudioFileEntry[];
}

export interface PluginStudioFile {
  path: string;
  content: string;
  size: number;
  binary: boolean;
}

/** Same cap as Plugin Creator's per-file limit. */
export const PLUGIN_STUDIO_MAX_FILE_BYTES = 512 * 1024;

type Payload = Record<string, unknown>;
const fail = (key: string): never => {
  throw new Error(`invalid_payload: ${key}`);
};
const text = (value: unknown, key: string, max: number) => {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0")) fail(key);
};

export function pluginStudioPayload(command: PluginStudioCommand, payload: Payload) {
  if (command === "plugin_drafts_list") return;
  if (command === "plugin_draft_create") {
    text(payload.name, "name", 128);
    if (!PLUGIN_STUDIO_TEMPLATES.includes(payload.template as PluginStudioTemplate)) fail("template");
    if (payload.description !== undefined && payload.description !== null) {
      // 空描述允许（等价于未填），只限制类型与长度。
      if (typeof payload.description !== "string" || payload.description.length > 500 || payload.description.includes("\0")) fail("description");
    }
    if (payload.overwrite !== undefined && typeof payload.overwrite !== "boolean") fail("overwrite");
    return;
  }
  text(payload.draft, "draft", 4096);
  if (command === "plugin_draft_read" || command === "plugin_draft_write") {
    text(payload.path, "path", 512);
    const path = String(payload.path);
    if (path.includes("\\") || path.startsWith("/") || path.split("/").includes("..")) fail("path");
  }
  if (command === "plugin_draft_write" && (typeof payload.content !== "string" || payload.content.length > PLUGIN_STUDIO_MAX_FILE_BYTES)) fail("content");
}
