import { useEffect, useRef, useState, type ReactNode } from "react";
import { copyText } from "@openbuddy/platform/clipboard";
import { openLightbox } from "@openbuddy/ui/ImageLightbox";
import type { DiffLine } from "@openbuddy/chat-core/unified-diff";
import { appConfirm } from "../ui/AppDialog";
import "./tool-detail-extras.css";

/**
 * §7.6 工具详情剩余能力：复制、全屏、diff 折叠、搜索命中、图片灯箱、JSON 高亮。
 * 只做渲染与本地交互；打开终端 / 查看变更 / 撤销由调用方通过回调注入。
 */

/* ---------- copy ---------- */

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      className="tool-act"
      aria-label={copied ? "已复制" : label}
      onClick={() => { void copyText(text).then(() => setCopied(true)).catch(() => { /* clipboard unavailable */ }); }}
    >{copied ? "已复制" : label}</button>
  );
}

/* ---------- fullscreen dialog ---------- */

export function FullscreenDialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); onClose(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div
      className="tool-fullscreen-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <section className="tool-fullscreen">
        <header className="tool-fullscreen__head">
          <strong>{title}</strong>
          <button type="button" className="tool-act" aria-label="关闭全屏" onClick={onClose}>关闭</button>
        </header>
        <div className="tool-fullscreen__body">{children}</div>
      </section>
    </div>
  );
}

/* ---------- diff folding ---------- */

export const DIFF_FOLD_THRESHOLD = 60;
export const DIFF_FOLD_EDGE = 20;

export function foldDiffLines(lines: DiffLine[], threshold = DIFF_FOLD_THRESHOLD, edge = DIFF_FOLD_EDGE) {
  if (lines.length <= threshold) return { folded: false, head: lines, tail: [] as DiffLine[], hidden: 0 };
  return { folded: true, head: lines.slice(0, edge), tail: lines.slice(-edge), hidden: lines.length - edge * 2 };
}

function DiffLineRow({ line }: { line: DiffLine }) {
  return (
    <div className={`diff__line diff__line--${line.kind}`}>
      <span className="diff__line-num">
        {line.oldLine ?? ""}
        {line.newLine != null && line.oldLine != null ? "," : ""}
        {line.newLine ?? ""}
      </span>
      <span className="diff__line-prefix">{line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}</span>
      <span className="diff__line-text">{line.text}</span>
    </div>
  );
}

async function confirmRevert(run: () => void | Promise<void>) {
  const ok = await appConfirm({
    title: "撤销这次改动？",
    message: "当前内容会先留存为一个版本，可以再还原回来。",
    confirmLabel: "撤销改动",
    danger: true,
  });
  if (ok) await run();
}

export function FoldableDiff({ path, lines, onOpenPath, onShowChanges, onRevert }: {
  path: string;
  lines: DiffLine[];
  onOpenPath?: (path: string, line?: number) => void;
  onShowChanges?: (path: string) => void;
  /** 已绑定本次改动；点按钮会先确认。 */
  onRevert?: () => void | Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);
  const { folded, head, tail, hidden } = foldDiffLines(lines);
  const showAll = expanded || !folded;
  return (
    <div className="diff">
      <div className="diff__head">
        {path ? (
          <button type="button" className="diff__path diff__path--clickable" onClick={() => onOpenPath?.(path)} title={`打开：${path}`}>{path}</button>
        ) : (
          <div className="diff__path">(unknown path)</div>
        )}
        {(onShowChanges && path) || onRevert ? (
          <div className="diff__actions">
            {onShowChanges && path ? <button type="button" className="tool-act" onClick={() => onShowChanges(path)}>查看完整变更</button> : null}
            {onRevert ? <button type="button" className="tool-act tool-act--danger" onClick={() => void confirmRevert(onRevert)}>撤销此改动</button> : null}
          </div>
        ) : null}
      </div>
      <pre className="diff__body">
        {showAll ? (
          lines.map((line, index) => <DiffLineRow key={index} line={line} />)
        ) : (
          <>
            {head.map((line, index) => <DiffLineRow key={`h${index}`} line={line} />)}
            <div className="diff__fold">
              <button type="button" className="tool-act" onClick={() => setExpanded(true)}>展开 {hidden} 行</button>
            </div>
            {tail.map((line, index) => <DiffLineRow key={`t${index}`} line={line} />)}
          </>
        )}
      </pre>
      {folded && expanded ? (
        <div className="diff__fold-foot">
          <button type="button" className="tool-act" onClick={() => setExpanded(false)}>收起中间行</button>
        </div>
      ) : null}
    </div>
  );
}

/* ---------- search hits ---------- */

export interface SearchHit {
  path: string;
  line: number;
  text: string;
}

/** `path:line: text`（ripgrep / grep -n）。最多取 200 条。 */
export function parseSearchHits(text: string): SearchHit[] {
  const hits: SearchHit[] = [];
  for (const raw of text.split("\n")) {
    const match = /^(.+?):(\d+):\s?(.*)$/.exec(raw);
    if (!match) continue;
    hits.push({ path: match[1]!, line: Number(match[2]), text: match[3] ?? "" });
    if (hits.length >= 200) break;
  }
  return hits;
}

export function SearchHitList({ hits, onOpenPath }: { hits: SearchHit[]; onOpenPath?: (path: string, line?: number) => void }) {
  return (
    <ul className="tool-hits">
      {hits.map((hit, index) => (
        <li key={`${hit.path}:${hit.line}:${index}`}>
          <button
            type="button"
            className="tool-hit"
            onClick={() => onOpenPath?.(hit.path, hit.line)}
            title={`${hit.path}:${hit.line}`}
          >
            <span className="tool-hit__where">{hit.path}:{hit.line}</span>
            <span className="tool-hit__text">{hit.text}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/* ---------- images ---------- */

export function ToolImageGrid({ images }: { images: Array<{ uri?: string; mimeType: string; data: string }> }) {
  const sources = images.map((image, index) => ({
    src: image.uri || `data:${image.mimeType};base64,${image.data}`,
    alt: image.uri || `工具输出图片 ${index + 1}`,
  }));
  return (
    <div className="tool-images">
      {sources.map((source, index) => (
        <button
          key={index}
          type="button"
          className="tool-image"
          aria-label={`查看图片 ${index + 1}`}
          onClick={() => openLightbox(sources, index)}
        >
          <img src={source.src} alt={source.alt} loading="lazy" />
        </button>
      ))}
    </div>
  );
}

/* ---------- JSON ---------- */

const JSON_MAX_DEPTH = 6;
const JSON_MAX_ITEMS = 50;
const JSON_STRING_LIMIT = 160;

function JsonString({ value }: { value: string }) {
  const [expanded, setExpanded] = useState(false);
  const long = value.length > JSON_STRING_LIMIT;
  const shown = long && !expanded ? value.slice(0, JSON_STRING_LIMIT) : value;
  return (
    <span className="tool-json__str">
      {/* 引号留在同一个文本节点里，避免与工具行的 subject 文本产生重复匹配。 */}
      <span className="tool-json__val">"{shown}"</span>
      {long ? (
        <button type="button" className="tool-json__more" onClick={() => setExpanded((current) => !current)}>
          {expanded ? "收起" : `…展开 ${value.length - JSON_STRING_LIMIT} 字`}
        </button>
      ) : null}
    </span>
  );
}

function JsonNode({ value, depth }: { value: unknown; depth: number }): ReactNode {
  if (value === null) return <span className="tool-json__lit">null</span>;
  if (typeof value === "number" || typeof value === "boolean") return <span className="tool-json__lit">{String(value)}</span>;
  if (typeof value === "string") return <JsonString value={value} />;
  if (depth >= JSON_MAX_DEPTH) return <span className="tool-json__lit">…</span>;
  if (Array.isArray(value)) {
    const items = value.slice(0, JSON_MAX_ITEMS);
    return (
      <div className="tool-json__block">
        <span className="tool-json__brace">[</span>
        <ul className="tool-json__list">
          {items.map((item, index) => (
            <li key={index}><JsonNode value={item} depth={depth + 1} /></li>
          ))}
          {value.length > JSON_MAX_ITEMS ? <li className="tool-json__more-row">… 还有 {value.length - JSON_MAX_ITEMS} 项</li> : null}
        </ul>
        <span className="tool-json__brace">]</span>
      </div>
    );
  }
  const record = value as Record<string, unknown>;
  const entries = Object.entries(record).slice(0, JSON_MAX_ITEMS);
  return (
    <div className="tool-json__block">
      <span className="tool-json__brace">{"{"}</span>
      <ul className="tool-json__list">
        {entries.map(([key, inner]) => (
          <li key={key}>
            <span className="tool-json__key">"{key}"</span>
            <span className="tool-json__colon">: </span>
            <JsonNode value={inner} depth={depth + 1} />
          </li>
        ))}
        {Object.keys(record).length > JSON_MAX_ITEMS ? <li className="tool-json__more-row">… 还有 {Object.keys(record).length - JSON_MAX_ITEMS} 项</li> : null}
      </ul>
      <span className="tool-json__brace">{"}"}</span>
    </div>
  );
}

export function JsonView({ value, label }: { value: unknown; label?: string }) {
  return (
    <div className="tool-json" data-tool-json="">
      {label ? <div className="tool-json__label">{label}</div> : null}
      <JsonNode value={value} depth={0} />
    </div>
  );
}

/** Text that is a JSON object/array → parsed value; otherwise undefined. */
export function tryParseJson(text: string): unknown | undefined {
  const trimmed = text.trim();
  if (!trimmed || !/^[[{]/.test(trimmed)) return undefined;
  try { return JSON.parse(trimmed); } catch { return undefined; }
}

/** Focus returns to the element that opened a dialog (used by the fullscreen trigger). */
export function restoreFocus(ref: React.RefObject<HTMLElement | null>) {
  const restore = () => ref.current?.focus();
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(restore);
  else restore();
}

export function useFocusReturn() {
  const trigger = useRef<HTMLElement | null>(null);
  return { trigger, restore: () => restoreFocus(trigger) };
}
