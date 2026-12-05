/**
 * Slide geometry, theme palettes and layout plans shared by the PPTX exporter (index.ts) and the
 * workbench deck preview (D-3). Public surface kept stable; implementation split into
 * `layout-geometry.ts` (units, palette, text metrics) and `layout-cards.ts` (block plans)
 * for the 20261206 ARCH-2 file-size budget.
 */
export * from "./layout-geometry.js";
export * from "./layout-cards.js";
