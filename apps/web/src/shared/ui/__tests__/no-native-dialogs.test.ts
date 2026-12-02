import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * C1-2 gate: user-visible confirmations must go through AppDialog, not the
 * browser's native confirm()/alert() (Electron renders those as foreign OS
 * boxes and they cannot be themed or tested).
 */
const SKIP = new Set(["AppDialog.tsx"]);

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (name === "__tests__" || name === "node_modules") continue;
      out.push(...walk(full));
    } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !SKIP.has(name)) {
      out.push(full);
    }
  }
  return out;
}

function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

describe("C1-2 native dialog gate", () => {
  it("no renderer source calls window.confirm/alert directly", () => {
    const root = join(process.cwd(), "apps/web/src");
    const violations: string[] = [];
    for (const file of walk(root)) {
      const code = stripComments(readFileSync(file, "utf8"));
      if (/\b(?:window\.)?(?:confirm|alert)\s*\(/.test(code)) violations.push(relative(process.cwd(), file));
    }
    expect(violations).toEqual([]);
  });
});
