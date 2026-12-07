/**
 * 资料舱与编译提案（20261206 KB-4）。
 *
 * 原始资料与笔记物理隔离：导入的研报原文/网页文本落在资料舱并保留版本历史；
 * AI 只能产**待审提案**，批准前不写 `.md`。本组件只经命令层访问，不碰文件系统。
 */
import { useEffect, useState } from "react";
import { hasPreloadBridge, openDialog } from "@openbuddy/client";
import {
  knowledgeProposalApprove,
  knowledgeProposalPreview,
  knowledgeProposalReject,
  knowledgeProposalsList,
  knowledgeVaultDiff,
  knowledgeVaultImportFile,
  knowledgeVaultImportText,
  knowledgeVaultList,
  knowledgeVaultRead,
  knowledgeVaultRefresh,
  knowledgeVaultRemove,
  knowledgeVaultStats,
  type KnowledgeProposal,
  type KnowledgeProposalPreview,
  type KnowledgeVaultSource,
  type KnowledgeVaultStats,
} from "@openbuddy/client/agent-client";

interface KnowledgeVaultPanelProps {
  onToast?: (msg: string) => void;
  /** 批准后通知父面板刷新（笔记检索要立刻能搜到新落盘的笔记）。 */
  onChanged?: () => void;
}

export function KnowledgeVaultPanel({ onToast, onChanged }: KnowledgeVaultPanelProps) {
  const [sources, setSources] = useState<KnowledgeVaultSource[]>([]);
  const [proposals, setProposals] = useState<KnowledgeProposal[]>([]);
  const [stats, setStats] = useState<KnowledgeVaultStats | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const bump = () => setRefreshKey((k) => k + 1);

  // 导入表单
  const [importing, setImporting] = useState(false);
  const [importTitle, setImportTitle] = useState("");
  const [importBody, setImportBody] = useState("");
  // 展开的资料：原文 / diff
  const [expanded, setExpanded] = useState<{ id: string; kind: "read" | "diff"; content: string } | null>(null);
  // 提案预览
  const [preview, setPreview] = useState<KnowledgeProposalPreview | null>(null);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([knowledgeVaultList(), knowledgeProposalsList("pending"), knowledgeVaultStats()])
      .then(([vaultSources, pending, s]) => {
        if (cancelled) return;
        setSources(vaultSources);
        setProposals(pending);
        setStats(s);
      })
      .catch(() => {
        /* 老宿主没有资料舱命令：保持空态。 */
      });
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  const fail = (prefix: string) => (e: unknown) => onToast?.(`${prefix}：${String(e).replace(/^Error:\s*/, "")}`);

  const saveText = async () => {
    const title = importTitle.trim();
    const content = importBody.trim();
    if (!title || !content) {
      onToast?.("标题和正文都不能为空");
      return;
    }
    try {
      const result = await knowledgeVaultImportText(title, content);
      onToast?.(result.created ? `已导入「${title}」v${result.version}` : `内容未变化，复用 v${result.version}`);
      setImporting(false);
      setImportTitle("");
      setImportBody("");
      bump();
    } catch (e) {
      fail("导入失败")(e);
    }
  };

  const importFile = async () => {
    if (!hasPreloadBridge()) {
      onToast?.("导入文件需要桌面环境（Electron）");
      return;
    }
    const picked = await openDialog({ multiple: false });
    if (!picked || Array.isArray(picked)) return;
    try {
      const result = await knowledgeVaultImportFile(picked);
      onToast?.(result.created ? `已导入文件（v${result.version}）` : "文件内容未变化");
      bump();
    } catch (e) {
      fail("导入失败")(e);
    }
  };

  const showRead = async (source: KnowledgeVaultSource) => {
    if (expanded?.id === source.id && expanded.kind === "read") {
      setExpanded(null);
      return;
    }
    try {
      const read = await knowledgeVaultRead(source.id);
      setExpanded({ id: source.id, kind: "read", content: read.content });
    } catch (e) {
      fail("读取失败")(e);
    }
  };

  const showDiff = async (source: KnowledgeVaultSource) => {
    if (expanded?.id === source.id && expanded.kind === "diff") {
      setExpanded(null);
      return;
    }
    try {
      const { diff } = await knowledgeVaultDiff(source.id);
      setExpanded({ id: source.id, kind: "diff", content: diff || "（两版内容相同）" });
    } catch (e) {
      fail("对比失败")(e);
    }
  };

  const refreshSource = async (source: KnowledgeVaultSource) => {
    try {
      const result = await knowledgeVaultRefresh(source.id);
      onToast?.(result.created ? `已刷新到 v${result.version}` : "文件内容未变化");
      bump();
    } catch (e) {
      fail("刷新失败")(e);
    }
  };

  const removeSource = async (source: KnowledgeVaultSource) => {
    try {
      await knowledgeVaultRemove(source.id);
      onToast?.(`已删除资料「${source.title}」`);
      if (expanded?.id === source.id) setExpanded(null);
      bump();
    } catch (e) {
      fail("删除失败")(e);
    }
  };

  const openPreview = async (proposal: KnowledgeProposal) => {
    if (preview?.proposal.id === proposal.id) {
      setPreview(null);
      return;
    }
    try {
      setPreview(await knowledgeProposalPreview(proposal.id));
    } catch (e) {
      fail("预览失败")(e);
    }
  };

  const approve = async (proposal: KnowledgeProposal, overwrite = false) => {
    try {
      await knowledgeProposalApprove(proposal.id, overwrite ? { overwrite: true } : undefined);
      onToast?.(`已批准，写入笔记 ${proposal.draft.id}`);
      setPreview(null);
      bump();
      onChanged?.();
    } catch (e) {
      fail("批准失败")(e);
    }
  };

  const reject = async (proposal: KnowledgeProposal) => {
    try {
      await knowledgeProposalReject(proposal.id, "用户在资料舱拒绝");
      onToast?.(`已拒绝「${proposal.draft.title}」`);
      setPreview(null);
      bump();
    } catch (e) {
      fail("拒绝失败")(e);
    }
  };

  return (
    <div className="kvault" role="region" aria-label="资料舱">
      <div className="kvault__head">
        <span className="kvault__title">资料舱</span>
        <span className="kvault__stats" aria-live="polite">
          {stats
            ? `${stats.sources} 份资料 · ${stats.versions} 个版本 · 待审 ${stats.pendingProposals} · 无来源结论 ${formatPercent(stats.unsourcedRatio)}`
            : "—"}
        </span>
      </div>
      <div className="kvault__actions">
        <button type="button" className="kvault__btn kvault__btn--primary" onClick={() => setImporting((v) => !v)}>
          {importing ? "收起" : "+ 导入文本"}
        </button>
        <button type="button" className="kvault__btn" onClick={() => void importFile()} title="导入文本 / DOCX / PPTX / XLSX">
          导入文件
        </button>
      </div>

      {importing && (
        <div className="kvault__import" aria-label="导入文本资料">
          <input
            className="kvault__input"
            value={importTitle}
            onChange={(e) => setImportTitle(e.target.value)}
            placeholder="资料标题（如：贵州茅台 2025 年报）"
            aria-label="资料标题"
          />
          <textarea
            className="kvault__textarea"
            value={importBody}
            onChange={(e) => setImportBody(e.target.value)}
            placeholder="粘贴研报原文 / 调研纪要…（只作为不可信资料保存，不会写进笔记）"
            aria-label="资料正文"
            rows={4}
          />
          <button type="button" className="kvault__btn kvault__btn--primary" onClick={() => void saveText()}>
            保存为资料
          </button>
        </div>
      )}

      {sources.length > 0 && (
        <ul className="kvault__list">
          {sources.map((source) => (
            <li key={source.id} className="kvault__row">
              <div className="kvault__row-head">
                <span className="kvault__row-title" title={source.origin.ref ?? source.id}>
                  {source.title}
                </span>
                <span className="kvault__badge">v{source.latestVersion}</span>
                <span className="kvault__row-meta">{source.versionCount} 个版本 · 不可信外部资料</span>
              </div>
              <div className="kvault__row-actions">
                <button type="button" className="kvault__link" onClick={() => void showRead(source)} aria-label={`查看原文 ${source.title}`}>
                  原文
                </button>
                <button
                  type="button"
                  className="kvault__link"
                  onClick={() => void showDiff(source)}
                  disabled={source.versionCount < 2}
                  aria-label={`对比版本 ${source.title}`}
                >
                  对比版本
                </button>
                {source.origin.kind === "file" && (
                  <button type="button" className="kvault__link" onClick={() => void refreshSource(source)} aria-label={`刷新资料 ${source.title}`}>
                    刷新
                  </button>
                )}
                <button type="button" className="kvault__link kvault__link--danger" onClick={() => void removeSource(source)} aria-label={`删除资料 ${source.title}`}>
                  删除
                </button>
              </div>
              {expanded?.id === source.id && (
                <pre className="kvault__pre" aria-label={expanded.kind === "diff" ? "版本差异" : "资料原文"}>
                  {expanded.content}
                </pre>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="kvault__proposals-head">
        <span className="kvault__title">待审提案</span>
        <span className="kvault__row-meta">{proposals.length} 条 · 批准前不写笔记</span>
      </div>
      {proposals.length === 0 ? (
        <div className="kvault__empty">没有待审提案</div>
      ) : (
        <ul className="kvault__list">
          {proposals.map((proposal) => {
            const page = proposal.draft.source.page ? `P${proposal.draft.source.page}` : proposal.draft.source.table || proposal.draft.source.url || "无页码";
            return (
              <li key={proposal.id} className="kvault__row kvault__row--proposal">
                <div className="kvault__row-head">
                  <span className="kvault__row-title">{proposal.draft.title}</span>
                  {proposal.producedBy === "model" && (
                    <span className="kvault__badge kvault__badge--model" title="模型生成，尚未写入笔记">
                      模型
                    </span>
                  )}
                  {proposal.proposalKind && (
                    <span className="kvault__badge kvault__badge--kind">
                      {proposal.proposalKind === "edit" ? "改写" : proposal.proposalKind === "link" ? "链接" : "新建"}
                    </span>
                  )}
                  {proposal.draft.ticker && <span className="kvault__badge">{proposal.draft.ticker}</span>}
                  <span className="kvault__row-meta">
                    {proposal.draft.source.title} · {page}
                  </span>
                </div>
                <div className="kvault__row-actions">
                  <button type="button" className="kvault__link" onClick={() => void openPreview(proposal)} aria-label={`预览提案 ${proposal.draft.title}`}>
                    {preview?.proposal.id === proposal.id ? "收起预览" : "预览"}
                  </button>
                  <button
                    type="button"
                    className="kvault__link kvault__link--ok"
                    disabled={preview?.proposal.id === proposal.id && preview.stale}
                    onClick={() => void approve(proposal, preview?.proposal.id === proposal.id && preview.exists)}
                    aria-label={`批准提案 ${proposal.draft.title}`}
                    title={preview?.proposal.id === proposal.id && preview.stale ? "笔记在提案后已被修改，请让模型重新生成提案" : undefined}
                  >
                    {preview?.proposal.id === proposal.id && preview.stale
                      ? "已过期"
                      : preview?.proposal.id === proposal.id && preview.exists && proposal.proposalKind !== "edit" && proposal.proposalKind !== "link"
                        ? "覆盖批准"
                        : "批准"}
                  </button>
                  <button type="button" className="kvault__link kvault__link--danger" onClick={() => void reject(proposal)} aria-label={`拒绝提案 ${proposal.draft.title}`}>
                    拒绝
                  </button>
                </div>
                {preview?.proposal.id === proposal.id && (
                  <div className="kvault__preview">
                    {preview.stale && (
                      <div className="kvault__warn">笔记在提案后已被修改（hash 不一致），批准会被拒绝。请让模型重新生成提案。</div>
                    )}
                    {preview.exists && !preview.stale && proposal.proposalKind !== "edit" && proposal.proposalKind !== "link" && (
                      <div className="kvault__warn">同名笔记已存在，批准将覆盖。请先核对预览内容。</div>
                    )}
                    {preview.sourceExcerpt && (
                      <div className="kvault__excerpt" aria-label="来源片段">
                        <span className="kvault__excerpt-label">来源片段（不可信）</span>
                        <pre className="kvault__pre">{preview.sourceExcerpt}</pre>
                      </div>
                    )}
                    <span className="kvault__excerpt-label">将写入 notes/{preview.noteId}.md</span>
                    <pre className="kvault__pre">{preview.content}</pre>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** 0.125 → 12.5%。 */
function formatPercent(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return `${(value * 100).toFixed(value > 0 && value < 0.01 ? 1 : 0)}%`;
}
