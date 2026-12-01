import { useMemo, useState } from "react";
import { deckExport } from "@openbuddy/client/agent-client";
import { deckSidecarFor, parseDeckSpec, useDeckSidecar, type DeckSpec } from "../workbench";

/**
 * D-6 聊天内联 deck 卡：pptx（带同名 .deck.json）或 .deck.json 本身，显示首页缩略、页数、质检得分、缺口数，
 * 并一键导出 PPTX / Word / Excel（引擎走 ob_pptx / ob_docx / ob_xlsx 的 deck 参数，产物照常进 checkpoint）。
 */
type Format = "pptx" | "docx" | "xlsx";
const FORMATS: Array<{ format: Format; label: string }> = [
  { format: "pptx", label: "导出 PPTX" },
  { format: "docx", label: "导出 Word" },
  { format: "xlsx", label: "导出 Excel" },
];
const name = (p: string) => p.split(/[\\/]/).pop() || p;

/** The deck behind a chat artifact: `.deck.json` text as-is, or the sidecar of a `.pptx`. */
export function useInlineDeck(path: string, kind: string, version: number, deckText: string | null | undefined): { deckPath: string | null; spec: DeckSpec | null | undefined } {
  const sidecarText = useDeckSidecar(path, version, kind === "pptx");
  const deckPath = kind === "deck" ? path : kind === "pptx" ? deckSidecarFor(path) : null;
  const text = kind === "deck" ? deckText : sidecarText;
  const spec = useMemo(() => (text === undefined ? undefined : text === null ? null : parseDeckSpec(text).spec), [text]);
  return { deckPath, spec: deckPath ? spec : null };
}

/** `path` is the chat artifact (pptx or deck.json) opened from the thumbnail; `deckPath` is the spec that gets exported. */
export function InlineDeckCard({ path, spec, deckPath, sessionId, onOpen }: { path: string; spec: DeckSpec; deckPath: string; sessionId: string | null; onOpen: (path: string) => void }) {
  const [busy, setBusy] = useState<Format | null>(null);
  const [status, setStatus] = useState<{ ok: true; path: string } | { ok: false; message: string } | null>(null);
  const first = spec.slides[0]!;
  const coverTitle = first.layout === "cover" ? first.title : spec.title || first.title;
  const gaps = spec.missingEvidence?.length ?? 0;
  const rubric = spec.rubric;

  const run = async (format: Format) => {
    if (!sessionId || busy) return;
    setBusy(format);
    setStatus(null);
    try {
      const result = await deckExport(sessionId, deckPath, format);
      setStatus({ ok: true, path: result.path });
    } catch (error) {
      setStatus({ ok: false, message: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="inline-deck" data-testid="inline-deck">
      <button type="button" className="inline-deck__thumb" onClick={() => onOpen(path)} aria-label={`打开报告：${spec.title || coverTitle}`}>
        <span className="inline-deck__slide">
          <span className="inline-deck__bar" aria-hidden />
          <span className="inline-deck__title">{coverTitle}</span>
          {spec.subtitle && <span className="inline-deck__subtitle">{spec.subtitle}</span>}
          {spec.asOf && <span className="inline-deck__asof">数据截至 {spec.asOf}</span>}
        </span>
      </button>
      <div className="inline-deck__info">
        <div className="inline-deck__name" title={spec.title}>{spec.title || name(deckPath)}</div>
        <div className="inline-deck__stats">
          <span className="inline-deck__stat" data-testid="inline-deck-pages">{spec.slides.length} 页</span>
          {rubric && rubric.total > 0 && (
            <span className={`inline-deck__stat inline-deck__stat--${rubric.passed === rubric.total ? "pass" : "warn"}`} data-testid="inline-deck-rubric">
              质检 {rubric.passed}/{rubric.total}
            </span>
          )}
          <span className={`inline-deck__stat inline-deck__stat--${gaps ? "warn" : "pass"}`} data-testid="inline-deck-gaps">{gaps ? `缺口 ${gaps}` : "无缺口"}</span>
        </div>
        <div className="inline-deck__actions">
          {FORMATS.map(({ format, label }) => (
            <button key={format} type="button" className="inline-deck__export" disabled={!sessionId || busy !== null} onClick={() => void run(format)}>
              {busy === format ? "正在导出…" : label}
            </button>
          ))}
        </div>
        {status && (status.ok
          ? <button type="button" className="inline-deck__status" onClick={() => onOpen(status.path)} title={status.path}>已导出 {name(status.path)}，点击打开</button>
          : <div className="inline-deck__status inline-deck__status--error" role="alert">导出失败：{status.message}</div>)}
      </div>
    </div>
  );
}
