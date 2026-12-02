import { dirname } from "node:path";
import { RECOMMEND_KINDS, recommendKey, type RecommendKind } from "@openbuddy/protocol/discover";
import { PluginCreator } from "@openbuddy/services/plugins/creator";
import { PluginStudio } from "@openbuddy/services/plugins/studio";
import type { PluginTemplate } from "@openbuddy/services/plugins/templates";
import { buildExposeTools, writeExposeRuntime } from "@openbuddy/services/plugins/expose";
import { discoverFeed } from "@openbuddy/services/evolution/weekly";
import type { Handler, HostContext, HostModule } from "../module.js";

/**
 * `discover` module (20261130-buddy B2-6 / B2-8 / B4-4 / B4-6)。
 *
 * - 插件工作室：`plugin_drafts_list` / `plugin_draft_get` / `plugin_draft_read` / `plugin_draft_write` /
 *   `plugin_draft_validate`，只读写 `<appData>/plugins/drafts/<id>/`；`../`、绝对路径与符号链接由
 *   `PluginStudio` 拒绝（`plugin_path_outside_drafts`）。
 * - `recommend_dismiss`：推荐卡「不再推荐」，记 `<kind>:<id>` 到 `dismissedRecommendations`。
 * - `discover_feed`：发现页（进化周报 + 本机常用 + 精选工作流），只读。
 * - `mcp_expose_get` / `mcp_expose_set`：MCP 反向暴露开关，默认关闭。
 */
export function discoverModule(ctx: HostContext): HostModule {
  const studio = () => {
    const service = ctx.plugins();
    return new PluginStudio(new PluginCreator({ pluginsRoot: service.root, appData: ctx.settings.dir, service }));
  };
  const exposeStatus = () => {
    const service = ctx.plugins();
    const enabled = ctx.settings.config.read().mcpExposeEnabled === true;
    if (!enabled) return { enabled: false, tools: [] };
    const catalog = buildExposeTools(service);
    const tools = catalog.map((tool) => tool.name);
    try {
      // 运行脚本写到 `<appData>/mcp/`；外部 MCP 客户端用 launch 启动。
      const launch = writeExposeRuntime(dirname(ctx.settings.dir), catalog);
      return { enabled, launch, tools };
    } catch {
      return { enabled, tools };
    }
  };
  // Wire payload uses `draft` (protocol/plugin-studio); `id` is accepted for in-process callers.
  const draft = (p: Record<string, unknown>) => (p.draft ?? p.id) as string;
  const commands: Record<string, Handler> = {
    plugin_drafts_list: () => ({ drafts: studio().list() }),
    /** 开发者面板：从模板脚手架一个草稿（只写 drafts）。 */
    plugin_draft_create: (p) =>
      studio().create({
        template: String(p.template) as PluginTemplate,
        name: String(p.name),
        ...(typeof p.description === "string" && p.description ? { description: p.description } : {}),
        overwrite: p.overwrite === true,
      }),
    plugin_draft_get: (p) => studio().get(draft(p)),
    plugin_draft_read: (p) => studio().read(draft(p), p.path),
    plugin_draft_write: (p) => studio().write(draft(p), p.path, p.content),
    plugin_draft_validate: (p) => studio().validate(draft(p)),
    recommend_dismiss: (p) => {
      const kind = String(p.kind) as RecommendKind;
      if (!(RECOMMEND_KINDS as readonly string[]).includes(kind) || typeof p.id !== "string" || !p.id.trim()) throw Error("invalid_payload: kind/id");
      const key = recommendKey(kind, p.id.trim());
      ctx.update((config) => {
        config.dismissedRecommendations = [...new Set([...(config.dismissedRecommendations ?? []), key])];
        // 应用推荐沿用旧开关，保证 `ob_app_recommend` 也不再推它。
        if (kind === "app") config.dismissedAppRecommendations = [...new Set([...(config.dismissedAppRecommendations ?? []), p.id as string])];
      });
      return { dismissed: ctx.settings.config.read().dismissedRecommendations ?? [] };
    },
    discover_feed: (p) => discoverFeed(dirname(ctx.settings.dir), typeof p.days === "number" ? { days: p.days } : {}),
    mcp_expose_get: () => exposeStatus(),
    mcp_expose_set: (p) => {
      ctx.update((config) => {
        config.mcpExposeEnabled = p.enabled === true;
      });
      return exposeStatus();
    },
  };
  return { id: "discover", commands };
}
