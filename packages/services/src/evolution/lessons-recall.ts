import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

/**
 * 经验召回 (20261130-buddy §6.5 / B3-3)：每回合按首条用户消息 + 当前专家/技能，从
 * `<appData>/evolution/lessons/<id>.md` 里挑 BM25 最相关的 active 经验，总预算 2,000 字。
 *
 * 只读：经验由蒸馏任务（B3-4）写入。front matter 只解析扁平的 `key: value` 与 `key: [a, b]`
 * / `- item` 列表，未知字段忽略。检索后端是主线自研（决策 D-3 退到 (b)），思路借鉴
 * `vendor/upup/packages/memory` 的关键词检索：中文按单字 + 相邻二字切词，英文按单词。
 */
export const LESSONS_INJECT_CHARS = 2_000;
const MAX_LESSON_FILES = 1_000;
const MAX_LESSON_BYTES = 64_000;
const TOP_K = 8;

export type LessonStatus = "candidate" | "active" | "retired";

export interface Lesson {
  id: string;
  title: string;
  /** `global` / `workspace` / `skill:<id>` / `expert:<id>`. */
  scope: string;
  trigger: string;
  status: LessonStatus;
  sourceSessions: string[];
  body: string;
}

export interface LessonQuery {
  /** First user message of the run. */
  text: string;
  expertId?: string;
  skills?: string[];
  /** Whether the run is inside a trusted workspace (workspace-scoped lessons only apply there). */
  workspace?: boolean;
}

export interface LessonRecall {
  text: string;
  ids: string[];
}

export const lessonsDir = (appDir: string) => join(appDir, "evolution", "lessons");

/** Parse one lesson file; undefined when it has no usable body. */
export function parseLesson(id: string, raw: string): Lesson | undefined {
  let meta: Record<string, string | string[]> = {};
  let body = raw;
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
  if (fm) {
    meta = frontMatter(fm[1]);
    body = raw.slice(fm[0].length);
  }
  body = body.trim();
  if (!body) return undefined;
  const str = (key: string) => (typeof meta[key] === "string" ? (meta[key] as string) : "");
  const arr = (key: string) => (Array.isArray(meta[key]) ? (meta[key] as string[]) : str(key) ? [str(key)] : []);
  const status = str("status");
  return {
    id,
    title: str("title") || firstLine(body),
    scope: str("scope") || "global",
    trigger: str("trigger"),
    status: status === "active" || status === "retired" ? status : "candidate",
    sourceSessions: arr("source_sessions"),
    body,
  };
}

function firstLine(body: string) {
  return body.split(/\r?\n/).find((l) => l.trim())?.replace(/^#+\s*/, "").trim().slice(0, 80) ?? "";
}

const unquote = (value: string) => value.trim().replace(/^(["'])([\s\S]*)\1$/, "$2");

function frontMatter(source: string): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  let listKey: string | undefined;
  for (const line of source.split(/\r?\n/)) {
    const item = /^\s+-\s+(.*)$/.exec(line) ?? (listKey ? /^-\s+(.*)$/.exec(line) : null);
    if (item && listKey) {
      (out[listKey] as string[]).push(unquote(item[1]));
      continue;
    }
    const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (!kv) {
      listKey = undefined;
      continue;
    }
    const [, key, value] = kv;
    if (!value.trim()) {
      out[key] = [];
      listKey = key;
    } else if (/^\[.*\]$/.test(value.trim())) {
      out[key] = value.trim().slice(1, -1).split(",").map(unquote).filter(Boolean);
      listKey = undefined;
    } else {
      out[key] = unquote(value);
      listKey = undefined;
    }
  }
  return out;
}

export async function loadLessons(appDir: string): Promise<Lesson[]> {
  const dir = lessonsDir(appDir);
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith(".md") && !n.startsWith(".")).sort().slice(0, MAX_LESSON_FILES);
  } catch {
    return [];
  }
  const out: Lesson[] = [];
  for (const name of names) {
    try {
      const raw = await readFile(join(dir, name), "utf8");
      if (raw.length > MAX_LESSON_BYTES) continue;
      const lesson = parseLesson(name.slice(0, -3), raw);
      if (lesson) out.push(lesson);
    } catch {
      /* unreadable: skip */
    }
  }
  return out;
}

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;

/** Lower-cased tokens: latin words / numbers, CJK single chars and adjacent bigrams. */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const run of text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []) {
    let latin = "";
    let prev = "";
    for (const ch of run) {
      if (CJK.test(ch)) {
        if (latin) out.push(latin), (latin = "");
        out.push(ch);
        if (prev) out.push(prev + ch);
        prev = ch;
      } else {
        latin += ch;
        prev = "";
      }
    }
    if (latin) out.push(latin);
  }
  return out;
}

/** Okapi BM25 over title + trigger + body; returns lessons with a positive score, best first. */
export function rankLessons(lessons: Lesson[], query: string, k1 = 1.2, b = 0.75): Array<{ lesson: Lesson; score: number }> {
  const q = [...new Set(tokenize(query))];
  if (!q.length || !lessons.length) return [];
  const docs = lessons.map((lesson) => {
    const tokens = tokenize(`${lesson.title} ${lesson.trigger} ${lesson.trigger} ${lesson.body}`);
    const tf = new Map<string, number>();
    for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
    return { lesson, tf, len: tokens.length };
  });
  const avg = docs.reduce((s, d) => s + d.len, 0) / docs.length || 1;
  const df = new Map<string, number>();
  for (const term of q) df.set(term, docs.filter((d) => d.tf.has(term)).length);
  const N = docs.length;
  return docs
    .map(({ lesson, tf, len }) => {
      let score = 0;
      for (const term of q) {
        const f = tf.get(term);
        if (!f) continue;
        const n = df.get(term) ?? 0;
        const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
        score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * len) / avg)));
      }
      return { lesson, score };
    })
    .filter((r) => r.score > 0)
    .sort((a, b2) => b2.score - a.score || a.lesson.id.localeCompare(b2.lesson.id));
}

/** Whether a lesson's scope applies to this run, and how strongly (higher = more specific). */
function scopeWeight(scope: string, query: LessonQuery): number | undefined {
  if (scope === "global") return 0;
  if (scope === "workspace") return query.workspace ? 1 : undefined;
  if (scope.startsWith("expert:")) return query.expertId && scope.slice(7) === query.expertId ? 2 : undefined;
  if (scope.startsWith("skill:")) return query.skills?.includes(scope.slice(6)) ? 2 : undefined;
  return undefined;
}

/**
 * Pick the lessons for this run: active only, scope must apply; scope-matched (expert / skill)
 * lessons first, then by BM25. Specific-scope lessons are injected even without a keyword hit.
 */
export function selectLessons(lessons: Lesson[], query: LessonQuery, budget = LESSONS_INJECT_CHARS): LessonRecall | undefined {
  const usable = lessons.filter((l) => l.status === "active" && scopeWeight(l.scope, query) !== undefined);
  if (!usable.length) return undefined;
  const scores = new Map(rankLessons(usable, query.text).map((r) => [r.lesson.id, r.score]));
  const picked = usable
    .map((lesson) => ({ lesson, weight: scopeWeight(lesson.scope, query)!, score: scores.get(lesson.id) ?? 0 }))
    .filter((r) => r.score > 0 || r.weight >= 2)
    .sort((a, b) => b.weight - a.weight || b.score - a.score || a.lesson.id.localeCompare(b.lesson.id))
    .slice(0, TOP_K);
  const lines: string[] = [];
  const ids: string[] = [];
  let used = 0;
  for (const { lesson } of picked) {
    const body = lesson.body.replace(/\s+/g, " ").trim();
    const line = `- **${lesson.title}**${lesson.trigger ? `（适用：${lesson.trigger}）` : ""}：${body}`;
    const room = budget - used;
    if (room < 40) break;
    const text = line.length > room ? `${line.slice(0, room - 1)}…` : line;
    lines.push(text);
    used += text.length + 1;
    ids.push(lesson.id);
  }
  if (!ids.length) return undefined;
  return { text: ["### 相关经验", "以下是从过去的任务中总结、用户确认过的经验，适用时参考：", ...lines].join("\n"), ids };
}

export async function recallLessons(appDir: string, query: LessonQuery, budget = LESSONS_INJECT_CHARS): Promise<LessonRecall | undefined> {
  return selectLessons(await loadLessons(appDir), query, budget);
}
