import { createContext, memo, useContext } from "react";
import type { ArtifactInfo } from "@openbuddy/client/agent-client";
import { KIND_GLYPH, KIND_LABEL, benchKind, formatSize } from "../workbench";
import { InlineArtifact, hasInlinePreview } from "./InlineArtifact";
import type { ArtifactsApi } from "./artifact-api";

/**
 * Artifacts of the open session, for in-turn cards (20261115-ui §5.1, U1.5).
 * Provided by ChatView; the value only changes when the artifact index does.
 */
export type { ArtifactsApi } from "./artifact-api";
export const ArtifactsContext = createContext<ArtifactsApi | null>(null);
export const useArtifacts = () => useContext(ArtifactsContext);

const MAX = 3;
const name = (p: string) => p.split(/[\\/]/).pop() || p;
/** Binary office documents render a type thumbnail (InlineArtifact owns the card). */
const THUMB_KINDS: ReadonlySet<string> = new Set(["pdf", "docx", "pptx", "sheet", "deck"]);

/** §10.1: created or modified artifacts that can render a full inline card. */
export function isInlineCard(item: ArtifactInfo): boolean {
  return item.exists && (hasInlinePreview(item.path) || THUMB_KINDS.has(benchKind(item.path)));
}

/**
 * Files this turn created or changed (20261128-ui §10.1): new and modified files
 * that can be previewed render as inline cards (all of them when ≤3 items, else the
 * first 2); the rest stay compact rows, then "查看所有产物（N）".
 */
export const ArtifactCards = memo(function ArtifactCards({ items, total, api, onAskFix }: { items: ArtifactInfo[]; total: number; api: ArtifactsApi; onAskFix?: (prompt: string) => void }) {
  if (!items.length) return null;
  const shown = items.slice(0, MAX);
  const more = items.length - shown.length;
  const previews = shown.filter(isInlineCard).slice(0, items.length > MAX ? 2 : MAX);
  const rows = shown.filter((a) => !previews.includes(a));
  return (
    <div className="artifact-turn">
    {previews.map((a) => <InlineArtifact key={a.path} item={a} api={api} onAskFix={onAskFix} />)}
    <div className="artifact-cards" aria-label="本回合产物">
      {rows.map((a) => {
        const kind = benchKind(a.path);
        return (
          <div key={a.path} className={"artifact-card" + (a.exists ? "" : " artifact-card--gone")}>
            <button type="button" className="artifact-card__main" onClick={() => api.open(a.path)} title={a.path} disabled={!a.exists}>
              <span className={`artifact-card__icon bench-item__icon--${kind}`} title={KIND_LABEL[kind]} aria-hidden>{KIND_GLYPH[kind]}</span>
              <span className="artifact-card__name">{name(a.path)}</span>
              <span className="artifact-card__meta">
                {!a.exists ? "已删除" : a.status === "created" ? `新建${a.size !== undefined ? ` · ${formatSize(a.size)}` : ""}` : (
                  <>修改 <span className="diff__stats-add">+{a.added}</span> <span className="diff__stats-del">−{a.removed}</span></>
                )}
              </span>
            </button>
            <button type="button" className="artifact-card__side" onClick={() => (a.status === "created" && a.exists ? api.open(a.path) : api.openChanges(a.path))}>
              {a.status === "created" && a.exists ? "预览" : "查看变更"}
            </button>
            {api.addToChat && (
              <button type="button" className="artifact-card__op" onClick={() => api.addToChat!(a.path)} aria-label={`添加到对话 ${name(a.path)}`} data-tip="添加到对话">＋</button>
            )}
            {api.export && (
              <button type="button" className="artifact-card__op" onClick={() => api.export!(a.path)} aria-label={`下载 ${name(a.path)}`} data-tip="下载">↓</button>
            )}
          </div>
        );
      })}
      <button type="button" className="artifact-cards__all" onClick={api.openList}>
        {more > 0 ? `还有 ${more} 个 · ` : ""}查看所有产物（{total}）<span aria-hidden> →</span>
      </button>
    </div>
    </div>
  );
});
