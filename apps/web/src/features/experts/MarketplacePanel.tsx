
import { useCallback, useEffect, useState } from "react";
import { appConfirm } from "../../shared/ui/AppDialog";
import {
  Store,
  RefreshCw,
  PlusCircle,
  Trash2,
  Download,
  Check,
  X,
  Search as SearchIcon,
  ShieldCheck,
} from "@/shared/icons/lucide";
import {
  marketplaceAction,
  marketplaceList,
  pluginsAutoUpdate,
  pluginsInspectFromSource,
  type PluginScanFinding,
} from "@openbuddy/client/agent-client";
import type { MarketplacePluginEntry, MarketplaceScanResult } from "@openbuddy/protocol/dto";
import { InstallGateCard, findingsFromBlockedError, isBlockedError } from "./plugins/InstallGateCard";

/** Pending 安装门禁 result for one marketplace plugin (B1-7). */
interface Gate {
  source: MarketplaceScanResult;
  plugin: MarketplacePluginEntry;
  findings: PluginScanFinding[];
}

/** 安装状态筛选 (对齐 Lumos market.filter.installed)。 */
const INSTALL_FILTERS = [
  { id: "all", label: "全部" },
  { id: "installed", label: "已安装" },
  { id: "installable", label: "未安装" },
] as const;
type InstallFilter = (typeof INSTALL_FILTERS)[number]["id"];


interface MarketplacePanelProps {
  sessionId?: string;
  onToast?: (msg: string) => void;
}

export function MarketplacePanel({ sessionId, onToast }: MarketplacePanelProps) {
  const [sources, setSources] = useState<MarketplaceScanResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string>("all");
  const [installFilter, setInstallFilter] = useState<InstallFilter>("all");
  const [addingSource, setAddingSource] = useState(false);
  const [newSourceUrl, setNewSourceUrl] = useState("");

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await marketplaceList(sessionId);
      setSources(resp.sources ?? []);
    } catch (e) {
      onToast?.(`加载市场失败：${String(e).replace(/^Error:\s*/, "")}`);
    } finally {
      setLoading(false);
    }
  }, [sessionId, onToast]);

  useEffect(() => { reload(); }, [reload]);

  // 插件注册表是全局的 (20261130-buddy B1-4)：市场操作不需要会话。
  const requireSession = (): string | undefined => sessionId;

  const [gate, setGate] = useState<Gate | null>(null);

  /** Install for real; a gate refusal (`plugin_blocked`) turns into the result card instead of a toast. */
  const doInstall = useCallback(
    async (source: MarketplaceScanResult, plugin: MarketplacePluginEntry, allowRisky: boolean) => {
      const sid = requireSession();
      const key = `${source.sourceName}/${plugin.name}`;
      setBusy(key);
      try {
        await marketplaceAction(sid, {
          type: "install",
          sourceUrlOrPath: source.sourceUrlOrPath,
          pluginRelativePath: plugin.relativePath,
          ...(allowRisky ? { allowRisky: true } : {}),
        });
        setGate(null);
        onToast?.(`已安装「${plugin.name}」`);
        reload();
      } catch (e) {
        if (!allowRisky && isBlockedError(e)) setGate({ source, plugin, findings: findingsFromBlockedError(e) });
        else onToast?.(`安装失败：${String(e).replace(/^Error:\s*/, "")}`);
      } finally {
        setBusy(null);
      }
    },
    [sessionId, onToast, reload],
  );

  /** 安装前预检 (B1-7)：先跑 plugins_inspect，有命中就出结果卡；预检失败时由安装门禁兜底。 */
  const handleInstall = useCallback(
    async (source: MarketplaceScanResult, plugin: MarketplacePluginEntry) => {
      let findings: PluginScanFinding[] | null = null;
      try {
        findings = (await pluginsInspectFromSource(source.sourceUrlOrPath, plugin.relativePath)).findings ?? [];
      } catch {
        findings = null; // 预检失败不拦安装：安装本身还会再过一次门禁。
      }
      if (findings && findings.length > 0) {
        setGate({ source, plugin, findings });
        return;
      }
      await doInstall(source, plugin, false);
    },
    [doInstall],
  );

  const handleUninstall = useCallback(
    async (source: MarketplaceScanResult, plugin: MarketplacePluginEntry) => {
      const sid = requireSession();
      if (!(await appConfirm({ title: `确定卸载「${plugin.name}」？`, confirmLabel: "卸载", danger: true }))) return;
      const key = `${source.sourceName}/${plugin.name}`;
      setBusy(key);
      try {
        await marketplaceAction(sid, {
          type: "uninstall",
          sourceUrlOrPath: source.sourceUrlOrPath,
          pluginRelativePath: plugin.relativePath,
        });
        onToast?.(`已卸载「${plugin.name}」`);
        reload();
      } catch (e) {
        onToast?.(`卸载失败：${String(e).replace(/^Error:\s*/, "")}`);
      } finally {
        setBusy(null);
      }
    },
    [sessionId, onToast, reload],
  );

  const handleUpdate = useCallback(
    async (source: MarketplaceScanResult, plugin: MarketplacePluginEntry) => {
      const sid = requireSession();
      const key = `${source.sourceName}/${plugin.name}`;
      setBusy(key);
      try {
        await marketplaceAction(sid, {
          type: "update",
          sourceUrlOrPath: source.sourceUrlOrPath,
          pluginRelativePath: plugin.relativePath,
        });
        onToast?.(`已更新「${plugin.name}」`);
        reload();
      } catch (e) {
        onToast?.(`更新失败：${String(e).replace(/^Error:\s*/, "")}`);
      } finally {
        setBusy(null);
      }
    },
    [sessionId, onToast, reload],
  );

  /** 自动更新 (B4-1)：可信来源（含官方内置市场）里有新版本的插件，用户改过的文件保留。 */
  const handleAutoUpdate = useCallback(async () => {
    setBusy("auto-update");
    try {
      const result = await pluginsAutoUpdate();
      const count = result.updated.length;
      onToast?.(count
        ? `已自动更新 ${count} 个插件${result.updated.some((item) => item.keptEdits.length) ? "（保留了你改过的文件）" : ""}`
        : result.skipped.length ? "没有可自动更新的插件" : "已是最新版本");
      reload();
    } catch (e) {
      onToast?.(`自动更新失败：${String(e).replace(/^Error:\s*/, "")}`);
    } finally {
      setBusy(null);
    }
  }, [onToast, reload]);

  const handleRefreshSource = useCallback(
    async (source?: MarketplaceScanResult) => {
      const sid = requireSession();
      setBusy(`refresh:${source?.sourceName ?? "all"}`);
      try {
        await marketplaceAction(sid, {
          type: "refresh",
          sourceUrlOrPath: source?.sourceUrlOrPath ?? null,
        });
        onToast?.(source ? `已刷新「${source.sourceName}」` : "已刷新所有源");
        reload();
      } catch (e) {
        onToast?.(`刷新失败：${String(e).replace(/^Error:\s*/, "")}`);
      } finally {
        setBusy(null);
      }
    },
    [sessionId, onToast, reload],
  );

  /** 可信来源开关 (B4-1)：可信来源里的插件可以自动更新。 */
  const handleToggleTrust = useCallback(
    async (source: MarketplaceScanResult) => {
      const sid = requireSession();
      const next = !source.trusted;
      setBusy(`trust:${source.sourceName}`);
      try {
        await marketplaceAction(sid, { type: "set_trusted", sourceUrlOrPath: source.sourceUrlOrPath, trusted: next });
        onToast?.(next ? `已将「${source.sourceName}」设为可信来源` : `已取消「${source.sourceName}」的可信`);
        reload();
      } catch (e) {
        onToast?.(`操作失败：${String(e).replace(/^Error:\s*/, "")}`);
      } finally {
        setBusy(null);
      }
    },
    [sessionId, onToast, reload],
  );

  const handleRemoveSource = useCallback(
    async (source: MarketplaceScanResult) => {
      const sid = requireSession();
      if (!(await appConfirm({ title: `确定移除市场源「${source.sourceName}」？已安装的插件不会被删除。`, confirmLabel: "删除", danger: true }))) return;
      setBusy(`remove:${source.sourceName}`);
      try {
        await marketplaceAction(sid, {
          type: "remove_source",
          sourceUrlOrPath: source.sourceUrlOrPath,
        });
        onToast?.(`已移除源「${source.sourceName}」`);
        reload();
      } catch (e) {
        onToast?.(`移除失败：${String(e).replace(/^Error:\s*/, "")}`);
      } finally {
        setBusy(null);
      }
    },
    [sessionId, onToast, reload],
  );

  const handleAddSource = useCallback(async () => {
    const sid = requireSession();
    const url = newSourceUrl.trim();
    if (!url) return;
    setBusy("add-source");
    try {
      await marketplaceAction(sid, { type: "add_source", url });
      onToast?.(`已添加源 ${url}`);
      setNewSourceUrl("");
      setAddingSource(false);
      reload();
    } catch (e) {
      onToast?.(`添加失败：${String(e).replace(/^Error:\s*/, "")}`);
    } finally {
      setBusy(null);
    }
  }, [sessionId, newSourceUrl, onToast, reload]);

  // Flatten all plugins across sources for the search box.
  const allPlugins = sources.flatMap((s) =>
    s.plugins.map((p) => ({ source: s, plugin: p })),
  );
  // 分类筛选 (参考 Lumos 扩展分类)：从所有插件的 category 去重，按出现顺序排列。
  const categories = [...new Set(allPlugins.map(({ plugin }) => plugin.category).filter((c): c is string => !!c))];
  const matchesCategory = ({ plugin }: { plugin: MarketplacePluginEntry }) => category === "all" || plugin.category === category;
  const matchesInstall = ({ plugin }: { plugin: MarketplacePluginEntry }) => {
    if (installFilter === "all") return true;
    const installed = plugin.installStatus === "installed";
    return installFilter === "installed" ? installed : !installed;
  };
  const matchesQuery = ({ plugin }: { plugin: MarketplacePluginEntry }) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      plugin.name.toLowerCase().includes(q) ||
      (plugin.description ?? "").toLowerCase().includes(q) ||
      (plugin.category ?? "").toLowerCase().includes(q) ||
      (plugin.tags ?? []).some((t) => t.toLowerCase().includes(q))
    );
  };
  const filtered = allPlugins.filter((entry) => matchesCategory(entry) && matchesInstall(entry) && matchesQuery(entry));
  const isFiltering = !!query.trim() || category !== "all" || installFilter !== "all";

  const totalPlugins = allPlugins.length;
  const installedCount = allPlugins.filter(
    ({ plugin }) => plugin.installStatus === "installed",
  ).length;
  // 官方内置市场置顶 (B4-3)。
  const orderedSources = [...sources].sort((a, b) => Number(!!b.builtin) - Number(!!a.builtin));

  return (
    <div className="marketplace-panel">
      <div className="marketplace-panel__header">
        <h2 className="marketplace-panel__title">市场</h2>
        <div className="marketplace-panel__actions">
          <button
            className="marketplace-panel__action-btn"
            onClick={() => void handleAutoUpdate()}
            disabled={loading || busy === "auto-update"}
            title="更新可信来源里的插件（保留你改过的文件）"
          >
            <Download size={14} /> 自动更新
          </button>
          <button
            className="marketplace-panel__action-btn"
            onClick={() => handleRefreshSource()}
            disabled={loading || busy === "refresh:all"}
            title="刷新所有源"
          >
            <RefreshCw size={14} /> 刷新全部
          </button>
          <button
            className="marketplace-panel__action-btn marketplace-panel__action-btn--primary"
            onClick={() => setAddingSource((v) => !v)}
            title="添加市场源（git URL）"
          >
            <PlusCircle size={14} /> 添加源
          </button>
        </div>
      </div>

      {addingSource && (
        <div className="marketplace-panel__add-source">
          <input
            type="text"
            className="marketplace-panel__add-input"
            placeholder="https://github.com/owner/marketplace-repo.git"
            value={newSourceUrl}
            onChange={(e) => setNewSourceUrl(e.target.value)}
            autoFocus
          />
          <button
            className="marketplace-panel__action-btn marketplace-panel__action-btn--primary"
            onClick={handleAddSource}
            disabled={busy === "add-source" || !newSourceUrl.trim()}
          >
            {busy === "add-source" ? "添加中…" : "添加"}
          </button>
          <button
            className="marketplace-panel__action-btn"
            onClick={() => {
              setAddingSource(false);
              setNewSourceUrl("");
            }}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {gate && (
        <InstallGateCard
          key={`${gate.source.sourceUrlOrPath}/${gate.plugin.relativePath}`}
          name={gate.plugin.name}
          findings={gate.findings}
          busy={busy === `${gate.source.sourceName}/${gate.plugin.name}`}
          onCancel={() => setGate(null)}
          onConfirm={(allowRisky) => { void doInstall(gate.source, gate.plugin, allowRisky); }}
        />
      )}

      <div className="marketplace-panel__search">
        <SearchIcon size={16} className="marketplace-panel__search-icon" />
        <input
          type="text"
          className="marketplace-panel__search-input"
          placeholder="搜索插件…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      {categories.length > 0 && (
        <div className="marketplace-panel__categories" role="tablist" aria-label="扩展分类">
          <button
            className={`marketplace-chip ${category === "all" ? "marketplace-chip--active" : ""}`}
            onClick={() => setCategory("all")}
          >
            全部
          </button>
          {categories.map((c) => (
            <button
              key={c}
              className={`marketplace-chip ${category === c ? "marketplace-chip--active" : ""}`}
              onClick={() => setCategory(c)}
            >
              {c}
            </button>
          ))}
        </div>
      )}

      <div className="marketplace-panel__categories" role="tablist" aria-label="安装状态">
        {INSTALL_FILTERS.map((f) => (
          <button
            key={f.id}
            role="tab"
            aria-selected={installFilter === f.id}
            className={`marketplace-chip ${installFilter === f.id ? "marketplace-chip--active" : ""}`}
            onClick={() => setInstallFilter(f.id)}
          >
            {f.label}
          </button>
        ))}
      </div>

      <div className="marketplace-panel__stats">
        {sources.length} 个源 · {totalPlugins} 个插件 · {installedCount} 已安装
      </div>

      {sources.length === 0 && !loading && (
        <div className="marketplace-panel__empty">
          <Store size={48} color="var(--wb-text-tertiary)" />
          <p>暂无市场源。</p>
          <p className="marketplace-panel__hint">
            点「添加源」输入 git URL，或在 config.toml 配置 <code>[[marketplace.sources]]</code>。
          </p>
        </div>
      )}

      {/* 按源分组展示（未筛选时） */}
      {!isFiltering &&
        orderedSources.map((source) => {
          const plugins = source.plugins.filter((plugin) => matchesCategory({ plugin }));
          if (plugins.length === 0 && !source.error) return null;
          return (
            <div key={source.sourceUrlOrPath} className="marketplace-source">
              <div className="marketplace-source__header">
                <div className="marketplace-source__name">
                  {source.sourceName}
                  {source.builtin && <span className="marketplace-badge marketplace-badge--official">官方内置</span>}
                  {source.trusted && !source.builtin && <span className="marketplace-badge marketplace-badge--trusted">可信</span>}
                </div>
                <div className="marketplace-source__meta">
                  {source.sourceKind} · {plugins.length} 个插件
                </div>
                <div className="marketplace-source__actions">
                  {!source.builtin && (
                    <button
                      className="marketplace-source__btn"
                      onClick={() => handleToggleTrust(source)}
                      disabled={busy === `trust:${source.sourceName}`}
                      title={source.trusted ? "取消可信来源" : "设为可信来源（可自动更新）"}
                    >
                      <ShieldCheck size={12} />
                    </button>
                  )}
                  <button
                    className="marketplace-source__btn"
                    onClick={() => handleRefreshSource(source)}
                    disabled={busy === `refresh:${source.sourceName}`}
                    title="刷新此源"
                  >
                    <RefreshCw size={12} />
                  </button>
                  {!source.builtin && (
                    <button
                      className="marketplace-source__btn marketplace-source__btn--danger"
                      onClick={() => handleRemoveSource(source)}
                      disabled={busy === `remove:${source.sourceName}`}
                      title="移除源"
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                </div>
              </div>
              {source.error && <div className="marketplace-source__error">{source.error}</div>}
              <div className="marketplace-source__plugins">
                {plugins.map((plugin) => (
                  <MarketplacePluginCard
                    key={plugin.relativePath}
                    plugin={plugin}
                    busy={busy === `${source.sourceName}/${plugin.name}`}
                    onInstall={() => handleInstall(source, plugin)}
                    onUninstall={() => handleUninstall(source, plugin)}
                    onUpdate={() => handleUpdate(source, plugin)}
                  />
                ))}
              </div>
            </div>
          );
        })}

      {/* 搜索结果（扁平） */}
      {isFiltering &&
        filtered.map(({ source, plugin }) => (
          <MarketplacePluginCard
            key={`${source.sourceUrlOrPath}/${plugin.relativePath}`}
            plugin={plugin}
            sourceName={source.sourceName}
            busy={busy === `${source.sourceName}/${plugin.name}`}
            onInstall={() => handleInstall(source, plugin)}
            onUninstall={() => handleUninstall(source, plugin)}
            onUpdate={() => handleUpdate(source, plugin)}
          />
        ))}

      {isFiltering && filtered.length === 0 && !loading && (
        <div className="marketplace-panel__empty">没有匹配的扩展</div>
      )}
      {loading && <div className="marketplace-panel__empty">加载中…</div>}
    </div>
  );
}

function MarketplacePluginCard({
  plugin,
  sourceName,
  busy,
  onInstall,
  onUninstall,
  onUpdate,
}: {
  plugin: MarketplacePluginEntry;
  sourceName?: string;
  busy: boolean;
  onInstall: () => void;
  onUninstall: () => void;
  onUpdate: () => void;
}) {
  const installed = plugin.installStatus === "installed";
  return (
    <div className={`mp-plugin ${installed ? "mp-plugin--installed" : ""}`}>
      <div className="mp-plugin__body">
        <div className="mp-plugin__name">
          {plugin.name}
          {plugin.version && (
            <span className="mp-plugin__version">v{plugin.version}</span>
          )}
          {installed && (
            <span className="mp-plugin__badge mp-plugin__badge--installed">
              <Check size={10} /> 已安装
              {plugin.installedVersion && plugin.installedVersion !== plugin.version
                ? ` (v${plugin.installedVersion})`
                : ""}
            </span>
          )}
          {plugin.category && (
            <span className="mp-plugin__badge">{plugin.category}</span>
          )}
        </div>
        {plugin.description && (
          <div className="mp-plugin__desc">{plugin.description}</div>
        )}
        <div className="mp-plugin__meta">
          {sourceName && <span>来源：{sourceName}</span>}
          {plugin.author && <span>作者：{plugin.author}</span>}
          {plugin.skillCount > 0 && <span>{plugin.skillCount} 技能</span>}
          {plugin.hasAgents && <span>含助理</span>}
          {plugin.hasHooks && <span>含 Hooks</span>}
          {plugin.hasMcp && <span>含 MCP</span>}
          {plugin.homepage && (
            <a
              href={plugin.homepage}
              target="_blank"
              rel="noreferrer"
              className="mp-plugin__link"
            >
              主页
            </a>
          )}
        </div>
      </div>
      <div className="mp-plugin__actions">
        {busy ? (
          <span className="mp-plugin__busy">处理中…</span>
        ) : installed ? (
          <>
            {plugin.installedVersion &&
              plugin.installedVersion !== plugin.version && (
                <button
                  className="mp-plugin__btn mp-plugin__btn--update"
                  onClick={onUpdate}
                  title={`更新到 v${plugin.version}`}
                >
                  更新
                </button>
              )}
            <button
              className="mp-plugin__btn mp-plugin__btn--danger"
              onClick={onUninstall}
            >
              卸载
            </button>
          </>
        ) : (
          <button
            className="mp-plugin__btn mp-plugin__btn--install"
            onClick={onInstall}
          >
            <Download size={12} /> 安装
          </button>
        )}
      </div>
    </div>
  );
}
