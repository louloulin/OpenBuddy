import { ChevronRight, FileText, Folder, FolderOpen } from "@/shared/icons/lucide";
import type { KnowledgeTreeNode } from "@openbuddy/client/agent-client";

/**
 * 知识库文件树（20261206 KB-6）。
 *
 * 视觉对齐 WorkBuddy：28px 行高、圆角悬停、图标 + 标题 + 首个标签；
 * 目录折叠用旋转箭头而不是字符占位。
 */
export function KnowledgeTree({
  nodes,
  current,
  collapsed,
  onToggle,
  onOpen,
}: {
  nodes: KnowledgeTreeNode[];
  current: string | null;
  collapsed: Set<string>;
  onToggle: (path: string) => void;
  onOpen: (path: string) => void;
}) {
  if (nodes.length === 0) {
    return (
      <div className="kbw__tree-empty">
        <FileText size={18} strokeWidth={1.5} />
        <span>库里还没有 Markdown 笔记</span>
      </div>
    );
  }
  return (
    <>
      {nodes.map((node) => (
        <TreeNodeView
          key={node.path}
          node={node}
          depth={0}
          current={current}
          collapsed={collapsed}
          onToggle={onToggle}
          onOpen={onOpen}
        />
      ))}
    </>
  );
}

/** 文件树节点（递归）。 */
function TreeNodeView({
  node,
  depth,
  current,
  collapsed,
  onToggle,
  onOpen,
}: {
  node: KnowledgeTreeNode;
  depth: number;
  current: string | null;
  collapsed: Set<string>;
  onToggle: (path: string) => void;
  onOpen: (path: string) => void;
}) {
  const isOpen = !collapsed.has(node.path);
  if (node.type === "dir") {
    return (
      <div role="group">
        <button
          type="button"
          role="treeitem"
          aria-expanded={isOpen}
          className="kbw__tree-dir"
          style={{ paddingLeft: `${depth * 14 + 8}px` }}
          onClick={() => onToggle(node.path)}
        >
          <ChevronRight
            size={12}
            strokeWidth={2}
            className={`kbw__caret${isOpen ? " is-open" : ""}`}
            aria-hidden="true"
          />
          {isOpen ? (
            <FolderOpen size={14} strokeWidth={1.7} className="kbw__tree-icon" aria-hidden="true" />
          ) : (
            <Folder size={14} strokeWidth={1.7} className="kbw__tree-icon" aria-hidden="true" />
          )}
          <span className="kbw__tree-label">{node.name}</span>
        </button>
        {isOpen &&
          (node.children ?? []).map((child) => (
            <TreeNodeView
              key={child.path}
              node={child}
              depth={depth + 1}
              current={current}
              collapsed={collapsed}
              onToggle={onToggle}
              onOpen={onOpen}
            />
          ))}
      </div>
    );
  }
  const active = current === node.path;
  return (
    <button
      type="button"
      role="treeitem"
      aria-selected={active}
      className={`kbw__tree-note${active ? " is-active" : ""}`}
      style={{ paddingLeft: `${depth * 14 + 20}px` }}
      onClick={() => onOpen(node.path)}
      title={node.title ?? node.name}
    >
      <FileText size={14} strokeWidth={1.7} className="kbw__tree-icon" aria-hidden="true" />
      <span className="kbw__tree-note-title">{node.title ?? node.name}</span>
      {(node.tags ?? []).length > 0 && <span className="kbw__tree-tag">#{node.tags![0]}</span>}
    </button>
  );
}
