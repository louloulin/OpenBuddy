import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { EngineContext } from "../engine-context.js";
import { search } from "../session-catalog.js";

/**
 * 会话检索 (20261130-buddy §6.5 / B3-3): `ob_conversation_search` lets the model find an earlier
 * conversation ("上周我们讨论的 XX 方案") in the saved sessions and answer with its id, title, an
 * excerpt and when it happened. It reuses the session full-text index (session-search.ts); it reads
 * nothing outside the user's own session files and never writes.
 */
export const CONVERSATION_SEARCH_TOOL = "ob_conversation_search";

export const CONVERSATION_SEARCH_PARAMETERS = {
  type: "object",
  properties: {
    query: { type: "string", description: "Keywords from the earlier conversation, separated by spaces, e.g. `定价 方案`. Relative dates such as 上周 / 昨天 / 最近3天 are understood and turned into a time filter." },
    days: { type: "number", description: "Optional: only conversations updated within this many days." },
    limit: { type: "number", description: "Optional: at most this many results (default 5, max 10)." },
  },
  required: ["query"],
  additionalProperties: false,
} as unknown as ToolDefinition["parameters"];

export const CONVERSATION_SEARCH_DESCRIPTION = [
  "Search the user's earlier conversations (all saved tasks) by keywords and return each match's sessionId, title, a short excerpt and when it was last updated.",
  "Use it when the user refers to something discussed before (e.g. 上周我们讨论的定价方案) instead of guessing; quote the excerpt and the date, and mention the sessionId so the user can open it.",
].join(" ");

export interface ConversationHit {
  sessionId: string;
  title: string;
  snippet: string;
  updatedAt: string;
}

export interface ConversationSearchInput {
  query: string;
  days?: number;
  limit?: number;
  /** The calling session: never returned as its own match. */
  excludeSessionId?: string;
  /** Clock for tests. */
  now?: number;
}

const DAY = 86_400_000;
const TIME_WORDS: Array<[RegExp, (m: RegExpExecArray) => number]> = [
  [/(?:最近|近)\s*(\d{1,3})\s*天/u, (m) => Number(m[1]) + 1],
  [/(\d{1,3})\s*天(?:前|之前|以前)/u, (m) => Number(m[1]) + 2],
  [/上上周/u, () => 21],
  [/上周|上星期|上个星期|上礼拜/u, () => 14],
  [/这周|本周|这星期|这个星期/u, () => 7],
  [/前几天|这几天/u, () => 7],
  [/上个月|上月/u, () => 62],
  [/这个月|本月/u, () => 31],
  [/前天/u, () => 3],
  [/昨天|昨晚/u, () => 2],
  [/今天|刚才|今早|上午|下午/u, () => 1],
  [/最近/u, () => 30],
];
const FILLERS = /我们|咱们|你和我|一起|之前|以前|讨论过?的?|聊过?的?|谈过?的?|说过?的?|提到过?的?|那个|那次|关于|的事情?|的话题|的内容|是什么|在哪/gu;

/** Split a natural-language query into search keywords and a time filter (days), if it names one. */
export function parseConversationQuery(query: string): { terms: string; days?: number } {
  let rest = query;
  let days: number | undefined;
  for (const [re, toDays] of TIME_WORDS) {
    const m = re.exec(rest);
    if (!m) continue;
    days ??= toDays(m);
    rest = rest.replace(re, " ");
  }
  rest = rest.replace(FILLERS, " ").replace(/[，。,.!?？！、:：;；"'“”‘’()（）]/gu, " ");
  return { terms: rest.replace(/\s+/g, " ").trim(), ...(days ? { days } : {}) };
}

/** Earlier conversations matching the query, best first; falls back to any-keyword matches. */
export async function searchConversations(engine: EngineContext, input: ConversationSearchInput): Promise<ConversationHit[]> {
  const parsed = parseConversationQuery(input.query);
  const days = Number.isFinite(input.days) && (input.days as number) > 0 ? Math.ceil(input.days as number) : parsed.days;
  const limit = Math.max(1, Math.min(Math.floor(input.limit ?? 5) || 5, 10));
  const since = days ? (input.now ?? Date.now()) - days * DAY : undefined;
  const keep = (hit: { sessionId: string; updatedAt: string }) =>
    hit.sessionId !== input.excludeSessionId && (since === undefined || Date.parse(hit.updatedAt) >= since);
  const terms = parsed.terms || input.query.trim();
  if (!terms) return [];
  let hits = (await search(engine, terms, { limit: 100 })).filter(keep);
  if (!hits.length) {
    // Every term must match in the index; a natural question rarely does, so rank by how many match.
    const words = [...new Set(terms.split(/\s+/).filter(Boolean))];
    if (words.length > 1) {
      const merged = new Map<string, (typeof hits)[number] & { score: number }>();
      for (const word of words) {
        for (const hit of (await search(engine, word, { limit: 100 })).filter(keep)) {
          const prev = merged.get(hit.sessionId);
          if (prev) prev.score += 10 + hit.rank;
          else merged.set(hit.sessionId, { ...hit, score: 10 + hit.rank });
        }
      }
      hits = [...merged.values()].sort((a, b) => b.score - a.score || b.updatedAt.localeCompare(a.updatedAt));
    }
  }
  return hits.slice(0, limit).map((h) => ({ sessionId: h.sessionId, title: h.title, snippet: h.snippet, updatedAt: h.updatedAt }));
}

/** The tool result text: one block per hit (date in local YYYY-MM-DD). */
export function formatConversationHits(hits: ConversationHit[]): string {
  if (!hits.length) return "没有找到相关的历史对话。可以换几个关键词再试。";
  return hits
    .map((h, i) => {
      const d = new Date(h.updatedAt);
      const date = Number.isNaN(d.getTime()) ? h.updatedAt : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      return `${i + 1}. ${h.title}（sessionId: ${h.sessionId}，${date}）\n   ${h.snippet}`;
    })
    .join("\n");
}
