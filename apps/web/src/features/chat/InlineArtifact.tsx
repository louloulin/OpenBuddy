import { useEffect, useMemo, useState } from "react";
import type { ArtifactInfo, CheckpointRecord } from "@openbuddy/client/agent-client";
import { checkpointList, checkpointRead, previewUrl } from "@openbuddy/client/agent-client";
import { Markdown } from "@openbuddy/markdown";
import { useTheme } from "@openbuddy/ui/ThemeProvider";
import { codeLanguage } from "@/shared/lib/files/file-kind";
import { SandboxFrame } from "@/shared/sandbox/SandboxFrame";
import { DiffBlock, useFileContent, MermaidView, KIND_GLYPH, KIND_LABEL, benchKind, extOf, fence, formatSize, imageMime, parseCsv, type BenchKind } from "../workbench";
import { useSessionStore } from "./state/session-store";
import { ArtifactFullscreen, ArtifactMoreMenu, ArtifactThumbnail } from "./InlineArtifactChrome";
import { InlineDeckCard, useInlineDeck } from "./InlineDeckCard";
import { ReferenceLearningCard, isLearningArtifact } from "./ReferenceLearningCard";
import type { ArtifactsApi } from "./artifact-api";
import "./inline-artifact.css";

/**
 * 正文内联预览卡 (20261128-ui §10.1)：本回合新建的产物直接在聊天里看到内容，
 * 要深度编辑再去右栏。html 在统一沙箱里运行 (§10.3)。
 *
 * 剩余能力（本轮）：版本提示（读 checkpoint 记录）、修改文件就地 diff、全屏、
 * 「更多」菜单、pptx/pdf/docx/xlsx 类型缩略卡。
 */
export const PREVIEW_LINES = 24;
export const PREVIEW_ROWS = 10;
const INLINE_KINDS: BenchKind[] = ["html", "image", "mermaid", "markdown", "code", "json", "text", "csv"];
export const hasInlinePreview = (path: string) => INLINE_KINDS.includes(benchKind(path));
/** 只显示类型缩略卡的二进制办公文档。 */
const THUMB_KINDS: ReadonlySet<BenchKind> = new Set<BenchKind>(["pdf", "docx", "pptx", "sheet", "deck"]);
const name = (p: string) => p.split(/[\\/]/).pop() || p;
const headLines = (text: string, n: number) => {
  const lines = text.split(/\r?\n/);
  return { text: lines.slice(0, n).join("\n"), more: Math.max(0, lines.length - n) };
};
const decodeBase64 = (b64: string) => new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));

export function InlineArtifact({ item, api, onAskFix }: { item: ArtifactInfo; api: ArtifactsApi; onAskFix?: (prompt: string) => void }) {
  const kind = benchKind(item.path);
  const isSvg = kind === "image" && extOf(item.path) === "svg";
  const canToggle = kind === "html" || kind === "mermaid" || isSvg;
  const isThumb = THUMB_KINDS.has(kind);
  const [source, setSource] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [htmlError, setHtmlError] = useState<string | null>(null);
  const [records, setRecords] = useState<CheckpointRecord[]>([]);
  const [diffOpen, setDiffOpen] = useState(false);
  const [diffBusy, setDiffBusy] = useState(false);
  const [diffData, setDiffData] = useState<{ before: string; after: string } | null>(null);
  const loaded = useFileContent(item.path, kind, item.lastAt);
  const { theme } = useTheme();
  const sessionId = useSessionStore((state) => state.sessionId);
  const fileName = name(item.path);
  const deck = useInlineDeck(item.path, kind, item.lastAt, kind === "deck" && loaded ? loaded.text ?? null : undefined);

  // 版本数据：该文件的 checkpoint 记录（按时间升序）。没有数据时全部隐藏。
  useEffect(() => {
    if (!sessionId || !item.exists) { setRecords([]); return; }
    let alive = true;
    checkpointList(sessionId, item.path).then(
      (list) => { if (alive) setRecords([...list].sort((a, b) => a.at - b.at)); },
      () => { if (alive) setRecords([]); },
    );
    return () => { alive = false; };
  }, [sessionId, item.path, item.exists, item.lastAt]);

  const latestVersion = records.length;
  const currentVersion = latestVersion === 0 ? 0 : Math.max(1, records.filter((r) => r.at <= item.lastAt).length);
  const showVersion = latestVersion >= 2;
  const hasNewer = latestVersion > currentVersion;

  // 展开 diff 时读取最近一版的 before/after 文本（复用 workbench 的 DiffBlock）。
  useEffect(() => {
    if (!diffOpen || !sessionId) { setDiffData(null); return; }
    const latest = records[records.length - 1];
    if (!latest) { setDiffData(null); return; }
    let alive = true;
    setDiffBusy(true);
    void (async () => {
      try {
        const [before, after] = await Promise.all([
          latest.before ? checkpointRead(sessionId, latest.before) : Promise.resolve<{ text?: string }>({ text: "" }),
          latest.after ? checkpointRead(sessionId, latest.after) : Promise.resolve<{ text?: string }>({ text: "" }),
        ]);
        if (alive) setDiffData({ before: before.text ?? "", after: after.text ?? "" });
      } catch {
        if (alive) setDiffData(null);
      } finally {
        if (alive) setDiffBusy(false);
      }
    })();
    return () => { alive = false; };
  }, [diffOpen, sessionId, records]);

  const body = useMemo(() => {
    if (isLearningArtifact(item.path)) return <ReferenceLearningCard path={item.path} version={item.lastAt} onDecide={onAskFix} />;
    if (isThumb && deck.spec && deck.deckPath) return <InlineDeckCard path={item.path} spec={deck.spec} deckPath={deck.deckPath} sessionId={sessionId} onOpen={api.open} />;
    if (isThumb) return <ArtifactThumbnail kind={kind} glyph={KIND_GLYPH[kind]} label={KIND_LABEL[kind]} fileName={fileName} />;
    if (kind === "html" && !source) return null; // the sandbox loads the file itself
    if (!loaded) return <div className="inline-artifact__hint">正在加载…</div>;
    if (loaded.error) return <div className="inline-artifact__hint">无法读取：{loaded.error}</div>;
    if (source) {
      const text = isSvg ? decodeBase64(loaded.base64 ?? "") : loaded.text ?? "";
      const head = headLines(text, PREVIEW_LINES);
      return <div className="inline-artifact__code"><Markdown complete theme={theme}>{fence(head.text, isSvg ? "xml" : kind === "mermaid" ? "mermaid-source" : "html")}</Markdown>{head.more > 0 && <More n={head.more} />}</div>;
    }
    if (kind === "image") return <img className="inline-artifact__image" src={`data:${imageMime(item.path)};base64,${loaded.base64}`} alt={fileName} />;
    if (kind === "mermaid") return <div className="inline-artifact__diagram"><MermaidView source={loaded.text ?? ""} /></div>;
    if (kind === "csv") {
      const rows = parseCsv(loaded.text ?? "", PREVIEW_ROWS + 1);
      const [head, ...rest] = rows;
      return (
        <div className="inline-artifact__table">
          <table className="bench-table">
            {head && <thead><tr>{head.map((c, i) => <th key={i}>{c}</th>)}</tr></thead>}
            <tbody>{rest.slice(0, PREVIEW_ROWS - 1).map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
          </table>
        </div>
      );
    }
    const head = headLines(loaded.text ?? "", PREVIEW_LINES);
    if (kind === "markdown") return <div className="inline-artifact__doc"><Markdown complete markdownTheme="loose" theme={theme}>{head.text}</Markdown>{head.more > 0 && <More n={head.more} />}</div>;
    if (kind === "text") return <div className="inline-artifact__code"><pre className="bench-plain">{head.text}</pre>{head.more > 0 && <More n={head.more} />}</div>;
    return <div className="inline-artifact__code"><Markdown complete theme={theme}>{fence(head.text, kind === "json" ? "json" : codeLanguage(fileName))}</Markdown>{head.more > 0 && <More n={head.more} />}</div>;
  }, [kind, source, loaded, isSvg, theme, item.path, fileName, isThumb, deck.spec, deck.deckPath, sessionId, api.open]);

  const preview = kind === "html" && !source
    ? <div className="inline-artifact__stage"><SandboxFrame key={item.lastAt} className="inline-artifact__frame" src={previewUrl(item.path)} title={`预览：${fileName}`} onError={(message) => setHtmlError(message)} /></div>
    : body;

  const askFix = () => {
    if (!onAskFix || !htmlError) return;
    onAskFix(`预览「${fileName}」时出错：${htmlError}\n请修复 ${item.path} 中的问题，并简要说明原因。`);
  };

  return (
    <div className={`inline-artifact inline-artifact--${kind}`} data-inline-artifact={item.path}>
      <div className="inline-artifact__head">
        <span className={`artifact-card__icon bench-item__icon--${kind}`} title={KIND_LABEL[kind]} aria-hidden>{KIND_GLYPH[kind]}</span>
        <button type="button" className="inline-artifact__name" onClick={() => api.open(item.path)} title={item.path}>{fileName}</button>
        {showVersion && (
          <span className="inline-artifact__version" data-testid="inline-artifact-version">
            v{currentVersion}
            {hasNewer && (
              <button type="button" className="inline-artifact__version-jump" data-testid="inline-artifact-newer" onClick={() => api.open(item.path)}>
                已有新版本 v{latestVersion} ↓
              </button>
            )}
          </span>
        )}
        <span className="artifact-card__meta">{item.status === "modified" ? "修改" : "新建"}{item.size !== undefined ? ` · ${formatSize(item.size)}` : ""}</span>
        <span className="inline-artifact__tools">
          {canToggle && (
            <span className="bench-seg" role="tablist" aria-label="显示方式">
              <button type="button" role="tab" aria-selected={!source} className={"bench-seg__opt" + (!source ? " bench-seg__opt--on" : "")} onClick={() => setSource(false)}>预览</button>
              <button type="button" role="tab" aria-selected={source} className={"bench-seg__opt" + (source ? " bench-seg__opt--on" : "")} onClick={() => setSource(true)}>代码</button>
            </span>
          )}
          <button type="button" className="artifact-card__op" onClick={() => setFullscreen(true)} aria-label={`全屏预览 ${fileName}`} data-tip="全屏预览">⛶</button>
          <button type="button" className="artifact-card__op" onClick={() => api.open(item.path)} aria-label={`在工作区打开 ${fileName}`} data-tip="在工作区打开">⤢</button>
          {api.addToChat && <button type="button" className="artifact-card__op" onClick={() => api.addToChat!(item.path)} aria-label={`添加到对话 ${fileName}`} data-tip="添加到对话">＋</button>}
          <ArtifactMoreMenu
            path={item.path}
            onOpen={() => api.open(item.path)}
            onDownload={api.export ? () => api.export!(item.path) : undefined}
            canDownload={!!api.export}
            onAskFix={askFix}
            askFixEnabled={!!htmlError && !!onAskFix}
          />
        </span>
      </div>
      <div className="inline-artifact__body">{preview}</div>
      {item.status === "modified" && (
        <div className="inline-artifact__diff">
          <div className="inline-artifact__diff-head">
            <span>修改</span>
            <span className="diff__stats-add">+{item.added}</span>
            <span className="diff__stats-del">−{item.removed}</span>
            <button type="button" className="inline-artifact__diff-toggle" aria-expanded={diffOpen} onClick={() => setDiffOpen((value) => !value)}>
              {diffOpen ? "收起 diff" : "展开 diff"}
            </button>
          </div>
          {diffOpen && (
            <div className="inline-artifact__diff-body" data-testid="inline-artifact-diff">
              {diffBusy
                ? <div className="inline-artifact__diff-hint">正在加载 diff…</div>
                : diffData
                  ? <DiffBlock before={diffData.before} after={diffData.after} />
                  : <div className="inline-artifact__diff-hint">暂无可对比的历史版本</div>}
            </div>
          )}
        </div>
      )}
      {fullscreen && (
        <ArtifactFullscreen title={fileName} onClose={() => setFullscreen(false)}>
          {preview}
        </ArtifactFullscreen>
      )}
    </div>
  );
}

function More({ n }: { n: number }) {
  return <div className="inline-artifact__more">还有 {n} 行，在工作区打开查看全部</div>;
}
