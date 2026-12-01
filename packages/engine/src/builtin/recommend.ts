import type { ExtensionFactory, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { Recommendation } from "@openbuddy/protocol/discover";
import { appEnabled } from "@openbuddy/services/apps/catalog";
import { recommendApps } from "@openbuddy/services/apps/recommend";
import { recommendAll, type RecommendSources } from "@openbuddy/services/apps/recommend-all";
import type { EngineContext } from "../engine-context.js";

/**
 * 对话中推荐 (20261130-buddy §8.6, B2-8)。
 *
 * `ob_recommend` 只读：在本机已有的应用、技能（停用的）、专家、连接器（未连接 / 授权失效）里，
 * 按用户的说法挑几项，外加「做成插件」。结果放在 `details.recommendations`，聊天界面渲染成一次
 * 一张、可翻页、可「不再推荐」的卡片；不再推荐的项写进设置 `dismissedRecommendations`
 * （`<kind>:<id>`），以后不会再出现。
 */
export const RECOMMEND_TOOL = "ob_recommend";

const PARAMETERS = {
  type: "object",
  properties: {
    query: { type: "string", description: "The user's request, in the user's own words (e.g. 帮我查一下邮件里的报价)." },
  },
  required: ["query"],
  additionalProperties: false,
} as unknown as ToolDefinition["parameters"];

export interface RecommendDetails {
  query: string;
  recommendations: Recommendation[];
}

const safe = <T>(read: () => T, fallback: T): T => {
  try {
    return read();
  } catch {
    return fallback;
  }
};

/** Everything the picker looks at; each source fails soft so one broken store does not hide the rest. */
export async function collectRecommendSources(engine: EngineContext, cwd: string, query: string): Promise<RecommendSources> {
  const config = engine.settings.config.read();
  const { apps, packages } = safe(() => engine.appCatalog(cwd), { apps: [], packages: [] } as unknown as ReturnType<EngineContext["appCatalog"]>);
  const { ExpertStore } = await import("@openbuddy/services/agents/store");
  const store = new ExpertStore({ dir: engine.settings.dir, trusted: (value) => engine.trusted(value) });
  const currentExpertId = (config as { currentExpertId?: string }).currentExpertId;
  return {
    apps: safe(() => recommendApps(apps, query, { currentAppId: config.currentAppId, enabled: (app) => appEnabled(app, packages) }), []),
    skills: safe(() => engine.skills.list(cwd), []),
    experts: safe(() => store.catalog(cwd).experts, []),
    connectors: safe(() => engine.mcp.list(), []),
    ...(currentExpertId ? { currentExpertId } : {}),
  };
}

export function dismissedKeys(config: { dismissedRecommendations?: string[]; dismissedAppRecommendations?: string[] }): string[] {
  return [...(config.dismissedRecommendations ?? []), ...(config.dismissedAppRecommendations ?? []).map((id) => `app:${id}`)];
}

const KIND_LABEL: Record<Recommendation["kind"], string> = { app: "应用", connector: "连接器", skill: "技能", expert: "专家", plugin: "插件" };

export function createRecommendExtension({ engine, cwd }: { engine: EngineContext; cwd: string }): ExtensionFactory {
  return (pi) => {
    pi.registerTool({
      name: RECOMMEND_TOOL,
      label: "推荐",
      description:
        "Suggest what on this machine would help with the user's request: an installed app, a disabled skill, another expert, a connector that is not connected yet (or whose authorization expired), or saving the current workflow as a plugin. Read-only: it never enables, connects or switches anything; the user decides on the card shown in the chat.",
      promptSnippet: "Suggest an app / skill / expert / connector / make-a-plugin that fits the request (shown as a card the user can accept or dismiss)",
      promptGuidelines: [
        "Call ob_recommend at most once per task, when the request needs data or abilities you do not have right now (for example the user's mail while the mail connector is not connected), or when the user says they will repeat this workflow.",
        "Do not call it for general chat, and never call it again after the user dismissed a suggestion.",
      ],
      parameters: PARAMETERS,
      executionMode: "sequential",
      async execute(_toolCallId, params) {
        const query = typeof (params as { query?: unknown })?.query === "string" ? (params as { query: string }).query.trim() : "";
        const config = engine.settings.config.read() as { dismissedRecommendations?: string[]; dismissedAppRecommendations?: string[] };
        const recommendations = query ? recommendAll(query, await collectRecommendSources(engine, cwd, query), { dismissed: dismissedKeys(config) }) : [];
        const details: RecommendDetails = { query, recommendations };
        const text = recommendations.length
          ? `界面已经给用户展示推荐卡：${recommendations.map((r) => `${KIND_LABEL[r.kind]}「${r.name}」`).join("、")}。由用户决定是否采用；你继续用现有能力回答，不要假装已经连接、启用或切换。`
          : "没有合适的推荐；继续用现有能力完成任务。";
        return { content: [{ type: "text" as const, text }], details };
      },
    });
  };
}

/** Registered in `BUILTIN_EXTENSIONS` (builtin/index.ts). */
export const recommendBuiltin = {
  id: "recommend",
  label: "对话中推荐",
  description: "需要的连接器没连上、有更合适的技能或专家、或者这套做法值得存成插件时，在对话里推荐（只读；由用户在卡片上决定）",
  tools: [RECOMMEND_TOOL] as readonly string[],
  create: (ctx: { engine: EngineContext; sessionId: string; cwd: string }): ExtensionFactory => createRecommendExtension(ctx),
};
