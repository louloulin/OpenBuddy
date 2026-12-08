/**
 * 交付物五段式（20261206 §5.4 #3，对标 Grok Bot）。
 *
 * 投研交付物最容易混淆的是「哪些是事实、哪些是推断、哪些还没做」。这里把一份 Markdown
 * 交付物按固定五段解析出来：
 *   事实 / 假设 / 已执行 / 待批准 / 未解决
 * 工作台默认按段呈现，缺失的段明确标「未提供」，把可审计从日志升级为交付物形态。
 *
 * 解析是纯函数、不依赖渲染层：标题支持 `##` / `###` 等 ATX 形式与常见别名；
 * 只认出一段时不算结构化（避免把普通文档误判成交付物）。
 */

export type DeliverableKey = "facts" | "assumptions" | "executed" | "pending" | "open";

export interface DeliverableSection {
  key: DeliverableKey;
  title: string;
  /** 该段正文（保留子标题）；缺失时为空串。 */
  body: string;
  /** 原文里是否出现了这一段（即使内容为空）。 */
  present: boolean;
}

export interface DeliverableReport {
  sections: DeliverableSection[];
  /** 识别到的段数（0..5）。 */
  found: number;
  total: number;
  /** 至少识别到两段才按交付物分段呈现。 */
  hasStructure: boolean;
}

interface Label {
  key: DeliverableKey;
  title: string;
  aliases: string[];
}

const LABELS: Label[] = [
  { key: "facts", title: "事实", aliases: ["事实", "事实依据", "已知事实", "facts", "facts & evidence"] },
  { key: "assumptions", title: "假设", aliases: ["假设", "假设与推断", "推断", "assumptions", "assumption"] },
  { key: "executed", title: "已执行", aliases: ["已执行", "已完成", "执行记录", "executed", "done"] },
  { key: "pending", title: "待批准", aliases: ["待批准", "待确认", "待执行", "pending", "awaiting approval"] },
  { key: "open", title: "未解决", aliases: ["未解决", "待解决", "遗留问题", "风险与未决", "open questions", "unresolved"] },
];

const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

/** 归一化标题：去掉加粗/反引号、前导序号与空白。 */
function normalizeHeading(raw: string): string {
  return raw
    .replace(/[*`_]/g, "")
    .replace(/^[\s\d]+[.、．)）]\s*/, "")
    .replace(/^[\s一二三四五六七八九十]+[、.．]\s*/, "")
    .trim()
    .toLowerCase();
}

function matchKey(raw: string): DeliverableKey | undefined {
  const heading = normalizeHeading(raw);
  if (!heading) return undefined;
  for (const label of LABELS) {
    for (const alias of label.aliases) {
      const needle = alias.toLowerCase();
      if (heading === needle || heading.startsWith(needle)) return label.key;
    }
  }
  return undefined;
}

/** 解析一份 Markdown 交付物；始终返回固定顺序的五段，缺失段 body 为空。 */
export function parseDeliverable(markdown: string): DeliverableReport {
  const buckets = new Map<DeliverableKey, string[]>();
  const present = new Set<DeliverableKey>();
  let current: { key: DeliverableKey; level: number } | null = null;

  for (const line of markdown.split(/\r?\n/)) {
    const heading = HEADING.exec(line);
    if (heading) {
      const level = heading[1].length;
      const key = matchKey(heading[2]);
      if (key) {
        current = { key, level };
        present.add(key);
        if (!buckets.has(key)) buckets.set(key, []);
        continue;
      }
      // 同级/更高级的普通标题表示当前段结束；更低级子标题保留在正文里。
      if (current && level <= current.level) {
        current = null;
        continue;
      }
      if (current) buckets.get(current.key)?.push(line);
      continue;
    }
    if (current) buckets.get(current.key)?.push(line);
  }

  const sections: DeliverableSection[] = LABELS.map((label) => ({
    key: label.key,
    title: label.title,
    body: (buckets.get(label.key) ?? []).join("\n").trim(),
    present: present.has(label.key),
  }));

  return {
    sections,
    found: present.size,
    total: LABELS.length,
    hasStructure: present.size >= 2,
  };
}
