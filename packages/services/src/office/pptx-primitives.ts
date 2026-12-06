/// <reference path="./officegen.d.ts" />
/**
 * PowerPoint drawing primitives shared by the deck renderer and its chart/block helpers
 * (20261206 ARCH-2 split). No pagination or slide-type logic lives here.
 */
import officegen from "officegen";
import { type DiagramPlan, stringOf } from "@openbuddy/office-preview/diagram";
import { BODY_W, COLOR, FONT, MARGIN, type Palette } from "@openbuddy/office-preview/layout";
import type { PptxBuildOptions, PptxSource } from "./specs.js";

/** Shape name of decorative objects (accent bars, page numbers): they carry no content. */
export const DECO = "ob-deco";
export const emu = (value: number): string => `${Math.max(0, Math.round(value))}emu`;

/** Width estimate of a number run in ems, so a unit can sit right after it on the same line. */
export const textEmWidth = (value: string): number => {
  let em = 0;
  for (const glyph of String(value)) {
    const code = glyph.codePointAt(0) ?? 0;
    if (/\s/u.test(glyph)) em += 0.3;
    else if (code >= 0x2e80) em += 1;
    else if (/\d/u.test(glyph)) em += 0.58;
    else if (/[.,%‰]/u.test(glyph)) em += 0.35;
    else em += 0.55;
  }
  return em;
};

export type PptxDoc = ReturnType<typeof officegen>;
export type SlideHandle = {
  addText(text: string, options: Record<string, unknown>): void;
  addTable(rows: Array<Array<string | { val: string; opts?: Record<string, unknown> }>>, options: Record<string, unknown>): void;
  addChart(data: Record<string, unknown>, done: () => void, fail?: (error: unknown) => void): void;
  /** officegen's OfficeChart for a chart description (used to post-process its XML before addChart). */
  createChart?: (data: Record<string, unknown>) => { toXML(): string };
  addImage(path: string, options: Record<string, unknown>): void;
  addShape(shape: string, options: Record<string, unknown>): void;
  setSpeakerNote?: (text: string) => void;
  /** Solid slide background (officegen writes it as <p:bg>). */
  back?: string;
};

export interface RenderState {
  readonly charts: Promise<void>[];
  readonly sources: ReadonlyMap<string, PptxSource>;
  readonly options: PptxBuildOptions;
  readonly palette: Palette;
  /** Theme explicitly requested: draw accent bars, page numbers, KPI cards and coloured cover / section slides. */
  readonly styled: boolean;
}

export const textBox = (slide: SlideHandle, value: string, x: number, y: number, cx: number, cy: number, style: Record<string, unknown> = {}): void => {
  slide.addText(value, { x: emu(x), y: emu(y), cx: emu(cx), cy: emu(cy), font_face: FONT, font_size: 16, color: COLOR.ink, ...style });
};

/** Filled rectangle without text, marked decorative. */
export const decoRect = (slide: SlideHandle, x: number, y: number, cx: number, cy: number, fill: string, shape = "rect"): void => {
  slide.addShape(shape, { x: emu(x), y: emu(y), cx: emu(cx), cy: emu(cy), fill, line: fill, name: DECO });
};

/** One text box whose lines carry their own size / weight / colour (e.g. a KPI value above its label). */
export const richBox = (
  slide: SlideHandle,
  runs: ReadonlyArray<{ text: string; size: number; color: string; bold?: boolean }>,
  x: number, y: number, cx: number, cy: number,
  style: Record<string, unknown> = {},
): void => {
  // officegen writes the box alignment only on the first paragraph; paragraphs opened by breakLine lose it.
  // A leading newline inside a run opens the new paragraph with the box alignment, so aligned boxes use that.
  const aligned = style.align === "center" || style.align === "right";
  const text = runs.map((run, index) => ({
    text: aligned && index > 0 ? `\n${run.text}` : run.text,
    options: {
      font_face: FONT, font_size: run.size, color: run.color, bold: Boolean(run.bold),
      ...(!aligned && index < runs.length - 1 ? { breakLine: true } : {}),
    },
  }));
  (slide.addText as (value: unknown, options: Record<string, unknown>) => void)(text, { x: emu(x), y: emu(y), cx: emu(cx), cy: emu(cy), font_face: FONT, ...style });
};

/** One paragraph of differently sized runs (a big number followed by its unit on the same line). */
export const inlineBox = (
  slide: SlideHandle,
  runs: ReadonlyArray<{ text: string; size: number; color: string; bold?: boolean }>,
  x: number, y: number, cx: number, cy: number,
  style: Record<string, unknown> = {},
): void => {
  const text = runs.filter((run) => run.text).map((run) => ({
    text: run.text,
    options: { font_face: FONT, font_size: run.size, color: run.color, bold: Boolean(run.bold) },
  }));
  (slide.addText as (value: unknown, options: Record<string, unknown>) => void)(text, { x: emu(x), y: emu(y), cx: emu(cx), cy: emu(cy), font_face: FONT, ...style });
};

/** Draws a straight line from (x1, y1) to (x2, y2); flips encode the direction, the arrow sits at the end. */
export const drawLine = (slide: SlideHandle, line: DiagramPlan["lines"][number], top: number): void => {
  slide.addShape("line", {
    x: emu(Math.min(line.x1, line.x2)),
    y: emu(top + Math.min(line.y1, line.y2)),
    cx: emu(Math.abs(line.x2 - line.x1)),
    cy: emu(Math.abs(line.y2 - line.y1)),
    line: line.color,
    line_size: line.size,
    ...(line.arrow ? { line_tail: "triangle" } : {}),
    ...(line.x2 < line.x1 ? { flip_horizontal: true } : {}),
    ...(line.y2 < line.y1 ? { flip_vertical: true } : {}),
  });
};

/** Caption under a native diagram, in the same spot and style as a table caption. */
export const diagramCaption = (slide: SlideHandle, caption: string, y: number): void => {
  const value = `${caption ? `${stringOf(caption, 120)}；` : ""}图形在工作台预览中可交互`;
  textBox(slide, value, MARGIN, y + 27_432, BODY_W, 246_888, { font_size: 11, color: COLOR.muted });
};
