import { useState } from "react";
import { pluginsRetireLegacy, pluginsRetryMigration, type PluginMigrationStatus } from "@openbuddy/client/agent-client";
import { t } from "@/shared/i18n";
import { appConfirm } from "../../../shared/ui/AppDialog";

const errText = (e: unknown) => String(e).replace(/^Error:\s*/, "");

/**
 * 迁移状态 (B1-12)：迁移失败时显示原因与「重试迁移」；迁移完成但旧加载器仍在服务时显示「改用新加载方式」。
 * 已改用新加载方式或没有迁移记录时不显示。
 */
export function PluginMigrationBanner({ migration, onChanged, onToast }: {
  migration?: PluginMigrationStatus;
  onChanged: () => void | Promise<void>;
  onToast?: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  if (!migration) return null;
  const failed = !!migration.failure;
  if (!failed && !(migration.done && migration.legacyActive)) return null;

  const act = async () => {
    if (!failed) {
      const ok = await appConfirm({ title: t("pluginMigration.retire"), message: t("pluginMigration.retireConfirm"), confirmLabel: t("pluginMigration.retire") });
      if (!ok) return;
    }
    setBusy(true);
    try {
      await (failed ? pluginsRetryMigration() : pluginsRetireLegacy());
      onToast?.(t(failed ? "pluginMigration.retried" : "pluginMigration.retired"));
      await onChanged();
    } catch (e) {
      onToast?.(t("pluginMigration.actionFailed", { error: errText(e) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pl-migration" role={failed ? "alert" : "status"}>
      <span className="pl-migration__text">
        {failed ? t("pluginMigration.failed", { reason: migration.failure!.error }) : t("pluginMigration.legacy")}
      </span>
      <button type="button" className="um-btn um-btn--grey" disabled={busy} onClick={() => void act()}>
        {t(failed ? "pluginMigration.retry" : "pluginMigration.retire")}
      </button>
    </div>
  );
}
