import { useMemo } from "react";
import type { ArtifactInfo } from "@openbuddy/client/agent-client";
import { readTextFile, saveTextAs } from "@openbuddy/client/agent-client";
import { friendlyError } from "@openbuddy/chat-core/error-format";
import { useSessionsStore } from "@/features/sessions/state/sessions-store";
import { useStableCallback } from "./hooks";
import type { ArtifactsApi } from "../artifact-api";
import type { BenchTarget } from "../../workbench";

/** Artifact actions for the in-turn cards (add to chat, export, revert) and the right panel. */
export function useArtifactActions(opts: {
  sessionId: string | null;
  artifacts: ArtifactInfo[];
  showBench: (target: BenchTarget) => void;
  revertTurn: (toolCallIds: string[], files: ArtifactInfo[]) => void | Promise<void>;
  putInComposer: (text: string) => void;
  relPath: (path: string) => string;
  toast: (msg: string) => void;
}) {
  const { sessionId, artifacts, showBench, revertTurn, putInComposer, relPath, toast } = opts;

  const handleAddToChat = useStableCallback((path: string) => {
    const current = sessionId ? useSessionsStore.getState().drafts[sessionId] ?? "" : "";
    putInComposer(`${current}${current && !current.endsWith(" ") ? " " : ""}\`${relPath(path)}\` `);
  });

  /** WorkBuddy 产物块「下载」：读出内容后经原生另存为写到用户选的位置。 */
  const exportArtifact = useStableCallback(async (path: string) => {
    try {
      const text = await readTextFile(path);
      const target = await saveTextAs(path.split(/[\\/]/).pop() || "artifact.txt", text);
      if (target) toast("已导出");
    } catch (e) {
      toast(`导出失败：${friendlyError(e)}`);
    }
  });

  const artifactsApi = useMemo<ArtifactsApi>(() => ({
    all: artifacts,
    open: (path) => showBench({ kind: "file", path }),
    openChanges: (path) => showBench({ kind: "changes", path }),
    openList: () => showBench({ kind: "list" }),
    addToChat: (path) => handleAddToChat(path),
    export: (path) => void exportArtifact(path),
    revert: (ids, files) => void revertTurn(ids, files),
  }), [artifacts, showBench, revertTurn, handleAddToChat, exportArtifact]);

  return { artifactsApi, handleAddToChat, exportArtifact };
}
