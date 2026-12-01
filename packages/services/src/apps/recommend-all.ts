import { recommendKey, type Recommendation, type RecommendKind } from "@openbuddy/protocol/discover";
import type { AppRecommendation } from "./recommend.js";

/**
 * 对话中推荐 `ob_recommend` 的挑选规则 (20261130-buddy §8.6, B2-8)。
 *
 * 输入都是本机真实存在的东西（已装应用的推荐结果、技能列表、专家列表、连接器列表），只做判别：
 * - 连接器只在**未连接**（停用 / 授权失效 / 插件未信任）时推，已连接的不推（模型本来就能用）；
 * - 技能只推停用的（启用的已经在模型手里）；专家按名称、简介命中推「换这位专家」；
 * - 用户说了「以后都 / 每次 / 固定流程 / 做成插件」之类，推一张「做成插件」；
 * - 用户点过「不再推荐」的（`<kind>:<id>`）永远不再出现；
 * - 没有关键词命中就不推，宁可不出卡。
 */
export const MAX_RECOMMENDATIONS_ALL = 5;
export const MAKE_PLUGIN_ID = "make";

export interface RecommendSources {
  apps?: AppRecommendation[];
  skills?: Array<{ name: string; displayName?: string; description?: string; enabled: boolean }>;
  experts?: Array<{ id: string; name: string; description?: string; category?: string }>;
  connectors?: Array<{ name: string; vendor?: string; enabled: boolean; needsAuth?: boolean; untrusted?: boolean }>;
  /** Current expert id (not recommended again). */
  currentExpertId?: string;
}

/** 常见连接器的中文叫法，用户说「查一下我的邮件」也能命中 gmail。 */
const CONNECTOR_WORDS: Record<string, string[]> = {
  github: ["github", "仓库", "pr", "issue", "代码仓"],
  gitlab: ["gitlab", "仓库", "merge request"],
  gmail: ["gmail", "邮件", "邮箱", "收件箱"],
  outlook: ["outlook", "邮件", "邮箱", "日程"],
  calendar: ["日历", "日程", "会议"],
  notion: ["notion", "笔记", "知识库"],
  slack: ["slack", "频道", "消息"],
  feishu: ["飞书", "lark", "多维表格", "云文档"],
  lark: ["飞书", "lark", "多维表格"],
  dingtalk: ["钉钉", "dingtalk"],
  wecom: ["企业微信", "企微"],
  jira: ["jira", "工单", "需求单"],
  linear: ["linear", "工单"],
  figma: ["figma", "设计稿"],
  drive: ["网盘", "云盘", "drive"],
  postgres: ["数据库", "sql", "postgres"],
  mysql: ["数据库", "sql", "mysql"],
  browser: ["浏览器", "网页", "打开网站"],
};

const MAKE_PLUGIN_WORDS = ["做成插件", "打包成插件", "以后都", "以后每次", "每次都", "固定流程", "每周都", "每天都", "重复做"];

const words = (text: string | undefined): string[] =>
  (text ?? "")
    .split(/[\s,，、。.;；:：/|·()（）【】"'“”_\-]+/)
    .map((word) => word.trim())
    .filter((word) => word.length >= 2 && word.length <= 12);

/** 「周报助手」去掉角色后缀剩「周报」：中文没有空格分词，靠这个让「做周报」命中专家。 */
const ROLE_SUFFIX = /(助手|专家|顾问|编辑|大师|分析师|工程师|老师|教练|助理)$/;
const core = (name: string | undefined): string | undefined => {
  const stripped = name?.trim().replace(ROLE_SUFFIX, "");
  return stripped && stripped.length >= 2 && stripped !== name ? stripped : undefined;
};

function hits(text: string, keywords: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  for (const word of keywords) {
    if (!word || word.length < 2) continue;
    if (text.includes(word.toLowerCase())) seen.add(word);
  }
  return [...seen].slice(0, 5);
}

function connectorKeywords(name: string, vendor?: string): string[] {
  const own = [name, vendor, ...words(name), ...words(vendor)];
  const lower = `${name} ${vendor ?? ""}`.toLowerCase();
  const extra = Object.entries(CONNECTOR_WORDS).flatMap(([key, list]) => (lower.includes(key) ? list : []));
  return [...own.filter((w): w is string => !!w), ...extra];
}

export function recommendAll(query: string, sources: RecommendSources, options: { dismissed?: string[]; max?: number } = {}): Recommendation[] {
  const text = query.trim().toLowerCase();
  if (!text) return [];
  const dismissed = new Set(options.dismissed ?? []);
  const out: Array<Recommendation & { score: number }> = [];
  const push = (kind: RecommendKind, item: Omit<Recommendation, "kind">, bonus = 0) => {
    if (dismissed.has(recommendKey(kind, item.id))) return;
    if (out.some((r) => r.kind === kind && r.id === item.id)) return;
    out.push({ kind, ...item, score: item.matched.length + bonus });
  };

  for (const connector of sources.connectors ?? []) {
    const unconnected = !connector.enabled || connector.needsAuth || connector.untrusted;
    if (!unconnected) continue;
    const matched = hits(text, connectorKeywords(connector.name, connector.vendor));
    if (!matched.length) continue;
    push(
      "connector",
      { id: connector.name, name: connector.vendor ?? connector.name, description: connector.needsAuth ? "授权已失效，重新授权后就能用" : "还没连接，连上后就能直接读取", action: connector.needsAuth ? "reauth" : "connect", matched },
      1,
    );
  }
  for (const app of sources.apps ?? []) {
    push("app", { id: app.appId, name: app.name, ...(app.tagline ? { description: app.tagline } : {}), action: app.enabled ? "switch" : "enable", matched: app.matched, ...(app.scene ? { prompt: app.scene.prompt } : {}) });
  }
  for (const skill of sources.skills ?? []) {
    if (skill.enabled) continue;
    const matched = hits(text, [skill.name, skill.displayName, ...words(skill.displayName), ...words(skill.description)]);
    if (!matched.length) continue;
    push("skill", { id: skill.name, name: skill.displayName ?? skill.name, ...(skill.description ? { description: skill.description } : {}), action: "enable", matched });
  }
  for (const expert of sources.experts ?? []) {
    if (expert.id === sources.currentExpertId) continue;
    const matched = hits(text, [expert.name, core(expert.name), expert.category, ...words(expert.name), ...words(expert.description)]);
    if (!matched.length) continue;
    push("expert", { id: expert.id, name: expert.name, ...(expert.description ? { description: expert.description } : {}), action: "use", matched });
  }
  const make = hits(text, MAKE_PLUGIN_WORDS);
  if (make.length) push("plugin", { id: MAKE_PLUGIN_ID, name: "做成插件", description: "把这次的做法存成插件，下次一句话就能用", action: "make_plugin", matched: make, prompt: "把刚才这套做法做成插件" });

  return out
    .sort((a, b) => b.score - a.score)
    .slice(0, options.max ?? MAX_RECOMMENDATIONS_ALL)
    .map(({ score: _score, ...item }) => item);
}
