/**
 * DOCX 的辅助部件（样式、编号、关系表）—— 给 DOCX 预览用。
 *
 * 只解析，不改写：预览是只读能力，OOXML 包里的每个部件都原样保留。
 */
import { attr, childrenNamed, findDescendant, firstChild, parseXml, textOf, type XmlElement } from "./xml.js";

export interface DocxStyle {
  id: string;
  /** 样式显示名（`w:name`）。 */
  name: string;
  /** 大纲级别（0 起）；标题样式据此推断层级。 */
  outlineLevel?: number;
}

export interface DocxNumbering {
  /** `numId` → 是否有序编号（false 为项目符号）。 */
  ordered: Map<string, boolean>;
  /** `numId` → 各级级别的编号形式（`decimal` / `bullet` / …）。 */
  levels: Map<string, Map<string, string>>;
}

export interface DocxRel {
  /** 关系目标（包内路径或外部 URL）。 */
  target: string;
  /** 是否外部链接。 */
  external: boolean;
  /** 关系类型（末段，如 `image` / `hyperlink`）。 */
  type: string;
}

const HEADING_NAME = /^(?:heading|标题)\s*(\d)/i;

/** 样式表：`styleId` → 样式。 */
export function parseStyles(xml: string | undefined): Map<string, DocxStyle> {
  const styles = new Map<string, DocxStyle>();
  if (!xml) return styles;
  const root = parseXml(xml);
  for (const style of childrenNamed(root, "w:style")) {
    const id = attr(style, "w:styleId");
    if (!id) continue;
    const name = attr(firstChild(style, "w:name"), "w:val") ?? "";
    const outline = attr(findDescendant(firstChild(style, "w:pPr"), "w:outlineLvl"), "w:val");
    const level = outline !== undefined && /^\d+$/.test(outline) ? Number(outline) : undefined;
    styles.set(id, { id, name, outlineLevel: level });
  }
  return styles;
}

/** 编号表：段落如何变成有序/无序列表。 */
export function parseNumbering(xml: string | undefined): DocxNumbering {
  const ordered = new Map<string, boolean>();
  const levels = new Map<string, Map<string, string>>();
  if (!xml) return { ordered, levels };
  const root = parseXml(xml);
  const abstracts = new Map<string, Map<string, string>>();
  for (const abstract of childrenNamed(root, "w:abstractNum")) {
    const id = attr(abstract, "w:abstractNumId");
    if (!id) continue;
    const perLevel = new Map<string, string>();
    for (const lvl of childrenNamed(abstract, "w:lvl")) {
      const ilvl = attr(lvl, "w:ilvl") ?? "0";
      perLevel.set(ilvl, attr(firstChild(lvl, "w:numFmt"), "w:val") ?? "decimal");
    }
    abstracts.set(id, perLevel);
  }
  for (const num of childrenNamed(root, "w:num")) {
    const numId = attr(num, "w:numId");
    const abstractId = attr(firstChild(num, "w:abstractNumId"), "w:val");
    if (!numId || !abstractId) continue;
    const perLevel = abstracts.get(abstractId);
    if (!perLevel) continue;
    levels.set(numId, perLevel);
    ordered.set(numId, ![...perLevel.values()].every((fmt) => fmt === "bullet"));
  }
  return { ordered, levels };
}

/** 关系表：`rId` → 目标。 */
export function parseRels(xml: string | undefined): Map<string, DocxRel> {
  const rels = new Map<string, DocxRel>();
  if (!xml) return rels;
  const root = parseXml(xml);
  for (const rel of childrenNamed(root, "Relationship")) {
    const id = attr(rel, "Id");
    const target = attr(rel, "Target");
    if (!id || !target) continue;
    const type = attr(rel, "Type") ?? "";
    rels.set(id, {
      target,
      external: attr(rel, "TargetMode") === "External",
      type: type.split("/").pop() ?? type,
    });
  }
  return rels;
}

/** 关系目标 → 包内路径（相对 `word/` 的目标会被补上前缀）。 */
export function resolvePartPath(target: string, base = "word"): string {
  if (target.startsWith("/")) return target.slice(1);
  if (target.startsWith("../")) return target.replace(/^(\.\.\/)+/, "");
  return `${base}/${target.replace(/^\.\//, "")}`;
}

/** 段落样式 → 标题层级（1–6）；不是标题返回 undefined。 */
export function headingLevel(styleId: string | undefined, styles: Map<string, DocxStyle>): number | undefined {
  if (!styleId) return undefined;
  const style = styles.get(styleId);
  if (!style) {
    const direct = /^Heading([1-6])$/i.exec(styleId);
    return direct ? Number(direct[1]) : undefined;
  }
  const byName = HEADING_NAME.exec(style.name.trim());
  if (byName) return Math.min(6, Math.max(1, Number(byName[1])));
  if (style.outlineLevel !== undefined && style.outlineLevel >= 0) {
    return Math.min(6, style.outlineLevel + 1);
  }
  return undefined;
}

/** 标题样式（Word 的 Title）。 */
export function isTitleStyle(styleId: string | undefined, styles: Map<string, DocxStyle>): boolean {
  if (!styleId) return false;
  const style = styles.get(styleId);
  const name = (style?.name ?? styleId).trim().toLowerCase();
  return name === "title" || name === "标题";
}

/** 引用样式（Quote / Intense Quote）。 */
export function isQuoteStyle(styleId: string | undefined, styles: Map<string, DocxStyle>): boolean {
  if (!styleId) return false;
  const style = styles.get(styleId);
  const name = (style?.name ?? styleId).trim().toLowerCase();
  return name.includes("quote") || name.includes("引用");
}

/** 文档标题（`docProps/core.xml`）。 */
export function parseCoreTitle(xml: string | undefined): string | undefined {
  if (!xml) return undefined;
  try {
    const root = parseXml(xml);
    const title = textOf(findDescendant(root, "dc:title")).trim();
    return title || undefined;
  } catch {
    return undefined;
  }
}

/** 段落里的纯文本（表格单元格的快速取值）。 */
export function paragraphText(paragraph: XmlElement): string {
  return textOf(paragraph).replace(/\s+/g, " ").trim();
}
