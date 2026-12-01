import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { LessonStatus } from "./lessons-recall.js";

/**
 * 经验文件的写入端 (20261130-buddy §6.5 / B3-4)。
 *
 * 读端是 `lessons-recall.ts` 的 `parseLesson`，它只认扁平 front matter：
 * `title` / `scope` / `trigger` / `status` / `source_sessions`。这里的序列化**必须**与之对齐，
 * 否则召回与周报都读不到（详见与 recall 的约定）：
 * - 键名区分大小写，`source_sessions` 用 snake_case；
 * - 列表只写成行内 `[a, b]`，元素是扁平的字符串 sessionId（不能是 `- id: xxx` 这种嵌套对象）；
 * - `title` / `trigger` / `scope` 的值不能以方括号开头，否则会被当数组；
 * - 正文必须在第二个 `---` 之后，且非空，否则 `parseLesson` 返回 undefined。
 *
 * 另外维护 `<appData>/evolution/lessons-index.json`：记录我们**写入时**的 sha256。
 * 文件被用户改过（现状 hash ≠ 写入时 hash）就视为 `user_edited`，蒸馏不再覆盖（§6.7）。
 */
export const LESSON_MAX_BYTES = 64_000;
const LESSON_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;

export interface LessonInput {
  id: string;
  title: string;
  scope: string;
  trigger?: string;
  status: LessonStatus;
  sourceSessions: string[];
  body: string;
  /** Extra keys the recall path ignores; kept for the evolution center. */
  stats?: Record<string, number>;
}

const single = (value: string, fallback = "") => value.replace(/[\r\n]+/g, " ").trim().slice(0, 200) || fallback;
/** Front-matter scalars must not look like a list (`[...]`) or carry a leading quote run. */
const scalar = (value: string, fallback = "") => {
  const text = single(value, fallback);
  return text.startsWith("[") ? `"${text}"` : text;
};
const sessionId = (value: string) => value.replace(/[\s[\],]+/g, "_").slice(0, 256);

export function isValidLessonId(id: string): boolean {
  return LESSON_ID.test(id) && !id.startsWith(".");
}

/** Serialize a lesson into the exact shape `parseLesson` reads back. */
export function serializeLesson(input: LessonInput): string {
  if (!isValidLessonId(input.id)) throw Error(`evolution_invalid_lesson_id: ${input.id}`);
  const sessions = [...new Set(input.sourceSessions.map(sessionId).filter(Boolean))].slice(0, 32);
  if (!sessions.length) throw Error("evolution_lesson_without_source: 每条经验至少要有一个来源会话");
  const body = input.body.trim();
  if (!body) throw Error("evolution_empty_lesson: 经验正文不能为空");
  const lines = [
    "---",
    `title: ${scalar(input.title, input.id)}`,
    `scope: ${scalar(input.scope, "global")}`,
    `trigger: ${scalar(input.trigger ?? "")}`,
    `status: ${input.status}`,
    `source_sessions: [${sessions.join(", ")}]`,
  ];
  if (input.stats && Object.keys(input.stats).length) {
    const stats = Object.entries(input.stats)
      .filter(([, v]) => typeof v === "number" && Number.isFinite(v))
      .slice(0, 16)
      .map(([k, v]) => `${k.replace(/[^\w-]/g, "")}=${v}`)
      .join(" ");
    if (stats) lines.push(`stats: ${stats}`);
  }
  lines.push("---", "", body, "");
  const text = lines.join("\n");
  if (Buffer.byteLength(text, "utf8") > LESSON_MAX_BYTES) throw Error("evolution_lesson_too_long: 经验文件超过 64KB");
  return text;
}

export const lessonsDirOf = (appData: string) => join(appData, "evolution", "lessons");
export const lessonFileOf = (appData: string, id: string) => join(lessonsDirOf(appData), `${id}.md`);

export async function writeLesson(appData: string, input: LessonInput): Promise<{ path: string; sha256: string }> {
  const text = serializeLesson(input);
  const dir = lessonsDirOf(appData);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = lessonFileOf(appData, input.id);
  await writeFile(file, text, { mode: 0o600 });
  const sha256 = createHash("sha256").update(text).digest("hex");
  await rememberWrite(appData, input.id, sha256);
  return { path: file, sha256 };
}

/** Write exact text back (revert): byte-for-byte restore, index hash follows the restored content. */
export async function writeLessonRaw(appData: string, id: string, text: string): Promise<void> {
  if (!isValidLessonId(id)) throw Error(`evolution_invalid_lesson_id: ${id}`);
  if (Buffer.byteLength(text, "utf8") > LESSON_MAX_BYTES) throw Error("evolution_lesson_too_long: 经验文件超过 64KB");
  const dir = lessonsDirOf(appData);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(lessonFileOf(appData, id), text, { mode: 0o600 });
  await rememberWrite(appData, id, createHash("sha256").update(text).digest("hex"));
}

export async function readLesson(appData: string, id: string): Promise<string | undefined> {
  try {
    return await readFile(lessonFileOf(appData, id), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function deleteLesson(appData: string, id: string): Promise<boolean> {
  try {
    await rm(lessonFileOf(appData, id), { force: true });
    await rememberWrite(appData, id, undefined);
    return true;
  } catch {
    return false;
  }
}

/** Whether the on-disk lesson differs from what we last wrote (the user edited it). */
export async function lessonUserEdited(appData: string, id: string): Promise<boolean> {
  const wrote = (await readWrites(appData))[id];
  if (!wrote) return false;
  try {
    const current = createHash("sha256").update(await readFile(lessonFileOf(appData, id))).digest("hex");
    return current !== wrote;
  } catch {
    return false;
  }
}

/** All lesson ids on disk (excludes hidden files), newest mtime first. */
export async function listLessonFiles(appData: string): Promise<string[]> {
  try {
    const names = (await readdir(lessonsDirOf(appData))).filter((n) => n.endsWith(".md") && !n.startsWith("."));
    const rows = await Promise.all(
      names.map(async (name) => {
        const id = name.slice(0, -3);
        try {
          return { id, mtime: (await stat(join(lessonsDirOf(appData), name))).mtimeMs };
        } catch {
          return { id, mtime: 0 };
        }
      }),
    );
    return rows.sort((a, b) => b.mtime - a.mtime || a.id.localeCompare(b.id)).map((r) => r.id);
  } catch {
    return [];
  }
}

// ---------- index of what we wrote ----------

interface LessonIndex {
  schemaVersion: 1;
  lessons: Record<string, string>;
}

const indexPath = (appData: string) => join(appData, "evolution", "lessons-index.json");

async function readWrites(appData: string): Promise<Record<string, string>> {
  try {
    const value = JSON.parse(await readFile(indexPath(appData), "utf8")) as Partial<LessonIndex>;
    if (value?.schemaVersion === 1 && value.lessons && typeof value.lessons === "object") {
      const out: Record<string, string> = {};
      for (const [id, hash] of Object.entries(value.lessons)) if (typeof hash === "string") out[id] = hash;
      return out;
    }
  } catch {
    /* first run / corrupt: treat as empty */
  }
  return {};
}

async function rememberWrite(appData: string, id: string, sha256: string | undefined): Promise<void> {
  const lessons = await readWrites(appData);
  if (sha256) lessons[id] = sha256;
  else delete lessons[id];
  const file = indexPath(appData);
  await mkdir(join(appData, "evolution"), { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify({ schemaVersion: 1, lessons } satisfies LessonIndex, null, 2), { mode: 0o600 });
}
