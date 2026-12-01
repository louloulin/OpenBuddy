// platform 是桥接层（与 client 并列），只允许依赖 protocol，因此直接调用 preload 暴露的
// window.openbuddy.invoke，而不是经由 @openbuddy/client/ipc。
interface InvokeBridge { invoke(command: string, payload?: unknown): Promise<unknown> }

function preloadBridge(): InvokeBridge | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { openbuddy?: InvokeBridge }).openbuddy;
}

/** Write text to the system clipboard through the main process (renderer clipboard permission is denied). */
export async function copyText(text: string): Promise<void> {
  const bridge = preloadBridge();
  if (bridge) {
    await bridge.invoke("clipboard_write_text", { text });
    return;
  }
  if (!navigator.clipboard?.writeText) throw new Error("clipboard_unavailable");
  await navigator.clipboard.writeText(text);
}

/** Run a native edit command (paste etc.) on the focused element. */
export async function editCommand(action: "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll"): Promise<void> {
  const bridge = preloadBridge();
  if (!bridge) throw new Error("Electron preload bridge is unavailable");
  await bridge.invoke("window_edit", { action });
}
