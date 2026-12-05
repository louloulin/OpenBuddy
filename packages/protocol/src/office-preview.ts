/**
 * DOCX 内置预览的线协议（20261206 OF-3）。
 *
 * 预览是只读能力：宿主把 DOCX 解析成一份结构化文档，渲染层按结构渲染，
 * 不直接接触 OOXML。格式适配器在 `packages/services/src/office`，这里只放类型。
 */

/** 一段行内文字（run）。 */
export interface DocxRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  /** 文字颜色（`RRGGBB`）。 */
  color?: string;
  /** 字号（半点单位，与 OOXML 的 `w:sz` 一致）。 */
  fontSize?: number;
  /** 外部链接目标（http/https/mailto）。 */
  link?: string;
}

export type DocxAlign = "left" | "center" | "right" | "justify";

/** 列表标记：有序（编号）/ 无序（项目符号）与层级。 */
export interface DocxListMarker {
  ordered: boolean;
  level: number;
}

/** 表格单元格（可含段落、嵌套表格）。 */
export interface DocxCell {
  blocks: DocxBlock[];
  /** 跨列数（`w:gridSpan`）。 */
  colspan?: number;
  /** 跨行数（`w:vMerge`，不含续接行）。 */
  rowspan?: number;
  /** 表头行（首行，通常加粗并重复）。 */
  header?: boolean;
  /** 单元格底色（`RRGGBB`）。 */
  background?: string;
}

/** 文档块。 */
export type DocxBlock =
  /** `paragraph` 是正文顶级段落序号（仅纯文字段落有）；受限段落编辑用它定位。 */
  | { kind: "heading"; level: number; runs: DocxRun[]; title?: boolean; paragraph?: number }
  | { kind: "paragraph"; runs: DocxRun[]; align?: DocxAlign; list?: DocxListMarker; paragraph?: number }
  | { kind: "quote"; runs: DocxRun[]; paragraph?: number }
  | { kind: "table"; rows: DocxCell[][]; widths?: number[] }
  | { kind: "image"; src: string; width?: number; height?: number; alt?: string }
  | { kind: "pagebreak" };

export interface DocxPreviewMeta {
  /** ZIP 包里的部件数（用于确认未触及的包部件原样保留）。 */
  partCount: number;
  imageCount: number;
  /** 因体积/条目上限被截断。 */
  truncated: boolean;
  /** 不支持或被跳过的内容（修订、批注、文本框等）。 */
  warnings: string[];
  /** 原文件的 sha256；受限段落保存时用于版本校验。 */
  hash: string;
}

/** 一份 DOCX 的预览结果。 */
export interface DocxPreview {
  /** 文档标题（`docProps/core.xml` 的 `dc:title`）。 */
  title?: string;
  blocks: DocxBlock[];
  /** 纯文本（复制、搜索用）。 */
  text: string;
  meta: DocxPreviewMeta;
}

// ── PPTX 内置预览（20261206 OF-4）────────────────────────────────────
//
// 外部 PPTX 没有 `.deck.json` 版式源，这里只做离线的**结构预览**：读幻灯片
// 的标题、正文层级、备注、主题色与尺寸，按结构渲染；不做像素级还原（那需要
// 完整的版式引擎，见计划 OF-4 的选型结论）。图片/图表只计数并如实提示。

/** PPTX 里的一段正文。 */
export interface PptxParagraph {
  text: string;
  /** 缩进级别（`a:pPr@lvl`，0 起）。 */
  level: number;
  /** 是否项目符号段落（外部 PPTX 的 `a:buChar` / `a:buAutoNum`）。 */
  bullet: boolean;
}

/** 一页幻灯片。 */
export interface PptxSlide {
  /** 页序号（1 起）。 */
  index: number;
  /** 标题（标题占位符优先，退化为字号最大的文本框）。 */
  title: string;
  paragraphs: PptxParagraph[];
  /** 演讲者备注（没有则省略）。 */
  notes?: string;
  /** 图片数（结构预览不渲染图片，只提示）。 */
  images: number;
  /** 图表数。 */
  charts: number;
  /** 表格数（表格按文本展开到 paragraphs）。 */
  tables: number;
}

/** 主题：背景、文字与 6 个强调色，外加中西文字体。 */
export interface PptxTheme {
  background: string | null;
  text: string | null;
  accent1: string | null;
  accent2: string | null;
  accent3: string | null;
  accent4: string | null;
  accent5: string | null;
  accent6: string | null;
  majorFont: string | null;
  minorFont: string | null;
}

export interface PptxPreviewMeta {
  partCount: number;
  slideCount: number;
  truncated: boolean;
  warnings: string[];
  /** 原文件的 sha256。 */
  hash: string;
  /** 幻灯片尺寸（EMU）。 */
  width: number;
  height: number;
}

/** 一份 PPTX 的结构预览。 */
export interface PptxPreview {
  title?: string;
  slides: PptxSlide[];
  theme: PptxTheme;
  /** 纯文本（复制、搜索用）。 */
  text: string;
  meta: PptxPreviewMeta;
}
