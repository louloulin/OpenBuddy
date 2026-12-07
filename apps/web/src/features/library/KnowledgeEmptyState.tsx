import { FileText, FolderOpen, Import, Link2, RefreshCw } from "@/shared/icons/lucide";

/**
 * 未选库时的引导页（20261206 KB-6）。
 *
 * 视觉对齐 WorkBuddy 的空状态：柔和的品牌光晕、单张卡片、主按钮 + 次按钮 +
 * 三条「这是什么」的说明，而不是一屏散落的文字。
 */
export function KnowledgeEmptyState({
  root,
  onChoose,
  onImport,
}: {
  root?: string;
  onChoose: () => void;
  onImport: () => void;
}) {
  return (
    <div className="kbw kbw--empty" role="region" aria-label="知识库工作区">
      <div className="kbw__empty-card">
        <div className="kbw__empty-icon" aria-hidden="true">
          <FolderOpen size={26} strokeWidth={1.6} />
        </div>
        <h1 className="kbw__empty-title">选择你的知识库文件夹</h1>
        <p className="kbw__empty-desc">
          知识库就是硬盘上一个装着 Markdown 的普通文件夹——可以用 Finder 打开，也可以直接用 Obsidian
          编辑。OpenBuddy 只负责读写与检索，文件始终是你的。
        </p>
        <div className="kbw__empty-actions">
          <button type="button" className="kbw__btn kbw__btn--primary" onClick={onChoose}>
            选择文件夹
          </button>
          <button type="button" className="kbw__btn" onClick={onImport}>
            <Import size={14} strokeWidth={1.8} />
            导入旧知识库
          </button>
        </div>
        <div className="kbw__empty-points">
          <div className="kbw__empty-point">
            <FileText size={15} strokeWidth={1.7} />
            <span>
              <strong>路径即身份</strong>
              支持子目录与中文文件名，笔记就是磁盘上的 .md
            </span>
          </div>
          <div className="kbw__empty-point">
            <Link2 size={15} strokeWidth={1.7} />
            <span>
              <strong>双链即反链</strong>
              正文里的 [[笔记链接]] 自动生成反向链接
            </span>
          </div>
          <div className="kbw__empty-point">
            <RefreshCw size={15} strokeWidth={1.7} />
            <span>
              <strong>双向可用</strong>
              front matter 可选，未知字段原样保留
            </span>
          </div>
        </div>
        {root && <div className="kbw__empty-warn">当前目录不可用：{root}</div>}
      </div>
    </div>
  );
}
