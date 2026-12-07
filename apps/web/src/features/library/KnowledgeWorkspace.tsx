/**
 * Obsidian 式知识库工作区（20261206 KB-6）。
 *
 * 布局（参照 Obsidian，视觉对齐 WorkBuddy）：
 * ```
 * ┌ 顶栏：库切换 · 搜索 · 新建 / 资料与权限 ┐
 * ├── 文件树 ────┬─ 编辑 / 分栏 / 预览 ──┬─ 大纲 / 反链 / 属性 ┤
 * └──────────────────────────────────────────────────────────┘
 * ```
 *
 * 真相源是**用户自选的文件夹**：笔记是真实的 `.md`（路径即身份），正文里的 `[[wikilink]]`
 * 才是链接；渲染层只经命令层读写，不碰文件系统。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { hasPreloadBridge, openDialog } from "@openbuddy/client";
import { openPath } from "@openbuddy/client/api/files";
import { RefreshCw, SquarePen } from "@/shared/icons/lucide";
import { appConfirm, appPrompt } from "@/shared/ui/AppDialog";
import {
  knowledgeLibraryBacklinks,
  knowledgeLibraryCreate,
  knowledgeLibraryImportLegacy,
  knowledgeLibraryMove,
  knowledgeLibraryOutgoing,
  knowledgeLibraryRead,
  knowledgeLibraryRemove,
  knowledgeLibrarySearch,
  knowledgeLibrarySetRoot,
  knowledgeLibraryStatus,
  knowledgeLibraryTree,
  knowledgeLibraryWrite,
  type KnowledgeBacklink,
  type KnowledgeDocument,
  type KnowledgeLibraryState,
  type KnowledgeTreeNode,
} from "@openbuddy/client/agent-client";
import { KnowledgeAccessPanel } from "./KnowledgeAccessPanel";
import { KnowledgeDocumentView } from "./KnowledgeDocumentView";
import { KnowledgeEmptyState } from "./KnowledgeEmptyState";
import { KnowledgeSidePanel } from "./KnowledgeSidePanel";
import { KnowledgeTopbar } from "./KnowledgeTopbar";
import { KnowledgeTree } from "./KnowledgeTree";
import { KnowledgeVaultPanel } from "./KnowledgeVaultPanel";

interface KnowledgeWorkspaceProps {
  onToast?: (msg: string) => void;
}

/** 三栏宽度的本地持久化键。 */
const LAYOUT_KEY = "openbuddy.knowledge.layout";

/** 读回记忆的栏宽（非法值退回默认）。 */
function readLayout(): { left: number; right: number } {
  const fallback = { left: 248, right: 280 };
  try {
    const raw = window.localStorage.getItem(LAYOUT_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as { left?: number; right?: number };
    return {
      left: clampWidth(parsed.left, fallback.left),
      right: clampWidth(parsed.right, fallback.right),
    };
  } catch {
    return fallback;
  }
}

/** 栏宽上下限（太窄放不下标题，太宽会挤掉正文）。 */
function clampWidth(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(420, Math.max(180, Math.round(value)));
}

/** 记住栏宽。 */
function saveLayout(left: number, right: number): void {
  try {
    window.localStorage.setItem(LAYOUT_KEY, JSON.stringify({ left, right }));
  } catch {
    /* 隐私模式 / 存储不可用：忽略。 */
  }
}

type SaveState = "idle" | "saving" | "saved" | "conflict";

export function KnowledgeWorkspace({ onToast }: KnowledgeWorkspaceProps) {
  const [state, setState] = useState<KnowledgeLibraryState | null>(null);
  const [tree, setTree] = useState<KnowledgeTreeNode[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [doc, setDoc] = useState<KnowledgeDocument | null>(null);
  const [draft, setDraft] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [conflict, setConflict] = useState<{ currentContent: string } | null>(null);
  const [view, setView] = useState<"edit" | "split" | "preview">("split");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Array<{ path: string; title: string; snippet: string; score: number }>>([]);
  const [searching, setSearching] = useState(false);
  const [backlinks, setBacklinks] = useState<KnowledgeBacklink[]>([]);
  const [outgoing, setOutgoing] = useState<Array<{ target: string; raw: string; line: number; resolved?: string }>>([]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  // 三栏宽度（持久化到本地；Obsidian 的侧栏可拖宽可记忆）。
  const [leftWidth, setLeftWidth] = useState(() => readLayout().left);
  const [rightWidth, setRightWidth] = useState(() => readLayout().right);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const fail = (prefix: string) => (e: unknown) => onToast?.(`${prefix}：${String(e).replace(/^Error:\s*/, "")}`);

  // ---- 加载库状态与文件树 ----
  const reloadTree = useCallback(async () => {
    try {
      const nodes = await knowledgeLibraryTree();
      setTree(nodes);
    } catch {
      setTree([]);
    }
  }, []);

  const reloadStatus = useCallback(async () => {
    try {
      const next = await knowledgeLibraryStatus();
      setState(next);
      return next;
    } catch {
      setState(null);
      return null;
    }
  }, []);

  useEffect(() => {
    void (async () => {
      const next = await reloadStatus();
      if (next?.exists) await reloadTree();
    })();
  }, [reloadStatus, reloadTree]);

  // ⌘K / Ctrl+K 聚焦搜索（Obsidian 同款习惯）。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ---- 打开一篇笔记 ----
  const openNote = useCallback(
    async (path: string) => {
      try {
        const next = await knowledgeLibraryRead(path);
        setCurrent(next.path);
        setDoc(next);
        setDraft(next.content);
        setDirty(false);
        setSaveState("idle");
        setConflict(null);
        const [backs, outs] = await Promise.all([
          knowledgeLibraryBacklinks(next.path),
          knowledgeLibraryOutgoing(next.path),
        ]);
        setBacklinks(backs);
        setOutgoing(outs);
      } catch (e) {
        fail("打开失败")(e);
      }
    },
    [onToast],
  );

  // ---- 保存（带哈希冲突检测） ----
  const save = useCallback(
    async (path: string, content: string, expectedHash?: string) => {
      setSaveState("saving");
      try {
        const result = await knowledgeLibraryWrite(path, content, expectedHash);
        if (result.conflict) {
          setConflict({ currentContent: result.conflict.currentContent });
          setSaveState("conflict");
          return false;
        }
        setConflict(null);
        setSaveState("saved");
        setDirty(false);
        void reloadTree();
        return true;
      } catch (e) {
        setSaveState("idle");
        fail("保存失败")(e);
        return false;
      }
    },
    [onToast, reloadTree],
  );

  // 编辑 → 800ms 自动保存。
  const onEdit = (value: string) => {
    setDraft(value);
    setDirty(true);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      if (!current || !doc) return;
      void save(current, value, doc.hash);
    }, 800);
  };

  // ---- 选择库目录 ----
  const chooseRoot = async () => {
    if (!hasPreloadBridge()) {
      onToast?.("选择知识库目录需要桌面环境（Electron）");
      return;
    }
    try {
      const picked = await openDialog({ directory: true, multiple: false, title: "选择知识库文件夹" });
      if (!picked || Array.isArray(picked)) return;
      const next = await knowledgeLibrarySetRoot(picked as string);
      setState(next);
      await reloadTree();
      onToast?.(`已选择知识库「${next.name ?? ""}」`);
    } catch (e) {
      fail("选择失败")(e);
    }
  };

  const createNote = async () => {
    if (!state?.exists) return;
    const title = await appPrompt({ title: "新建笔记名称", defaultValue: "未命名笔记" });
    if (!title) return;
    const path = `${title.trim()}.md`;
    try {
      const result = await knowledgeLibraryCreate(path);
      await reloadTree();
      await openNote(result.path);
      onToast?.(`已新建 ${path}`);
    } catch (e) {
      fail("新建失败")(e);
    }
  };

  const removeNote = async () => {
    if (!current) return;
    const confirmed = await appConfirm({
      title: "删除笔记",
      message: `「${current}」会从磁盘移除，无法撤销。`,
      confirmLabel: "删除",
      danger: true,
    });
    if (!confirmed) return;
    try {
      await knowledgeLibraryRemove(current);
      setCurrent(null);
      setDoc(null);
      setDraft("");
      await reloadTree();
      onToast?.("笔记已删除");
    } catch (e) {
      fail("删除失败")(e);
    }
  };

  const renameNote = async () => {
    if (!current) return;
    const next = await appPrompt({ title: "重命名笔记", defaultValue: current, message: "相对库根的路径" });
    if (!next || next === current) return;
    try {
      await knowledgeLibraryMove(current, next.endsWith(".md") ? next : `${next}.md`);
      await reloadTree();
      await openNote(next.endsWith(".md") ? next : `${next}.md`);
      onToast?.("已重命名");
    } catch (e) {
      fail("重命名失败")(e);
    }
  };

  const importLegacy = async () => {
    try {
      const result = await knowledgeLibraryImportLegacy();
      await reloadTree();
      onToast?.(`已导入 ${result.imported.length} 篇旧笔记到 ${result.folder}/`);
    } catch (e) {
      fail("导入失败")(e);
    }
  };

  // ---- 库内搜索 ----
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setHits([]);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(() => {
      void knowledgeLibrarySearch(q, 20)
        .then((result) => {
          if (!cancelled) setHits(result);
        })
        .catch(() => {
          if (!cancelled) setHits([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  /** 拖拽调整栏宽（松手后记住）。 */
  const startResize = (event: React.PointerEvent<HTMLDivElement>, side: "left" | "right") => {
    event.preventDefault();
    const startX = event.clientX;
    const startLeft = leftWidth;
    const startRight = rightWidth;
    let latestLeft = startLeft;
    let latestRight = startRight;
    const move = (e: PointerEvent) => {
      const delta = e.clientX - startX;
      if (side === "left") {
        latestLeft = clampWidth(startLeft + delta, startLeft);
        setLeftWidth(latestLeft);
      } else {
        latestRight = clampWidth(startRight - delta, startRight);
        setRightWidth(latestRight);
      }
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      saveLayout(latestLeft, latestRight);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const toggleDir = (path: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  // 未选择库：引导页。
  if (!state?.exists) {
    return <KnowledgeEmptyState root={state?.root} onChoose={() => void chooseRoot()} onImport={() => void importLegacy()} />;
  }

  return (
    <div className="kbw" role="region" aria-label="知识库工作区">
      <KnowledgeTopbar
        state={state}
        query={query}
        onQueryChange={setQuery}
        searching={searching}
        hits={hits}
        onOpenHit={(p) => {
          void openNote(p);
          setQuery("");
        }}
        onCreate={() => void createNote()}
        drawerOpen={drawerOpen}
        onToggleDrawer={() => {
          setQuery("");
          setDrawerOpen((v) => !v);
        }}
        pickerOpen={pickerOpen}
        onTogglePicker={() => setPickerOpen((v) => !v)}
        onChooseRoot={() => void chooseRoot()}
        onImport={() => void importLegacy()}
        onReveal={() => {
          if (!state.root) return;
          void openPath(state.root).catch(() => onToast?.("无法打开该目录"));
        }}
        searchRef={searchRef}
      />

      <div
        className="kbw__body"
        style={{
          gridTemplateColumns: `${leftWidth}px minmax(0, 1fr) ${rightWidth}px`,
          ["--kbw-left" as string]: `${leftWidth}px`,
          ["--kbw-right" as string]: `${rightWidth}px`,
        }}
      >
        <div
          className="kbw__resizer kbw__resizer--left"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整文件树宽度"
          onPointerDown={(e) => startResize(e, "left")}
        />
        {/* 左：文件树 */}
        <aside className="kbw__sidebar" aria-label="文件树">
          <div className="kbw__sidebar-head">
            <span className="kbw__section-label">文件</span>
            <span className="kbw__count">{state.notes}</span>
            <button
              type="button"
              className="kbw__iconbtn kbw__iconbtn--ghost kbw__sidebar-refresh"
              onClick={() => {
                void reloadTree();
                void reloadStatus();
              }}
              aria-label="刷新文件树"
              title="刷新文件树"
            >
              <RefreshCw size={13} strokeWidth={1.8} />
            </button>
          </div>
          <div className="kbw__tree" role="tree">
            <KnowledgeTree nodes={tree} current={current} collapsed={collapsed} onToggle={toggleDir} onOpen={(p) => void openNote(p)} />
          </div>
          <div className="kbw__sidebar-foot">
            <span>{state.dirs} 个目录</span>
            <span className="kbw__dot" aria-hidden="true" />
            <span>Markdown</span>
          </div>
        </aside>

        {/* 中：编辑器 / 预览 */}
        <section className="kbw__main" aria-label="笔记">
          {!doc ? (
            <div className="kbw__main-empty">
              <div className="kbw__main-empty-icon" aria-hidden="true">
                <SquarePen size={22} strokeWidth={1.5} />
              </div>
              <div className="kbw__main-empty-title">从左侧选择一篇笔记</div>
              <div className="kbw__main-empty-desc">
                或按 <kbd>+</kbd> 新建一篇。笔记是真实的 .md 文件，随时可以用别的编辑器打开。
              </div>
            </div>
          ) : (
            <KnowledgeDocumentView
              doc={doc}
              view={view}
              onViewChange={setView}
              draft={draft}
              onEdit={onEdit}
              saveState={saveState}
              dirty={dirty}
              conflict={conflict}
              onLoadDisk={() => {
                setDraft(conflict?.currentContent ?? "");
                setDirty(false);
                setConflict(null);
                setSaveState("idle");
              }}
              onOverwrite={() => void save(current ?? "", draft)}
              onRename={() => void renameNote()}
              onRemove={() => void removeNote()}
              onOpenNote={(p) => void openNote(p)}
            />
          )}
        </section>

        <div
          className="kbw__resizer kbw__resizer--right"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整大纲栏宽度"
          onPointerDown={(e) => startResize(e, "right")}
        />
        {/* 右：大纲 / 反链 / 属性 */}
        <aside className="kbw__outline" aria-label="大纲与链接">
          <KnowledgeSidePanel
            doc={doc}
            backlinks={backlinks}
            outgoing={outgoing}
            onOpen={(p) => void openNote(p)}
            onJump={jumpToLine}
          />
        </aside>
      </div>

      {/* 抽屉：资料舱 + 访问控制 */}
      {drawerOpen && (
        <div className="kbw__drawer" role="region" aria-label="资料与权限">
          <div className="kbw__drawer-head">
            <span className="kbw__drawer-title">资料与权限</span>
            <button type="button" className="kbw__drawer-close" onClick={() => setDrawerOpen(false)}>
              收起
            </button>
          </div>
          <div className="kbw__drawer-body">
            <KnowledgeVaultPanel onToast={onToast} />
            <KnowledgeAccessPanel onToast={onToast} />
          </div>
        </div>
      )}
    </div>
  );

  /** 大纲点击：定位到编辑器对应行（编辑视图才有编辑器）。 */
  function jumpToLine(line: number) {
    const textarea = document.querySelector<HTMLTextAreaElement>(".kbw__editor");
    if (!textarea) return;
    const lines = draft.split("\n");
    let offset = 0;
    for (let i = 0; i < Math.min(line - 1, lines.length); i += 1) offset += lines[i].length + 1;
    textarea.focus();
    textarea.setSelectionRange(offset, offset);
  }
}
