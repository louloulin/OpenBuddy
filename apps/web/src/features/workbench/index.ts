// Public API of the workbench feature (20261115-md §5.2: other features import it from here).
export { confirmOverwrite, filesTouchedBy, revertToolCalls } from "./revert";
export { Workbench } from "./Workbench";
export type { BenchTarget } from "./Workbench";
export { ArtifactPreview, useFileContent } from "./ArtifactPreview";
export { MermaidView } from "./MermaidView";
export { deckSidecarFor, useDeckSidecar } from "./deck-sidecar";
export { parseDeckSpec } from "./DeckPreview";
export type { DeckReferenceProfile, DeckSpec } from "./DeckPreview";
export { BLOCK_NAMES, ReferenceCompare, reportBlocks } from "./ReferenceCompare";
export { DiffBlock } from "./DiffBlock";
export { ChangesView } from "./ChangesView";
export {
  KIND_GLYPH,
  KIND_LABEL,
  benchKind,
  extOf,
  fence,
  formatSize,
  imageMime,
  parseCsv,
} from "./bench-kind";
export type { BenchKind } from "./bench-kind";
export { useArtifactsStore, selectArtifacts, selectArtifactsVersion } from "./state/artifacts-store";
