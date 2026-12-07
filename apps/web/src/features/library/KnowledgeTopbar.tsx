import { useRef } from "react";
import type { MutableRefObject } from "react";
import { ChevronRight, FileText, FolderOpen, Import, PanelRight, Plus, Search } from "@/shared/icons/lucide";
import type { KnowledgeLibraryState } from "@openbuddy/client/agent-client";

/**
 * 知识库顶栏（20261206 KB-6）：库切换 / 搜索 / 新建 / 资料与权限。
 *
 * 搜索结果浮层也放在这里——它锚定顶栏、只回传「用户点了哪条」。
 */
export function KnowledgeTopbar({
  state,
  query,
  onQueryChange,
  searching,
  hits,
  onOpenHit,
  onCreate,
  drawerOpen,
  onToggleDrawer,
  pickerOpen,
  onTogglePicker,
  onChooseRoot,
  onImport,
  onReveal,
  searchRef,
}: {
  state: KnowledgeLibraryState;
  query: string;
  onQueryChange: (value: string) => void;
  searching: boolean;
  hits: Array<{ path: string; title: string; snippet: string; score: number }>;
  onOpenHit: (path: string) => void;
  onCreate: () => void;
  drawerOpen: boolean;
  onToggleDrawer: () => void;
  pickerOpen: boolean;
  onTogglePicker: () => void;
  onChooseRoot: () => void;
  onImport: () => void;
  onReveal: () => void;
  searchRef?: MutableRefObject<HTMLInputElement | null>;
}) {
  const fallbackRef = useRef<HTMLInputElement | null>(null);
  const inputRef = searchRef ?? fallbackRef;
  return (
    <>
      <header className="kbw__toolbar">
        <button type="button" className="kbw__vault" onClick={onTogglePicker} title={state.root}>
          <span className="kbw__vault-icon" aria-hidden="true">
            <FolderOpen size={16} strokeWidth={1.7} />
          </span>
          <span className="kbw__vault-text">
            <span className="kbw__vault-name">{state.name ?? "知识库"}</span>
            <span className="kbw__vault-meta">
              {state.notes} 篇笔记
              {state.unresolvedLinks > 0 ? ` · ${state.unresolvedLinks} 个未解析链接` : ""}
            </span>
          </span>
          <ChevronRight size={14} strokeWidth={1.8} className="kbw__vault-caret" aria-hidden="true" />
        </button>

        <div className="kbw__search">
          <Search size={14} strokeWidth={1.8} className="kbw__search-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            className="kbw__search-input"
            type="search"
            value={query}
            placeholder="搜索库内笔记…"
            onChange={(e) => onQueryChange(e.target.value)}
            aria-label="搜索库内笔记"
          />
          {searching ? (
            <span className="kbw__search-hint">搜索中…</span>
          ) : (
            <kbd className="kbw__search-kbd" aria-hidden="true">
              ⌘K
            </kbd>
          )}
        </div>

        <div className="kbw__toolbar-actions">
          <button
            type="button"
            className="kbw__iconbtn kbw__iconbtn--primary"
            onClick={onCreate}
            aria-label="新建笔记"
            title="新建笔记"
          >
            <Plus size={16} strokeWidth={2} />
          </button>
          <button
            type="button"
            className={`kbw__iconbtn${drawerOpen ? " is-on" : ""}`}
            onClick={onToggleDrawer}
            aria-label="资料与权限"
            aria-pressed={drawerOpen}
            title="资料舱与访问控制"
          >
            <PanelRight size={16} strokeWidth={1.8} />
          </button>
        </div>

        {pickerOpen && (
          <div className="kbw__picker" role="dialog" aria-label="知识库目录">
            <div className="kbw__picker-head">当前知识库</div>
            <div className="kbw__picker-path" title={state.root}>
              {state.root}
            </div>
            <div className="kbw__picker-actions">
              <button type="button" className="kbw__btn kbw__btn--primary" onClick={onChooseRoot}>
                <FolderOpen size={14} strokeWidth={1.8} />
                选择其它文件夹
              </button>
              <button type="button" className="kbw__btn" onClick={onImport}>
                <Import size={14} strokeWidth={1.8} />
                导入旧知识库
              </button>
              <button type="button" className="kbw__btn" onClick={onReveal} title="在 Finder / 文件管理器中打开">
                <FolderOpen size={14} strokeWidth={1.8} />
                在文件夹中显示
              </button>
            </div>
          </div>
        )}
      </header>

      {query.trim() && (
        <div className="kbw__search-panel" role="listbox" aria-label="搜索结果">
          <div className="kbw__search-panel-head">
            搜索结果 <span className="kbw__count">{hits.length}</span>
          </div>
          {hits.length === 0 ? (
            <div className="kbw__search-empty">{searching ? "搜索中…" : "没有匹配的笔记"}</div>
          ) : (
            hits.map((hit) => (
              <button key={hit.path} type="button" className="kbw__search-hit" onClick={() => onOpenHit(hit.path)}>
                <FileText size={14} strokeWidth={1.7} className="kbw__search-hit-icon" aria-hidden="true" />
                <span className="kbw__search-hit-main">
                  <span className="kbw__search-hit-title">{hit.title}</span>
                  <span className="kbw__search-hit-snippet">{hit.snippet}</span>
                </span>
                <span className="kbw__search-hit-path">{hit.path}</span>
              </button>
            ))
          )}
        </div>
      )}
    </>
  );
}
