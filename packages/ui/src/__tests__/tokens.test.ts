// @vitest-environment node
/**
 * 设计令牌审计（20261206 UI-5）。
 *
 * 守住四件事：
 * 1. 浅色 / 暗色成对出现，令牌名**完全一致**（暗色不是另一套结构）；
 * 2. WB Motion 令牌存在，旧 `--ob-*` 别名指向它们（不各写一套值）；
 * 3. 全局 `prefers-reduced-motion` 规则存在，且把动画 / 过渡降到近零；
 * 4. 新交互层（polish / grok / 知识库 / 浏览器活动）的 transition 必须用令牌，
 *    不允许再写裸 `120ms`。历史样式表（app.css 等）列入后续清偿，不在此断言。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const TOKENS = read("../styles/tokens.css");
const GLOBAL = read("../styles/global.css");
const INTERACTION_CSS = [
  ["polish.css", read("../../../../apps/web/src/styles/polish.css")],
  ["grok.css", read("../../../../apps/web/src/styles/grok.css")],
  ["knowledge-workspace.css", read("../../../../apps/web/src/features/library/knowledge-workspace.css")],
  ["browser-activity.css", read("../../../../apps/web/src/features/workbench/browser-activity.css")],
] as const;

/** 取出选择器块的内容（按花括号配对）。 */
function blockAt(source: string, start: number): string {
  const open = source.indexOf("{", start);
  if (open < 0) return "";
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  return "";
}

const tokenNames = (body: string): string[] =>
  [...body.matchAll(/--([A-Za-z0-9-]+)\s*:/g)].map((m) => m[1]).sort();

describe("设计令牌：浅色 / 暗色同结构", () => {
  it("每一对浅色 / 暗色块定义完全相同的令牌名", () => {
    const lightStarts = [...TOKENS.matchAll(/:root,\nbody\[data-vscode-theme-name="IDE Light"\] \{/g)].map((m) => m.index!);
    const darkStarts = [...TOKENS.matchAll(/\[data-theme=dark\],\nbody\[data-vscode-theme-name="IDE Night"\],/g)].map((m) => m.index!);
    expect(lightStarts.length).toBeGreaterThanOrEqual(2);
    expect(darkStarts.length).toBe(lightStarts.length);
    for (let i = 0; i < lightStarts.length; i += 1) {
      const light = tokenNames(blockAt(TOKENS, lightStarts[i]));
      const dark = tokenNames(blockAt(TOKENS, darkStarts[i]));
      expect(dark, `第 ${i + 1} 对浅色 / 暗色令牌不一致`).toEqual(light);
    }
  });
});

describe("设计令牌：运动", () => {
  it("WB Motion 令牌完整，旧 --ob-* 别名指向它们", () => {
    for (const name of [
      "--wb-motion-duration-fast:",
      "--wb-motion-duration-sm:",
      "--wb-motion-duration-base:",
      "--wb-motion-duration-slow:",
      "--wb-motion-easing-standard:",
      "--wb-motion-easing-emphasized:",
    ]) {
      expect(TOKENS, `缺少 ${name}`).toContain(name);
    }
    expect(TOKENS).toContain("--ob-dur-fast: var(--wb-motion-duration-fast)");
    expect(TOKENS).toContain("--ob-dur: var(--wb-motion-duration-base)");
    expect(TOKENS).toContain("--ob-ease: var(--wb-motion-easing-standard)");
    // 旧文件不再自己定义一套值。
    const polish = read("../../../../apps/web/src/styles/polish.css");
    expect(polish).not.toMatch(/--ob-dur-fast:\s*\d/);
  });

  it("全局 prefers-reduced-motion 规则存在并覆盖动画与过渡", () => {
    const at = GLOBAL.indexOf("@media (prefers-reduced-motion: reduce)");
    expect(at).toBeGreaterThanOrEqual(0);
    const body = blockAt(GLOBAL, at);
    expect(body).toContain("animation-duration: 0.01ms !important");
    expect(body).toContain("animation-iteration-count: 1 !important");
    expect(body).toContain("transition-duration: 0.01ms !important");
  });

  it("新交互层的 transition 不使用裸时长", () => {
    const offenders: string[] = [];
    for (const [name, css] of INTERACTION_CSS) {
      for (const line of css.split("\n")) {
        if (!line.includes("transition")) continue;
        if (line.includes("!important") || line.includes("var(")) continue;
        if (/\b[0-9]+(?:\.[0-9]+)?(?:ms|s)\b/.test(line)) offenders.push(`${name}: ${line.trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
