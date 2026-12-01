import { lazy, Suspense, useEffect, useState } from "react";
import { PLUGIN_STUDIO_EVENT, type PluginStudioOpenDetail } from "./open";

// B2-6：工作室本体单独成 chunk，只有收到打开事件后才加载，不进入口 JS。
const PluginStudio = lazy(() => import("./PluginStudio").then((m) => ({ default: m.PluginStudio })));

/** 挂在 App 根部：监听「继续修改」等入口发出的打开事件。 */
export function PluginStudioHost() {
  const [open, setOpen] = useState<{ draft?: string; seq: number } | null>(null);
  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<PluginStudioOpenDetail>).detail ?? {};
      setOpen((prev) => ({ draft: detail.draft, seq: (prev?.seq ?? 0) + 1 }));
    };
    window.addEventListener(PLUGIN_STUDIO_EVENT, onOpen);
    return () => window.removeEventListener(PLUGIN_STUDIO_EVENT, onOpen);
  }, []);
  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <PluginStudio key={open.seq} initialDraft={open.draft} onClose={() => setOpen(null)} />
    </Suspense>
  );
}
