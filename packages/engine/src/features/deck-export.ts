import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { createOfficeExtension, DOCX_TOOL, PPTX_TOOL, XLSX_TOOL } from "../builtin/office.js";
import type { EngineContext } from "../engine-context.js";

export type DeckExportFormat = "pptx" | "docx" | "xlsx";
const TOOL: Record<DeckExportFormat, string> = { pptx: PPTX_TOOL, docx: DOCX_TOOL, xlsx: XLSX_TOOL };
const DECK_MAX = 16 * 1024 * 1024;

/** `/w/report.deck.json` → `/w/report` (also accepts `.obdeck.json`). */
export const deckBase = (deckPath: string): string => deckPath.replace(/\.(ob)?deck\.json$/i, "");

/**
 * D-6: export a `<name>.deck.json` from the chat card. Runs the existing ob_pptx / ob_docx / ob_xlsx tool with the
 * deck as its `deck` parameter (ob_pptx takes DeckSpec fields directly), so the file is built and checkpointed like a
 * model-made one (recorded as an "apply" write, so it is listed and restorable without a transcript tool call). An existing `<name>.pptx` is returned as-is instead of being rebuilt.
 */
export async function deckExport(engine: EngineContext, id: string, deckPath: string, format: DeckExportFormat): Promise<{ path: string; created: boolean }> {
  const source = engine.writablePath(id, deckPath);
  if (!/\.(ob)?deck\.json$/i.test(source)) throw Error("invalid_payload: 只能导出 .deck.json 报告规格");
  const info = await stat(source);
  if (!info.isFile() || info.size > DECK_MAX) throw Error("报告规格文件无效或超过 16 MB");
  let deck: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(await readFile(source, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw Error();
    deck = parsed as Record<string, unknown>;
  } catch {
    throw Error("报告规格不是有效的 JSON");
  }
  if (deck.schemaVersion !== 1 || !Array.isArray(deck.slides) || !deck.slides.length) throw Error("不是 schemaVersion 1 的报告规格（DeckSpec）");
  const path = `${deckBase(source)}.${format}`;
  if (format === "pptx") {
    try { if ((await stat(path)).isFile()) return { path, created: false }; } catch { /* not there yet: build it */ }
  }

  const tools = new Map<string, ToolDefinition>();
  const cwd = engine.slot(id).session.sessionManager.getCwd();
  const fakePi = { registerTool: (tool: ToolDefinition) => { tools.set(tool.name, tool); } } as unknown as ExtensionAPI;
  await createOfficeExtension({ engine, sessionId: id, cwd, checkpointSource: "apply" })(fakePi);
  const tool = tools.get(TOOL[format]);
  if (!tool) throw Error(`${TOOL[format]} 不可用`);
  const { rubric, missingEvidence, generatedBy: _by, pptx: _pptx, ...spec } = deck;
  // ob_pptx rewrites `<name>.deck.json` as its sidecar, so rubric / gaps travel along instead of being dropped.
  const params = format === "pptx"
    ? { ...spec, path, ...(rubric ? { rubric } : {}), ...(Array.isArray(missingEvidence) ? { missingEvidence } : {}) }
    : { path, deck: spec };
  const result = await (tool.execute as unknown as (toolCallId: string, params: unknown) => Promise<{ details?: { path?: string } }>)(`deck-export:${randomUUID()}`, params);
  return { path: typeof result?.details?.path === "string" ? result.details.path : path, created: true };
}
