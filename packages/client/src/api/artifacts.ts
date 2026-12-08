// §5.3 `artifacts` module: artifacts_list, checkpoint_list / read / restore, turn_revert, artifact_save.
import { invoke } from "../ipc";
import type { DocxPreview, PptxPreview } from "@openbuddy/protocol/office-preview";

// ── 产物 / 文件快照 (20261115-ui U1/U2) ──────────────────────────────────

/** A file the agent created or modified in a session (write/edit only). */
export interface ArtifactInfo {
  path: string;
  status: "created" | "modified";
  toolCallIds: string[];
  added: number;
  removed: number;
  firstAt: number;
  lastAt: number;
  exists: boolean;
  size?: number;
  /** Written from an answer's code block with 「应用」. */
  applied?: boolean;
}

/** A file's content right before / after one change (sha256 of each; null = absent). */
export interface CheckpointRecord {
  id: string;
  toolCallId?: string;
  path: string;
  before: string | null;
  after: string | null;
  at: number;
  source: "tool" | "user" | "restore" | "apply";
  skipped?: "too_large";
}

export interface RevertResult {
  restored: string[];
  conflicts: { path: string; reason: "changed_since" | "missing_snapshot" }[];
}

export const artifactsList = (sessionId: string) => invoke<ArtifactInfo[]>("artifacts_list", { sessionId });
/** G3-5: artifacts across every task in a workspace, read from disk (no session load needed). */
export interface WorkspaceArtifact {
  sessionId: string;
  sessionTitle: string;
  path: string;
  lastAt: number;
  size?: number;
  exists: boolean;
}
/** 跨任务产物汇总；不传 cwd 时按全局（host 本就忽略 cwd，这里只是避开空串校验）。 */
export const artifactsWorkspaceList = (cwd?: string) =>
  invoke<WorkspaceArtifact[]>("artifacts_workspace_list", cwd ? { cwd } : {});
export const checkpointList = (sessionId: string, path?: string) => invoke<CheckpointRecord[]>("checkpoint_list", path ? { sessionId, path } : { sessionId });
export const checkpointRead = (sessionId: string, hash: string) => invoke<{ text?: string; base64?: string; binary: boolean; size: number }>("checkpoint_read", { sessionId, hash });
export const checkpointRestore = (sessionId: string, path: string, hash: string | null) => invoke<void>("checkpoint_restore", { sessionId, path, hash });
export const turnRevert = (sessionId: string, toolCallIds: string[], opts: { skip?: string[]; force?: boolean } = {}) =>
  invoke<RevertResult>("turn_revert", { sessionId, toolCallIds, ...(opts.skip ? { skip: opts.skip } : {}), ...(opts.force ? { force: true } : {}) });
export const artifactSave = (sessionId: string, path: string, content: string, origin?: "apply") => invoke<void>("artifact_save", { sessionId, path, content, ...(origin ? { origin } : {}) });
/** 20261206 OF-2: edit XLSX cells in place; the host checks the version, checkpoints, then replaces atomically. */
export const artifactEditCells = (input: { sessionId: string; path: string; sheet: string; edits: Array<{ ref: string; value: string | number | boolean | null }>; expectedHash?: string }) =>
  invoke<{ changedSheets: string[] }>("artifact_edit_cells", input);
/** 20261206 OF-3: edit top-level DOCX paragraphs in place (checkpointed, version-checked). */
export const artifactEditDocx = (input: { sessionId: string; path: string; edits: Array<{ paragraph: number; text: string }>; expectedHash?: string }) =>
  invoke<{ changes: Array<{ paragraph: number; before: string; after: string }> }>("artifact_edit_docx", input);
/** D-6: export a `.deck.json` report spec to pptx / docx / xlsx through ob_pptx / ob_docx / ob_xlsx. */
export const deckExport = (sessionId: string, path: string, format: "pptx" | "docx" | "xlsx") => invoke<{ path: string; created: boolean }>("deck_export", { sessionId, path, format });
/** 20261206 OF-3: DOCX 内置预览（只读）。宿主解析成结构化文档，渲染层只负责显示。 */
export const officePreviewDocx = (path: string) => invoke<DocxPreview>("office_preview_docx", { path });
/** 20261206 OF-4: PPTX 内置结构预览（只读）。标题/正文/备注/主题，不做像素级还原。 */
export const officePreviewPptx = (path: string) => invoke<PptxPreview>("office_preview_pptx", { path });
