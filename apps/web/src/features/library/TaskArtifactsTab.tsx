import { useCallback, useEffect, useMemo, useState } from "react";
import { openPath, previewUrl, revealInFolder } from "@openbuddy/client/api/files";
import { artifactsWorkspaceList, type WorkspaceArtifact } from "@openbuddy/client/api/artifacts";
import { SandboxFrame } from "@/shared/sandbox/SandboxFrame";
import { formatFileSize, inferFileTypeFromExt, relativeTime } from "@/shared/lib/files/file-utils";

/**
 * 任务成果聚合 (G3-5)：把**当前工作区里各个任务**的产物汇总成一张表。
 *
 * 数据来自真实命令 `artifacts_workspace_list`：host 直接读各会话磁盘上的 checkpoint
 * 索引，不要求这些会话处于加载状态（引擎只在活动会话里挂内存产物）。
 * 只读，不复制文件。点一行用默认应用打开，或到文件夹里定位。
 */

const PAGE_DEVICES = [
  { id: "desktop", label: "桌面", width: "100%" },
  { id: "tablet", label: "平板", width: "51.25rem" },
  { id: "phone", label: "手机", width: "24rem" },
] as const;
const FILTER_CHIPS = [
  { value: "all", label: "全部" },
  { value: "website", label: "页面" },
  { value: "spreadsheet", label: "表格" },
  { value: "document", label: "文档" },
  { value: "code", label: "代码" },
  { value: "image", label: "图片" },
  { value: "other", label: "其他" },
];
/** 交互页 (Grok Pages 对齐)：html/htm 在任务成果里就地渲染为可交互页面。 */
const isHtmlArtifact = (path: string) => inferFileTypeFromExt(path, false) === "website";

export function TaskArtifactsTab({
  cwd,
  searchQuery,
  typeFilter,
  onTypeFilterChange,
  onToast,
}: {
  cwd?: string;
  searchQuery: string;
  typeFilter: string;
  /** 顶部筛选开关（全部 / 页面 / 表格 / 文档 / 代码 / 图片 / 其他）。 */
  onTypeFilterChange?: (value: string) => void;
  onToast?: (message: string) => void;
}) {
  const [rows, setRows] = useState<WorkspaceArtifact[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pagePath, setPagePath] = useState<string | null>(null);
  const [device, setDevice] = useState<(typeof PAGE_DEVICES)[number]["id"]>("desktop");

  const load = useCallback(async () => {
    if (!cwd) { setRows([]); return; }
    setLoading(true);
    setError(null);
    try {
      setRows(await artifactsWorkspaceList(cwd));
    } catch (e) {
      setError(String(e).replace(/^Error:\s*/, ""));
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [cwd]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return rows.filter(({ path, sessionTitle }) => {
      if (query && !`${path} ${sessionTitle}`.toLowerCase().includes(query)) return false;
      if (typeFilter === "all") return true;
      const type = inferFileTypeFromExt(path, false);
      if (typeFilter === "other") return !["document", "markdown", "spreadsheet", "image", "code", "pdf"].includes(type);
      return type === typeFilter;
    });
  }, [rows, searchQuery, typeFilter]);

  const open = async (path: string) => {
    try {
      await openPath(path);
    } catch {
      onToast?.("无法用默认应用打开这个文件（可能已被移动或删除）");
    }
  };
  const reveal = async (path: string) => {
    try {
      await revealInFolder(path);
    } catch {
      onToast?.("无法在文件夹中定位这个文件");
    }
  };
  // 交互页就地打开；其他类型仍交给系统默认应用。
  const openRow = (path: string, exists: boolean) => {
    if (exists && isHtmlArtifact(path)) { setPagePath(path); return; }
    void open(path);
  };

  if (!cwd) return <div className="myfiles-empty"><p>这个任务没有工作空间</p></div>;
  if (loading) return <div className="myfiles-empty"><p>正在汇总任务成果…</p></div>;
  if (error) return <div className="myfiles-empty"><p>无法读取任务成果：{error}</p></div>;

  const chips = onTypeFilterChange && (
    <div className="myfiles-chips" role="group" aria-label="产物筛选">
      {FILTER_CHIPS.map((chip) => (
        <button
          key={chip.value}
          type="button"
          className={"myfiles-chip" + (typeFilter === chip.value ? " myfiles-chip--on" : "")}
          aria-pressed={typeFilter === chip.value}
          onClick={() => onTypeFilterChange(chip.value)}
        >
          {chip.label}
        </button>
      ))}
    </div>
  );
  const pageName = pagePath?.split(/[\\/]/).pop() ?? "";
  const pageDevice = PAGE_DEVICES.find((d) => d.id === device)!;

  return (
    <div className="myfiles-artifacts">
      {chips}
      {pagePath && (
        <aside className="myfiles-preview" aria-label="页面预览">
          <div className="myfiles-preview__bar">
            <span className="myfiles-preview__name" title={pagePath}>{pageName}</span>
            <div className="myfiles-chips" role="group" aria-label="页面宽度">
              {PAGE_DEVICES.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  className={"myfiles-chip" + (device === d.id ? " myfiles-chip--on" : "")}
                  aria-pressed={device === d.id}
                  onClick={() => setDevice(d.id)}
                >
                  {d.label}
                </button>
              ))}
            </div>
            <button type="button" className="myfiles-link myfiles-link--quiet" onClick={() => void open(pagePath)}>用浏览器打开</button>
            <button type="button" className="myfiles-link myfiles-link--quiet" onClick={() => setPagePath(null)}>关闭页面</button>
          </div>
          <div className="myfiles-preview__body myfiles-page__stage">
            <SandboxFrame
              className="myfiles-page__frame"
              style={{ width: pageDevice.width }}
              src={previewUrl(pagePath)}
              title={`页面预览：${pageName}`}
            />
          </div>
        </aside>
      )}
      {!rows.length ? (
        <div className="myfiles-empty">
          <p>还没有任务成果</p>
          <span>任务里由 Buddy 写出或修改的文件会出现在这里。</span>
        </div>
      ) : (
        <div className="myfiles-table">
          <div className="myfiles-table-head">
            <span className="myfiles-col-name">文件</span>
            <span className="myfiles-col-type">来源任务</span>
            <span className="myfiles-col-time">最近修改</span>
            <span className="myfiles-col-size">大小</span>
          </div>
          {filtered.map(({ path, sessionTitle, lastAt, size, exists }) => (
            <div className="myfiles-row" key={path}>
              <span className="myfiles-col-name">
                <button type="button" className="myfiles-link" onClick={() => openRow(path, exists)} title={isHtmlArtifact(path) ? `${path}（点击预览交互页）` : path}>
                  {path.split(/[\\/]/).pop()}
                </button>
                {exists === false && <span className="myfiles-row-note">已删除</span>}
              </span>
              <span className="myfiles-col-type" title={sessionTitle}>{sessionTitle}</span>
              <span className="myfiles-col-time" title={lastAt ? new Date(lastAt).toLocaleString() : ""}>
                {lastAt ? relativeTime(lastAt) : "—"}
              </span>
              <span className="myfiles-col-size">
                {formatFileSize(size ?? 0)}
                <button type="button" className="myfiles-link myfiles-link--quiet" onClick={() => void reveal(path)}>定位</button>
              </span>
            </div>
          ))}
          {filtered.length === 0 && <div className="myfiles-empty"><p>没有匹配的任务成果</p></div>}
        </div>
      )}
    </div>
  );
}
