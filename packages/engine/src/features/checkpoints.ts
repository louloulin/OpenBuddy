import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve as resolvePath } from "node:path";
import { applyXlsxCellEdits, XlsxEditError } from "@openbuddy/services/office/xlsx-edit";
import { applyDocxParagraphEdits, DocxEditError } from "@openbuddy/services/office/docx-edit";
import type { OfficeCellEdit } from "@openbuddy/protocol/office-edit";
import type { EngineContext } from "../engine-context.js";

/** A path this session may write: inside its workspace. */
export function writablePath(engine: EngineContext, id: string, path: string) {
  const cwd = engine.slot(id).session.sessionManager.getCwd();
  const target = resolvePath(cwd, path);
  const rel = relative(resolvePath(cwd), target);
  if (!isAbsolute(path) || rel === "" || rel.startsWith("..") || isAbsolute(rel)) throw Error("path_outside_workspace: 只能修改工作区内的文件");
  return target;
}
export function checkpointList(engine: EngineContext, id: string, path?: string) { return engine.checkpoints.list(id, path); }
export function checkpointRead(engine: EngineContext, id: string, hash: string) { return engine.checkpoints.read(id, hash); }
export async function checkpointRestore(engine: EngineContext, id: string, path: string, hash: string | null) {
  await engine.checkpoints.restore(id, engine.writablePath(id, path), hash);
  engine.emit("agent://artifacts", { sessionId: id });
}
export async function turnRevert(engine: EngineContext, id: string, toolCallIds: string[], opts: { skip?: string[]; force?: boolean } = {}) {
  if (engine.slot(id).busy) throw Error("会话忙碌");
  const result = await engine.checkpoints.revert(id, toolCallIds, opts);
  if (result.restored.length) engine.emit("agent://artifacts", { sessionId: id });
  return result;
}
export async function artifactSave(engine: EngineContext, id: string, path: string, content: string, origin: "user" | "apply" = "user") {
  await engine.checkpoints.userSave(id, engine.writablePath(id, path), content, origin);
  engine.emit("agent://artifacts", { sessionId: id });
}

/** 只改目标单元格；版本校验、快照与原子替换交给检查点存储。 */
export async function artifactEditCells(
  engine: EngineContext,
  id: string,
  path: string,
  input: { sheet: string; edits: OfficeCellEdit[]; expectedHash?: string; preview?: boolean },
  opts: { source?: "user" | "tool"; toolCallId?: string } = {},
): Promise<{ changedSheets: string[]; changes: Array<{ sheet: string; ref: string; before: unknown; after: unknown }> }> {
  const target = engine.writablePath(id, path);
  const bytes = await readFile(target);
  const actualHash = createHash("sha256").update(bytes).digest("hex");
  // 提案/保存都先核对版本：外部已改过就拒绝，避免用过期草稿覆盖。
  if (input.expectedHash && input.expectedHash !== actualHash) throw Error("stale_file: 文件已被外部修改，请重新加载后再保存");
  let result;
  try {
    result = applyXlsxCellEdits(new Uint8Array(bytes), input.edits.map((edit) => ({ sheet: input.sheet, ref: edit.ref, value: edit.value })));
  } catch (error) {
    if (error instanceof XlsxEditError) throw Error(`${error.code}: ${error.message}`);
    throw error;
  }
  // 只预览不落盘（AI 修改提案）：返回改动单元格的前后值。
  if (input.preview) return { changedSheets: result.changedSheets, changes: result.changes };
  await engine.checkpoints.saveBytes(id, target, result.bytes, {
    expectedHash: input.expectedHash,
    source: opts.source ?? "user",
    ...(opts.toolCallId ? { toolCallId: opts.toolCallId } : {}),
  });
  engine.emit("agent://artifacts", { sessionId: id });
  return { changedSheets: result.changedSheets, changes: result.changes };
}

/** DOCX 受限段落编辑（OF-3）：与单元格编辑共用版本校验、检查点与原子保存。 */
export async function artifactEditDocx(
  engine: EngineContext,
  id: string,
  path: string,
  input: { edits: Array<{ paragraph: number; text: string }>; expectedHash?: string },
  opts: { source?: "user" | "tool"; toolCallId?: string } = {},
): Promise<{ changes: Array<{ paragraph: number; before: string; after: string }> }> {
  const target = engine.writablePath(id, path);
  const bytes = await readFile(target);
  const actualHash = createHash("sha256").update(bytes).digest("hex");
  if (input.expectedHash && input.expectedHash !== actualHash) throw Error("stale_file: 文件已被外部修改，请重新加载后再保存");
  let result;
  try {
    result = applyDocxParagraphEdits(new Uint8Array(bytes), input.edits);
  } catch (error) {
    if (error instanceof DocxEditError) throw Error(`${error.code}: ${error.message}`);
    throw error;
  }
  await engine.checkpoints.saveBytes(id, target, result.bytes, {
    expectedHash: input.expectedHash,
    source: opts.source ?? "user",
    ...(opts.toolCallId ? { toolCallId: opts.toolCallId } : {}),
  });
  engine.emit("agent://artifacts", { sessionId: id });
  return { changes: result.changes };
}
