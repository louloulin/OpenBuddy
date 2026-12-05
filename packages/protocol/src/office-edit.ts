/**
 * 结构化 Office 单元格编辑的线协议（20261206 OF-2）。
 *
 * 与 `artifact_save`（整段文本）并列：这里只传改动过的单元格，宿主负责版本校验、
 * 检查点与原子保存。首版只接受字符串、数值、布尔与清空。
 */
export type OfficeCellValue = string | number | boolean | null;

export interface OfficeCellEdit {
  /** A1 记号，如 `B2`。 */
  ref: string;
  value: OfficeCellValue;
}

export interface OfficeCellEditInput {
  sessionId: string;
  path: string;
  sheet: string;
  edits: OfficeCellEdit[];
  /** 读到文件时的 sha256；用于拒绝外部修改后的盲存。 */
  expectedHash?: string;
}

export interface OfficeCellEditResult {
  changedSheets: string[];
}

// ── DOCX 受限段落编辑 (20261206 OF-3) ──────────────────────────────────────
export interface DocxParagraphEdit {
  /** 正文顶级段落序号（与 `office_preview_docx` 的 `paragraph` 字段一致，0 起）。 */
  paragraph: number;
  text: string;
}

export interface DocxParagraphEditInput {
  sessionId: string;
  path: string;
  edits: DocxParagraphEdit[];
  expectedHash?: string;
}

export interface DocxParagraphEditResult {
  changes: Array<{ paragraph: number; before: string; after: string }>;
}
export const DOCX_MAX_PARAGRAPH_EDITS = 100;
export const DOCX_MAX_PARAGRAPH_TEXT = 20_000;

/** 单元格地址：1–3 位列字母 + 行号（1 起）。 */
export const OFFICE_CELL_REF = /^[A-Z]{1,3}[1-9][0-9]{0,6}$/;
export const OFFICE_MAX_EDITS = 500;
export const OFFICE_MAX_TEXT = 32767;
