/**
 * Skill patch 内容与紧凑 diff（从 creator.ts 拆出，控制单文件行数，20261130-buddy B0-5）。
 * 纯函数、无副作用，供 PluginCreator 的 patch / propose 复用。
 */

const fail = (code: string, message: string): never => {
  throw Error(`${code}: ${message}`);
};

/** Resolve the post-patch text from a whole-content or oldText→newText replacement. */
export function nextContent(
  before: string,
  patch: { file?: string; oldText?: string; newText?: string; content?: string },
): string {
  if (typeof patch.content === "string") return patch.content;
  if (typeof patch.oldText === "string" && typeof patch.newText === "string") {
    if (!patch.oldText) fail("skill_patch_invalid", "oldText 不能为空");
    const first = before.indexOf(patch.oldText);
    if (first < 0) fail("skill_patch_invalid", "文件里找不到 oldText");
    if (before.indexOf(patch.oldText, first + 1) >= 0) fail("skill_patch_invalid", "oldText 出现了不止一次，请写得更具体");
    return before.slice(0, first) + patch.newText + before.slice(first + patch.oldText.length);
  }
  return fail("skill_patch_invalid", "需要 content，或同时给出 oldText 与 newText");
}

/** A compact unified-style diff: common prefix / suffix trimmed, one hunk. */
export function lineDiff(file: string, before: string, after: string): string {
  const a = before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const lines = [`--- a/${file}`, `+++ b/${file}`, `@@ -${start + 1},${endA - start} +${start + 1},${endB - start} @@`];
  for (const line of a.slice(start, endA)) lines.push(`-${line}`);
  for (const line of b.slice(start, endB)) lines.push(`+${line}`);
  return `${lines.join("\n")}\n`;
}
