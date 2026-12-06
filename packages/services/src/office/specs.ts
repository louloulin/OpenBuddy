/// <reference path="./officegen.d.ts" />
/**
 * Public Office document specs (20261206 ARCH-2 split): the types the engine tools, the workbench
 * preview and the deck exporters share. The pure type definitions moved to `@openbuddy/office-preview`
 * (20261206 ARCH-1) so the renderer never imports this Node-side package; here we re-export them and
 * keep the generator helpers.
 */
import { PassThrough } from "node:stream";

export type {
  DocxBlock, DocxSpec, PptxBlock, PptxChartType, PptxLayout, PptxSlideSpec, PptxSource, PptxSpec,
  XlsxSheetSpec, XlsxSpec,
} from "@openbuddy/office-preview/types";
export { PPTX_CHART_TYPES } from "@openbuddy/office-preview/types";

export interface PptxBuildOptions {
  /** Maps an image block path to an absolute, already-authorised file path; null skips the image. */
  resolveImage?: (path: string) => string | null;
}

export const LIMITS = {
  docxBlocks: 500,
  tableRows: 500,
  tableCols: 30,
  sheets: 20,
  sheetRows: 10_000,
  sheetCols: 64,
  slides: 100,
  bullets: 40,
  blocks: 12,
  slideTableRows: 14,
  slideTableCols: 12,
  chartCategories: 24,
  chartSeries: 6,
  kpis: 6,
} as const;

export const bad = (message: string): never => {
  throw new Error(message);
};

export type Generator = {
  on(event: "error", listener: (error: Error) => void): unknown;
  generate(stream: NodeJS.WritableStream): void;
};

export const collect = (doc: Generator): Promise<Uint8Array> =>
  new Promise((resolve, reject) => {
    const stream = new PassThrough();
    const chunks: Buffer[] = [];
    stream.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
    stream.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks))));
    stream.on("error", reject);
    doc.on("error", reject);
    doc.generate(stream);
  });
