import { useState, type ReactNode } from "react";
import { ChevronLeftIcon, PluginsIcon, ShieldAlertIcon, ShieldCheckIcon } from "@openbuddy/ui/icon/icons/index";
import { pluginsAction, pluginsSetComponent } from "@openbuddy/client/agent-client";
import { t } from "@/shared/i18n";
import { appConfirm } from "../../../shared/ui/AppDialog";
import { formatTime, hasExecutable, isBuiltinPlugin, sourceText, type PluginRow } from "./plugin-model";
import { AssistantDetail } from "./AssistantDetail";
import { PluginUsageTab } from "./PluginUsageTab";
import { PluginShareButton } from "./PluginShareButton";
import "./plugins.css";

export type DetailTab = "parts" | "trust" | "usage" | "versions" | "files";
const TABS: { key: DetailTab; label: string }[] = [
  { key: "parts", label: "组成部分" },
  { key: "trust", label: "权限与信任" },
  { key: "usage", label: "使用" },
  { key: "versions", label: "版本" },
  { key: "files", label: "文件" },
];

const errText = (e: unknown) => String(e).replace(/^Error:\s*/, "");

/** 插件详情 (20261130-buddy B1-12 / §7.1.11)：五个页签 + 全局开关 + 信任开关 + 卸载。
 *  `template: "assistant"` 的数字助理改用三页签详情 (§7.6)；迁移来的旧面板按语义拆进对应页签。 */
export function PluginDetail({ plugin, onBack, onChanged, onToast, legacyParts, legacyTrust }: {
  plugin: PluginRow;
  /** 旧版管理 (B1-12)：能力包放进「组成部分」页签。 */
  legacyParts?: ReactNode;
  /** 旧版管理 (B1-12)：可信扩展路径放进「权限与信任」页签。 */
  legacyTrust?: ReactNode;
  onBack: () => void;
  /** Called after an action so the list (and this detail) reloads. */
  onChanged: () => void | Promise<void>;
  onToast?: (message: string) => void;
}) {
  const [tab, setTab] = useState<DetailTab>("parts");
  const [busy, setBusy] = useState(false);
  const ref = { pluginId: plugin.id, pluginName: plugin.name };

  const run = async (type: string, done: string, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    try {
      await pluginsAction(undefined, { type, ...ref, ...extra });
      onToast?.(done);
      await onChanged();
    } catch (e) {
      onToast?.(`操作失败：${errText(e)}`);
    } finally {
      setBusy(false);
    }
  };

  /** 组件单项开关 (B1-13)。 */
  const toggle = async (component: string, enabled: boolean) => {
    if (!plugin.id) return;
    setBusy(true);
    try {
      await pluginsSetComponent(plugin.id, component, enabled);
      await onChanged();
    } catch (e) {
      onToast?.(t("pluginPart.toggleFailed", { error: errText(e) }));
    } finally {
      setBusy(false);
    }
  };

  const uninstall = async () => {
    const ok = await appConfirm({ title: `卸载「${plugin.name}」？`, message: "插件文件会被移除，它带来的技能、命令和连接器也会一起停用。", confirmLabel: "卸载", danger: true });
    if (!ok) return;
    setBusy(true);
    try {
      await pluginsAction(undefined, { type: "uninstall", ...ref });
      onToast?.("已卸载");
      await onChanged();
      onBack();
    } catch (e) {
      onToast?.(`卸载失败：${errText(e)}`);
    } finally {
      setBusy(false);
    }
  };

  /** `prefix` matches the `disabledComponents` keys ("skills/x", "commands/x", "mcp/x", "hooks/<event>"). */
  const parts: { kind: string; prefix?: string; names: string[]; count?: number }[] = [
    { kind: "技能", prefix: "skills", names: plugin.skillNames ?? [], count: plugin.skillCount },
    { kind: "专家", names: plugin.agentNames ?? [], count: plugin.agentCount },
    { kind: "命令", prefix: "commands", names: plugin.commandNames ?? [] },
    { kind: "连接器", prefix: "mcp", names: plugin.mcpServerNames ?? [], count: plugin.mcpServerCount },
    { kind: "钩子", prefix: "hooks", names: plugin.hookEvents ?? [], count: plugin.hookCount },
  ];
  const disabled = new Set(plugin.disabledComponents ?? []);
  const findings = plugin.findings ?? [];

  return (
    <div className="pl-detail">
      <div className="pl-detail-head">
        <button type="button" className="um-btn um-btn--grey" onClick={onBack} aria-label="返回插件列表">
          <ChevronLeftIcon size="sm" />
        </button>
        <span className="pl-row-icon"><PluginsIcon size="md" /></span>
        <div className="pl-detail-title">
          <h2 className="pl-detail-name">{plugin.name}</h2>
          <div className="pl-detail-sub">
            {plugin.version && <span>v{plugin.version}</span>}
            <span>{sourceText(plugin)}</span>
            {plugin.author && <span>{plugin.author}</span>}
          </div>
        </div>
        <label className="pl-switch">
          <input type="checkbox" role="switch" aria-label="启用插件" checked={plugin.enabled} disabled={busy}
            onChange={() => void run(plugin.enabled ? "disable" : "enable", plugin.enabled ? "已停用" : "已启用")} />
          <span>{plugin.enabled ? "已启用" : "已停用"}</span>
        </label>
      </div>
      {plugin.description && <p className="pl-muted" style={{ marginBottom: 12 }}>{plugin.description}</p>}

      {plugin.template === "assistant" ? (
        <AssistantDetail plugin={plugin} />
      ) : (
        <>
          <div className="pl-detail-tabs" role="tablist" aria-label="插件详情">
            {TABS.map((t) => (
              <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} className="pl-detail-tab" onClick={() => setTab(t.key)}>
                {t.label}
              </button>
            ))}
          </div>

          {tab === "parts" && (
            <section className="pl-section" aria-label="组成部分">
              {parts.every((p) => !p.names.length && !p.count) ? <p className="pl-muted">这个插件没有可用的组成部分。</p> : (
                <ul className="pl-items">
                  {parts.filter((p) => p.names.length || p.count).flatMap((p) =>
                    p.names.length
                      ? p.names.map((n) => {
                          const key = p.prefix ? `${p.prefix}/${n}` : undefined;
                          const off = !!key && disabled.has(key);
                          return (
                            <li key={`${p.kind}:${n}`} className="pl-item">
                              <span className="pl-item-kind">{p.kind}</span><span style={{ flex: 1 }}>{n}</span>
                              {off && <span className="pl-tag">{t("pluginPart.disabled")}</span>}
                              {key && plugin.id && (
                                <input type="checkbox" role="switch" aria-label={`${p.kind} ${n}`} checked={!off} disabled={busy || !plugin.enabled}
                                  title={off ? t("pluginPart.enable") : t("pluginPart.disable")} onChange={() => void toggle(key, off)} />
                              )}
                            </li>
                          );
                        })
                      : [<li key={p.kind} className="pl-item"><span className="pl-item-kind">{p.kind}</span><span>{p.count} 个</span></li>])}
                </ul>
              )}
              {legacyParts && (
                <section className="pl-legacy" aria-label={t("pluginLegacy.title")}>
                  <h3 className="pl-section-title" style={{ marginTop: 16 }}>{t("pluginLegacy.title")}</h3>
                  <p className="pl-muted">{t("pluginLegacy.hint")}</p>
                  {legacyParts}
                </section>
              )}
            </section>
          )}

          {tab === "trust" && (
            <section className="pl-section" aria-label="权限与信任">
              {hasExecutable(plugin) ? (
                <div className="pl-trust-row">
                  <div className="pl-trust-text">
                    <span>{plugin.trusted ? <ShieldCheckIcon size="sm" /> : <ShieldAlertIcon size="sm" />} 信任这个插件</span>
                    <span className="pl-muted">插件里的连接器和钩子会在本机运行程序，只有信任后才会启动。</span>
                  </div>
                  <input type="checkbox" role="switch" aria-label="信任插件" checked={!!plugin.trusted} disabled={busy}
                    onChange={() => void run(plugin.trusted ? "untrust" : "trust", plugin.trusted ? "已取消信任" : "已信任")} />
                </div>
              ) : <p className="pl-muted">这个插件只包含技能、专家或命令，不会在本机运行程序，无需信任。</p>}
              <h3 className="pl-section-title" style={{ marginTop: 16 }}>安全检测</h3>
              {findings.length === 0 ? <p className="pl-muted">未发现风险。</p> : (
                <ul className="pl-items">
                  {findings.map((f, i) => (
                    <li key={`${f.file}:${f.line}:${i}`} className="pl-item">
                      <span className={`pl-tag ${f.severity === "block" ? "pl-tag--danger" : "pl-tag--warn"}`}>{f.severity === "block" ? "高风险" : "提示"}</span>
                      <span>{f.rule}</span>
                      {f.file && <span className="pl-muted">{f.file}:{f.line}</span>}
                    </li>
                  ))}
                </ul>
              )}
              {legacyTrust && (
                <section className="pl-legacy" aria-label={t("pluginLegacy.title")}>
                  <h3 className="pl-section-title" style={{ marginTop: 16 }}>{t("pluginLegacy.title")}</h3>
                  <p className="pl-muted">{t("pluginLegacy.hint")}</p>
                  {legacyTrust}
                </section>
              )}
            </section>
          )}

          {tab === "usage" && (
            <section className="pl-section" aria-label="使用">
              <PluginUsageTab pluginId={plugin.id} />
            </section>
          )}

          {tab === "versions" && (
            <section className="pl-section" aria-label="版本">
              <dl className="pl-kv">
                <dt>当前版本</dt><dd>{plugin.version ?? "—"}</dd>
                <dt>安装时间</dt><dd>{formatTime(plugin.installedAt)}</dd>
                <dt>更新时间</dt><dd>{formatTime(plugin.updatedAt)}</dd>
              </dl>
              {(plugin.versions?.length ?? 0) > 1 && (
                <>
                  <h3 className="pl-section-title" style={{ marginTop: 16 }}>历史版本</h3>
                  <ul className="pl-items">
                    {plugin.versions!.filter((v) => v !== plugin.version).map((v) => (
                      <li key={v} className="pl-item">
                        <span style={{ flex: 1 }}>v{v}</span>
                        <button type="button" className="um-btn um-btn--grey" disabled={busy}
                          onClick={() => void run("rollback", `已回退到 v${v}`, { version: v })}>回退到此版本</button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {plugin.origin?.kind === "marketplace" && (
                <div className="pl-actions" style={{ marginTop: 12 }}>
                  <button type="button" className="um-btn um-btn--grey" disabled={busy} onClick={() => void run("update", "已检查并更新")}>检查更新</button>
                </div>
              )}
            </section>
          )}

          {tab === "files" && (
            <section className="pl-section" aria-label="文件">
              <dl className="pl-kv">
                <dt>安装位置</dt><dd>{plugin.root ?? "—"}</dd>
                {plugin.origin?.path && <><dt>来源路径</dt><dd>{plugin.origin.path}</dd></>}
              </dl>
            </section>
          )}
        </>
      )}

      <div className="pl-actions">
        {!isBuiltinPlugin(plugin) && <PluginShareButton plugin={plugin} onToast={onToast} />}
        <button type="button" className="um-btn um-btn--grey pl-btn-danger" disabled={busy || isBuiltinPlugin(plugin)} title={isBuiltinPlugin(plugin) ? "内置插件随应用分发，不可卸载" : undefined} onClick={() => void uninstall()}>
          卸载
        </button>
      </div>
    </div>
  );
}
