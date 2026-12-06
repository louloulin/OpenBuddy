/**
 * 工作台 DeckSpec 的类型（20261206 ARCH-1）：预览组件与参考资料对比都要用，单独放在这里，
 * 避免 DeckPreview ↔ ReferenceCompare 因类型互相引用形成循环依赖。
 */
import type { PptxBlock, PptxLayout, PptxSlideSpec, PptxTheme } from "@openbuddy/office-preview/types";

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
