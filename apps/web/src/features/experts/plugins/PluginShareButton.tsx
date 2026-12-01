import { useState } from "react";
import { saveFileDialog } from "@openbuddy/client/api/native";
import { pluginsExport } from "@openbuddy/client/agent-client";
import { t } from "@/shared/i18n";
import type { PluginRow } from "./plugin-model";

const errText = (e: unknown) => String(e).replace(/^Error:\s*/, "");

/** Why sharing is unavailable, or undefined when the gate scan passed. */
export function shareBlockedReason(plugin: PluginRow): string | undefined {
  if (!plugin.id) return t("pluginShare.unscanned");
  if (!plugin.findings) return t("pluginShare.unscanned");
  const blocked = plugin.findings.filter((finding) => finding.severity === "block");
  if (blocked.length) return t("pluginShare.blocked", { reason: [...new Set(blocked.map((finding) => finding.rule))].join("、") });
  return undefined;
}

/** 分享 (B4-2)：门禁扫描通过才能导出带签名的 zip；未通过时按钮禁用并在 title 说明原因。 */
export function PluginShareButton({ plugin, onToast }: { plugin: PluginRow; onToast?: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  const blocked = shareBlockedReason(plugin);

  const share = async () => {
    if (!plugin.id) return;
    let dest: string | null = null;
    try {
      dest = await saveFileDialog({ title: t("pluginShare.title"), defaultPath: `${plugin.name}.zip`, filters: [{ name: "ZIP", extensions: ["zip"] }] });
    } catch (e) {
      onToast?.(t("pluginShare.failed", { error: errText(e) }));
      return;
    }
    if (!dest) return;
    if (!/\.zip$/i.test(dest)) dest = `${dest}.zip`;
    setBusy(true);
    try {
      const result = await pluginsExport(plugin.id, dest);
      if (result.ok) onToast?.(t("pluginShare.done", { path: result.path ?? dest }));
      else onToast?.(t("pluginShare.blocked", { reason: result.reasons.join("、") }));
    } catch (e) {
      onToast?.(t("pluginShare.failed", { error: errText(e) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="pl-share" title={blocked}>
      <button type="button" className="um-btn um-btn--grey" disabled={busy || !!blocked} onClick={() => void share()}>
        {t("pluginShare.share")}
      </button>
      {blocked && <span className="pl-muted pl-share__reason">{blocked}</span>}
    </span>
  );
}
