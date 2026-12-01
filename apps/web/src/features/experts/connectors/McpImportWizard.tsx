import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { mcpImportApply, mcpImportScan } from "@openbuddy/client/agent-client";
import type { McpImportCandidate, McpImportResult, McpImportScan } from "@openbuddy/protocol/dto";
import { friendlyError } from "@openbuddy/chat-core/error-format";
import { RefreshCwIcon } from "@openbuddy/ui/icon/icons/index";
import { t } from "@/shared/i18n";
import { useFocusTrap } from "@/shared/ui/use-focus-trap";
import "./mcp-import.css";

/** Stable identity of a candidate: the same server name can come from a user and a project file. */
const keyOf = (c: McpImportCandidate) => `${c.source}\u0000${c.path}\u0000${c.name}`;

interface Props {
  /** Project folder whose `.mcp.json` / `.cursor/mcp.json` etc. are scanned too. */
  cwd?: string;
  onClose: () => void;
  onImported?: (result: McpImportResult) => void;
  onToast?: (m: string) => void;
}

/**
 * 从其他应用导入 (B1-9): `mcp_import_scan` lists every config file it looked at and the servers in
 * them; the user ticks servers, `mcp_import_apply` writes them into a disabled, untrusted connector
 * plugin. Servers that can't be converted stay visible with their reason and can't be ticked.
 */
export function McpImportWizard({ cwd, onClose, onImported, onToast }: Props) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);
  const [scan, setScan] = useState<McpImportScan | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [applying, setApplying] = useState(false);
  const [result, setResult] = useState<McpImportResult | null>(null);

  const runScan = useCallback(async () => {
    setScanning(true); setError("");
    try {
      const next = await mcpImportScan(cwd || undefined);
      setScan(next);
      // Pre-tick what can be imported and isn't already there.
      setPicked(new Set(next.candidates.filter((c) => !c.unsupported && !c.exists).map(keyOf)));
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setScanning(false);
    }
  }, [cwd]);

  useEffect(() => { void runScan(); }, [runScan]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [onClose]);

  const importable = useMemo(() => (scan?.candidates ?? []).filter((c) => !c.unsupported), [scan]);
  const allPicked = importable.length > 0 && importable.every((c) => picked.has(keyOf(c)));

  const toggle = (c: McpImportCandidate) => setPicked((current) => {
    const next = new Set(current);
    const key = keyOf(c);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const toggleAll = () => setPicked(allPicked ? new Set() : new Set(importable.map(keyOf)));

  const apply = async () => {
    if (!scan || picked.size === 0 || applying) return;
    setApplying(true); setError("");
    try {
      const items = scan.candidates
        .filter((c) => picked.has(keyOf(c)))
        .map((c) => ({ source: c.source, name: c.name, path: c.path }));
      const res = await mcpImportApply(items, cwd || undefined);
      setResult(res);
      onImported?.(res);
      if (res.imported.length > 0) onToast?.(t("mcpImport.toast", { n: res.imported.length }));
    } catch (e) {
      setError(t("mcpImport.failed", { error: friendlyError(e) }));
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="ec-modal-overlay" ref={overlayRef}
      onClick={(e) => { if (e.target === overlayRef.current) onClose(); }}>
      <div ref={dialogRef} className="ec-modal mi-modal" role="dialog" aria-label={t("mcpImport.title")}>
        <button type="button" className="ec-modal-close" onClick={onClose} aria-label={t("mcpImport.close")}>×</button>
        <div className="ec-modal-header">
          <div className="ec-modal-info">
            <div className="ec-modal-title">{t("mcpImport.title")}</div>
            <p className="ec-modal-desc">{t("mcpImport.desc")}</p>
          </div>
        </div>

        {error && <p className="res-panel__error" role="alert">{error}</p>}

        {result ? (
          <div className="mi-result">
            <div className="ec-modal-section-title">{t("mcpImport.resultTitle")}</div>
            <p className="mi-result__line">{t("mcpImport.imported", { n: result.imported.length })}</p>
            {result.imported.map((item) => (
              <div key={`${item.pluginId}:${item.name}`} className="mi-row mi-row--static">
                <span className="mi-row__name">{item.name}</span>
                <span className="mcp-server__badge mcp-server__badge--warn">{t("mcpImport.untrusted")}</span>
                {item.credentials.length > 0 && (
                  <span className="mi-row__note">{t("mcpImport.credentials", { names: item.credentials.join(", ") })}</span>
                )}
              </div>
            ))}
            {result.skipped.map((item) => (
              <p key={`skip:${item.name}`} className="mi-row__note">{t("mcpImport.skipped", { name: item.name, reason: item.reason })}</p>
            ))}
            <div className="mi-actions">
              <button type="button" className="um-btn um-btn--primary" onClick={onClose}>{t("mcpImport.close")}</button>
            </div>
          </div>
        ) : scanning && !scan ? (
          <p className="res-panel__muted">{t("mcpImport.scanning")}</p>
        ) : scan && (
          <>
            <details className="mi-sources">
              <summary>{t("mcpImport.sources")}（{scan.sources.length}）</summary>
              {scan.sources.map((s) => (
                <div key={`${s.id}:${s.path}`} className="mi-source">
                  <span className="mi-source__label">{s.label}</span>
                  <code className="mi-source__path" title={s.path}>{s.path}</code>
                  <span className="mi-source__state">
                    {s.error ? t("mcpImport.sourceError", { error: s.error })
                      : s.found ? t("mcpImport.sourceFound", { n: s.count }) : t("mcpImport.sourceMissing")}
                  </span>
                </div>
              ))}
            </details>

            {scan.candidates.length === 0 ? (
              <p className="res-panel__muted">{t("mcpImport.empty")}</p>
            ) : (
              <div className="mi-list">
                <label className="mi-row mi-row--head">
                  <input type="checkbox" checked={allPicked} disabled={importable.length === 0} onChange={toggleAll} />
                  <span>{t("mcpImport.selectAll")}</span>
                  <span className="mi-row__note">{t("mcpImport.selected", { n: picked.size })}</span>
                </label>
                {scan.candidates.map((c) => {
                  const key = keyOf(c);
                  return (
                    <label key={key} className={"mi-row" + (c.unsupported ? " mi-row--disabled" : "")}>
                      <input type="checkbox" aria-label={c.name} checked={picked.has(key)}
                        disabled={Boolean(c.unsupported)} onChange={() => toggle(c)} />
                      <div className="mi-row__body">
                        <div className="mi-row__title">
                          <span className="mi-row__name">{c.name}</span>
                          <span className="mcp-server__badge">{c.sourceLabel}</span>
                          <span className="mcp-server__badge">{c.scope === "project" ? t("mcpImport.scopeProject") : t("mcpImport.scopeUser")}</span>
                          {c.exists && <span className="mcp-server__badge mcp-server__badge--warn">{t("mcpImport.exists")}</span>}
                        </div>
                        <code className="mcp-server__target" title={c.target}>{c.target}</code>
                        {c.unsupported && <span className="mi-row__note mi-row__note--bad">{t("mcpImport.unsupported", { reason: c.unsupported })}</span>}
                        {c.credentials.length > 0 && <span className="mi-row__note">{t("mcpImport.credentials", { names: c.credentials.join(", ") })}</span>}
                        {c.notes.map((n) => <span key={n} className="mi-row__note">{n}</span>)}
                      </div>
                    </label>
                  );
                })}
              </div>
            )}

            <div className="mi-actions">
              <button type="button" className="ec-source-btn" onClick={() => { void runScan(); }} disabled={scanning}>
                <RefreshCwIcon size="sm" /><span>{t("mcpImport.rescan")}</span>
              </button>
              <span className="mi-actions__spacer" />
              <button type="button" className="um-btn um-btn--grey" onClick={onClose}>{t("mcpImport.cancel")}</button>
              <button type="button" className="um-btn um-btn--primary" disabled={picked.size === 0 || applying} onClick={() => { void apply(); }}>
                {applying ? t("mcpImport.applying") : t("mcpImport.apply")}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
