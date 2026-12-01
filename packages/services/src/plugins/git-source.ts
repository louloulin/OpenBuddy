import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";

/**
 * 市场 / 插件的 git 地址三种写法 (20261130-buddy B1-5)：
 * - https：`https://github.com/owner/repo(.git)`（也接受 `http://`、`ssh://`）
 * - ssh：`git@github.com:owner/repo(.git)`
 * - 简写：`owner/repo` 或 `github:owner/repo` → `https://github.com/owner/repo.git`
 * 已存在的本地目录优先当作本地源（`./a/b` 这种相对路径不会被误认成简写）。
 */
export interface GitSource {
  /** What `git clone` receives. */
  url: string;
  /** Repository name (marketplace / temp dir name). */
  name: string;
  form: "https" | "ssh" | "shorthand";
}

const SEGMENT = "[A-Za-z0-9](?:[A-Za-z0-9._-]{0,99})";
const SHORTHAND = new RegExp(`^(?:github:)?(${SEGMENT})/(${SEGMENT})$`);
const SSH = new RegExp(`^git@([A-Za-z0-9.-]+):(${SEGMENT}(?:/${SEGMENT})*)$`);
const URL_FORM = /^(?:https?|ssh):\/\/[^\s]+$/;

const repoName = (path: string) =>
  (path.replace(/\.git$/, "").replace(/[\\/]+$/, "").split(/[\\/:]/).pop() ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "marketplace";

/** Parse a git address; `undefined` = not a git address (treat as local path). Throws on a malformed git-looking value. */
export function parseGitSource(value: string, cwd = process.cwd()): GitSource | undefined {
  const raw = value.trim();
  if (!raw || /[\s\0]/.test(raw) || raw.startsWith("-")) return undefined;
  if (URL_FORM.test(raw)) {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      return undefined;
    }
    if (!parsed.hostname || parsed.pathname.replace(/\/+/g, "/").length < 2) return undefined;
    return { url: raw, name: repoName(parsed.pathname), form: parsed.protocol === "ssh:" ? "ssh" : "https" };
  }
  const ssh = SSH.exec(raw);
  if (ssh) return { url: raw, name: repoName(ssh[2]), form: "ssh" };
  const short = SHORTHAND.exec(raw);
  if (short) {
    // A real local directory wins over the GitHub shorthand.
    if (!raw.startsWith("github:")) {
      const local = resolve(cwd, raw);
      if (existsSync(local) && statSync(local).isDirectory()) return undefined;
    }
    const repo = short[2].replace(/\.git$/, "");
    return { url: `https://github.com/${short[1]}/${repo}.git`, name: repoName(repo), form: "shorthand" };
  }
  return undefined;
}
