import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { artifactsWorkspaceList, previewUrl, type ArtifactInfo, type WorkspaceArtifact } from "@openbuddy/client/agent-client";
import { invoke } from "@openbuddy/client";
import { IS_MACOS } from "@openbuddy/platform/platform";
import { useSessionStore } from "../chat";
import { FileTreeView } from "./workspace-panel/FileTreeView";
import { CloseIcon, MaximizeIcon, RestoreIcon } from "@openbuddy/ui/icon/icons/index";
import { ArtifactViewer } from "./ArtifactViewer";
import { BrowserDockPanel } from "./BrowserDockPanel";
import { ComputerDockPanel } from "./ComputerDockPanel";
import { ChangesView } from "./ChangesView";
import { KIND_GLYPH, benchKind, formatSize } from "./bench-kind";
import { buildOutline, buildTurns, type Outline, type TurnSummary } from "./outline";
import { groupArtifactsByTurn, messageIdForArtifact, versionCount } from "./artifact-groups";
import { scrollChatToMessage } from "../commands";
import "./workbench.css";
import "./dock.css";

/**
 * 右侧工作台 (20261128-ui §10.6): 产物（含文件变更）、文件、大纲三个类目，
 * 外加每个打开文件的预览 tab。只在用户主动打开时出现；工具详情在聊天流里
 * 就地展开 (§7.6)。
 */
export type BenchTarget =
  | { kind: "list" }
  | { kind: "files" }
  | { kind: "browser" }
  | { kind: "computer" }
  | { kind: "changes"; path?: string }
  | { kind: "file"; path: string };

type TabId = "list" | "files" | "outline" | "browser" | "computer" | `file:${string}`;

/** 固定类目标签（文件预览等动态 tab 不参与方向键循环）。 */
type BenchTab = "list" | "files" | "outline" | "browser" | "computer";
const FIXED_TABS: BenchTab[] = ["list", "files", "outline", "browser", "computer"];

const WIDTH_KEY = "openbuddy.bench.width";
const MIN_WIDTH = 340;
const MAX_RATIO = 0.7;
const baseName = (p: string) => p.split(/[\\/]/).pop() || p;

function readWidth(): number {
  try { const saved = Number(localStorage.getItem(WIDTH_KEY)); if (saved >= MIN_WIDTH) return saved; } catch { /* storage unavailable */ }
  return 520;
}

function relTime(ms: number): string {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return "刚刚";
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  return new Date(ms).toLocaleDateString();
}

export function Workbench({ sessionId, cwd, artifacts, version, focus, onClose, onRefresh, onAddToChat, onAskEdit, onToast, onLocateTurn, onLocateMessage, onActiveTab }: {
  sessionId: string;
  cwd?: string;
  artifacts: ArtifactInfo[];
  /** Bumped on every `agent://artifacts` for this session. */
  version: number;
  /** What to show; a new object (same content) re-focuses it. */
  focus: BenchTarget;
  onClose: () => void;
  onRefresh: () => void;
  onAddToChat: (path: string) => void;
  onAskEdit: (path: string, selected: string, mode: "edit" | "comment") => void;
  onToast: (msg: string) => void;
  /** 产物「定位到回合」：真正滚动由聊天视图（chat-turn）接入，未接时给提示。 */
  onLocateTurn?: (info: ArtifactInfo) => void;
  /** 大纲项跳转：同上，由聊天视图接入。 */
  onLocateMessage?: (messageId: string) => void;
  /** 当前激活的固定类目变化时通知父级（顶栏地球按钮据此高亮）。 */
  onActiveTab?: (tab: BenchTab) => void;
}) {
  const [files, setFiles] = useState<string[]>([]);
  const [active, setActive] = useState<TabId>("list");
  const [changesPath, setChangesPath] = useState<string | null>(null);
  const [width, setWidth] = useState(readWidth);
  const [full, setFull] = useState(false);
  const rootRef = useRef<HTMLElement>(null);
  const fullBtnRef = useRef<HTMLButtonElement>(null);
  /** §10.5: leaving fullscreen returns focus to the toggle (Esc or the button). */
  const exitFull = useCallback(() => {
    setFull((value) => {
      if (!value) return value;
      const restore = () => fullBtnRef.current?.focus();
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(restore);
      else restore();
      return false;
    });
  }, []);
  const [filesSeen, setFilesSeen] = useState(false);
  useEffect(() => { if (active === "files") setFilesSeen(true); }, [active]);

  // 大纲 / 回合索引来自当前会话消息（Workbench 以 sessionId 为 key 重建）。
  const messages = useSessionStore((s) => s.messages);
  const turns = useMemo(() => buildTurns(messages), [messages]);
  const outline = useMemo(() => buildOutline(messages), [messages]);

  const openFile = useCallback((path: string) => {
    setFiles((list) => (list.includes(path) ? list : [...list, path]));
    setChangesPath(null);
    setActive(`file:${path}`);
  }, []);

  useEffect(() => {
    if (focus.kind === "file") openFile(focus.path);
    else if (focus.kind === "changes") { setChangesPath(focus.path ?? null); setActive("list"); }
    else if (focus.kind === "files") { setActive("files"); }
    else if (focus.kind === "browser") { setActive("browser"); }
    else if (focus.kind === "computer") { setActive("computer"); }
    else { setChangesPath(null); setActive("list"); }
  }, [focus, openFile]);

  useEffect(() => { try { localStorage.setItem(WIDTH_KEY, String(Math.round(width))); } catch { /* ignore */ } }, [width]);

  const byPath = useMemo(() => new Map(artifacts.map((a) => [a.path, a])), [artifacts]);
  const tabs = useMemo<{ id: TabId; label: string; title?: string; closable?: boolean; badge?: number }[]>(() => [
    // 五个固定类目：产物（含文件变更）、文件、大纲、浏览器、电脑；打开的文件各占一个 tab。
    { id: "list", label: "产物", badge: artifacts.length || undefined },
    { id: "files", label: "文件" },
    { id: "outline", label: "大纲" },
    { id: "browser", label: "浏览器" },
    { id: "computer", label: "电脑" },
    ...files.map((p) => ({ id: `file:${p}` as TabId, label: baseName(p), title: p, closable: true })),
  ], [artifacts.length, files]);

  // 窄窗口标签栏折叠成下拉 (pii W1.9 / U1.2): a hidden copy measures real overflow.
  const measureRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 900px)").matches);
  const [tabsMenuOpen, setTabsMenuOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  const pickerBtnRef = useRef<HTMLButtonElement>(null);
  const activeTab = tabs.find((tab) => tab.id === active) ?? tabs[0];
  const activeIndex = Math.max(0, tabs.findIndex((tab) => tab.id === active));
  const collapsed = overflow || (narrow && tabs.length > 2);

  // 折叠菜单：Esc 关闭并把焦点还给开关，点击菜单外也关闭。
  useEffect(() => {
    if (!tabsMenuOpen) return;
    const onDown = (event: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(event.target as Node)) setTabsMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setTabsMenuOpen(false);
      pickerBtnRef.current?.focus();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [tabsMenuOpen]);

  // 把激活的固定类目告诉父级；动态文件 tab 不改变顶栏高亮语义。
  useEffect(() => {
    if (active === "list" || active === "files" || active === "outline" || active === "browser" || active === "computer") onActiveTab?.(active);
  }, [active, onActiveTab]);
  useEffect(() => {
    const el = measureRef.current;
    if (!el) return;
    const measure = () => setOverflow(el.scrollWidth > el.clientWidth + 2);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(el);
    return () => observer?.disconnect();
  }, [tabs]);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 900px)");
    const sync = () => setNarrow(query.matches);
    sync();
    query.addEventListener?.("change", sync);
    return () => query.removeEventListener?.("change", sync);
  }, []);

  const closeTab = useCallback((id: TabId) => {
    const index = tabs.findIndex((t) => t.id === id);
    if (id.startsWith("file:")) setFiles((list) => list.filter((p) => `file:${p}` !== id));
    if (active === id) setActive(tabs[index - 1]?.id ?? "list");
  }, [tabs, active]);

  /** 固定标签间左右方向键切换；焦点跟随到新激活的 tab（roving tabindex）。 */
  const moveFixedTab = (event: React.KeyboardEvent<HTMLButtonElement>, id: TabId) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    if (!FIXED_TABS.includes(id as BenchTab)) return;
    const present = FIXED_TABS.filter((fixed) => tabs.some((tab) => tab.id === fixed));
    const at = present.indexOf(id as BenchTab);
    if (at < 0) return;
    event.preventDefault();
    const dir = event.key === "ArrowRight" ? 1 : -1;
    const nextId = present[(at + dir + present.length) % present.length];
    setActive(nextId);
    const nextIndex = tabs.findIndex((tab) => tab.id === nextId);
    if (nextIndex >= 0) document.getElementById(`bench-tab-${nextIndex}`)?.focus();
  };

  // Ctrl+Tab cycles tabs; Esc leaves fullscreen. Only while focus is in the panel
  // (or nowhere), so the composer and dialogs keep their own keys.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const inside = rootRef.current?.contains(document.activeElement) || document.activeElement === document.body;
      if (!inside) return;
      if (e.key === "Escape" && full && !(e.target as HTMLElement)?.closest?.("textarea, input")) { e.preventDefault(); exitFull(); return; }
      if (e.key === "Tab" && e.ctrlKey) {
        e.preventDefault();
        const i = tabs.findIndex((t) => t.id === active);
        const next = tabs[(i + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length];
        if (next) setActive(next.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tabs, active, full, exitFull]);

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const start = width;
    const id = e.pointerId;
    document.body.classList.add("bench-resizing");
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      setWidth(Math.min(Math.max(start - (ev.clientX - startX), MIN_WIDTH), window.innerWidth * MAX_RATIO));
    };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      document.body.classList.remove("bench-resizing");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  const activeFile = active.startsWith("file:") ? active.slice(5) : null;
  useEffect(() => {
    rootRef.current?.querySelector(".bench-tab--active")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [active]);
  const drag = IS_MACOS ? { "data-window-drag-region": true } : {};

  return (
    <aside
      ref={rootRef}
      className={"bench" + (full ? " bench--full" : "")}
      style={full ? undefined : { width: `${Math.min(width, window.innerWidth * MAX_RATIO)}px` }}
      aria-label="工作台"
    >
      {!full && <div className="bench__sash" onPointerDown={startResize} role="separator" aria-orientation="vertical" aria-label="调整宽度" />}
      <header className="bench__head" {...drag}>
        <div ref={measureRef} className="bench__tabs bench__tabs--measure" aria-hidden="true">
          {tabs.map((t) => (
            <div key={t.id} className="bench-tab">
              <button type="button" className="bench-tab__btn" tabIndex={-1}><span className="bench-tab__label">{t.label}</span>{t.badge ? <span className="bench-tab__badge">{t.badge}</span> : null}</button>
              {t.closable && <button type="button" className="bench-tab__close" tabIndex={-1}><CloseIcon size={12} /></button>}
            </div>
          ))}
        </div>
        {collapsed ? (
          <div className="bench__tabs-picker-wrap" ref={pickerRef}>
            <button ref={pickerBtnRef} id="bench-tab-picker" type="button" className="bench__tabs-picker" aria-haspopup="menu" aria-expanded={tabsMenuOpen} onClick={() => setTabsMenuOpen((value) => !value)}>
              <span className="bench-tab__label">{activeTab?.label ?? "标签"}</span>
              <span className="bench-tab__badge">{tabs.length}</span>
              <span className="bench__tabs-caret" aria-hidden="true">▾</span>
            </button>
            {tabsMenuOpen && (
              <div className="bench__tabs-menu" role="menu">
                {tabs.map((t) => (
                  <div key={t.id} className={"bench__tabs-menu-row" + (active === t.id ? " is-active" : "")}>
                    <button type="button" role="menuitem" className="bench__tabs-menu-item" onClick={() => { setActive(t.id); setTabsMenuOpen(false); }}>
                      <span>{t.label}</span>{t.badge ? <span className="bench-tab__badge">{t.badge}</span> : null}
                    </button>
                    {t.closable && <button type="button" className="bench__tabs-menu-close" aria-label={`关闭 ${t.label}`} onClick={() => { closeTab(t.id); setTabsMenuOpen(false); }}>×</button>}
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
        <div className="bench__tabs" role="tablist" aria-label="工作台标签" {...drag}>
          {tabs.map((t, index) => (
            <div key={t.id} className={"bench-tab" + (active === t.id ? " bench-tab--active" : "") + (t.closable ? " bench-tab--closable" : "")}>
              <button
                type="button"
                role="tab"
                id={`bench-tab-${index}`}
                aria-controls="bench-panel"
                aria-selected={active === t.id}
                tabIndex={active === t.id ? 0 : -1}
                className="bench-tab__btn"
                title={t.title ?? t.label}
                onClick={() => setActive(t.id)}
                onKeyDown={(e) => moveFixedTab(e, t.id)}
                onAuxClick={(e) => { if (e.button === 1 && t.closable) closeTab(t.id); }}
              >
                <span className="bench-tab__label">{t.label}</span>
                {t.badge ? <span className="bench-tab__badge">{t.badge}</span> : null}
              </button>
              {t.closable && (
                <button type="button" className="bench-tab__close" aria-label={`关闭 ${t.label}`} onClick={() => closeTab(t.id)}>
                  <CloseIcon size={12} />
                </button>
              )}
            </div>
          ))}
        </div>
        )}
        <div className="bench__actions">
          <button ref={fullBtnRef} type="button" className="bench-icon" onClick={() => (full ? exitFull() : setFull(true))} aria-label={full ? "退出全屏" : "全屏"} data-tip={full ? "退出全屏 (Esc)" : "全屏"}>
            {full ? <RestoreIcon size="sm" /> : <MaximizeIcon size="sm" />}
          </button>
          <button type="button" className="bench-icon" onClick={onClose} aria-label="关闭工作台" data-tip="关闭 (Ctrl/Cmd+\)">
            <CloseIcon size="sm" />
          </button>
        </div>
      </header>
      <div
        className="bench__body"
        id="bench-panel"
        role="tabpanel"
        aria-labelledby={collapsed ? "bench-tab-picker" : `bench-tab-${activeIndex}`}
      >
        {active === "list" && (
          changesPath !== null ? (
            <div className="bench-changes-host">
              <button type="button" className="bench-btn bench-changes-host__back" onClick={() => setChangesPath(null)}>← 返回产物</button>
              <ChangesView sessionId={sessionId} artifacts={artifacts} focusPath={changesPath} version={version} onOpen={openFile} onChanged={onRefresh} onToast={onToast} />
            </div>
          ) : (
            <ArtifactList
              artifacts={artifacts}
              cwd={cwd}
              turns={turns}
              onOpen={openFile}
              onChanges={(path) => setChangesPath(path)}
              onLocateTurn={onLocateTurn}
              onOpenFiles={() => setActive("files")}
              onToast={onToast}
            />
          )
        )}
        {active === "outline" && <BenchOutline outline={outline} onLocate={onLocateMessage} onToast={onToast} />}
        {active === "browser" && <BrowserDockPanel sessionId={sessionId} onToast={onToast} />}
        {active === "computer" && <ComputerDockPanel sessionId={sessionId} onToast={onToast} />}
        {activeFile && (
          <ArtifactViewer
            key={activeFile}
            path={activeFile}
            sessionId={sessionId}
            info={byPath.get(activeFile)}
            version={version}
            cwd={cwd}
            onChanged={onRefresh}
            onRenamed={(next) => {
              // G3-7: swap the tab (and the open preview) over to the new path.
              setFiles((list) => list.map((item) => (item === activeFile ? next : item)));
              setActive(`file:${next}`);
              onRefresh();
            }}
            onAddToChat={onAddToChat}
            onAskEdit={onAskEdit}
            onShowChanges={(p) => { setChangesPath(p); setActive("list"); }}
            onToast={onToast}
          />
        )}
        {/* 文件 is a singleton: stays mounted once opened so expanded folders survive tab switches. */}
        {filesSeen && cwd && (
          <div className="bench-files" hidden={active !== "files"}><FileTreeView rootPath={cwd} selectedPath={activeFile ?? undefined} onFileSelect={openFile} onToast={onToast} refreshKey={version} /></div>
        )}
        {active === "files" && !cwd && (
          <div className="bench-empty"><div className="bench-empty__title">这个任务没有工作空间</div><div className="bench-empty__hint">选择一个文件夹作为工作空间后，这里会显示它的文件。</div></div>
        )}
      </div>
    </aside>
  );
}

/** 产物：按回合分组，带缩略图与版本数，点击在面板内预览。 */
function ArtifactList({ artifacts, cwd, turns, onOpen, onChanges, onLocateTurn, onOpenFiles, onToast }: {
  artifacts: ArtifactInfo[];
  cwd?: string;
  turns: TurnSummary[];
  onOpen: (path: string) => void;
  onChanges: (path: string) => void;
  onLocateTurn?: (info: ArtifactInfo) => void;
  onOpenFiles: () => void;
  onToast: (msg: string) => void;
}) {
  if (!artifacts.length) return <BenchStart cwd={cwd} onOpen={onOpen} onOpenFiles={onOpenFiles} onToast={onToast} />;
  const dirOf = (p: string) => {
    const dir = p.slice(0, Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")));
    if (cwd && (dir === cwd || dir.startsWith(cwd + "/") || dir.startsWith(cwd + "\\"))) return dir.slice(cwd.length + 1) || "工作空间";
    return dir;
  };
  const groups = groupArtifactsByTurn(artifacts, turns);
  return (
    <div className="bench-artifact-groups">
      {groups.map((group) => (
        <section key={group.key} className="bench-artifact-group" aria-label={`${group.label} 的产物`}>
          <div className="bench-artifact-group__head">
            <span className="bench-artifact-group__label" title={group.label}>{group.label}</span>
            <span className="bench-artifact-group__count">{group.items.length}</span>
          </div>
          <ul className="bench-list" aria-label="产物列表">
            {group.items.map((a) => {
              const kind = benchKind(a.path);
              return (
                <li key={a.path} className={"bench-item" + (a.exists ? "" : " bench-item--gone")}>
                  <button type="button" className="bench-item__main" onClick={() => onOpen(a.path)} title={a.path}>
                    <span className={`bench-artifact-thumb bench-artifact-thumb--${kind}`} aria-hidden="true">
                      {kind === "image" && a.exists ? <img src={previewUrl(a.path)} alt="" loading="lazy" /> : KIND_GLYPH[kind]}
                    </span>
                    <span className="bench-item__text">
                      <span className="bench-item__name">{baseName(a.path)}</span>
                      <span className="bench-item__meta">
                        <span className={"bench-chip bench-chip--" + a.status}>{a.status === "created" ? "新建" : "修改"}</span>
                        {!a.exists && <span className="bench-chip bench-chip--gone">已删除</span>}
                        {a.applied && <span className="bench-chip">从回答应用</span>}
                        <span className="bench-chip bench-artifact-version" title="版本数">v{versionCount(a)}</span>
                        {(a.added > 0 || a.removed > 0) && <span><span className="diff__stats-add">+{a.added}</span> <span className="diff__stats-del">−{a.removed}</span></span>}
                        {a.size !== undefined && <span>{formatSize(a.size)}</span>}
                        <span className="bench-item__dir">{dirOf(a.path)}</span>
                      </span>
                    </span>
                    <span className="bench-item__time">{relTime(a.lastAt)}</span>
                  </button>
                  <button type="button" className="bench-btn bench-btn--ghost" onClick={() => onChanges(a.path)}>变更</button>
                  <button
                    type="button"
                    className="bench-btn bench-btn--ghost"
                    aria-label="定位到回合"
                    onClick={() => {
                      if (onLocateTurn) { onLocateTurn(a); return; }
                      const messageId = messageIdForArtifact(a, turns);
                      if (messageId && scrollChatToMessage(messageId)) return;
                      onToast("未找到这条产物所在的回合");
                    }}
                  >定位到回合</button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** 空态启动页 (§10.6)：打开文件夹 / 终端 / 最近产物，不留白。 */
function BenchStart({ cwd, onOpen, onOpenFiles, onToast }: {
  cwd?: string;
  onOpen: (path: string) => void;
  onOpenFiles: () => void;
  onToast: (msg: string) => void;
}) {
  const [recent, setRecent] = useState<WorkspaceArtifact[] | null>(null);
  useEffect(() => {
    if (!cwd) { setRecent([]); return; }
    let alive = true;
    artifactsWorkspaceList(cwd).then(
      (list) => { if (alive) setRecent(Array.isArray(list) ? [...list].sort((a, b) => b.lastAt - a.lastAt).slice(0, 6) : []); },
      () => { if (alive) setRecent([]); },
    );
    return () => { alive = false; };
  }, [cwd]);
  return (
    <div className="bench-start">
      <div className="bench-start__title">产物工作区</div>
      <div className="bench-start__hint">Buddy 在这个任务里新建或修改的文件会出现在这里。也可以先打开文件、文件夹或终端。</div>
      <div className="bench-start__actions">
        <button
          type="button"
          className="bench-btn bench-btn--primary"
          disabled={!cwd}
          title={cwd ? "在文件管理器中打开工作区" : "这个任务没有工作区"}
          onClick={() => { if (cwd) void invoke("reveal_in_folder", { path: cwd }).catch(() => onToast("无法打开文件夹")); }}
        >打开文件夹</button>
        <button type="button" className="bench-btn" onClick={onOpenFiles}>浏览文件</button>
        <button type="button" className="bench-btn" title="当前版本暂不支持从面板打开终端" onClick={() => onToast("当前版本暂不支持从面板打开终端，请在任务中运行命令")}>打开终端</button>
      </div>
      <div className="bench-start__recent">
        <div className="bench-start__recent-head">最近产物</div>
        {recent === null ? <div className="bench-start__recent-empty">正在加载…</div>
          : recent.length === 0 ? <div className="bench-start__recent-empty">还没有最近产物</div>
          : (
            <ul className="bench-start__recent-list">
              {recent.map((item) => (
                <li key={`${item.sessionId}:${item.path}`}>
                  <button type="button" className="bench-start__recent-item" onClick={() => onOpen(item.path)} title={item.path}>
                    <span className={`bench-artifact-thumb bench-artifact-thumb--${benchKind(item.path)}`} aria-hidden="true">{KIND_GLYPH[benchKind(item.path)]}</span>
                    <span className="bench-start__recent-text">
                      <span className="bench-start__recent-name">{baseName(item.path)}</span>
                      <span className="bench-start__recent-meta">{item.sessionTitle} · {relTime(item.lastAt)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
      </div>
    </div>
  );
}

/** 大纲 (§10.6)：提问导航 + 活动组，带状态点，点击跳到对应回合。 */
function BenchOutline({ outline, onLocate, onToast }: {
  outline: Outline;
  onLocate?: (messageId: string) => void;
  onToast: (msg: string) => void;
}) {
  const locate = (messageId: string) => {
    if (onLocate) { onLocate(messageId); return; }
    // 与命令面板共用 §11 的滚动语义（chat-navigation），不再维护第二套导航。
    if (scrollChatToMessage(messageId)) return;
    onToast("未找到这条回合");
  };
  if (!outline.turns.length) {
    return <div className="bench-empty"><div className="bench-empty__title">还没有对话大纲</div><div className="bench-empty__hint">提问和活动组会列在这里，点击可跳到对应回合。</div></div>;
  }
  const dot = (status: Outline["turns"][number]["status"]) => <span className={`bench-outline__dot bench-outline__dot--${status}`} data-status={status} aria-hidden="true" />;
  return (
    <div className="bench-outline">
      <section className="bench-outline__section" aria-label="提问导航">
        <div className="bench-outline__head">提问 · {outline.questions.length}</div>
        <ol className="bench-outline__list">
          {outline.questions.map((item) => (
            <li key={item.id}>
              <button type="button" className="bench-outline__item" onClick={() => locate(item.messageId)} title={item.title}>
                {dot(item.status)}
                <span className="bench-outline__title">{item.title}</span>
              </button>
            </li>
          ))}
        </ol>
      </section>
      <section className="bench-outline__section" aria-label="活动组">
        <div className="bench-outline__head">活动组 · {outline.turns.length}</div>
        <ol className="bench-outline__list">
          {outline.turns.map((item) => (
            <li key={item.id}>
              <button type="button" className="bench-outline__item" onClick={() => locate(item.messageId)} title={item.title}>
                {dot(item.status)}
                <span className="bench-outline__title">{item.title}</span>
                <span className="bench-outline__detail">{item.detail}</span>
              </button>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
