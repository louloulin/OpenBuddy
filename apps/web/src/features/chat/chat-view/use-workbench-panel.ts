import { useCallback, useEffect, useRef, useState } from "react";
import type { ArtifactInfo } from "@openbuddy/client/agent-client";
import { useArtifactsStore, selectArtifacts, selectArtifactsVersion, filesTouchedBy, revertToolCalls, type BenchTarget } from "../../workbench";
import { takePendingArtifact } from "@/shared/state/artifact-window-route";
import { matchShortcut } from "@/shared/lib/shortcuts";
import { appConfirm } from "../../../shared/ui/AppDialog";
import { useStableCallback } from "./hooks";

/** 工作台当前的固定类目；动态文件 tab 不复位它，顶栏据此决定地球按钮高亮。 */
export type ActiveBenchTab = "list" | "files" | "outline" | "browser" | "computer";

/** Right-panel state, artifact index and revert actions (§5.10 / §10.6). */
export function useWorkbenchPanel(opts: { sessionId: string | null; streaming: boolean; toast: (msg: string) => void }) {
  const { sessionId, streaming, toast } = opts;
  const [panelOpen, setPanelOpen] = useState(false);
  const [benchFocus, setBenchFocus] = useState<BenchTarget>({ kind: "list" });
  const [activeBenchTab, setActiveBenchTab] = useState<ActiveBenchTab>("list");
  const artifacts = useArtifactsStore(selectArtifacts(sessionId));
  const artifactsVersion = useArtifactsStore(selectArtifactsVersion(sessionId));
  const refreshArtifacts = useStableCallback(() => { if (sessionId) void useArtifactsStore.getState().refresh(sessionId); });

  // Refresh whenever a turn settles (catches missed events).
  const wasStreaming = useRef(streaming);
  useEffect(() => {
    if (wasStreaming.current && !streaming && sessionId) refreshArtifacts();
    wasStreaming.current = streaming;
  }, [sessionId, streaming, refreshArtifacts]);
  useEffect(() => {
    setPanelOpen(false);
    setBenchFocus({ kind: "list" });
    setActiveBenchTab("list");
  }, [sessionId]);

  const showBench = useCallback((target: BenchTarget) => {
    setBenchFocus(target);
    setPanelOpen(true);
  }, []);
  const handleOpenArtifacts = useCallback(() => showBench({ kind: "list" }), [showBench]);

  // G3-3: a window opened with `#/artifact/…` shows that file straight away.
  useEffect(() => {
    if (!sessionId) return;
    const path = takePendingArtifact(sessionId);
    if (!path) return;
    setPanelOpen(true);
    setBenchFocus({ kind: "file", path });
  }, [sessionId]);
  // Ctrl/Cmd+\ toggles the panel (§5.10).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (matchShortcut(e, "togglePanel")) {
        e.preventDefault();
        setPanelOpen((open) => { if (!open) setBenchFocus({ kind: "list" }); return !open; });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const revertTurn = useStableCallback(async (toolCallIds: string[], files: ArtifactInfo[]) => {
    if (!sessionId || streaming) return;
    const names = files.map((f) => f.path.split(/[\\/]/).pop()).join("、");
    const ok = await appConfirm({ title: `撤销本轮对 ${files.length} 个文件的改动？`, message: `${names}\n每个文件当前的内容会先留存为一个版本，可以再还原回来。新建的文件会移到废纸篓。`, confirmLabel: "撤销改动" });
    if (ok) await revertToolCalls(sessionId, toolCallIds, { onToast: toast, onChanged: refreshArtifacts });
  });

  return { panelOpen, setPanelOpen, benchFocus, setBenchFocus, activeBenchTab, setActiveBenchTab, artifacts, artifactsVersion, refreshArtifacts, showBench, handleOpenArtifacts, revertTurn };
}

export { filesTouchedBy };
