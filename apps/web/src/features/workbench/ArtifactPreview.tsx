import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { invoke } from "@openbuddy/client";
import { previewUrl } from "@openbuddy/client/agent-client";
import { friendlyError } from "@openbuddy/chat-core/error-format";
import { codeLanguage } from "@/shared/lib/files/file-kind";
import { Markdown } from "@openbuddy/markdown";
import { FilePreview } from "./FilePreview";
// OF-3: DOCX 预览器按需加载（工作台首屏不必带这份渲染代码）。
const DocxPreview = lazy(() => import("./DocxPreview").then((m) => ({ default: m.DocxPreview })));
// OF-4: 外部 PPTX 结构预览同样按需加载。
const PptxPreview = lazy(() => import("./PptxPreview").then((m) => ({ default: m.PptxPreview })));
import { MermaidView } from "./MermaidView";
import { DeckPreview, parseDeckSpec } from "./DeckPreview";
import { useDeckSidecar } from "./deck-sidecar";
import { DeliverableView } from "./DeliverableView";
import { parseDeliverable } from "./deliverable";
import { useTheme } from "@openbuddy/ui/ThemeProvider";
import { SandboxFrame } from "@/shared/sandbox/SandboxFrame";
import { benchKind, fence, imageMime, isBinaryLoaded, isTextKind, KIND_LABEL, parseCsv, type BenchKind } from "./bench-kind";

const TEXT_LIMIT = 2 * 1024 * 1024;
const BINARY_LIMIT = 24 * 1024 * 1024;
/** Above this, code is shown plain (highlighting a huge file blocks the UI). */
const HIGHLIGHT_LIMIT = 300 * 1024;

type Loaded = { text?: string; base64?: string; error?: string };

/** Load the file the way its kind needs; `version` forces a reload. */
export function useFileContent(path: string, kind: BenchKind, version: number): Loaded | null {
  const [state, setState] = useState<Loaded | null>(null);
  useEffect(() => {
    let alive = true;
    setState(null);
    const needsText = isTextKind(kind);
    const needsBase64 = isBinaryLoaded(kind);
    if (!needsText && !needsBase64) { setState({}); return; }
    const request = needsText
      ? invoke<string>("read_text_file", { path, maxBytes: TEXT_LIMIT }).then((text) => ({ text }))
      : invoke<string>("read_file_base64", { path, maxBytes: BINARY_LIMIT }).then((base64) => ({ base64 }));
    request.then((value) => alive && setState(value), (e) => alive && setState({ error: friendlyError(e) }));
    return () => { alive = false; };
  }, [path, kind, version]);
  return state;
}

export type PreviewMode = "rendered" | "source";
const DEVICES = [
  { id: "desktop", label: "桌面", width: "100%" },
  { id: "tablet", label: "平板", width: "768px" },
  { id: "phone", label: "手机", width: "390px" },
] as const;

/** The body of an artifact tab: a real preview for each kind of file. */
export function ArtifactPreview({ path, version, mode, onModeChange, onSelectText, picker, onSelectElement, sessionId, onSaved, onToast }: {
  path: string;
  version: number;
  mode: PreviewMode;
  onModeChange: (mode: PreviewMode) => void;
  /** Text the reader selected inside a text preview (for "让 Buddy 改这段"). */
  onSelectText?: (text: string) => void;
  /** §10.4: html 选中修改模式（由 SandboxFrame 的运行时回传元素选择器）。 */
  picker?: boolean;
  onSelectElement?: (info: { selector: string; label?: string; text?: string }) => void;
  /** OF-3: DOCX 段落编辑需要会话与保存回调。 */
  sessionId?: string;
  onSaved?: () => void;
  onToast?: (message: string) => void;
}) {
  const kind = benchKind(path);
  // D-2: a pptx with a valid `<name>.deck.json` next to it is previewed as laid-out slides; text is a toggle.
  const [pptxText, setPptxText] = useState(false);
  useEffect(() => { setPptxText(false); }, [path]);
  // DOCX 走宿主解析（OF-3），外部 PPTX 走结构预览（OF-4）：默认都不把整份文件读成 base64；
  // 只有 `.deck.json` 版式切到「原文文字」时才按需读取字节。
  const skipBytes = kind === "docx" || (kind === "pptx" && !pptxText);
  const loaded = useFileContent(path, skipBytes ? "binary" : kind, version);
  const { theme } = useTheme();
  const [device, setDevice] = useState<(typeof DEVICES)[number]["id"]>("desktop");
  // §5.4 #3：Markdown 交付物默认按「事实 / 假设 / 已执行 / 待批准 / 未解决」分段呈现。
  const [docView, setDocView] = useState<"sections" | "prose">("sections");
  useEffect(() => { setDocView("sections"); }, [path]);
  const sidecar = useDeckSidecar(path, version, kind === "pptx");
  const deckText = useMemo(() => (sidecar && parseDeckSpec(sidecar).spec ? sidecar : null), [sidecar]);
  const name = path.split(/[\\/]/).pop() ?? path;
  const deliverable = useMemo(
    () => parseDeliverable(kind === "markdown" && loaded?.text ? loaded.text : ""),
    [kind, loaded?.text],
  );

  const markdownSource = useMemo(() => {
    if (!loaded?.text) return "";
    if (kind === "json") {
      try { return fence(JSON.stringify(JSON.parse(loaded.text), null, 2), "json"); } catch { return fence(loaded.text, "json"); }
    }
    if (kind === "code" || kind === "html" || (kind === "markdown" && mode === "source")) return fence(loaded.text, kind === "markdown" ? "markdown" : codeLanguage(name));
    return loaded.text;
  }, [loaded?.text, kind, mode, name]);

  // 图表 (G3-1) 也和 markdown/html 一样可以在「预览 / 源码」之间切换。
  const toolbar = (kind === "markdown" || kind === "html" || kind === "mermaid" || kind === "diagram" || kind === "deck") && (
    <div className="bench-preview__toolbar">
      <div className="bench-seg" role="tablist" aria-label="显示方式">
        <button type="button" role="tab" aria-selected={mode === "rendered"} className={"bench-seg__opt" + (mode === "rendered" ? " bench-seg__opt--on" : "")} onClick={() => onModeChange("rendered")}>预览</button>
        <button type="button" role="tab" aria-selected={mode === "source"} className={"bench-seg__opt" + (mode === "source" ? " bench-seg__opt--on" : "")} onClick={() => onModeChange("source")}>源码</button>
      </div>
      {kind === "html" && mode === "rendered" && (
        <div className="bench-seg" role="tablist" aria-label="设备宽度">
          {DEVICES.map((d) => (
            <button key={d.id} type="button" role="tab" aria-selected={device === d.id} className={"bench-seg__opt" + (device === d.id ? " bench-seg__opt--on" : "")} onClick={() => setDevice(d.id)}>{d.label}</button>
          ))}
        </div>
      )}
    </div>
  );

  const onMouseUp = () => {
    const text = window.getSelection()?.toString().trim();
    if (text && onSelectText) onSelectText(text);
  };

  if (kind === "html" && mode === "rendered") {
    const width = DEVICES.find((d) => d.id === device)!.width;
    return (
      <div className="bench-preview bench-preview--frame">
        {toolbar}
        <div className="bench-frame-stage">
          <SandboxFrame key={version} className="bench-frame" style={{ width }} src={previewUrl(path)} title={`预览：${name}`} picker={picker} onSelectElement={onSelectElement} />
        </div>
      </div>
    );
  }
  if (kind === "pdf") {
    return (
      <div className="bench-preview bench-preview--frame">
        <iframe key={version} className="bench-frame bench-frame--pdf" src={`${previewUrl(path)}#navpanes=0&view=FitH`} title={`预览：${name}`} />
      </div>
    );
  }
  if (kind === "audio" || kind === "video" || kind === "binary") {
    return (
      <div className="bench-preview bench-preview--empty">
        <div className="bench-empty">
          <div className="bench-empty__title">{KIND_LABEL[kind]}暂不支持在这里预览</div>
          <div className="bench-empty__hint">可以用默认应用打开，或在文件夹中查看。</div>
        </div>
      </div>
    );
  }
  if (!loaded) return <div className="bench-preview"><div className="bench-skeleton" aria-label="正在加载"><span /><span /><span /></div></div>;
  if (loaded.error) return <div className="bench-preview bench-preview--empty"><div className="bench-empty"><div className="bench-empty__title">无法读取这个文件</div><div className="bench-empty__hint">{loaded.error}</div></div></div>;

  if (kind === "image") {
    return (
      <div className="bench-preview bench-preview--image">
        <img className="bench-image" src={`data:${imageMime(path)};base64,${loaded.base64}`} alt={name} />
      </div>
    );
  }
  if (kind === "pptx" && sidecar === undefined) return <div className="bench-preview"><div className="bench-skeleton" aria-label="正在加载"><span /><span /><span /></div></div>;
  if (kind === "pptx" && deckText) {
    return (
      <div className="bench-preview bench-preview--deck">
        <div className="bench-preview__toolbar">
          <div className="bench-seg" role="tablist" aria-label="PPT 显示方式">
            <button type="button" role="tab" aria-selected={!pptxText} className={"bench-seg__opt" + (!pptxText ? " bench-seg__opt--on" : "")} onClick={() => setPptxText(false)}>版式</button>
            <button type="button" role="tab" aria-selected={pptxText} className={"bench-seg__opt" + (pptxText ? " bench-seg__opt--on" : "")} onClick={() => setPptxText(true)}>看原文文字</button>
          </div>
        </div>
        {pptxText
          ? <div className="bench-preview bench-preview--doc"><FilePreview filename={name} content={loaded.base64 ?? ""} /></div>
          : <DeckPreview text={deckText} />}
      </div>
    );
  }
  if (kind === "docx") {
    return (
      <Suspense fallback={<div className="bench-preview bench-preview--doc"><div className="bench-skeleton" aria-label="正在加载"><span /><span /><span /></div></div>}>
        <DocxPreview path={path} version={version} sessionId={sessionId} onSaved={onSaved} onToast={onToast} />
      </Suspense>
    );
  }
  if (kind === "pptx") {
    // 没有可用的 .deck.json：对真实 PPTX 做离线结构预览（标题/正文/备注/主题）。
    return (
      <Suspense fallback={<div className="bench-preview bench-preview--doc"><div className="bench-skeleton" aria-label="正在加载"><span /><span /><span /></div></div>}>
        <PptxPreview path={path} version={version} />
      </Suspense>
    );
  }
  if (kind === "sheet") {
    return <div className="bench-preview bench-preview--doc"><FilePreview filename={name} content={loaded.base64 ?? ""} /></div>;
  }
  if (kind === "mermaid") {
    return (
      <div className="bench-preview bench-preview--diagram">
        {mode === "source"
          ? <pre className="bench-code">{loaded.text ?? ""}</pre>
          : <MermaidView source={loaded.text ?? ""} />}
      </div>
    );
  }
  if (kind === "deck") {
    return (
      <div className="bench-preview bench-preview--deck">
        {toolbar}
        {mode === "source"
          ? <div className="bench-code"><Markdown complete theme={theme}>{fence(loaded.text ?? "", "json")}</Markdown></div>
          : <DeckPreview text={loaded.text ?? ""} />}
      </div>
    );
  }
  if (kind === "diagram") {
    // drawio / excalidraw 是压缩或自定义结构，这里诚实说明：可直接打开、也可以看源码。
    return (
      <div className="bench-preview bench-preview--diagram">
        {mode === "source"
          ? <pre className="bench-code">{loaded.text ?? ""}</pre>
          : (
            <div className="bench-empty">
              <div className="bench-empty__title">{KIND_LABEL[kind]}暂不支持内嵌预览</div>
              <div className="bench-empty__hint">drawio / excalidraw 是结构化图表文件；可用默认应用打开编辑，或切到「源码」查看内容。</div>
            </div>
          )}
      </div>
    );
  }
  if (kind === "csv") {
    const rows = parseCsv(loaded.text ?? "");
    const [head, ...body] = rows;
    return (
      <div className="bench-preview bench-preview--table">
        <table className="bench-table">
          {head && <thead><tr>{head.map((c, i) => <th key={i}>{c}</th>)}</tr></thead>}
          <tbody>{body.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
        </table>
        {rows.length >= 1000 && <div className="bench-preview__note">只显示前 1000 行</div>}
      </div>
    );
  }
  const plain = (loaded.text?.length ?? 0) > HIGHLIGHT_LIMIT && kind !== "markdown";
  return (
    <div className="bench-preview bench-preview--text" onMouseUp={onMouseUp}>
      {toolbar}
      {kind === "markdown" && mode === "rendered" && deliverable.hasStructure && (
        <div className="bench-preview__toolbar bench-deliverable__toolbar">
          <div className="bench-seg" role="tablist" aria-label="交付物显示方式">
            <button
              type="button"
              role="tab"
              aria-selected={docView === "sections"}
              className={"bench-seg__opt" + (docView === "sections" ? " bench-seg__opt--on" : "")}
              onClick={() => setDocView("sections")}
            >分段视图</button>
            <button
              type="button"
              role="tab"
              aria-selected={docView === "prose"}
              className={"bench-seg__opt" + (docView === "prose" ? " bench-seg__opt--on" : "")}
              onClick={() => setDocView("prose")}
            >原文</button>
          </div>
          <span className="bench-deliverable__coverage">交付物分段 {deliverable.found}/{deliverable.total}</span>
        </div>
      )}
      {plain ? (
        <pre className="bench-plain">{loaded.text}</pre>
      ) : kind === "markdown" && mode === "rendered" ? (
        deliverable.hasStructure && docView === "sections" ? (
          <DeliverableView report={deliverable} />
        ) : (
          <div className="bench-doc"><Markdown complete markdownTheme="loose" theme={theme}>{markdownSource}</Markdown></div>
        )
      ) : kind === "text" ? (
        <pre className="bench-plain">{loaded.text}</pre>
      ) : (
        <div className="bench-code"><Markdown complete theme={theme}>{markdownSource}</Markdown></div>
      )}
    </div>
  );
}
