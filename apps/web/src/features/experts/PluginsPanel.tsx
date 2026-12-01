
import { useCallback, useEffect, useState } from "react";
import {
  PuzzlePieceIcon,
  RefreshCwIcon,
  SparklesIcon,
  SkillIcon,
  AgentToolIcon,
  McpIcon,
} from "@openbuddy/ui/icon/icons/index";
import { pluginsAction, pluginsList } from "@openbuddy/client/agent-client";
import type { PluginEntry } from "@openbuddy/protocol/dto";

interface PluginsPanelProps {
  /** Current session id (for the plugins/list call). */
  sessionId?: string;
  onToast?: (msg: string) => void;
}

export function PluginsPanel({ sessionId, onToast }: PluginsPanelProps) {
  const [plugins, setPlugins] = useState<PluginEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await pluginsList(sessionId);
      setPlugins(resp.plugins ?? []);
    } catch (e) {
      onToast?.(`加载插件失败：${String(e).replace(/^Error:\s*/, "")}`);
    } finally {
      setLoading(false);
    }
  }, [sessionId, onToast]);

  useEffect(() => {
    reload();
  }, [reload]);

  /** One registry action (启停 / 信任 / 卸载); the host reloads sessions after it. */
  const act = useCallback(
    async (plugin: PluginEntry, type: "enable" | "disable" | "trust" | "untrust" | "uninstall", done: string) => {
      if (type === "uninstall" && !window.confirm(`卸载「${plugin.name}」？已安装的版本会一起删除。`)) return;
      if (type === "trust" && !window.confirm(`信任「${plugin.name}」后，它的 MCP / Hooks / 扩展会开始运行。确认信任？`)) return;
      setBusy(plugin.name);
      try {
        await pluginsAction(sessionId, { type, pluginId: plugin.id, pluginName: plugin.name });
        onToast?.(`${done}「${plugin.name}」`);
        reload();
      } catch (e) {
        onToast?.(`操作失败：${String(e).replace(/^Error:\s*/, "")}`);
      } finally {
        setBusy(null);
      }
    },
    [sessionId, onToast, reload],
  );
  const handleToggle = (plugin: PluginEntry) => act(plugin, plugin.enabled ? "disable" : "enable", plugin.enabled ? "已禁用" : "已启用");

  const enabledCount = plugins.filter((p) => p.enabled).length;
  const trustedCount = plugins.filter((p) => p.trusted).length;

  return (
    <div className="plugins-panel">
      <div className="plugins-panel__header">
        <h2 className="plugins-panel__title">插件</h2>
        <button
          className="plugins-panel__action-btn"
          onClick={reload}
          disabled={loading}
          title="刷新"
        >
          <RefreshCwIcon size="sm" /> 刷新
        </button>
      </div>

      <div className="plugins-panel__stats">
        {plugins.length} 个插件 · {enabledCount} 启用 · {trustedCount} 受信任
      </div>

      <div className="plugins-panel__list">
        {plugins.length === 0 && !loading && (
          <div className="plugins-panel__empty">
            <PuzzlePieceIcon size="xl" color="var(--wb-text-tertiary)" />
            <p>暂无插件。</p>
            <p className="plugins-panel__hint">
              在「市场」tab 添加本地目录或 Git 仓库作为插件源后安装。
            </p>
          </div>
        )}
        {plugins.map((p) => {
          const builtin = !!p.id && (p.id.startsWith("openbuddy-") || p.id.startsWith("builtin-"));
          return (
          <div
            key={p.id ?? p.name}
            className={`plugins-panel__item ${p.enabled ? "" : "plugins-panel__item--muted"}`}
          >
            <div className="plugins-panel__item-icon">
              <PuzzlePieceIcon size="md" />
            </div>
            <div className="plugins-panel__item-content">
              <div className="plugins-panel__item-name">
                {p.name}
                {p.version && (
                  <span className="plugins-panel__version">v{p.version}</span>
                )}
                {builtin ? (
                  <span className="plugins-panel__scope plugins-panel__scope--builtin">内置</span>
                ) : (
                  <span className={`plugins-panel__scope plugins-panel__scope--${p.scope}`}>
                    {scopeLabel(p.scope)}
                  </span>
                )}
                {!p.trusted && (
                  <span className="plugins-panel__warn">未受信任</span>
                )}
              </div>
              {p.description && (
                <div className="plugins-panel__item-desc">{p.description}</div>
              )}
              <div className="plugins-panel__item-meta">
                {p.skillCount !== undefined && p.skillCount > 0 && (
                  <span title="技能"><SkillIcon size="sm" /> {p.skillCount}</span>
                )}
                {p.agentCount !== undefined && p.agentCount > 0 && (
                  <span title="助理"><AgentToolIcon size="sm" /> {p.agentCount}</span>
                )}
                {p.mcpServerCount !== undefined && p.mcpServerCount > 0 && (
                  <span title="MCP"><McpIcon size="sm" /> {p.mcpServerCount}</span>
                )}
                {p.hookCount !== undefined && p.hookCount > 0 && (
                  <span title="Hooks"><SparklesIcon size="sm" /> {p.hookCount}</span>
                )}
                {p.marketplaceSource && (
                  <span className="plugins-panel__source">{p.marketplaceSource}</span>
                )}
              </div>
            </div>
            <div className="plugins-panel__item-actions">
              <button
                className={`plugins-panel__toggle ${p.enabled ? "plugins-panel__toggle--on" : ""}`}
                onClick={() => handleToggle(p)}
                disabled={busy === p.name}
                title={p.enabled ? "禁用" : "启用"}
              >
                {busy === p.name ? "…" : p.enabled ? "已启用" : "已禁用"}
              </button>
              {(p.mcpServerCount ?? 0) + (p.hookCount ?? 0) > 0 && (
                <button
                  className="plugins-panel__action-btn"
                  onClick={() => act(p, p.trusted ? "untrust" : "trust", p.trusted ? "已撤销信任" : "已信任")}
                  disabled={busy === p.name}
                >
                  {p.trusted ? "撤销信任" : "信任"}
                </button>
              )}
              <button className="plugins-panel__action-btn" onClick={() => act(p, "uninstall", "已卸载")} disabled={busy === p.name || builtin}>
                {builtin ? "内置不可卸载" : "卸载"}
              </button>
            </div>
          </div>
          );
        })}
        {loading && <div className="plugins-panel__empty">加载中…</div>}
      </div>
    </div>
  );
}

function scopeLabel(scope?: string): string {
  switch (scope) {
    case "user":
      return "用户";
    case "project":
      return "项目";
    case "config":
      return "配置";
    case "cli":
      return "命令行";
    case "openbuddy":
      return "OpenBuddy";
    case "codebuddy":
      return "WorkBuddy";
    case "claude":
      return "Claude";
    case "pi-package":
      return "Pi 包";
    case "capability-pack":
      return "能力包";
    case "skill":
      return "技能";
    default:
      return scope ?? "";
  }
}
