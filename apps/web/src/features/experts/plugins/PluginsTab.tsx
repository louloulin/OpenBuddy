import { useCallback, useEffect, useMemo, useState } from "react";
import { AddCircleIcon, PluginsIcon, RefreshCwIcon } from "@openbuddy/ui/icon/icons/index";
import { openFileDialog } from "@openbuddy/client/api/native";
import { migrationOf, pluginsAction, pluginsInspect, pluginsInspectZip, pluginsInstallGit, pluginsInstallNpm, pluginsInstallZip, pluginsList, type PluginMigrationStatus, type PluginScanFinding } from "@openbuddy/client/agent-client";
import { appPrompt } from "../../../shared/ui/AppDialog";
import { SegmentTabs } from "../shared/ui";
import { DropdownMenu } from "../shared/DropdownMenu";
import { CREATE_PLUGIN_PROMPT, startCreateByChat } from "../shared/create-by-chat";
import { MarketplacePanel } from "../MarketplacePanel";
import { CapabilityPacksPanel, TrustedExtensionsPanel } from "../../agent-resources";
import { InstallGateCard, findingsFromBlockedError, isBlockedError } from "./InstallGateCard";
import { EmptyState, ErrorState, LoadingState, Tag, Tooltip } from "@/shared/ui";
import { PluginDetail } from "./PluginDetail";
import { PluginMigrationBanner } from "./PluginMigrationBanner";
import { PluginTemplatePicker } from "./PluginTemplatePicker";
import { PluginDeveloperPanel } from "./PluginDeveloperPanel";
import { GROUP_LABEL, groupPlugins, isBuiltinPlugin, pluginGroup, type PluginRow } from "./plugin-model";
import "./plugins.css";

type View = "installed" | "market" | "mine" | "dev";
const VIEWS: { key: View; label: string }[] = [
  { key: "installed", label: "已安装" },
  { key: "market", label: "市场" },
  { key: "mine", label: "我创建的" },
  { key: "dev", label: "开发" },
];

/**
 * 旧面板并入详情 (B1-12)：迁移来的能力包仍由能力包面板管理，迁移来的 Pi 包 / 扩展路径仍由可信扩展面板管理，
 * 直到用户「改用新加载方式」。其它插件没有旧入口。
 */
export function legacyKind(p: PluginRow): "packs" | "extensions" | undefined {
  if (p.origin?.kind !== "migrated") return undefined;
  const path = p.origin.path ?? "";
  if (/[\\/]capability-packs[\\/]/.test(path)) return "packs";
  if (p.origin.relativePath || path.endsWith("#extensionPaths")) return "extensions";
  return undefined;
}

const errText = (e: unknown) => String(e).replace(/^Error:\s*/, "");
const baseName = (p: string) => (p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p).replace(/\.zip$/i, "");

interface Props {
  pills: React.ReactNode;
  onToast?: (message: string) => void;
  sessionId?: string;
  /** Navigate home with the 用对话创建 draft filled in. */
  onGoHome?: () => void;
  initialView?: View;
}

/** 插件页 (20261130-buddy B1-12 / §7.1.11)：已安装（按来源分组）/ 市场 / 我创建的，点行进详情。 */
export function PluginsTab({ pills, onToast, sessionId, onGoHome, initialView = "installed" }: Props) {
  const [view, setView] = useState<View>(initialView);
  const [plugins, setPlugins] = useState<PluginRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [gate, setGate] = useState<{ path: string; zip: boolean; findings: PluginScanFinding[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [migration, setMigration] = useState<PluginMigrationStatus | undefined>();

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await pluginsList();
      setPlugins(result.plugins as PluginRow[]);
      setMigration(migrationOf(result));
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  const install = useCallback(async (path: string, allowRisky: boolean, zip = false) => {
    setBusy(true);
    try {
      if (zip) await pluginsInstallZip(path, allowRisky);
      else await pluginsAction(undefined, { type: "install", path, allowRisky });
      setGate(null);
      onToast?.("插件已安装");
      await reload();
    } catch (e) {
      if (isBlockedError(e)) setGate({ path, zip, findings: findingsFromBlockedError(e) });
      else onToast?.(`安装失败：${errText(e)}`);
    } finally {
      setBusy(false);
    }
  }, [onToast, reload]);

  /** 选文件夹或 .zip → 预检 (plugins_inspect) → 有命中出结果卡，否则直接安装 (B1-7)。 */
  const importFrom = useCallback(async (zip: boolean) => {
    let path: string | null = null;
    try {
      const sel = await openFileDialog(zip
        ? { directory: false, title: "选择插件 zip", filters: [{ name: "ZIP", extensions: ["zip"] }] }
        : { directory: true, title: "选择插件文件夹" });
      path = Array.isArray(sel) ? sel[0] ?? null : (sel as string | null);
    } catch (e) {
      onToast?.(`无法打开文件夹选择：${errText(e)}`);
      return;
    }
    if (!path) return;
    try {
      const { findings } = await (zip ? pluginsInspectZip(path) : pluginsInspect(path));
      if (findings?.length) { setGate({ path, zip, findings }); return; }
    } catch {
      // Pre-check unavailable: the install gate still runs on the host.
    }
    await install(path, false, zip);
  }, [install, onToast]);

  /** 从远程来源安装 (B1-5)：npm 包名或 git 地址（https / ssh / owner/repo）。 */
  const installRemote = useCallback(async (kind: "npm" | "git") => {
    const value = await appPrompt({
      title: kind === "npm" ? "从 npm 安装插件" : "从 Git 安装插件",
      message: kind === "npm" ? "填写 npm 包名，例如 @scope/openbuddy-plugin。" : "支持 https 链接、git@github.com:owner/repo.git 或 owner/repo 简写。",
      placeholder: kind === "npm" ? "@scope/openbuddy-plugin" : "https://github.com/owner/plugin.git",
      confirmLabel: "安装",
    });
    if (!value) return;
    setBusy(true);
    try {
      await (kind === "npm" ? pluginsInstallNpm(value) : pluginsInstallGit(value));
      onToast?.("插件已安装");
      await reload();
    } catch (e) {
      onToast?.(`安装失败：${errText(e)}`);
    } finally {
      setBusy(false);
    }
  }, [onToast, reload]);

  const addMenu = (
    <DropdownMenu
      label="新建"
      icon={<AddCircleIcon size="sm" />}
      primary
      items={[
        { key: "chat", label: "用对话创建", hint: "描述用途，由助手帮你做出插件", onSelect: () => startCreateByChat(CREATE_PLUGIN_PROMPT, onGoHome) },
        { key: "template", label: "从模板创建", hint: "从九种模板里选一个起点，含数字助理", onSelect: () => { setSelected(null); setPicking(true); } },
        { key: "folder", label: "从文件夹导入", hint: "选择本机上已有的插件文件夹", onSelect: () => void importFrom(false) },
        { key: "zip", label: "上传 zip", hint: "选择打包好的插件 .zip 文件", onSelect: () => void importFrom(true) },
        { key: "npm", label: "从 npm 安装", hint: "填写 npm 包名", onSelect: () => void installRemote("npm") },
        { key: "git", label: "从 Git 安装", hint: "https / ssh / owner/repo", onSelect: () => void installRemote("git") },
        { key: "market", label: "从市场安装", onSelect: () => setView("market") },
      ]}
    />
  );

  const current = selected ? plugins.find((p) => (p.id ?? p.name) === selected) : undefined;
  const mine = useMemo(() => plugins.filter((p) => ["mine", "agent"].includes(pluginGroup(p))), [plugins]);
  const groups = useMemo(() => groupPlugins(view === "mine" ? mine : plugins), [plugins, mine, view]);

  const row = (p: PluginRow) => {
    const parts = [
      p.skillCount ? `${p.skillCount} 个技能` : "",
      p.agentCount ? `${p.agentCount} 个专家` : "",
      p.mcpServerCount ? `${p.mcpServerCount} 个连接器` : "",
      p.hookCount ? `${p.hookCount} 个钩子` : "",
    ].filter(Boolean);
    const untrusted = (p.mcpServerCount ?? 0) + (p.hookCount ?? 0) > 0 && !p.trusted;
    return (
      <button key={p.id ?? p.name} type="button" className={`pl-row${p.enabled ? "" : " pl-row--off"}`} onClick={() => setSelected(p.id ?? p.name)}>
        <span className="pl-row-icon"><PluginsIcon size="md" /></span>
        <span className="pl-row-main">
          <span className="pl-row-name">
            <span>{p.name}</span>
            {p.version && <Tag>v{p.version}</Tag>}
            {isBuiltinPlugin(p) && <Tag tone="brand">内置</Tag>}
            {!p.enabled && <Tag>已停用</Tag>}
            {untrusted && <Tag tone="warning">未信任</Tag>}
          </span>
          {p.description && <span className="pl-row-desc">{p.description}</span>}
          {parts.length > 0 && <span className="pl-row-meta">{parts.map((t) => <span key={t}>{t}</span>)}</span>}
        </span>
      </button>
    );
  };

  /** 旧面板拆进语义对应的页签 (B1-12)：能力包 → 组成部分；可信扩展 → 权限与信任。 */
  const legacyPanels = (p: PluginRow): { parts?: React.ReactNode; trust?: React.ReactNode } => {
    const kind = legacyKind(p);
    if (kind === "packs") return { parts: <CapabilityPacksPanel onToast={onToast} /> };
    if (kind === "extensions") return { trust: <TrustedExtensionsPanel sessionId={sessionId} /> };
    return {};
  };

  const body = () => {
    if (current) {
      const legacy = legacyPanels(current);
      return <PluginDetail plugin={current} onBack={() => setSelected(null)} onChanged={reload} onToast={onToast} legacyParts={legacy.parts} legacyTrust={legacy.trust} />;
    }
    if (picking) return <PluginTemplatePicker onClose={() => setPicking(false)} onGoHome={onGoHome} />;
    if (view === "dev") return <PluginDeveloperPanel onToast={onToast} onGoHome={onGoHome} />;
    if (view === "market") return <MarketplacePanel sessionId={sessionId} onToast={onToast} />;
    return (
      <>
        {view === "installed" && <PluginMigrationBanner migration={migration} onChanged={reload} onToast={onToast} />}
        {error && <ErrorState message={`加载插件失败：${error}`} onRetry={() => void reload()} />}
        {!error && loading && groups.length === 0 && <LoadingState label="正在加载插件…" />}
        {!error && !loading && groups.length === 0 && (
          <EmptyState
            title={view === "mine" ? "还没有你创建的插件" : "还没有安装插件"}
            description={view === "mine" ? "点「新建」用对话做一个。" : "可以去市场看看，或从文件夹导入。"}
          />
        )}
        {groups.map((g) => (
          <section key={g.group} className="pl-group" aria-label={GROUP_LABEL[g.group]}>
            <h3 className="pl-group-title">{GROUP_LABEL[g.group]}<span className="pl-group-count">{g.items.length}</span></h3>
            <div className="pl-list">{g.items.map(row)}</div>
          </section>
        ))}
      </>
    );
  };

  return (
    <div className="um-page">
      <header className="um-topbar"><div className="um-topbar-left">{pills}</div></header>
      <div className="um-scroll">
        <div className="pl-page">
          {!current && (
            <div className="pl-toolbar">
              <SegmentTabs items={VIEWS} value={view} onChange={(v) => { setView(v); setSelected(null); }} />
              <div className="pl-actions">
                {view !== "market" && (
                  <Tooltip content="刷新插件">
                    <button type="button" className="um-btn um-btn--grey" onClick={() => void reload()} disabled={loading} aria-label="刷新插件">
                      <RefreshCwIcon size="sm" />
                    </button>
                  </Tooltip>
                )}
                {view !== "dev" && addMenu}
              </div>
            </div>
          )}
          {gate && (
            <InstallGateCard name={baseName(gate.path)} findings={gate.findings} busy={busy}
              onCancel={() => setGate(null)} onConfirm={(allowRisky) => void install(gate.path, allowRisky, gate.zip)} />
          )}
          {body()}
        </div>
      </div>
    </div>
  );
}
