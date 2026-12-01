import { useCallback, useEffect, useState } from "react";
import { McpIcon, RefreshCwIcon } from "@openbuddy/ui/icon/icons/index";
import { folderTrustRespond, mcpProjectList } from "@openbuddy/client/agent-client";
import type { McpProjectServers } from "@openbuddy/protocol/dto";
import { friendlyError } from "@openbuddy/chat-core/error-format";
import { t } from "@/shared/i18n";
import "./mcp-import.css";

/** Last path segment, so the source column reads `.mcp.json` instead of a full absolute path. */
const fileOf = (path: string, cwd: string) => (path.startsWith(cwd) ? path.slice(cwd.length).replace(/^[\\/]+/, "") : path);

/**
 * 项目 MCP (B1-9): servers declared in the open project's config files. They only load once the
 * folder is trusted, so an untrusted folder shows the reason and a 信任此文件夹 button.
 */
export function ProjectMcpList({ cwd, onToast }: { cwd: string; onToast?: (m: string) => void }) {
  const [data, setData] = useState<McpProjectServers | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [trusting, setTrusting] = useState(false);

  const reload = useCallback(async () => {
    if (!cwd) return;
    setLoading(true); setError("");
    try { setData(await mcpProjectList(cwd)); }
    catch (e) { setError(friendlyError(e)); }
    finally { setLoading(false); }
  }, [cwd]);
  useEffect(() => { void reload(); }, [reload]);

  const trust = async () => {
    setTrusting(true);
    try {
      await folderTrustRespond(cwd, true);
      onToast?.(t("projectMcp.trusted"));
      await reload();
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setTrusting(false);
    }
  };

  // Nothing to show for a folder with no project servers (keeps the connector page quiet).
  if (!cwd || (!error && (!data || (data.servers.length === 0 && data.errors.length === 0)))) return null;

  return <section className="res-panel__card" aria-label={t("projectMcp.title")}>
    <h3 className="res-panel__card-title">
      {t("projectMcp.title")}
      <button type="button" className="mcp-servers__refresh" title={t("mcpImport.rescan")} onClick={() => { void reload(); }} disabled={loading}>
        <RefreshCwIcon size="sm" />
      </button>
    </h3>
    {error && <p className="res-panel__error" role="alert">{t("projectMcp.error", { error })}</p>}
    {data?.errors.map((e) => <p key={e} className="res-panel__error">{t("projectMcp.error", { error: e })}</p>)}
    {data && !data.trusted && data.servers.length > 0 && <div className="pm-hint" role="status">
      <span>{t("projectMcp.untrusted")}</span>
      <button type="button" className="res-panel__btn res-panel__btn--primary" disabled={trusting} onClick={() => { void trust(); }}>
        {t("projectMcp.trust")}
      </button>
    </div>}
    <div className="mcp-servers">
      {data?.servers.map((server) => (
        <div key={`${server.source}:${server.name}`} className={"mcp-server" + (server.shadowed ? " pm-server--shadowed" : "")}>
          <div className="mcp-server__head">
            <McpIcon size="md" className="mcp-server__icon" />
            <div className="mcp-server__title">
              <span className="mcp-server__name">{server.name}</span>
              <span className="mcp-server__badge">{server.transport === "stdio" ? t("projectMcp.local") : t("projectMcp.remote")}</span>
              {server.shadowed && <span className="mcp-server__badge mcp-server__badge--off">{t("projectMcp.shadowed")}</span>}
              <span className="pm-source" title={server.source}>{t("projectMcp.source", { file: fileOf(server.source, data.cwd) })}</span>
            </div>
          </div>
          <code className="mcp-server__target" title={server.target}>{server.target}</code>
        </div>
      ))}
    </div>
  </section>;
}
