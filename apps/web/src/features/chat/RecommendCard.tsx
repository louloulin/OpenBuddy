import { memo, useEffect, useMemo, useState } from "react";
import { Sparkles } from "@/shared/icons/lucide";
import type { Recommendation } from "@openbuddy/protocol/discover";
import { recommendKey } from "@openbuddy/protocol/discover";
import { recommendDismiss } from "@openbuddy/client/api/discover";
import type { ToolCallView } from "@/features/chat/state/session-store";
import "./recommend-card.css";

export const RECOMMEND_TOOL = "ob_recommend";
/** 卡片超时自动收起 (20261130-buddy §8.6)：一次一张、可能多张，用户不点也不该一直占地方。 */
export const RECOMMEND_AUTO_COLLAPSE_MS = 60_000;

/** 一轮里最后一次 `ob_recommend` 的推荐列表（只取最近的，避免同一轮重复出卡）。 */
export function recommendationsOf(toolCalls: ToolCallView[]): Recommendation[] {
  for (let i = toolCalls.length - 1; i >= 0; i -= 1) {
    const call = toolCalls[i]!;
    if (call.kind !== RECOMMEND_TOOL || call.status !== "completed") continue;
    const list = (call.details as { recommendations?: Recommendation[] } | undefined)?.recommendations;
    if (Array.isArray(list) && list.length) return list;
  }
  return [];
}

const ACTION_LABEL: Record<Recommendation["action"], string> = {
  switch: "切换",
  enable: "启用",
  use: "用它",
  connect: "去连接",
  reauth: "重新授权",
  make_plugin: "做成插件",
};

const KIND_LABEL: Record<Recommendation["kind"], string> = { app: "应用", connector: "连接器", skill: "技能", expert: "专家", plugin: "插件" };

/**
 * 对话中推荐卡 (20261130-buddy §8.6 / B2-8)：一次一张、可翻页、可「不再推荐」、超时收起。
 * 「不再推荐」写宿主设置（`recommend_dismiss`），`ob_recommend` 之后不再推同一项。
 */
export const RecommendCard = memo(function RecommendCard({
  recs,
  onInsertPrompt,
  onToast,
}: {
  recs: Recommendation[];
  onInsertPrompt?: (text: string) => void;
  onToast?: (message: string) => void;
}) {
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const [index, setIndex] = useState(0);
  const [collapsed, setCollapsed] = useState(false);
  const [busy, setBusy] = useState(false);

  const visible = useMemo(() => recs.filter((rec) => !dismissed.has(recommendKey(rec.kind, rec.id))), [recs, dismissed]);
  const current = visible.length ? Math.min(index, visible.length - 1) : 0;

  useEffect(() => {
    if (!visible.length || collapsed) return;
    const timer = setTimeout(() => setCollapsed(true), RECOMMEND_AUTO_COLLAPSE_MS);
    return () => clearTimeout(timer);
  }, [visible.length, collapsed]);

  useEffect(() => {
    if (index > current) setIndex(current);
  }, [index, current]);

  if (!visible.length || collapsed) return null;
  const rec = visible[current]!;

  const accept = () => {
    if (rec.prompt && onInsertPrompt) {
      onInsertPrompt(rec.prompt);
      onToast?.(`已把「${KIND_LABEL[rec.kind]}：${rec.name}」的建议放进输入框`);
      return;
    }
    onToast?.(
      rec.action === "connect"
        ? `到「专家·技能·连接器」里连接「${rec.name}」`
        : rec.action === "reauth"
          ? `「${rec.name}」的授权已失效，到连接器里重新授权`
          : `在插件页处理「${rec.name}」`,
    );
  };

  const dismiss = async () => {
    setBusy(true);
    const key = recommendKey(rec.kind, rec.id);
    // 先收起，写设置失败也不让同一张卡反复出现。
    setDismissed((prev) => new Set([...prev, key]));
    try {
      await recommendDismiss(rec.kind, rec.id);
      onToast?.(`不再推荐「${rec.name}」`);
    } catch (error) {
      onToast?.(`没能记住这个选择：${String(error).replace(/^Error:\s*/, "")}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="chat-rec" aria-label={`推荐${KIND_LABEL[rec.kind]} ${rec.name}`}>
      <span className="chat-rec__icon" aria-hidden><Sparkles size={16} /></span>
      <div className="chat-rec__text">
        <span className="chat-rec__kind">{KIND_LABEL[rec.kind]}</span>
        <strong className="chat-rec__name">{rec.name}</strong>
        {rec.description && <span className="chat-rec__desc">{rec.description}</span>}
        {rec.matched.length > 0 && <span className="chat-rec__why">与「{rec.matched.slice(0, 3).join("、")}」相关</span>}
      </div>
      <div className="chat-rec__actions">
        <button type="button" className="chat-rec__btn chat-rec__btn--primary" disabled={busy} onClick={accept}>
          {ACTION_LABEL[rec.action]}
        </button>
        <button type="button" className="chat-rec__btn chat-rec__btn--ghost" disabled={busy} onClick={() => void dismiss()}>
          不再推荐
        </button>
      </div>
      {visible.length > 1 && (
        <div className="chat-rec__pager">
          <button type="button" className="chat-rec__page" aria-label="上一条推荐" disabled={current <= 0} onClick={() => setIndex((value) => Math.max(0, value - 1))}>
            ‹
          </button>
          <span className="chat-rec__count">{current + 1} / {visible.length}</span>
          <button type="button" className="chat-rec__page" aria-label="下一条推荐" disabled={current >= visible.length - 1} onClick={() => setIndex((value) => Math.min(visible.length - 1, value + 1))}>
            ›
          </button>
        </div>
      )}
    </aside>
  );
});
