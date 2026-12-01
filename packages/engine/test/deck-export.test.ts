// @vitest-environment node
// D-6: the chat deck card exports a `.deck.json` through ob_pptx / ob_docx / ob_xlsx (checkpointed artifacts).
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sdkFixture } from "./helpers/sdk-fixture.js";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const deck = {
  schemaVersion: 1, generatedBy: "ob_pptx", pptx: "pig.pptx", title: "生猪产业", asOf: "2026-11-30", agenda: false,
  sources: [{ id: "s1", name: "农业农村部", asOf: "2026-11" }],
  slides: [
    { title: "生猪产业", layout: "cover", blocks: [] },
    { title: "供需", layout: "content", blocks: [{ kind: "bullets", items: ["产能去化"] }, { kind: "table", headers: ["月份", "存栏"], rows: [["10月", 4000]] }], evidenceIds: ["s1"] },
  ],
  rubric: { reportType: "industry", checks: [{ id: "c1", label: "有数据", pass: true, actual: 1, target: 1 }], passed: 1, total: 1, passRate: 1 },
  missingEvidence: [{ slide: 1, claim: "价格" }],
};

describe("D-6 deck_export", () => {
  it("exports docx / xlsx / pptx next to the spec and lists them as artifacts", async () => {
    const f = await sdkFixture(() => ({ text: "ok" }), cleanups);
    const root = realpathSync(f.root);
    const source = join(root, "pig.deck.json");
    writeFileSync(source, JSON.stringify(deck));

    const docx = (await f.call("deck_export", { sessionId: f.sid, path: source, format: "docx" })) as { path: string; created: boolean };
    const xlsx = (await f.call("deck_export", { sessionId: f.sid, path: source, format: "xlsx" })) as { path: string; created: boolean };
    const pptx = (await f.call("deck_export", { sessionId: f.sid, path: source, format: "pptx" })) as { path: string; created: boolean };
    for (const [result, ext] of [[docx, "docx"], [xlsx, "xlsx"], [pptx, "pptx"]] as const) {
      expect(result.created).toBe(true);
      expect(realpathSync(result.path)).toBe(realpathSync(join(root, `pig.${ext}`)));
      expect(readFileSync(result.path).subarray(0, 2).toString()).toBe("PK");
    }
    // The rewritten sidecar keeps the rubric and gaps.
    const sidecar = JSON.parse(readFileSync(source, "utf8"));
    expect(sidecar.rubric.passed).toBe(1);
    expect(sidecar.missingEvidence).toHaveLength(1);
    expect(f.events.some((event) => event.name === "agent://artifacts")).toBe(true);
    const artifacts = (await f.call("artifacts_list", { sessionId: f.sid })) as Array<{ path: string }>;
    expect(artifacts.some((artifact) => artifact.path.endsWith("pig.docx"))).toBe(true);

    // An existing pptx is handed back instead of being rebuilt.
    expect(await f.call("deck_export", { sessionId: f.sid, path: source, format: "pptx" })).toMatchObject({ created: false });
  });

  it("rejects non-deck files and paths outside the workspace", async () => {
    const f = await sdkFixture(() => ({ text: "ok" }), cleanups);
    const root = realpathSync(f.root);
    writeFileSync(join(root, "a.deck.json"), '{"schemaVersion":2,"slides":[]}');
    await expect(f.call("deck_export", { sessionId: f.sid, path: join(root, "a.deck.json"), format: "docx" })).rejects.toThrow(/schemaVersion/);
    await expect(f.call("deck_export", { sessionId: f.sid, path: join(root, "a.json"), format: "docx" })).rejects.toThrow();
    await expect(f.call("deck_export", { sessionId: f.sid, path: "/tmp/x.deck.json", format: "docx" })).rejects.toThrow(/path_outside_workspace/);
    expect(existsSync(join(root, "a.docx"))).toBe(false);
  });
});
