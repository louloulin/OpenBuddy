/**
 * 知识库面板 —— 对齐 WorkBuddy `knowledge-base-panel`(可插拔知识源)。
 *
 * 20261206 KB-1：知识源模型搬到了服务层(宿主持有 provider 注册表),这里只做渲染:
 * 搜索框 + 跨源结果列表,全部经命令层(`knowledge_sources_*`)访问,渲染层不再自己注册 provider。
 * 20261206 KB-2：检索同时覆盖「知识空间笔记」(块级命中,带语义章节与页码)与「本地文件」。
 */
import { useEffect, useState } from "react";
import { hasPreloadBridge, openDialog } from "@openbuddy/client";
import { KnowledgeAccessPanel } from "./KnowledgeAccessPanel";
import { KnowledgeVaultPanel } from "./KnowledgeVaultPanel";
import {
  knowledgeSearch,
  knowledgeSourcesAdd,
  knowledgeSourcesList,
  knowledgeSourcesRebuild,
  knowledgeSourcesRemove,
  knowledgeSourcesSearch,
  type KnowledgeSearchHit,
  type KnowledgeSourceEntry,
  type KnowledgeSourceInfo,
} from "@openbuddy/client/agent-client";

interface KnowledgeBasePanelProps {
  /** 打开条目回调(可选)。 */
  onOpen?: (entryId: string, url?: string) => void;
  /** 临时反馈(可选)。 */
  onToast?: (msg: string) => void;
}

/** 语义章节 → 中文标签(命中结果要能说清「命中的是哪一段」)。 */
const SECTION_LABELS: Record<string, string> = {
  overview: "核心观点",
  performance: "业绩",
  guidance: "指引",
  risk: "风险",
  management: "管理层",
  channel: "渠道",
  competition: "竞争",
  general: "正文",
};

export function KnowledgeBasePanel({ onOpen, onToast }: KnowledgeBasePanelProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<KnowledgeSourceEntry[]>([]);
  const [hits, setHits] = useState<KnowledgeSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [sources, setSources] = useState<KnowledgeSourceInfo[]>([]);
  const q = query.trim();
  // 每当 refreshKey 变化(添加/移除/重建/搜索)重新拉取含索引状态的源列表。
  useEffect(() => {
    let cancelled = false;
    void knowledgeSourcesList().then((s) => {
      if (!cancelled) setSources(s);
    });
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  /** 添加本地文件夹知识源:弹出原生目录选择 → 宿主登记 provider(并写进 library.json)。 */
  const addLocalFolder = async () => {
    if (!hasPreloadBridge()) {
      onToast?.("添加知识源需要桌面环境(Electron)");
      return;
    }
    try {
      const dir = await openDialog({ directory: true, multiple: false });
      if (!dir || Array.isArray(dir)) return;
      const folder = dir as string;
      await knowledgeSourcesAdd(folder);
      setRefreshKey((k) => k + 1);
      onToast?.("已添加本地知识源");
    } catch (e) {
      onToast?.(`添加失败：${String(e).replace(/^Error:\s*/, "")}`);
    }
  };

  /** 移除一个已注册知识源(by id = 规范化后的文件夹路径)。 */
  const removeSource = (id: string) => {
    void knowledgeSourcesRemove(id)
      .then((removed) => {
        if (!removed) return;
        setRefreshKey((k) => k + 1);
        onToast?.("已移除知识源");
      })
      .catch(() => {});
  };

  /** 重建索引:刷新所有知识源缓存(本地文件夹内容变化后手动重新扫描)。 */
  const [rebuilding, setRebuilding] = useState(false);
  const rebuildIndex = async () => {
    setRebuilding(true);
    try {
      const res = await knowledgeSourcesRebuild();
      setRefreshKey((k) => k + 1);
      const total = res.reduce((s, r) => s + (r.count ?? 0), 0);
      onToast?.(res.length > 0 ? `已重建索引(${total} 项)` : "无可重建的知识源");
    } catch (e) {
      onToast?.(`重建失败：${String(e).replace(/^Error:\s*/, "")}`);
    } finally {
      setRebuilding(false);
    }
  };

  // KB-2：一次搜索同时问「知识空间笔记」(块级检索)与「本地文件」(知识源)。
  useEffect(() => {
    if (!q) {
      setResults([]);
      setHits([]);
      return;
    }
    let cancelled = false;
    setSearching(true);
    void Promise.allSettled([knowledgeSourcesSearch(q), knowledgeSearch(q, { limit: 20 })])
      .then(([files, notes]) => {
        if (cancelled) return;
        setResults(files.status === "fulfilled" ? files.value : []);
        setHits(notes.status === "fulfilled" ? notes.value.hits : []);
      })
      .finally(() => {
        if (!cancelled) setSearching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [q]);

  return (
    <div className="kb-panel" role="region" aria-label="知识库">
      <div className="kb-panel__head">
        <span className="kb-panel__title">知识库</span>
        <div className="kb-panel__head-right">
          <span className="kb-panel__sources">
            {sources.length > 0 ? `${sources.length} 个源` : "未配置知识源"}
          </span>
          <button
            type="button"
            className="kb-panel__add-btn"
            onClick={() => void addLocalFolder()}
            title="添加本地文件夹作为知识源"
          >
            + 添加本地文件夹
          </button>
          {sources.length > 0 && (
            <button
              type="button"
              className="kb-panel__refresh-btn"
              onClick={() => void rebuildIndex()}
              disabled={rebuilding}
              title="重新扫描所有知识源(文件夹内容变化后刷新)"
            >
              {rebuilding ? "重建中…" : "↻ 刷新索引"}
            </button>
          )}
        </div>
      </div>
      {/* KB-3 访问控制：显式挂载 + 读写分级 + owner / tool 双平面 + 无痕零访问。 */}
      <KnowledgeAccessPanel onToast={onToast} />
      {/* KB-4 资料舱：原始资料版本化隔离 + 待审编译提案（批准前不写笔记）。 */}
      <KnowledgeVaultPanel onToast={onToast} onChanged={() => setRefreshKey((k) => k + 1)} />
      {/* 已注册知识源 chip 列表(每个可移除)。 */}
      {sources.length > 0 && (
        <div className="kb-panel__sources-row">
          {sources.map((s) => (
            <span key={s.id} className="kb-panel__source-chip" title={s.label}>
              <span className="kb-panel__source-chip-label">{s.label}</span>
              <button
                type="button"
                className="kb-panel__source-chip-remove"
                onClick={() => removeSource(s.id)}
                aria-label={`移除知识源 ${s.label}`}
                title="移除此知识源"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      {/* 索引状态指示:已索引文件数 + 最近重建时间(让用户直观感知覆盖范围)。 */}
      {sources.length > 0 && (
        <div className="kb-panel__index-status" aria-live="polite">
          <span className="kb-panel__index-count">
            已索引 {sources.reduce((sum, s) => sum + (s.stats.fileCount ?? 0), 0)} 个文件
          </span>
          {(() => {
            const ts = sources
              .map((s) => s.stats.lastRebuiltAt)
              .filter((t): t is number => typeof t === "number")
              .sort((a, b) => b - a)[0];
            return ts ? (
              <span className="kb-panel__index-time">最近更新 {formatRelativeTime(ts)}</span>
            ) : null;
          })()}
        </div>
      )}
      <input
        className="kb-panel__input"
        type="text"
        value={query}
        placeholder="搜索知识库…"
        onChange={(e) => setQuery(e.target.value)}
        aria-label="搜索知识库"
      />
      {q && (
        <>
          {/* 知识空间笔记（KB-2 块级检索）：显示命中段落 + 语义章节 + 页码。 */}
          {hits.length > 0 && (
            <div className="kb-panel__group" aria-label="知识空间">
              <div className="kb-panel__group-title">知识空间 · {hits.length} 条</div>
              <ul className="kb-panel__list">
                {hits.map((h) => (
                  <li key={h.chunkId} className="kb-panel__row kb-panel__row--note" title={h.headingPath || h.noteTitle}>
                    <span className="kb-panel__row-source">{SECTION_LABELS[h.section] ?? "正文"}</span>
                    <span className="kb-panel__row-title">{h.noteTitle}</span>
                    {h.headingPath.includes(" > ") && <span className="kb-panel__row-path">{h.headingPath}</span>}
                    {h.snippet && <span className="kb-panel__row-snippet">{h.snippet}</span>}
                    <span className="kb-panel__row-meta">
                      {h.ticker ? `${h.ticker} ` : ""}
                      {h.page ? `P${h.page}` : ""}
                      {h.table ? ` ${h.table}` : ""}
                      {h.stance ? ` ${stanceLabel(h.stance)}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <ul className="kb-panel__list">
            {searching ? (
              <li className="kb-panel__empty">搜索中…</li>
            ) : results.length === 0 && hits.length === 0 ? (
              <li className="kb-panel__empty">无匹配结果</li>
            ) : (
              results.map((e) => (
                <li
                  key={`${e.source}:${e.id}`}
                  className="kb-panel__row"
                  onClick={() => onOpen?.(e.id, e.url)}
                  title={e.url ?? e.title}
                >
                  <span className="kb-panel__row-source">{e.source}</span>
                  <span className="kb-panel__row-title">{e.title}</span>
                  {e.snippet && <span className="kb-panel__row-snippet">{e.snippet}</span>}
                </li>
              ))
            )}
          </ul>
        </>
      )}
    </div>
  );
}

/** 多空方向 → 中文标签。 */
function stanceLabel(stance: string): string {
  return stance === "bullish" ? "看多" : stance === "bearish" ? "看空" : "中性";
}

/** 把时间戳(ms)格式化为相对时间(如「刚刚 / 3 分钟前 / 2 小时前 / 昨天」)。 */
function formatRelativeTime(ts: number): string {
  const diff = Date.now() - ts;
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return "刚刚";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时前`;
  const day = Math.floor(hr / 24);
  if (day === 1) return "昨天";
  if (day < 30) return `${day} 天前`;
  return new Date(ts).toLocaleDateString();
}
