import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, relative, resolve } from "node:path";
import type { ExtensionFactory, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { buildDocx, buildPptx, buildXlsx, deckSpecToDocx, deckSpecToXlsx, PPTX_CHART_TYPES, PPTX_THEMES, readPptxTheme } from "@openbuddy/services/office/index";
import { readWorkBuddyZip } from "@openbuddy/services/agents/workbuddy";
import type { EngineContext } from "../engine-context.js";

/**
 * 办公产物 (B2b): real .docx / .xlsx / .pptx through `officegen` (OOXML).
 *
 * The tools are ordinary Pi tools, so they go through the permission gate; each one snapshots
 * the target through the checkpoint store before writing and asks the artifact panel to refresh.
 * Content stays in the model's own context: the tool only turns a structured description into
 * bytes, it never calls another model.
 */

export const DOCX_TOOL = "ob_docx";
export const XLSX_TOOL = "ob_xlsx";
export const PPTX_TOOL = "ob_pptx";

/**
 * P3-2: 从模板 .pptx 读主题并映射到最近的内置主题。模板不可读或没有主题时返回 undefined
 * （调用方回落到默认 business）。只读 `ppt/theme/theme1.xml`，不合并版式 / 母版。
 */
function templateTheme(cwd: string, raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  try {
    const root = realpathSync(cwd);
    const file = realpathSync(resolve(root, raw));
    const inside = relative(root, file);
    if (!inside || inside.startsWith("..") || isAbsolute(inside)) return undefined;
    const files = readWorkBuddyZip(readFileSync(file));
    const xml = files.get("ppt/theme/theme1.xml");
    if (!xml) return undefined;
    const result = readPptxTheme(new TextDecoder().decode(xml));
    return result.ok ? result.nearest : undefined;
  } catch {
    return undefined;
  }
}

const PATH_MAX = 4096;
const FILE_MAX = 40 * 1024 * 1024;

const pathSchema = { type: "string", description: "File path. Relative paths are resolved against the task workspace; the extension is added when missing." };

const DOCX_PARAMETERS = {
  type: "object",
  properties: {
    path: pathSchema,
    title: { type: "string", description: "Optional document title (centered, larger)." },
    blocks: {
      type: "array",
      description: "Ordered content blocks: heading {text,level?}, paragraph {text}, bullets {items}, table {headers,rows}.",
      items: {
        type: "object",
        properties: {
          type: { type: "string", enum: ["heading", "paragraph", "bullets", "table"] },
          text: { type: "string" },
          level: { type: "number", enum: [1, 2, 3] },
          items: { type: "array", items: { type: "string" } },
          headers: { type: "array", items: { type: "string" } },
          rows: { type: "array", items: { type: "array", items: { type: ["string", "number"] } } },
        },
        required: ["type"],
        additionalProperties: false,
      },
    },
    deck: {
      type: "object",
      description: "Optional UpUp DeckSpec (run_industry_analysis.deckSpec). Rendered as a Word report (headings, tables, chart data, labelled notes) after any explicit blocks.",
    },
  },
  required: ["path"],
  additionalProperties: false,
} as unknown as ToolDefinition["parameters"];

const XLSX_PARAMETERS = {
  type: "object",
  properties: {
    path: pathSchema,
    sheets: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string", description: "Sheet name (31 chars max; invalid characters are replaced)." },
          columns: { type: "array", items: { type: ["string", "number"] }, description: "Optional header row." },
          rows: { type: "array", items: { type: "array", items: { type: ["string", "number", "null"] } } },
        },
        required: ["rows"],
        additionalProperties: false,
      },
    },
    deck: {
      type: "object",
      description: "Optional UpUp DeckSpec (run_industry_analysis.deckSpec). Its tables (continuation pages merged), chart data and sources become sheets, appended after any explicit sheets.",
    },
  },
  required: ["path"],
  additionalProperties: false,
} as unknown as ToolDefinition["parameters"];

const PPTX_BLOCK_SCHEMA = {
  type: "object",
  description:
    "Typed slide block: bullets {items}, paragraph {text}, table {headers,rows,caption?,sourceId?}, chart {chartType:column|line|area|pie|doughnut|radar|scatter,title,categories,series:[{name,values,x?}],unit?,sourceId?,caption?,referenceLines?:[{label,value,kind?:target|average}],xTitle?,yTitle?} (radar: one category per spoke; scatter: series.x are the x values, categories label the points), kpi {items:[{label,value,delta?}]}, note {text,tone:assumption|inference|disclaimer}, image {path (workspace-relative),alt?}, mermaid {source,caption?}.",
  properties: {
    kind: { type: "string", enum: ["bullets", "paragraph", "table", "chart", "kpi", "note", "image", "mermaid"] },
    items: { type: "array" },
    text: { type: "string" },
    headers: { type: "array", items: { type: "string" } },
    rows: { type: "array", items: { type: "array", items: { type: ["string", "number"] } } },
    caption: { type: "string" },
    sourceId: { type: "string" },
    chartType: { type: "string", enum: [...PPTX_CHART_TYPES] },
    title: { type: "string" },
    categories: { type: "array", items: { type: "string" } },
    series: { type: "array", items: { type: "object", properties: { name: { type: "string" }, values: { type: "array", items: { type: "number" } }, x: { type: "array", items: { type: "number" } } }, required: ["name", "values"] } },
    referenceLines: {
      type: "array",
      description: "Horizontal target / industry-average lines over a bar, line or area chart (the legend names each).",
      items: { type: "object", properties: { label: { type: "string" }, value: { type: "number" }, kind: { type: "string", enum: ["target", "average"] } }, required: ["label", "value"], additionalProperties: false },
    },
    xTitle: { type: "string" },
    yTitle: { type: "string" },
    unit: { type: "string" },
    tone: { type: "string", enum: ["assumption", "inference", "disclaimer"] },
    path: { type: "string" },
    alt: { type: "string" },
    source: { type: "string" },
    figureNo: { type: "string", description: "章节内图表编号（「图 2-3」）：只做透传，不参与渲染。" },
  },
  required: ["kind"],
  additionalProperties: false,
};

const PPTX_PARAMETERS = {
  type: "object",
  properties: {
    path: pathSchema,
    title: { type: "string", description: "Optional cover slide title (skipped when the first slide has layout=cover)." },
    subtitle: { type: "string" },
    asOf: { type: "string", description: "Data cut-off date shown on the cover (YYYY-MM-DD)." },
    schemaVersion: { type: "number", description: "Accepted so an UpUp DeckSpec can be passed through unchanged." },
    theme: { type: "string", enum: [...PPTX_THEMES], description: "Visual theme: business (navy), tech (dark cover, cyan), academic (burgundy), minimal (black/white). Adds a coloured cover and section slides, accent bars, page numbers and KPI cards. Omit for the plain layout." },
    template: { type: "string", description: "Optional existing .pptx template path (workspace-relative). Its theme colors/fonts are read and mapped to the closest built-in theme; used only when `theme` is omitted. Reads the theme only — no layout/master merge." },
    agenda: { type: "boolean", description: "Insert a 目录 slide listing the section slides after the cover (needs at least two layout=section slides)." },
    autoLayout: { type: "boolean", description: "Default true: small tables render as cards / KPI cards / two-column comparisons, \"A → B → C\" paragraphs as step chains, 结论 bullets (「名称：判断」) as conclusion cards. Set false to keep every block exactly as given." },
    navigation: { type: "boolean", description: "Insert a chapter navigation page before each layout=section slide, highlighting the chapter it introduces (needs at least two sections)." },
    figureNumbering: { type: "boolean", description: "Number chart captions 「图 n-m」 (n = chapter, m = chart index within the chapter) and move the chart title into the caption below." },
    disclaimer: { type: ["boolean", "string"], description: "Append a closing 免责声明 page: a string is the statement, true uses the default wording." },
    sources: {
      type: "array",
      description: "Sources referenced by table/chart sourceId; printed as a footer on the slide that uses them.",
      items: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, url: { type: "string" }, asOf: { type: "string" } }, required: ["id", "name", "asOf"], additionalProperties: false },
    },
    rubric: {
      type: "object",
      description: "Optional run_industry_analysis.rubric (report quality checks); copied into the .deck.json sidecar for the workbench, not rendered.",
    },
    missingEvidence: {
      type: "array",
      description: "Optional run_industry_analysis.missingEvidence; copied into the .deck.json sidecar, not rendered.",
    },
    slides: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          bullets: { type: "array", items: { type: "string" } },
          kicker: { type: "string" },
          takeaway: { type: "string", description: "One-sentence conclusion printed under the title (what the reader should take from this slide)." },
          layout: { type: "string", enum: ["cover", "section", "content", "comparison", "table", "chart", "kpi"] },
          blocks: { type: "array", items: PPTX_BLOCK_SCHEMA },
          speakerNotes: { type: "string" },
          evidenceIds: { type: "array", items: { type: "string" } },
          contentBlocks: { type: "array", items: { type: "string" }, description: "内容块 id（B1–B28）：本页承载哪些内容块，供工作台的「报告 × 参考资料」覆盖对比。只做透传，不参与渲染。" },
          evidence: { type: "array", items: { type: "string" }, description: "本页的证据清单（来源 / 口径 / 数据点指针）。只做透传，不参与渲染。" },
          caliber: { type: "array", items: { type: "string" }, description: "本页的口径脚注（样本 / 时间 / 单位 / 口径差异）。只做透传，不参与渲染。" },
          nav: {
            type: "object",
            description: "三幕导航（目录页 / 章节前导航页）：当前幕下标与当前章标题。只做透传，不参与渲染。",
            properties: {
              acts: { type: "array", items: { type: "object", properties: { label: { type: "string" }, chapters: { type: "array", items: { type: "string" } } }, required: ["label"] } },
              currentAct: { type: "number" },
              currentChapter: { type: "string" },
            },
            required: ["acts"],
            additionalProperties: false,
          },
        },
        required: ["title"],
        additionalProperties: false,
      },
    },
  },
  required: ["path", "slides"],
  additionalProperties: false,
} as unknown as ToolDefinition["parameters"];

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif"]);
const IMAGE_MAX = 10 * 1024 * 1024;

/** Image blocks may only point inside the task workspace (after resolving symlinks). */
const workspaceImage = (cwd: string, raw: string): string | null => {
  if (!raw || raw.length > PATH_MAX || isAbsolute(raw) || !IMAGE_EXTENSIONS.has(extname(raw).toLowerCase())) return null;
  try {
    const root = realpathSync(cwd);
    const file = realpathSync(resolve(root, raw));
    const inside = relative(root, file);
    if (!inside || inside.startsWith("..") || isAbsolute(inside)) return null;
    const info = statSync(file);
    return info.isFile() && info.size <= IMAGE_MAX ? file : null;
  } catch {
    return null;
  }
};

const targetPath = (cwd: string, raw: unknown, extension: string): string => {
  if (typeof raw !== "string" || !raw.trim()) throw new Error("path 必须是非空字符串");
  let value = raw.trim();
  if (value.length > PATH_MAX) throw new Error("path 过长");
  if (extname(value).toLowerCase() !== extension) value += extension;
  return isAbsolute(value) ? value : resolve(cwd, value);
};

/** `<name>.pptx` → `<name>.deck.json` next to it. */
export const deckSidecarPath = (pptxPath: string): string => resolve(dirname(pptxPath), `${basename(pptxPath, extname(pptxPath))}.deck.json`);

const plainRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/**
 * P0-4/D-1: the structured deck written next to an ob_pptx result so the workbench can preview it
 * (DeckPreview reads `*.deck.json`, schemaVersion 1) without unpacking the PPTX. Only written when the
 * input is structured (a DeckSpec, i.e. `schemaVersion`, or any slide with typed `blocks`); plain bullet
 * decks get no sidecar. Bullet-only slides are normalised into a leading `bullets` block.
 */
export function pptxDeckSidecar(params: Record<string, unknown>, pptxPath: string): Record<string, unknown> | null {
  const slides = Array.isArray(params.slides) ? params.slides.map(plainRecord).filter((slide): slide is Record<string, unknown> => slide !== null) : [];
  const structured = typeof params.schemaVersion === "number" || slides.some((slide) => Array.isArray(slide.blocks) && slide.blocks.length > 0);
  if (!structured || !slides.length) return null;
  const str = (value: unknown) => (typeof value === "string" ? value : undefined);
  const cover = slides.find((slide) => slide.layout === "cover");
  return {
    schemaVersion: 1,
    generatedBy: PPTX_TOOL,
    pptx: basename(pptxPath),
    title: str(params.title) ?? str(cover?.title) ?? str(slides[0]?.title) ?? "",
    ...(str(params.subtitle) ? { subtitle: params.subtitle } : {}),
    asOf: str(params.asOf) ?? "",
    ...(str(params.theme) ? { theme: params.theme } : {}),
    agenda: params.agenda === true,
    ...(params.autoLayout === false ? { autoLayout: false } : {}),
    ...(params.navigation === true ? { navigation: true } : {}),
    ...(params.figureNumbering === true ? { figureNumbering: true } : {}),
    ...(typeof params.disclaimer === "string" || typeof params.disclaimer === "boolean" ? { disclaimer: params.disclaimer } : {}),
    sources: Array.isArray(params.sources) ? params.sources : [],
    slides: slides.map((slide) => {
      const bullets = Array.isArray(slide.bullets) ? slide.bullets.filter((item): item is string => typeof item === "string") : [];
      const blocks = Array.isArray(slide.blocks) ? slide.blocks : [];
      return {
        title: str(slide.title) ?? "",
        ...(str(slide.kicker) ? { kicker: slide.kicker } : {}),
        ...(str(slide.takeaway) ? { takeaway: slide.takeaway } : {}),
        layout: str(slide.layout) ?? "content",
        blocks: bullets.length ? [{ kind: "bullets", items: bullets }, ...blocks] : blocks,
        ...(str(slide.speakerNotes) ? { speakerNotes: slide.speakerNotes } : {}),
        ...(Array.isArray(slide.evidenceIds) ? { evidenceIds: slide.evidenceIds.filter((id) => typeof id === "string") } : {}),
        // 透传质检与导航字段：工作台的 DeckPreview 用它们画导航、证据清单与内容块覆盖。
        ...(Array.isArray(slide.evidence) ? { evidence: slide.evidence.filter((item) => typeof item === "string") } : {}),
        ...(Array.isArray(slide.caliber) ? { caliber: slide.caliber.filter((item) => typeof item === "string") } : {}),
        ...(Array.isArray(slide.contentBlocks) ? { contentBlocks: slide.contentBlocks.filter((item) => typeof item === "string") } : {}),
        ...(plainRecord(slide.nav) ? { nav: slide.nav } : {}),
      };
    }),
    ...(plainRecord(params.rubric) ? { rubric: params.rubric } : {}),
    ...(Array.isArray(params.missingEvidence) ? { missingEvidence: params.missingEvidence } : {}),
  };
}

export interface OfficeBuiltinContext {
  engine: EngineContext;
  sessionId: string;
  cwd: string;
  /** "apply" for user-triggered exports outside a model turn (D-6), so the files are listed and restorable. */
  checkpointSource?: "tool" | "apply";
}

export function createOfficeExtension({ engine, sessionId, cwd, checkpointSource = "tool" }: OfficeBuiltinContext): ExtensionFactory {
  const write = async (
    toolCallId: string,
    path: string,
    bytes: Uint8Array,
    format: "docx" | "xlsx" | "pptx",
    sidecar?: { path: string; bytes: Uint8Array },
  ) => {
    if (bytes.length > FILE_MAX) throw new Error("生成结果超过 40 MB");
    if (sidecar && sidecar.bytes.length > FILE_MAX) throw new Error("报告规格超过 40 MB");
    // Both files are recorded under the same toolCallId, so one rewind restores (or removes) them together.
    const files = [{ path, bytes, key: toolCallId }, ...(sidecar ? [{ ...sidecar, key: `${toolCallId}#deck` }] : [])];
    for (const file of files) {
      try {
        await engine.checkpoints.begin(sessionId, toolCallId, file.path, checkpointSource, file.key);
      } catch {
        /* a failed snapshot must never block the write */
      }
    }
    try {
      for (const file of files) {
        mkdirSync(dirname(file.path), { recursive: true, mode: 0o700 });
        writeFileSync(file.path, file.bytes, { mode: 0o600 });
      }
      // Commit the checkpoint so the files are listed as created and can be restored/rewound.
      for (const file of files) await engine.checkpoints.finish(file.key);
    } catch (error) {
      for (const file of files) engine.checkpoints.discard(file.key);
      throw error;
    }
    engine.emit("agent://artifacts", { sessionId });
    const kb = Math.max(1, Math.round(bytes.length / 1024));
    return {
      content: [{ type: "text" as const, text: `已生成 ${format.toUpperCase()}：${path}（${kb} KB）${sidecar ? `；报告规格：${sidecar.path}` : ""}` }],
      details: { path, format, bytes: bytes.length, ...(sidecar ? { deckPath: sidecar.path } : {}) },
    };
  };

  return (pi) => {
    pi.registerTool({
      name: DOCX_TOOL,
      label: "Word 文档",
      description: "Create a real .docx with headings, paragraphs, bullet lists and tables.",
      promptSnippet: "Create a Word .docx report with headings, paragraphs, bullets and tables",
      promptGuidelines: [
        "Use ob_docx when the user wants a Word document, report, contract or formatted write-up.",
        "Put the complete content in blocks; do not write a script or ask for Microsoft Word.",
        "To turn an industry analysis into a Word report, pass run_industry_analysis.deckSpec as deck; add your own narrative as blocks.",
      ],
      parameters: DOCX_PARAMETERS,
      executionMode: "sequential",
      async execute(toolCallId: string, params: unknown) {
        const value = (params ?? {}) as Record<string, unknown>;
        const path = targetPath(cwd, value.path, ".docx");
        const deck = value.deck && typeof value.deck === "object" ? deckSpecToDocx(value.deck as never) : null;
        const title = typeof value.title === "string" ? value.title : deck?.title;
        const bytes = await buildDocx({
          ...(title ? { title } : {}),
          blocks: [...(Array.isArray(value.blocks) ? value.blocks : []), ...(deck?.blocks ?? [])] as never,
        });
        return write(toolCallId, path, bytes, "docx");
      },
    });

    pi.registerTool({
      name: XLSX_TOOL,
      label: "Excel 表格",
      description: "Create a real .xlsx workbook with multiple sheets, header rows and numbers.",
      promptSnippet: "Create an Excel .xlsx workbook with sheets, headers and rows",
      promptGuidelines: [
        "Use ob_xlsx for spreadsheets, data tables, budgets and exports; numbers stay numeric.",
        "Give every sheet a short name and put the header row in columns.",
        "To export an industry report's data, pass its DeckSpec as deck instead of re-typing the tables.",
      ],
      parameters: XLSX_PARAMETERS,
      executionMode: "sequential",
      async execute(toolCallId: string, params: unknown) {
        const value = (params ?? {}) as Record<string, unknown>;
        const path = targetPath(cwd, value.path, ".xlsx");
        const sheets = (Array.isArray(value.sheets) ? value.sheets : []) as never[];
        const deck = value.deck && typeof value.deck === "object" ? deckSpecToXlsx(value.deck as never).sheets : [];
        // buildXlsx caps a workbook at 20 sheets; deck sheets fill whatever room the explicit sheets leave.
        const bytes = await buildXlsx({ sheets: [...sheets, ...deck.slice(0, Math.max(0, 20 - sheets.length))] as never });
        return write(toolCallId, path, bytes, "xlsx");
      },
    });

    pi.registerTool({
      name: PPTX_TOOL,
      label: "PowerPoint 演示",
      description: "Create a real 16:9 .pptx deck. Each slide has a title plus bullets or typed blocks: tables, native column/line/pie/radar/scatter charts, KPI cards, notes and workspace images. Accepts an UpUp DeckSpec (run_industry_analysis.deckSpec) unchanged.",
      promptSnippet: "Create a PowerPoint .pptx deck with tables, charts, KPI cards and bullet slides",
      promptGuidelines: [
        "Use ob_pptx for decks, pitches and readouts. One idea per slide: a short title and 3–6 bullets or one table/chart.",
        "Give each content slide a takeaway: the one-sentence conclusion its numbers support.",
        "Only chart numbers that came from the user or a tool result; give tables/charts a sourceId listed in sources, or add a note block with tone=assumption.",
        "To export an industry analysis, pass run_industry_analysis.deckSpec fields (title, subtitle, asOf, sources, slides) as they are.",
        "For a finished-looking deck set theme (business for reports, tech for technology topics, academic for research, minimal for clean briefs) and agenda=true when there are section slides.",
      ],
      parameters: PPTX_PARAMETERS,
      executionMode: "sequential",
      async execute(toolCallId: string, params: unknown) {
        const value = (params ?? {}) as Record<string, unknown>;
        const path = targetPath(cwd, value.path, ".pptx");
        // P3-2: 没显式给 theme 时，从模板 .pptx 读主题并映射到最接近的内置主题（只读主题，不合并母版）。
        const theme = typeof value.theme === "string" ? value.theme : templateTheme(cwd, value.template);
        const bytes = await buildPptx(
          {
            ...(typeof value.title === "string" ? { title: value.title } : {}),
            ...(typeof value.subtitle === "string" ? { subtitle: value.subtitle } : {}),
            ...(typeof value.asOf === "string" ? { asOf: value.asOf } : {}),
            ...(Array.isArray(value.sources) ? { sources: value.sources as never } : {}),
            ...(theme ? { theme: theme as never } : {}),
            ...(typeof value.agenda === "boolean" ? { agenda: value.agenda } : {}),
            ...(typeof value.autoLayout === "boolean" ? { autoLayout: value.autoLayout } : {}),
            ...(typeof value.navigation === "boolean" ? { navigation: value.navigation } : {}),
            ...(typeof value.figureNumbering === "boolean" ? { figureNumbering: value.figureNumbering } : {}),
            ...(typeof value.disclaimer === "string" || typeof value.disclaimer === "boolean" ? { disclaimer: value.disclaimer } : {}),
            slides: (Array.isArray(value.slides) ? value.slides : []) as never,
          },
          { resolveImage: (raw) => workspaceImage(cwd, raw) },
        );
        const deck = pptxDeckSidecar(theme ? { ...value, theme } : value, path);
        const sidecar = deck ? { path: deckSidecarPath(path), bytes: new TextEncoder().encode(`${JSON.stringify(deck, null, 2)}\n`) } : undefined;
        return write(toolCallId, path, bytes, "pptx", sidecar);
      },
    });
  };
}

export const officeBuiltin = {
  id: "office",
  label: "办公文档",
  description: "让助手直接生成 Word / Excel / PowerPoint 文件，产物进入工作台",
  tools: [DOCX_TOOL, XLSX_TOOL, PPTX_TOOL] as readonly string[],
  create: (ctx: OfficeBuiltinContext) => createOfficeExtension(ctx),
};
