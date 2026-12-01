import { PROFILE_MAX_CHARS, PROFILE_SECTIONS, type MemoryProfile } from "@openbuddy/protocol/evolution";
import type { MemoryImportSource, ProfileSection } from "@openbuddy/protocol/memory-import";
import { redactText } from "../support/logger.js";

/**
 * 记忆导入 (20261130-buddy B3-8)：提示词法。用户把提示词粘到对方产品里执行，对方按画像四段
 * 输出它记得的内容，用户再把输出粘回来。这里只做解析与合并，不联网、不调模型。
 *
 * 保存门禁（§6.4）：含密钥/令牌、邮箱、本机路径的行直接丢弃；同义条目按规范化文本去重；
 * 合并后画像超过 1,500 字时，从每段最早的条目开始裁掉。
 */
const PRODUCT: Record<MemoryImportSource, string> = {
  chatgpt: "ChatGPT",
  claude: "Claude",
  workbuddy: "WorkBuddy",
};

const WHERE: Record<MemoryImportSource, string> = {
  chatgpt: "你保存的记忆（Memory）、自定义指令和我们过往对话",
  claude: "你的记忆、项目说明和我们过往的对话",
  workbuddy: "你的用户画像、记忆和我们过往的任务",
};

/** The prompt the user runs in the other product. */
export function importPrompt(source: MemoryImportSource): string {
  return [
    `我要把你对我的了解迁移到另一个助手里。请根据${WHERE[source]}，整理出你所知道的关于我的长期信息，严格按下面的 Markdown 格式输出，放在一个代码块里：`,
    "",
    "```markdown",
    ...PROFILE_SECTIONS.flatMap((name) => [`## ${name}`, `- ${HINTS[name]}`, ""]),
    "```",
    "",
    "要求：",
    "- 每段 3–8 条，每条一句话，用第三人称写（如「用户是…」「偏好…」）。",
    "- 只写长期有用的信息，不写一次性的任务细节。",
    "- 不要包含任何密码、密钥、令牌、身份证号、银行卡号、邮箱、电话、住址或文件路径。",
    "- 没有把握的内容不要编造；某一段没有内容就写「- 无」。",
    `- 不要加任何解释，只输出代码块。（来源：${PRODUCT[source]}）`,
  ].join("\n");
}

const HINTS: Record<ProfileSection, string> = {
  工作背景: "职业、所在行业、团队与职责、常用的工具和技术栈",
  偏好与习惯: "沟通风格、回复格式与语言偏好、工作习惯",
  当前关注: "最近持续在做的项目、目标或学习方向",
  近期动态: "最近一两个月发生的、对后续协作有影响的变化",
};

/** English and alternative headings other products tend to use. */
const ALIASES: Array<[RegExp, ProfileSection]> = [
  [/^(工作背景|职业背景|背景|基本信息|关于我|about me|work( background)?|background|professional|role|occupation)/i, "工作背景"],
  [/^(偏好与习惯|偏好|习惯|沟通风格|preferences?|habits?|style|communication)/i, "偏好与习惯"],
  [/^(当前关注|关注|目标|项目|current( focus)?|focus|goals?|projects?|interests?)/i, "当前关注"],
  [/^(近期动态|近期|最近|动态|recent( updates| activity)?|updates?|timeline)/i, "近期动态"],
];

const sectionOf = (heading: string): ProfileSection | undefined => {
  const clean = heading.replace(/[*_`#:：]/g, "").trim();
  return ALIASES.find(([re]) => re.test(clean))?.[1];
};

const EMPTY = /^(无|暂无|没有|n\/?a|none|-+)$/i;

/** Save gate: credentials, e-mails, local paths (logger redaction), phone / card / ID numbers, passwords. */
const SENSITIVE = [/(?<!\d)1[3-9]\d{9}(?!\d)/, /(?<!\d)\d{15,19}(?!\d)/, /\d{17}[\dXx]/, /(密码|口令|password|passwd|secret)\s*[:：=是为]/i];
export const sensitive = (line: string) => redactText(line) !== line || SENSITIVE.some((re) => re.test(line));

/** Parsed import: lines per section (bullet text without the marker). */
export type ImportedSections = Partial<Record<ProfileSection, string[]>> & { skipped?: number };

/**
 * Read the pasted export: Markdown headings (or `**标题**` lines / `标题：` lines) pick the section,
 * bullets and plain lines become entries. Lines before any recognised heading go to 偏好与习惯
 * (ChatGPT's memory list is mostly preferences).
 */
export function parseImport(text: string): ImportedSections {
  const out: ImportedSections = {};
  let skipped = 0;
  let current: ProfileSection | undefined;
  const body = text.replace(/```[a-z]*\s*\n?/gi, "\n");
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const heading = /^#{1,6}\s+(.+)$/.exec(line) ?? /^\*\*(.+?)\*\*[:：]?$/.exec(line) ?? /^([^-*•\d].{0,15})[:：]$/.exec(line);
    if (heading) {
      const section = sectionOf(heading[1]);
      if (section) {
        current = section;
        continue;
      }
      if (/^#/.test(line)) continue; // an unrelated heading
    }
    const item = line.replace(/^([-*•]|\d+[.)、])\s*/, "").replace(/\s+/g, " ").trim();
    if (!item || EMPTY.test(item)) continue;
    if (item.length > 300 || sensitive(item)) {
      skipped++;
      continue;
    }
    (out[current ?? "偏好与习惯"] ??= []).push(item);
  }
  out.skipped = skipped;
  return out;
}

const norm = (value: string) => value.replace(/^[-*•]\s*/, "").replace(/[\s，。,.;；!！]+/g, "").toLowerCase();
const bulletsOf = (text: string) => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => l.replace(/^[-*•]\s*/, ""));

/** Merge parsed sections into the current profile and render `profile.md`. */
export function mergeImport(
  current: MemoryProfile["sections"],
  imported: ImportedSections,
  mode: "merge" | "replace",
): { content: string; updated: ProfileSection[]; skipped: number } {
  let skipped = imported.skipped ?? 0;
  const next = {} as Record<ProfileSection, string[]>;
  const updated: ProfileSection[] = [];
  for (const name of PROFILE_SECTIONS) {
    const old = bulletsOf(current[name] ?? "");
    const incoming = imported[name] ?? [];
    if (!incoming.length) {
      next[name] = old;
      continue;
    }
    const base = mode === "replace" ? [] : old;
    const seen = new Set(base.map(norm));
    const merged = [...base];
    for (const item of incoming) {
      const key = norm(item);
      if (!key || seen.has(key)) {
        skipped++;
        continue;
      }
      seen.add(key);
      merged.push(item);
    }
    next[name] = merged;
    if (merged.join("\n") !== old.join("\n")) updated.push(name);
  }
  // 预算：超出 1,500 字时，从最长的段里裁掉最早的条目（新导入的在后面，优先保留）。
  const size = () => render(next).length;
  while (size() > PROFILE_MAX_CHARS) {
    const longest = PROFILE_SECTIONS.reduce((a, b) => (next[b].join("").length > next[a].join("").length ? b : a));
    if (!next[longest].length) break;
    next[longest].shift();
    skipped++;
  }
  return { content: render(next), updated, skipped };
}

function render(sections: Record<ProfileSection, string[]>): string {
  return `${PROFILE_SECTIONS.map((name) => [`## ${name}`, ...sections[name].map((item) => `- ${item}`)].join("\n")).join("\n\n")}\n`;
}
