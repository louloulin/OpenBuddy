/**
 * AI2UI 功能对外出口（§5.2 feature boundary）。跨 feature 引用请走这里，
 * 不要深链到具体文件（例如 gallery.tsx / components.tsx）。
 */
export { Ai2uiSurfaceView, type Ai2uiSurfaceViewProps } from "./Ai2uiSurfaceView";
export { Ai2uiGallery } from "./gallery";
export { AI2UI_GALLERY_SAMPLES, ALL_GALLERY_TYPES, type GallerySample } from "./gallery-samples";
