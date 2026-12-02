import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/** C1-4: pages import icons from the shared re-export, not directly from lucide. */
function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (name === "__tests__" || name === "node_modules") continue;
      out.push(...walk(full));
    } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

describe("C1-4 icon import gate", () => {
  it("does not import directly from lucide-react outside shared/icons/lucide.ts", () => {
    const root = join(process.cwd(), "apps/web/src");
    const allowed = join(root, "shared/icons/lucide.ts");
    const violations: string[] = [];
    for (const file of walk(root)) {
      if (file === allowed) continue;
      if (/from "lucide-react"/.test(readFileSync(file, "utf8"))) violations.push(relative(process.cwd(), file));
    }
    expect(violations).toEqual([]);
  });
});
