/**
 * 对话中推荐 (20261130-buddy §8.6, B2-8)、「发现」页 (B4-4) 与 MCP 反向暴露开关 (B4-6) 的线协议。
 *
 * - `recommend_dismiss`：推荐卡「不再推荐」，记下 `<kind>:<id>`，`ob_recommend` 之后不再推它。
 * - `discover_feed`：发现页数据；有进化数据时 `weekly` 非空，界面把它放在首卡。
 * - `mcp_expose_get` / `mcp_expose_set`：把已装插件的技能与命令经 stdio MCP 暴露给外部客户端，默认关闭。
 *
 * Pure TS: no node/DOM imports.
 */

export const RECOMMEND_KINDS = ["app", "connector", "skill", "expert", "plugin"] as const;
export type RecommendKind = (typeof RECOMMEND_KINDS)[number];

export const DISCOVER_COMMANDS = ["recommend_dismiss", "discover_feed", "mcp_expose_get", "mcp_expose_set"] as const;
export type DiscoverCommand = (typeof DISCOVER_COMMANDS)[number];
export const isDiscoverCommand = (value: string): value is DiscoverCommand => (DISCOVER_COMMANDS as readonly string[]).includes(value);

/** `<kind>:<id>`, the key stored in settings `dismissedRecommendations`. */
export const recommendKey = (kind: RecommendKind, id: string) => `${kind}:${id}`;

/** One card of `ob_recommend` (tool `details.recommendations`); the chat shows them one at a time. */
export interface Recommendation {
  kind: RecommendKind;
  /** App id, skill name, expert id, connector (MCP server) name, or `make` for 「做成插件」. */
  id: string;
  name: string;
  description?: string;
  /** What the card's main button does. */
  action: "switch" | "enable" | "use" | "connect" | "reauth" | "make_plugin";
  /** Words of the user's request that matched (shown as 「为什么推荐」). */
  matched: string[];
  /** Text placed in the composer for `use` / `make_plugin`. */
  prompt?: string;
}

export interface WeeklyReport {
  /** ISO dates, inclusive. */
  from: string;
  to: string;
  turns: number;
  feedbackUp: number;
  feedbackDown: number;
  /** Top skills / plugins / experts by turns that used them. */
  topSkills: Array<{ id: string; count: number }>;
  topPlugins: Array<{ id: string; count: number }>;
  topExperts: Array<{ id: string; count: number }>;
  /** Implicit signals (regenerate, abort, approval_denied, tool_failure, …) by kind. */
  implicit: Record<string, number>;
  /** Short items from nightly distillation (lessons learnt, rules proposed); empty until it runs. */
  highlights: Array<{ kind: string; title: string; detail?: string }>;
}

export interface FeaturedWorkflow {
  id: string;
  title: string;
  description: string;
  /** Text placed in the composer when the user picks it. */
  prompt: string;
}

export interface FrequentPractice {
  /** Skill / plugin / expert id. */
  id: string;
  kind: "skill" | "plugin" | "expert";
  count: number;
}

export interface DiscoverFeed {
  weekly?: WeeklyReport;
  featured: FeaturedWorkflow[];
  frequent: FrequentPractice[];
}

export interface McpExposeStatus {
  enabled: boolean;
  /** How an external client launches the stdio server (command + args + env), present when enabled. */
  launch?: { command: string; args: string[]; env?: Record<string, string> };
  /** Exposed tool names, e.g. `openbuddy_<plugin>__<skill>`. */
  tools: string[];
}

type Payload = Record<string, unknown>;
const fail = (key: string): never => {
  throw new Error(`invalid_payload: ${key}`);
};

export function discoverPayload(command: DiscoverCommand, payload: Payload) {
  if (command === "recommend_dismiss") {
    if (!(RECOMMEND_KINDS as readonly string[]).includes(String(payload.kind))) fail("kind");
    const id = payload.id;
    if (typeof id !== "string" || !id.trim() || id.length > 256 || id.includes("\0")) fail("id");
    return;
  }
  if (command === "discover_feed") {
    if (payload.days !== undefined && (typeof payload.days !== "number" || !Number.isInteger(payload.days) || payload.days < 1 || payload.days > 30)) fail("days");
    return;
  }
  if (command === "mcp_expose_set" && typeof payload.enabled !== "boolean") fail("enabled");
}
