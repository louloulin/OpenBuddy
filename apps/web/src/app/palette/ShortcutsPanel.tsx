import { useEffect, useMemo, useRef, useState } from "react";
import { keyLabel, SHORTCUTS, type ShortcutScope } from "@/shared/lib/shortcuts";
import type { SessionSummary } from "@openbuddy/protocol/dto";
import { XCloseIcon } from "@openbuddy/ui/icon/icons/index";
import { relativeTime } from "@/shared/lib/files/file-utils";
import type { SessionSearchHit } from "@openbuddy/protocol/search";
import type { WorkspaceArtifact } from "@openbuddy/client/api/artifacts";
import { requestFind } from "../state/find-request-store";
import { useFeature } from "../routing/use-feature";
import { useFocusTrap } from "@/shared/ui/use-focus-trap";
import { ContentHitBody } from "./SearchOverlay";
import { findTermFor, searchable, useContentSearch } from "./use-content-search";
import { filterCommands, type PaletteCommand } from "../../features/commands/commands";

/** The registry as a grouped list (设置·快捷键 and the Ctrl/Cmd+/ panel, U8.2). */
export function ShortcutList() {
  const groups = useMemo(() => {
    const out = new Map<ShortcutScope, typeof SHORTCUTS>();
    for (const s of SHORTCUTS) out.set(s.scope, [...(out.get(s.scope) ?? []), s]);
    return [...out];
  }, []);
  return (
    <div className="shortcut-groups">
      {groups.map(([scope, items]) => (
        <section key={scope} className="shortcut-group">
          <h4 className="shortcut-group__title">{scope}</h4>
          <ul className="shortcuts-list">
            {items.map((s) => (
              <li key={s.id} className="shortcuts-list__row">
                <span className="shortcuts-list__action">{s.label}</span>
                <span className="shortcuts-list__keys">{s.keys.map((k) => <kbd key={k} className="shortcuts-list__key">{keyLabel(k)}</kbd>)}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Modal({ label, onClose, children, className = "" }: { label: string; onClose: () => void; children: React.ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  // §12：焦点锁在面板内，Tab 循环，关闭后归还触发元素；Esc 关闭（与 Dock/全屏一致）。
  useFocusTrap(ref, true);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return (
    <div className="ob-modal__overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} className={"ob-modal " + className} role="dialog" aria-modal="true" aria-label={label}>{children}</div>
    </div>
  );
}

export function ShortcutsPanel({ onClose }: { onClose: () => void }) {
  return (
    <Modal label="快捷键" onClose={onClose} className="ob-modal--shortcuts">
      <header className="ob-modal__head">
        <span>快捷键</span>
        <button type="button" className="ob-modal__close" onClick={onClose} aria-label="关闭"><XCloseIcon size="sm" /></button>
      </header>
      <div className="ob-modal__body"><ShortcutList /></div>
    </Modal>
  );
}

type PaletteRow =
  | { kind: "command"; c: PaletteCommand }
  | { kind: "new" }
  | { kind: "session"; s: SessionSummary }
  | { kind: "hit"; hit: SessionSearchHit }
  | { kind: "artifact"; a: WorkspaceArtifact };

type PaletteSection = { title?: string; rows: PaletteRow[] };
type RenderItem =
  | { type: "header"; title: string; key: string }
  | { type: "row"; row: PaletteRow; index: number; key: string };

function rowKey(row: PaletteRow): string {
  if (row.kind === "command") return `cmd-${row.c.id}`;
  if (row.kind === "new") return "new";
  if (row.kind === "session") return `s-${row.s.sessionId}`;
  if (row.kind === "artifact") return `art-${row.a.path}`;
  return `hit-${row.hit.sessionId}`;
}

/**
 * Ctrl/Cmd+K 命令面板 (§11)：搜索任务（标题）+ 对话内容 + 命令（新建任务 / 设置 / 主题…）。
 * 空查询显示最近的命令与任务。↑/↓ 移动，Enter 执行，Esc 关闭。
 * 不传 `commands` 时退化为纯任务搜索（保持 20261115-ui §5.10 的旧行为与测试）。
 */
export function SearchPalette({ sessions, onOpen, onNewTask, onClose, commands, artifacts, onOpenArtifact }: {
  sessions: SessionSummary[];
  onOpen: (s: Pick<SessionSummary, "sessionId" | "cwd">) => void;
  onNewTask: () => void;
  onClose: () => void;
  /** 命令列表；提供后 Ctrl/Cmd+K 变为命令面板。 */
  commands?: PaletteCommand[];
  /** 跨任务产物（artifacts_workspace_list）：查询时作为「产物」分组参与全局检索。 */
  artifacts?: WorkspaceArtifact[];
  /** 打开命中的产物（桌面端用系统默认应用，网页即可交互）。 */
  onOpenArtifact?: (a: WorkspaceArtifact) => void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const contentSearch = useFeature("session-search");
  const content = useContentSearch(query, contentSearch);
  useEffect(() => { inputRef.current?.focus(); }, []);

  const q = query.trim().toLowerCase();
  const cmdResults = useMemo(() => (commands ? filterCommands(commands, query) : []), [commands, query]);
  const results = useMemo(() => {
    const seen = new Set<string>();
    const list = sessions
      .filter((s) => !s.archived && !seen.has(s.sessionId) && (seen.add(s.sessionId), true))
      .filter((s) => !q || (s.title || "未命名会话").toLowerCase().includes(q))
      .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
    // 命令面板空查询时只展示最近的几条任务，避免首屏过长。
    const limit = commands ? (q ? 8 : 6) : (q ? 8 : 50);
    return list.slice(0, limit);
  }, [sessions, query, q, commands]);
  // Title-only hits are already in the 任务 group; the 内容 group is about message text.
  const hits = useMemo(() => content.hits.filter((hit) => hit.matchedIn !== "title"), [content.hits]);
  // 全局产物检索 (Grok Pages 对齐)：只在有 2+ 字符查询时出现，避免首屏噪音。
  const artifactResults = useMemo(() => {
    if (!onOpenArtifact || !artifacts?.length || q.length < 2) return [];
    return artifacts
      .filter((a) => `${a.path} ${a.sessionTitle}`.toLowerCase().includes(q))
      .sort((a, b) => b.lastAt - a.lastAt)
      .slice(0, 6);
  }, [artifacts, onOpenArtifact, q]);
  useEffect(() => setActive(0), [query]);

  const sections = useMemo<PaletteSection[]>(() => {
    const out: PaletteSection[] = [];
    if (commands) {
      if (cmdResults.length) out.push({ title: "命令", rows: cmdResults.map((c) => ({ kind: "command" as const, c })) });
    } else {
      out.push({ rows: [{ kind: "new" }] });
    }
    if (results.length) {
      out.push({ title: q ? "任务" : commands ? "最近" : undefined, rows: results.map((s) => ({ kind: "session" as const, s })) });
    }
    if (hits.length) out.push({ title: "内容", rows: hits.map((hit) => ({ kind: "hit" as const, hit })) });
    if (artifactResults.length) out.push({ title: "产物", rows: artifactResults.map((a) => ({ kind: "artifact" as const, a })) });
    return out;
  }, [commands, cmdResults, results, hits, artifactResults]);

  const rows = useMemo(() => sections.flatMap((s) => s.rows), [sections]);
  const renderItems = useMemo<RenderItem[]>(() => {
    const items: RenderItem[] = [];
    let index = 0;
    for (const section of sections) {
      if (section.title) items.push({ type: "header", title: section.title, key: `h-${section.title}` });
      for (const row of section.rows) items.push({ type: "row", row, index: index++, key: rowKey(row) });
    }
    return items;
  }, [sections]);

  const pick = (index: number) => {
    const row = rows[index];
    if (!row) return;
    onClose();
    if (row.kind === "command") row.c.run();
    else if (row.kind === "new") onNewTask();
    else if (row.kind === "session") onOpen(row.s);
    else if (row.kind === "artifact") onOpenArtifact?.(row.a);
    else {
      requestFind(row.hit.sessionId, findTermFor(query, row.hit));
      onOpen({ sessionId: row.hit.sessionId, cwd: row.hit.cwd });
    }
  };
  const showContent = contentSearch && searchable(query);
  const rowProps = (i: number) => ({
    id: `palette-row-${i}`,
    role: "option",
    "aria-selected": i === active,
    className: "palette__row" + (i === active ? " palette__row--active" : ""),
    onMouseEnter: () => setActive(i),
    onClick: () => pick(i),
  });
  const renderRow = (item: Extract<RenderItem, { type: "row" }>) => {
    const { row, index } = item;
    if (row.kind === "command") {
      return (
        <li key={item.key} {...rowProps(index)}>
          <span className="palette__title">{row.c.label}</span>
          {row.c.keys?.map((k) => <kbd key={k} className="shortcuts-list__key">{keyLabel(k)}</kbd>)}
        </li>
      );
    }
    if (row.kind === "new") {
      return (
        <li key={item.key} {...rowProps(index)}>
          <span className="palette__title">新建任务</span><kbd className="shortcuts-list__key">{keyLabel("Mod")}</kbd><kbd className="shortcuts-list__key">N</kbd>
        </li>
      );
    }
    if (row.kind === "session") {
      return (
        <li key={item.key} {...rowProps(index)}>
          <span className="palette__title">{row.s.title || "未命名会话"}</span><span className="palette__meta">{row.s.updatedAt ? relativeTime(new Date(row.s.updatedAt).getTime() || 0) : ""}</span>
        </li>
      );
    }
    if (row.kind === "artifact") {
      return (
        <li key={item.key} {...rowProps(index)}>
          <span className="palette__title">{row.a.path.split(/[\\/]/).pop()}</span>
          <span className="palette__meta">{row.a.sessionTitle} · {row.a.exists === false ? "已删除" : relativeTime(row.a.lastAt)}</span>
        </li>
      );
    }
    const props = rowProps(index);
    return (
      <li key={item.key} {...props} className={props.className + " palette__row--hit"} data-hit-session={row.hit.sessionId}>
        <ContentHitBody hit={row.hit} meta={<span className="palette__meta">{relativeTime(new Date(row.hit.updatedAt).getTime() || 0)}</span>} />
      </li>
    );
  };
  const noCommandOrTitleHit = !(commands && cmdResults.length > 0);
  return (
    <Modal label={commands ? "命令面板" : "搜索任务"} onClose={onClose} className="ob-modal--palette">
      <input
        ref={inputRef}
        className="palette__input"
        placeholder={commands ? "搜索任务、产物、命令…" : contentSearch ? "搜索任务标题或对话内容…" : "搜索任务标题…"}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        role="combobox"
        aria-expanded="true"
        aria-controls="palette-list"
        aria-activedescendant={`palette-row-${active}`}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "ArrowDown") { e.preventDefault(); if (rows.length) setActive((i) => Math.min(rows.length - 1, i + 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); if (rows.length) setActive((i) => Math.max(0, i - 1)); }
          else if (e.key === "Enter") { e.preventDefault(); pick(active); }
        }}
      />
      <ul className="palette__list" id="palette-list" role="listbox" aria-label="搜索结果">
        {renderItems.map((item) => item.type === "header" ? (
          <li key={item.key} className="palette__group" role="presentation">{item.title}</li>
        ) : renderRow(item))}
        {query.trim() && results.length === 0 && artifactResults.length === 0 && !showContent && noCommandOrTitleHit && (
          <li className="palette__empty">{commands ? `没有找到「${query.trim()}」` : `没有标题包含「${query.trim()}」的任务`}</li>
        )}
        {showContent && hits.length === 0 && artifactResults.length === 0 && (
          <li className="palette__empty" role="presentation">
            {content.searching ? "正在搜索对话内容…" : content.failed ? "内容搜索暂时不可用" : results.length === 0 ? `没有找到「${query.trim()}」` : "对话内容里没有更多匹配"}
          </li>
        )}
      </ul>
    </Modal>
  );
}
