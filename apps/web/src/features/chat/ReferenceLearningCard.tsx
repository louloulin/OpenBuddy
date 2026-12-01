import { useMemo, useState } from "react";
import { useFileContent } from "../workbench";
import "./inline-artifact.css";

/**
 * P2-7「学习这份资料」卡片（计划 20261130-cy §4.4）。
 *
 * 用户把资料拖进会话后，Agent 走 upup 的 L0→L2（`industry_reference_ingest` →
 * `industry_reference_profile` → `industry_pattern_build`），把结构画像与候选清单
 * 写成一份 `<name>.learning.json` 旁路文件；本卡片把它渲染成：
 * - 识别出的报告类型与内容块覆盖；
 * - 新发现的块 / 指标 / 规则候选，逐条接受 / 拒绝；
 * - 抽出的图表数据草稿条数（数字本身不在卡片里，只给条数）。
 *
 * 卡片不含资料正文与个人信息：upup 在摄取时已剥离邮箱、学号与手机号。
 * 接受 / 拒绝通过 `onAskFix` 回给 Agent 执行（真正的晋升仍走 L4 门禁与用户确认）。
 */

/** 候选变更：与 upup `PatternProposal` 同形。 */
export interface LearningProposal {
  id: string;
  kind: "rule" | "kpi-metric" | "deck-order" | "content-block";
  summary: string;
  check: string;
  evidence?: { docId: string; page?: number }[];
}

export interface LearningSummary {
  schemaVersion: 1;
  /** 资料 id（无个人信息）。 */
  docId?: string;
  /** 识别出的报告类型：industry / company / full / private-company / policy / lecture。 */
  reportType?: string;
  /** 页数与正文页数。 */
  pageCount?: number;
  contentPages?: number;
  /** 资料覆盖的内容块 id。 */
  blocks?: string[];
  /** 候选清单。 */
  proposals?: LearningProposal[];
  /** 抽出的图表草稿条数（只给条数，不给数值）。 */
  draftPoints?: number;
  chartCount?: number;
  /** 脱敏计数。 */
  redactions?: { emails?: number; studentIds?: number; phones?: number };
}

const REPORT_TYPE_LABELS: Readonly<Record<string, string>> = {
  industry: "产业报告", company: "企业报告", full: "产业 + 企业",
  "private-company": "未上市企业", policy: "区域政策建议", lecture: "讲义",
};

const KIND_LABELS: Readonly<Record<LearningProposal["kind"], string>> = {
  rule: "评审规则", "kpi-metric": "指标候选", "deck-order": "页序模板", "content-block": "内容块",
};

const str = (value: unknown, max = 400): string => (typeof value === "string" ? value.slice(0, max) : "");
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/** 解析学习卡 JSON；不是学习卡格式时返回 null。 */
export function parseLearningSummary(text: string | null | undefined): LearningSummary | null {
  if (!text) return null;
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  const value = rec(raw);
  if (value.schemaVersion !== 1) return null;
  const proposals = arr(value.proposals).flatMap((entry): LearningProposal[] => {
    const item = rec(entry);
    const id = str(item.id, 200);
    const kind = str(item.kind, 40);
    if (!id || !(kind in KIND_LABELS)) return [];
    return [{
      id, kind: kind as LearningProposal["kind"],
      summary: str(item.summary, 300),
      check: str(item.check, 600),
      evidence: arr(item.evidence).flatMap((ref) => {
        const r = rec(ref);
        const docId = str(r.docId, 120);
        if (!docId) return [];
        const page = typeof r.page === "number" && Number.isFinite(r.page) ? r.page : undefined;
        return [{ docId, ...(page !== undefined ? { page } : {}) }];
      }),
    }];
  });
  return {
    schemaVersion: 1,
    ...(str(value.docId, 120) ? { docId: str(value.docId, 120) } : {}),
    ...(str(value.reportType, 40) ? { reportType: str(value.reportType, 40) } : {}),
    ...(typeof value.pageCount === "number" && Number.isFinite(value.pageCount) ? { pageCount: value.pageCount } : {}),
    ...(typeof value.contentPages === "number" && Number.isFinite(value.contentPages) ? { contentPages: value.contentPages } : {}),
    blocks: arr(value.blocks).map((id) => str(id, 8)).filter((id) => /^B\d{1,2}$/.test(id)),
    proposals,
    ...(typeof value.draftPoints === "number" && Number.isFinite(value.draftPoints) ? { draftPoints: value.draftPoints } : {}),
    ...(typeof value.chartCount === "number" && Number.isFinite(value.chartCount) ? { chartCount: value.chartCount } : {}),
    redactions: rec(value.redactions),
  };
}

/** 学习卡文件名约定：`<name>.learning.json`。 */
export function isLearningArtifact(path: string): boolean {
  return /\.learning\.json$/i.test(path);
}

export interface ReferenceLearningCardProps {
  path: string;
  version: number;
  /** 把接受 / 拒绝的决定回给 Agent（走对话，不直接改文件）。 */
  onDecide?: (message: string) => void;
}

export function ReferenceLearningCard({ path, version, onDecide }: ReferenceLearningCardProps) {
  const loaded = useFileContent(path, "json", version);
  const summary = useMemo(() => parseLearningSummary(loaded?.text), [loaded?.text]);
  const [accepted, setAccepted] = useState<readonly string[]>([]);
  const [rejected, setRejected] = useState<readonly string[]>([]);
  if (!summary) {
    return <div className="inline-learning inline-learning--empty">这份资料的学习卡还没解析出来（需要 `schemaVersion: 1` 的 JSON）。</div>;
  }
  const decide = (id: string, ok: boolean) => {
    const proposal = summary.proposals?.find((entry) => entry.id === id);
    if (!proposal) return;
    const next = ok
      ? { accepted: [...new Set([...accepted, id])], rejected: rejected.filter((entry) => entry !== id) }
      : { accepted: accepted.filter((entry) => entry !== id), rejected: [...new Set([...rejected, id])] };
    setAccepted(next.accepted);
    setRejected(next.rejected);
    onDecide?.(`${ok ? "接受" : "拒绝"}候选「${proposal.summary}」（${proposal.id}）。${ok ? "请把它交给 industry_pattern_promote 走门禁，门禁通过后再让我确认是否写盘。" : "请不要把它写进范式库或 rubric。"}`);
  };
  const decided = (id: string) => (accepted.includes(id) ? "accepted" : rejected.includes(id) ? "rejected" : null);

  return (
    <div className="inline-learning" data-testid="inline-learning">
      <div className="inline-learning__head">
        <span className="inline-learning__title">{summary.docId ? `学习资料：${summary.docId}` : "学习资料"}</span>
        {summary.reportType && <span className="inline-learning__type">{REPORT_TYPE_LABELS[summary.reportType] ?? summary.reportType}</span>}
      </div>
      <div className="inline-learning__stats">
        {summary.pageCount !== undefined && <span className="inline-learning__stat">{summary.pageCount} 页</span>}
        {summary.contentPages !== undefined && <span className="inline-learning__stat">正文 {summary.contentPages} 页</span>}
        {summary.blocks && <span className="inline-learning__stat">内容块 {summary.blocks.length} 类</span>}
        {summary.chartCount !== undefined && <span className="inline-learning__stat">原生图表 {summary.chartCount} 个</span>}
        {summary.draftPoints !== undefined && <span className="inline-learning__stat">数据草稿 {summary.draftPoints} 条</span>}
      </div>
      {summary.blocks && summary.blocks.length > 0 && (
        <div className="inline-learning__blocks" aria-label="内容块覆盖">
          {summary.blocks.map((block) => <span key={block} className="inline-learning__block">{block}</span>)}
        </div>
      )}
      {summary.proposals && summary.proposals.length > 0 && (
        <ul className="inline-learning__proposals">
          {summary.proposals.map((proposal) => {
            const state = decided(proposal.id);
            const evidence = (proposal.evidence ?? []).slice(0, 3).map((ref) => `${ref.docId}${ref.page !== undefined ? ` 第 ${ref.page} 页` : ""}`).join("、");
            return (
              <li key={proposal.id} className={`inline-learning__proposal inline-learning__proposal--${state ?? "pending"}`}>
                <div className="inline-learning__proposal-head">
                  <span className="inline-learning__kind">{KIND_LABELS[proposal.kind]}</span>
                  <span className="inline-learning__summary">{proposal.summary}</span>
                </div>
                <div className="inline-learning__check">{proposal.check}</div>
                {evidence && <div className="inline-learning__evidence">依据：{evidence}</div>}
                <div className="inline-learning__actions">
                  <button type="button" className="inline-learning__btn inline-learning__btn--accept" aria-pressed={state === "accepted"} onClick={() => decide(proposal.id, true)}>接受</button>
                  <button type="button" className="inline-learning__btn inline-learning__btn--reject" aria-pressed={state === "rejected"} onClick={() => decide(proposal.id, false)}>拒绝</button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {summary.redactions && (summary.redactions.emails || summary.redactions.studentIds || summary.redactions.phones) ? (
        <p className="inline-learning__note">
          {`摄取时已隐去个人信息：邮箱 ${summary.redactions.emails ?? 0} 处、学号 ${summary.redactions.studentIds ?? 0} 处、手机号 ${summary.redactions.phones ?? 0} 处。`}
        </p>
      ) : null}
    </div>
  );
}
