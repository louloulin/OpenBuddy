import { useEffect, useMemo, useState } from "react";
import type { PptxBlock, PptxChartType, PptxLayout, PptxSlideSpec, PptxSpec, PptxTheme } from "@openbuddy/services/office/index";
import { COLOR } from "@openbuddy/services/office/layout";
import { flowChain, flowGraph, funnelFlow, layoutFlowGraph, layoutFunnel, layoutSankey, mermaidTable, sankeyFlow } from "@openbuddy/services/office/diagram";
import { NOTE_LABEL, planDeckPages, type DeckPlan, type NoteTone, type PlannedPage } from "@openbuddy/services/office/pages";
import { DeckSlide, type SlideSource } from "./DeckSlide";
import { MermaidView } from "./MermaidView";
import { ReferenceCompare } from "./ReferenceCompare";

/**
 * 报告规格预览 (P2-2, D-3/D-4/D-5): renders an UpUp `DeckSpec` (schemaVersion 1, `*.deck.json`) page by page
 * with the same page plan, boxes, fonts and palette `ob_pptx` uses for the PPTX (services office/pages.ts +
 * layout.ts), plus a quality sidebar (rubric, evidence gaps by chapter, evidence of the page) and the speaker
 * notes of each page. The file is untrusted data: it is shape-checked and every string is rendered as text.
 *
 * TODO(D-13P 上游导出侧): PptxSpec 的 navigation（每章导航页）、figureNumbering（「图 n-m」自动编号）、
 * disclaimer（免责页）目前只是类型/选项，pages.ts 与 index.ts 尚未产出对应页或编号。预览严格按
 * planDeckPages 的物理页渲染（页码与导出一致），因此这些能力在导出实现后会随计划自动出现；在此之前预览
 * 不自行插入页面或编号，以免与导出的页码 / 图号不一致。图表图注已随 block.caption（含「图 n-m」）显示。
 */

export type DeckBlock = PptxBlock;
export interface DeckSlideSpec extends PptxSlideSpec {
  title: string; layout: PptxLayout; blocks: DeckBlock[]; evidenceIds?: string[];
  /**
   * 本页承载的内容块 id（B1–B28）：upup 的 `buildIndustryDeck` 写入，用于 D-7「报告 × 参考资料」覆盖对比。
   * 缺失时该页不参与覆盖统计，不猜测内容块。
   */
  contentBlocks?: string[];
  /**
   * D-13P 口径脚注（方法 / 口径 / 范围说明），显示在每页质检条里。
   * TODO(upup-analysis): 该字段由 upup 补齐（可能叫 footnote / basis）；未就绪时留空并显示占位，字段到了自动透传显示。
   */
  footnote?: string;
}
export interface DeckSource { id: string; name: string; url?: string; asOf: string }
export interface DeckRubricCheck { id: string; label: string; pass: boolean; actual: string; target: string }
export interface DeckRubric {
  reportType: string; checks: DeckRubricCheck[]; passed: number; total: number;
  /**
   * D-13P 证据密度：直接取 upup rubric 写进旁路文件的字段，预览不自行统计，保证与导出口径同源。
   * TODO(upup-analysis): 字段名 / 形状未最终确定；这里接受 number 或带 value / score / perPage 的对象，字段到了自动显示。
   */
  evidenceDensity?: number;
}
export interface DeckGap { field: string; reason: string }
/**
 * D-7 参考资料画像（upup `industry_reference_profile` 的结构化 fixture）：
 * 每份资料只记内容块标签与版式计数，不含正文、不含数值、不含个人信息。
 */
export interface DeckReferenceProfile {
  docId: string;
  reportType?: string;
  /** 该资料覆盖的内容块 id。 */
  blocks: string[];
  /** 资料页数，用于覆盖率口径。 */
  pageCount?: number;
}
export interface DeckSpec {
  schemaVersion: 1; title: string; subtitle?: string; asOf: string; sources: DeckSource[]; slides: DeckSlideSpec[];
  theme?: PptxTheme; agenda?: boolean;
  /** Quality result written by ob_pptx into the `.deck.json` sidecar (D-1); absent for hand-made specs. */
  rubric?: DeckRubric;
  /** Evidence gaps (`field` like `hogCycle:warningLines`) from run_industry_analysis. */
  missingEvidence?: DeckGap[];
  /** D-7 参考资料画像；与本报告的覆盖对比在工作台展示。 */
  references?: DeckReferenceProfile[];
}

const MAX_SLIDES = 100;
const MAX_BLOCKS = 24;
const CHART_TYPES = ["column", "line", "pie", "doughnut", "area", "radar", "scatter"] as const satisfies readonly PptxChartType[];
const LAYOUTS = ["cover", "section", "content", "comparison", "table", "chart", "kpi"] as const satisfies readonly PptxLayout[];
const TONES = ["assumption", "inference", "disclaimer"] as const satisfies readonly NoteTone[];
const oneOf = <T extends string>(list: readonly T[], value: unknown): T | undefined => (list as readonly unknown[]).includes(value) ? (value as T) : undefined;
const str = (value: unknown, max = 2000): string => (typeof value === "string" ? value.slice(0, max) : typeof value === "number" && Number.isFinite(value) ? String(value) : "");
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const cell = (value: unknown): string | number => (typeof value === "number" && Number.isFinite(value) ? value : str(value, 400));
const opt = <K extends string>(key: K, value: string): Partial<Record<K, string>> => (value ? ({ [key]: value } as Record<K, string>) : {});

function parseBlock(raw: unknown): DeckBlock | null {
  const b = rec(raw);
  switch (b.kind) {
    case "bullets": return { kind: "bullets", items: arr(b.items).map((item) => str(item, 600)).filter(Boolean).slice(0, 40) };
    case "paragraph": return { kind: "paragraph", text: str(b.text) };
    // 「事实」 is not a PPTX note tone; like buildPptx, anything unknown is a disclaimer.
    case "note": return { kind: "note", text: str(b.text), tone: oneOf(TONES, b.tone) ?? "disclaimer" };
    case "table": {
      const headers = arr(b.headers).map((h) => str(h, 120)).slice(0, 16);
      const rows = arr(b.rows).slice(0, 500).map((row) => arr(row).slice(0, 16).map(cell));
      return { kind: "table", headers, rows, ...opt("caption", str(b.caption, 300)), ...opt("sourceId", str(b.sourceId, 80)) };
    }
    case "chart": {
      const categories = arr(b.categories).map((c) => str(c, 60)).slice(0, 24);
      const series = arr(b.series).slice(0, 6).map((s) => {
        const x = arr(rec(s).x);
        return {
          name: str(rec(s).name, 60),
          values: arr(rec(s).values).slice(0, categories.length).map((v) => (typeof v === "number" ? v : Number.NaN)),
          ...(x.length ? { x: x.slice(0, categories.length).map((v) => (typeof v === "number" ? v : Number.NaN)) } : {}),
        };
      });
      return {
        kind: "chart", chartType: oneOf(CHART_TYPES, b.chartType) ?? "column", title: str(b.title, 120), categories, series,
        ...opt("unit", str(b.unit, 16)), ...opt("sourceId", str(b.sourceId, 80)), ...opt("xTitle", str(b.xTitle, 60)), ...opt("yTitle", str(b.yTitle, 60)),
        // D-9: 图注 / 「图 n-m」编号随 block.caption 透传；导出侧开启 figureNumbering 后同样写进这里。
        ...opt("caption", str(b.caption, 300)),
      };
    }
    case "kpi": return { kind: "kpi", items: arr(b.items).slice(0, 6).map((i) => ({ label: str(rec(i).label, 60), value: str(rec(i).value, 40), ...opt("delta", str(rec(i).delta, 80)) })), ...opt("sourceId", str(b.sourceId, 80)) };
    case "image": return { kind: "image", path: str(b.path, 400), ...opt("alt", str(b.alt, 200)) };
    case "mermaid": return { kind: "mermaid", source: str(b.source, 8000), ...opt("caption", str(b.caption, 200)) };
    default: return null;
  }
}

/** Shape-checks untrusted JSON; returns null plus a reason when it is not a DeckSpec. */
export function parseDeckSpec(text: string): { spec: DeckSpec | null; error?: string } {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return { spec: null, error: "不是有效的 JSON" }; }
  const value = rec(raw);
  if (value.schemaVersion !== 1) return { spec: null, error: "不是 schemaVersion 1 的报告规格（DeckSpec）" };
  const slides = arr(value.slides).slice(0, MAX_SLIDES).map((s): DeckSlideSpec => {
    const slide = rec(s);
    const evidenceIds = arr(slide.evidenceIds).map((id) => str(id, 200)).filter(Boolean).slice(0, 100);
    const contentBlocks = arr(slide.contentBlocks).map((id) => str(id, 8)).filter((id) => /^B\d{1,2}$/.test(id)).slice(0, 28);
    return {
      title: str(slide.title, 200) || "（无标题）",
      ...opt("kicker", str(slide.kicker, 60)),
      ...opt("takeaway", str(slide.takeaway, 200)),
      ...opt("speakerNotes", str(slide.speakerNotes, 8000)),
      // 口径脚注：兼容 footnote / basis / methodology 三种写法，任一到货即显示；缺失时页面显示占位。
      ...opt("footnote", str(slide.footnote, 600) || str(slide.basis, 600) || str(slide.methodology, 600)),
      layout: oneOf(LAYOUTS, slide.layout) ?? "content",
      blocks: arr(slide.blocks).slice(0, MAX_BLOCKS).map(parseBlock).filter((block): block is DeckBlock => block !== null),
      ...(evidenceIds.length ? { evidenceIds } : {}),
      ...(contentBlocks.length ? { contentBlocks } : {}),
    };
  });
  if (!slides.length) return { spec: null, error: "报告规格里没有幻灯片" };
  const sources = arr(value.sources).map((s) => ({ id: str(rec(s).id, 80), name: str(rec(s).name, 200), asOf: str(rec(s).asOf, 20), ...opt("url", str(rec(s).url, 400)) })).filter((s) => s.id);
  const rubric = parseRubric(value.rubric);
  const missing = Array.isArray(value.missingEvidence)
    // Gaps come as { field, reason } from run_industry_analysis; older sidecars use { claim } or plain strings.
    ? value.missingEvidence.slice(0, 500).map((entry) => typeof entry === "string"
      ? { field: "", reason: str(entry, 600) }
      : { field: str(rec(entry).field, 300), reason: str(rec(entry).reason, 600) || str(rec(entry).claim, 600) }).filter((entry) => entry.field || entry.reason)
    : undefined;
  const theme = str(value.theme, 20);
  const references = parseReferences(value.references);
  return {
    spec: {
      schemaVersion: 1, title: str(value.title, 200), ...opt("subtitle", str(value.subtitle, 200)), asOf: str(value.asOf, 20), sources, slides,
      ...(theme ? { theme: theme as PptxTheme } : {}), ...(value.agenda === true ? { agenda: true } : {}),
      ...(rubric ? { rubric } : {}), ...(missing ? { missingEvidence: missing } : {}),
      ...(references.length ? { references } : {}),
    },
  };
}

/**
 * D-7 参考资料画像：只接受块标签与页数，不接受正文或数值。
 * 形状兼容两种来源：`{docId, blocks, pageCount}` 与 upup 的 `{docId, pages:[{blocks,primary}]}`。
 */
export function parseReferences(raw: unknown): DeckReferenceProfile[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 40).map((entry): DeckReferenceProfile | null => {
    const value = rec(entry);
    const docId = str(value.docId, 80);
    if (!docId) return null;
    const blocks = new Set<string>();
    for (const id of arr(value.blocks)) {
      const block = str(id, 8);
      if (/^B\d{1,2}$/.test(block)) blocks.add(block);
    }
    for (const page of arr(value.pages)) {
      const p = rec(page);
      for (const id of arr(p.blocks)) {
        const block = str(id, 8);
        if (/^B\d{1,2}$/.test(block)) blocks.add(block);
      }
      const primary = str(p.primary, 8);
      if (/^B\d{1,2}$/.test(primary)) blocks.add(primary);
    }
    const pageCount = typeof value.pageCount === "number" && Number.isFinite(value.pageCount) ? value.pageCount : arr(value.pages).length;
    return { docId, ...(str(value.reportType, 40) ? { reportType: str(value.reportType, 40) } : {}), blocks: [...blocks].sort(), pageCount };
  }).filter((entry): entry is DeckReferenceProfile => entry !== null);
}

/**
 * D-13P 证据密度：upup rubric 尚未定稿该字段，这里对 number 与常见对象形状（value / score / perPage / ratio）都接受，
 * 只取已有数值，不自行计算——保证预览显示的密度与导出口径同源。
 */
function parseDensity(raw: unknown): number | undefined {
  if (typeof raw === "number") return Number.isFinite(raw) && raw >= 0 ? raw : undefined;
  const value = rec(raw);
  for (const key of ["value", "score", "perPage", "ratio", "evidenceDensity"]) {
    const candidate = value[key];
    if (typeof candidate === "number" && Number.isFinite(candidate) && candidate >= 0) return candidate;
  }
  return undefined;
}

export function parseRubric(raw: unknown): DeckRubric | undefined {
  const value = rec(raw);
  if (!Array.isArray(value.checks)) return undefined;
  const checks = value.checks.slice(0, 60).map((c) => {
    const check = rec(c);
    return { id: str(check.id, 80), label: str(check.label, 200) || str(check.id, 80), pass: check.pass === true, actual: str(check.actual, 120), target: str(check.target, 120) };
  });
  const count = (n: unknown, fallback: number) => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.round(n) : fallback);
  const density = parseDensity(value.evidenceDensity) ?? parseDensity(value.density);
  return {
    reportType: str(value.reportType, 40), checks, passed: count(value.passed, checks.filter((c) => c.pass).length), total: count(value.total, checks.length),
    ...(density !== undefined ? { evidenceDensity: density } : {}),
  };
}

/** The physical pages the PPTX export writes for this spec (same page count as the .pptx). */
export const planDeck = (spec: DeckSpec): DeckPlan => planDeckPages(spec as PptxSpec);

/** Original slide indices a planned page draws: two when compact.ts merged a thin table + its chart. */
const slideIndexes = (page: PlannedPage): number[] => (page.slides ? [...page.slides] : page.slide !== null ? [page.slide] : []);

/* ---------- D-4 quality sidebar ---------- */

/** Field segments of run_industry_analysis gaps (upup report-spec MISSING_FIELD_LABELS), for display only. */
const FIELD_LABELS: Readonly<Record<string, string>> = {
  dataset: "产业数据集", policyMatrix: "政策矩阵", regionalScale: "区域规模", supplyDemand: "供需", unitEconomics: "单位经济",
  customerSegments: "客户细分", financingEvents: "投融资事件", techSpecs: "技术路线参数", industryKpis: "行业指标",
  pest: "宏观环境 PEST", market: "市场四维", chain: "产业链", trend: "六维发展趋势", fiveForces: "波特五力",
  profitPool: "利润池", profitDistribution: "利润分布", hogCycle: "猪周期", companyProfile: "企业画像",
  profitDrivers: "盈利驱动", peers: "可比公司", investment: "投资价值", narrative: "解读", evidence: "证据",
  accountsReceivable: "应收账款", year: "年份", date: "日期",
  collect: "产业事实与数据", industry: "产业分析", company: "企业分析", valuation: "投资价值",
};
/** Report chapters (upup buildIndustryDeck sections) and the gap fields that belong to them. */
const CHAPTERS: ReadonlyArray<{ title: string; fields: readonly string[] }> = [
  { title: "产业事实与数据", fields: ["dataset", "policyMatrix", "regionalScale", "supplyDemand", "unitEconomics", "customerSegments", "financingEvents", "techSpecs", "industryKpis", "evidence", "collect"] },
  { title: "产业分析", fields: ["pest", "market", "chain", "trend", "fiveForces", "profitPool", "profitDistribution", "hogCycle", "industry"] },
  { title: "企业分析", fields: ["companyProfile", "profitDrivers", "peers", "accountsReceivable", "company"] },
  { title: "投资价值", fields: ["investment", "valuation"] },
];
const OTHER_CHAPTER = "其他";

export const fieldLabel = (field: string): string => field.split(":").map((part) => FIELD_LABELS[part] ?? part).join(" · ");

function chapterOf(field: string): string {
  const [head = "", second = ""] = field.split(":");
  const key = head === "narrative" ? second : head;
  return CHAPTERS.find((chapter) => chapter.fields.includes(key))?.title ?? OTHER_CHAPTER;
}

/** Page a gap points at: the page about that field, else its chapter's section page, else the gap appendix. */
function gapPage(field: string, chapter: string, pages: readonly PlannedPage[]): number {
  const [head = ""] = field.split(":");
  const label = FIELD_LABELS[head];
  const find = (match: (page: PlannedPage) => boolean) => pages.findIndex(match);
  let index = label && head !== "narrative" ? find((page) => page.kind === "content" && page.title.includes(label)) : -1;
  if (index < 0 && chapter !== OTHER_CHAPTER) index = find((page) => page.kind === "section" && page.title.includes(chapter));
  if (index < 0) index = find((page) => page.title.includes("缺口清单"));
  return index;
}

function QualityPanel({ spec, pages, current, onJump }: { spec: DeckSpec; pages: readonly PlannedPage[]; current: number; onJump: (page: number) => void }) {
  const { rubric } = spec;
  const gaps = spec.missingEvidence ?? [];
  const groups = useMemo(() => {
    const byChapter = new Map<string, Array<DeckGap & { page: number }>>();
    for (const gap of gaps) {
      const chapter = chapterOf(gap.field);
      const list = byChapter.get(chapter) ?? [];
      list.push({ ...gap, page: gapPage(gap.field, chapter, pages) });
      byChapter.set(chapter, list);
    }
    return [...CHAPTERS.map((chapter) => chapter.title), OTHER_CHAPTER].flatMap((title) => (byChapter.has(title) ? [{ title, gaps: byChapter.get(title)! }] : []));
  }, [gaps, pages]);
  const page = pages[current];
  // A compacted page maps to two slides: every mapped slide's evidence counts (deduped by id).
  const pageSlides = page ? slideIndexes(page).map((index) => spec.slides[index]).filter((slide): slide is DeckSlideSpec => Boolean(slide)) : [];
  const sources = new Map(spec.sources.map((source) => [source.id, source]));
  const pageSources = (page?.sourceIds ?? []).map((id) => sources.get(id)).filter((source): source is DeckSource => Boolean(source));
  const evidenceById = new Map<string, { id: string; sources: DeckSource[] }>();
  for (const slide of pageSlides) {
    for (const id of slide.evidenceIds ?? []) {
      if (!evidenceById.has(id)) evidenceById.set(id, { id, sources: sources.has(id) ? [sources.get(id)!] : pageSources });
    }
  }
  const evidence = [...evidenceById.values()];

  return (
    <aside className="deck-quality" aria-label="质检">
      {rubric && rubric.total > 0 && (
        <section className="deck-quality__group">
          <h3 className="deck-quality__head">
            质检 <span className={`deck-quality__score deck-quality__score--${rubric.passed === rubric.total ? "pass" : "warn"}`}>{rubric.passed}/{rubric.total}</span>
          </h3>
          <ul className="deck-quality__list">
            {rubric.checks.map((check, index) => (
              <li key={check.id || index} className={`deck-check deck-check--${check.pass ? "pass" : "fail"}`}>
                <span className="deck-check__mark" aria-label={check.pass ? "通过" : "未通过"}>{check.pass ? "✓" : "✗"}</span>
                <span className="deck-check__label">{check.label}</span>
                {(check.actual || check.target) && <span className="deck-check__value">{`实际 ${check.actual || "—"} / 目标 ${check.target || "—"}`}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {groups.length > 0 && (
        <section className="deck-quality__group">
          <h3 className="deck-quality__head">缺口 <span className="deck-quality__score deck-quality__score--warn">{gaps.length}</span></h3>
          {groups.map((group) => (
            <div key={group.title} className="deck-gaps">
              <div className="deck-gaps__chapter">{group.title}</div>
              {group.gaps.map((gap, index) => (
                <button key={index} type="button" className="deck-gap" disabled={gap.page < 0} onClick={() => onJump(gap.page)} aria-label={`${fieldLabel(gap.field)}：${gap.reason}`}>
                  <span className="deck-gap__field">{fieldLabel(gap.field)}</span>
                  <span className="deck-gap__reason">{gap.reason}</span>
                  {gap.page >= 0 && <span className="deck-gap__page">第 {gap.page + 1} 页</span>}
                </button>
              ))}
            </div>
          ))}
        </section>
      )}
      <section className="deck-quality__group">
        <h3 className="deck-quality__head">本页证据</h3>
        {evidence.length > 0 ? (
          <ul className="deck-quality__list">
            {evidence.map(({ id, sources: list }) => (
              <li key={id} className="deck-evidence">
                <span className="deck-evidence__id">{fieldLabel(id)}</span>
                <span className="deck-evidence__source">{list.length ? list.map((source) => `${source.name}（${source.asOf || "日期未知"}）`).join("；") : "未登记来源"}</span>
              </li>
            ))}
          </ul>
        ) : pageSources.length > 0 ? (
          <ul className="deck-quality__list">
            {pageSources.map((source) => <li key={source.id} className="deck-evidence"><span className="deck-evidence__source">{`${source.name}（${source.asOf || "日期未知"}）`}</span></li>)}
          </ul>
        ) : <div className="deck-quality__empty">本页没有登记证据</div>}
      </section>
      {spec.references && spec.references.length > 0 && (
        <section className="deck-quality__group">
          <h3 className="deck-quality__head">参考资料对比</h3>
          <ReferenceCompare slides={spec.slides} references={spec.references} onJump={onJump} />
        </section>
      )}
    </aside>
  );
}

/* ---------- D-5 speaker notes and note tones ---------- */

const TONE_LEGEND: ReadonlyArray<{ tone: "fact" | NoteTone; label: string; fill: string }> = [
  { tone: "fact", label: "事实", fill: "FFFFFF" },
  ...TONES.map((tone) => ({ tone, label: NOTE_LABEL[tone], fill: COLOR[tone] })),
];

function Notes({ page, pages }: { page: PlannedPage; pages: readonly PlannedPage[] }) {
  const first = page.part > 1 ? pages.find((other) => other.slide === page.slide && other.part === 1) : undefined;
  return (
    <section className="deck-notes" aria-label="讲稿">
      <div className="deck-notes__head">
        <span className="deck-notes__title">讲稿</span>
        <span className="deck-legend" aria-label="标注图例">
          {TONE_LEGEND.map(({ tone, label, fill }) => (
            <span key={tone} className={`deck-legend__item deck-legend__item--${tone}`}>
              <span className="deck-legend__swatch" style={{ background: `#${fill}` }} aria-hidden />{label}
            </span>
          ))}
        </span>
      </div>
      {page.speakerNotes
        ? <p className="deck-notes__text">{page.speakerNotes}</p>
        : <p className="deck-notes__text deck-notes__text--empty">{first?.speakerNotes ? `讲稿在第 ${first.number} 页` : "本页没有讲稿"}</p>}
    </section>
  );
}

/** Mermaid blocks PPTX cannot draw natively (kept as a text note there); the preview renders them interactively. */
function useFallbackDiagrams(spec: DeckSpec | null, plan: DeckPlan | null, page: PlannedPage | undefined): string[] {
  return useMemo(() => {
    if (!spec || !plan || !page || page.part !== 1) return [];
    const indexes = slideIndexes(page);
    if (!indexes.length) return [];
    const native = (source: string) => {
      if (flowChain(source)) return true;
      const graph = flowGraph(source);
      if (graph && layoutFlowGraph(graph, plan.palette)) return true;
      const sankey = sankeyFlow(source);
      if (sankey && layoutSankey(sankey, plan.palette)) return true;
      const funnel = funnelFlow(source);
      if (funnel && layoutFunnel(funnel, plan.palette)) return true;
      return mermaidTable(source) !== null;
    };
    return indexes.flatMap((index) => (spec.slides[index]?.blocks ?? [])).flatMap((block) => (block.kind === "mermaid" && !native(block.source) ? [block.source] : []));
  }, [spec, plan, page]);
}

/* ---------- D-13P per-page density / evidence / footnote / gap strip ---------- */

/**
 * 每页质检条：论点是否给出、本页证据条数（evidenceIds）、证据密度（rubric，与导出同源）、本页缺口、口径脚注。
 * 只展示旁路文件里已有的数据与计数，不推断；上游字段未到货时显示占位（—）而不是假数据。
 */
function PageMeta({ page, slides, gapCount, density, hasRubric, hasGapList }: {
  page: PlannedPage; slides: readonly DeckSlideSpec[]; gapCount: number;
  density: number | undefined; hasRubric: boolean; hasGapList: boolean;
}) {
  // A compacted page maps to two slides: count every mapped slide's evidenceIds.
  const counts = slides.map((slide) => slide.evidenceIds?.length).filter((count): count is number => typeof count === "number");
  const evidence = counts.length ? counts.reduce((sum, count) => sum + count, 0) : undefined;
  const footnote = slides.find((slide) => slide.footnote)?.footnote ?? "";
  return (
    <div className="deck-meta" data-testid="deck-page-meta" data-page={page.number} data-takeaway={page.takeaway || undefined}>
      <span className="deck-meta__page">第 {page.number} 页</span>
      <span className={`deck-meta__chip${page.takeaway ? " deck-meta__chip--ok" : ""}`} data-testid="deck-meta-takeaway" title="本页论点句">论点 {page.takeaway ? "✓" : "—"}</span>
      <span className="deck-meta__chip" data-testid="deck-meta-evidence" title="本页登记的证据条数（evidenceIds）">证据 {evidence ?? "—"}</span>
      {hasRubric && (
        <span className={`deck-meta__chip${density === undefined ? " deck-meta__chip--todo" : ""}`} data-testid="deck-meta-density" title={density === undefined ? "证据密度：等待 upup rubric 导出该字段" : "证据密度（取自 rubric，与导出同源）"}>
          密度 {density === undefined ? "—" : density}
        </span>
      )}
      {hasGapList && (
        <span className={`deck-meta__chip${gapCount ? " deck-meta__chip--warn" : ""}`} data-testid="deck-meta-gaps" title="本页关联的证据缺口">缺口 {gapCount}</span>
      )}
      <span className={`deck-meta__footnote${footnote ? "" : " deck-meta__footnote--empty"}`} data-testid="deck-meta-footnote" title={footnote ? "口径脚注" : "口径脚注：等待上游字段"}>
        口径：{footnote || "—"}
      </span>
    </div>
  );
}

export function DeckPreview({ text }: { text: string }) {
  const { spec, error } = useMemo(() => parseDeckSpec(text), [text]);
  const plan = useMemo(() => (spec ? planDeck(spec) : null), [spec]);
  const pages = plan?.pages ?? [];
  const [current, setCurrent] = useState(0);
  useEffect(() => { setCurrent(0); }, [text]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!pages.length || (event.target as HTMLElement | null)?.closest?.("input, textarea, [contenteditable]")) return;
      if (event.key === "ArrowRight" || event.key === "PageDown") setCurrent((i) => Math.min(pages.length - 1, i + 1));
      if (event.key === "ArrowLeft" || event.key === "PageUp") setCurrent((i) => Math.max(0, i - 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pages.length]);
  const sources = useMemo(() => new Map<string, SlideSource>((spec?.sources ?? []).map((source) => [source.id, source])), [spec]);
  const index = Math.min(current, Math.max(0, pages.length - 1));
  const page = pages[index];
  const diagrams = useFallbackDiagrams(spec, plan, page);
  // D-13P: 每条缺口按已有的 gapPage 规则落到页，得到每页缺口计数（与质检侧栏同源，不另算）。
  const gapCounts = useMemo(() => {
    const list = plan?.pages ?? [];
    const counts = list.map(() => 0);
    for (const gap of spec?.missingEvidence ?? []) {
      const target = gapPage(gap.field, chapterOf(gap.field), list);
      if (target >= 0 && target < counts.length) counts[target] += 1;
    }
    return counts;
  }, [spec, plan]);
  if (!spec || !plan || !page) return <div className="bench-empty"><div className="bench-empty__title">无法预览这份报告规格</div><div className="bench-empty__hint">{error ?? "报告规格里没有可显示的页"}</div></div>;
  const items = pages.flatMap((p) => p.items);
  const showQuality = Boolean(spec.rubric?.total || spec.missingEvidence?.length || spec.slides.some((slide) => slide.evidenceIds?.length));
  return (
    <div className="deck-preview">
      <div className="deck-preview__bar">
        <span className="deck-preview__meta">{spec.title} · {pages.length} 页 · {items.filter((item) => item.kind === "table").length} 表 · {items.filter((item) => item.kind === "chart").length} 图{spec.asOf ? ` · 数据截止 ${spec.asOf}` : ""}</span>
        <div className="bench-seg">
          <button type="button" className="bench-seg__opt" disabled={index === 0} onClick={() => setCurrent(Math.max(0, index - 1))} aria-label="上一页">‹</button>
          <span className="deck-preview__count">{index + 1} / {pages.length}</span>
          <button type="button" className="bench-seg__opt" disabled={index >= pages.length - 1} onClick={() => setCurrent(Math.min(pages.length - 1, index + 1))} aria-label="下一页">›</button>
        </div>
      </div>
      <div className="deck-preview__main">
        <nav className="deck-thumbs" aria-label="幻灯片">
          {pages.map((p, i) => (
            <button
              key={i} type="button"
              className={"deck-thumb" + (i === index ? " deck-thumb--on" : "") + (gapCounts[i] ? " deck-thumb--gap" : "")}
              aria-current={i === index}
              title={gapCounts[i] ? `${p.title}（本页缺口 ${gapCounts[i]}）` : p.title}
              onClick={() => setCurrent(i)}
            >
              <span className="deck-thumb__no">{p.number}</span>
              <span className="deck-thumb__title">{p.title}</span>
            </button>
          ))}
        </nav>
        <div className="deck-stage">
          <PageMeta
            page={page}
            slides={slideIndexes(page).map((index) => spec.slides[index]).filter((slide): slide is DeckSlideSpec => Boolean(slide))}
            gapCount={gapCounts[index] ?? 0}
            density={spec.rubric?.evidenceDensity}
            hasRubric={Boolean(spec.rubric)}
            hasGapList={spec.missingEvidence !== undefined}
          />
          <DeckSlide page={page} palette={plan.palette} styled={plan.styled} asOf={plan.asOf} sources={sources} />
          {diagrams.map((source, i) => <figure key={i} className="deck-diagram"><MermaidView source={source} /></figure>)}
          <Notes page={page} pages={pages} />
        </div>
        {showQuality && <QualityPanel spec={spec} pages={pages} current={index} onJump={setCurrent} />}
      </div>
    </div>
  );
}
