import { describe, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PptxSpec } from "../src/office/index";
import { planDeckPages } from "../src/office/pages";
import { refineSlide, refinementEnabled } from "../src/office/refine";
import { canMergeTableChart } from "../src/office/compact";

const fixtures = join(__dirname, "fixtures");
describe("tmp count", () => {
  it("prints", () => {
    for (const name of ["industry-deck", "industry-company-deck", "industry-policy-deck"]) {
      const spec = JSON.parse(readFileSync(join(fixtures, `${name}.json`), "utf8")) as PptxSpec;
      const sources = new Set((spec.sources ?? []).map((s) => s.id));
      const refine = refinementEnabled(spec);
      const refined = spec.slides.map((s) => (s && typeof s === "object" ? (refine ? refineSlide(s, sources) : s) : null));
      const plan = planDeckPages(spec);
      console.log(name, "slides", spec.slides.length, "pages", plan.pages.length, "agenda", spec.agenda, "kinds", plan.pages.map((p)=>p.kind).join(","));
      refined.forEach((cur, i) => {
        const next = refined[i + 1];
        if (!cur || !next || cur.layout !== "table" || next.layout !== "chart") return;
        const t = cur.blocks?.find((b) => b.kind === "table") as any;
        const c = next.blocks?.find((b) => b.kind === "chart") as any;
        const cols = t ? Math.max(t.headers?.length ?? 0, ...(t.rows ?? []).map((r:any)=>Array.isArray(r)?r.length:0)) : 0;
        console.log("  pair", i, cur.title, "→", next.title, "ok", canMergeTableChart(cur, next), "rows", t?.rows?.length, "cols", cols, "cats", c?.categories?.length, "series", c?.series?.length);
      });
    }
  });
});
