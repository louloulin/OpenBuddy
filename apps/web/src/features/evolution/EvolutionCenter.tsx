import { useCallback, useEffect, useState } from "react";
import {
  evolutionCandidateDecide,
  evolutionCandidatesList,
  evolutionDistillRun,
  evolutionHistoryList,
  evolutionRevert,
  evolutionSignalsList,
  type EvolutionCandidate,
  type EvolutionCandidateKind,
  type EvolutionCandidateStatus,
  type EvolutionHistoryItem,
  type EvolutionSignal,
} from "@openbuddy/client/agent-client";
import { useLocale } from "@/shared/i18n";
import "./evolution.css";

/**
 * 进化中心 (20261130-buddy B3-5)：四个页签按需加载——只有切到某页签才去拉它的数据。
 * 待确认 = 所有 pending 候选；经验 = 已采纳的 lesson；技能演进 = skill 候选；日志 = 进化记录 + 最近反馈。
 * 宿主没提供对应命令时包装返回 []，这里显示空状态。
 */
export type EvolutionTab = "pending" | "lessons" | "skills" | "log";
const TABS: EvolutionTab[] = ["pending", "lessons", "skills", "log"];

export function EvolutionCenter({
  initialTab = "pending",
  onOpenSettings,
  onToast,
}: {
  initialTab?: EvolutionTab;
  onOpenSettings?: () => void;
  onToast?: (message: string) => void;
}) {
  const { t } = useLocale();
  const [tab, setTab] = useState<EvolutionTab>(initialTab);
  // 访问过的页签保持挂载，切回来不重复请求。
  const [visited, setVisited] = useState<Set<EvolutionTab>>(() => new Set([initialTab]));
  // 立即整理后让各列表重新拉一次（次数作为 effect 依赖）。
  const [generation, setGeneration] = useState(0);
  const [distilling, setDistilling] = useState(false);
  const select = (next: EvolutionTab) => {
    setTab(next);
    setVisited((prev) => (prev.has(next) ? prev : new Set(prev).add(next)));
  };

  const distill = async () => {
    setDistilling(true);
    try {
      const result = await evolutionDistillRun({ windowDays: 2 });
      setVisited((prev) => new Set(prev).add("pending"));
      setTab("pending");
      setGeneration((g) => g + 1);
      onToast?.(t("evo.distillDone", { n: result.created }));
    } catch (e) {
      onToast?.(t("evo.failed", { error: errText(e) }));
    } finally {
      setDistilling(false);
    }
  };

  return (
    <div className="evo-center" data-testid="evolution-center">
      <header className="evo-center__head">
        <div>
          <h2 className="evo-center__title">{t("evo.title")}</h2>
          <p className="evo-center__desc">{t("evo.desc")}</p>
        </div>
        <div className="evo-center__head-actions">
          <button type="button" className="settings-btn" disabled={distilling} onClick={() => void distill()} data-testid="evolution-distill">
            {distilling ? t("evo.distilling") : t("evo.distill")}
          </button>
          {onOpenSettings && (
            <button type="button" className="settings-btn" onClick={onOpenSettings} data-testid="evolution-open-settings">
              {t("evo.openSettings")}
            </button>
          )}
        </div>
      </header>
      <div className="evo-center__tabs" role="tablist" aria-label={t("evo.title")}>
        {TABS.map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`evo-tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`evo-panel-${id}`}
            className={`evo-center__tab${tab === id ? " evo-center__tab--active" : ""}`}
            data-testid={`evolution-tab-${id}`}
            onClick={() => select(id)}
          >
            {t(`evo.tab.${id}`)}
          </button>
        ))}
      </div>
      {TABS.filter((id) => visited.has(id)).map((id) => (
        <div
          key={id}
          role="tabpanel"
          id={`evo-panel-${id}`}
          aria-labelledby={`evo-tab-${id}`}
          hidden={tab !== id}
          className="evo-center__panel"
          data-testid={`evolution-panel-${id}`}
        >
          {id === "pending" && <CandidateList filter={{ status: "pending" }} reloadKey={generation} empty={t("evo.empty.pending")} decidable onToast={onToast} />}
          {id === "lessons" && <CandidateList filter={{ kind: "lesson", status: "accepted" }} reloadKey={generation} empty={t("evo.empty.lessons")} onToast={onToast} />}
          {id === "skills" && <CandidateList filter={{ kind: "skill" }} reloadKey={generation} empty={t("evo.empty.skills")} decidable onToast={onToast} />}
          {id === "log" && <EvolutionLog reloadKey={generation} onToast={onToast} />}
        </div>
      ))}
    </div>
  );
}

const errText = (e: unknown) => String(e).replace(/^Error:\s*/, "");
const fmtTime = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
};

function CandidateList({
  filter,
  reloadKey,
  empty,
  decidable,
  onToast,
}: {
  filter: { kind?: EvolutionCandidateKind; status?: EvolutionCandidateStatus };
  reloadKey?: number;
  empty: string;
  decidable?: boolean;
  onToast?: (message: string) => void;
}) {
  const { t } = useLocale();
  const [items, setItems] = useState<EvolutionCandidate[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const { kind, status } = filter;

  useEffect(() => {
    let alive = true;
    void evolutionCandidatesList({ ...(kind ? { kind } : {}), ...(status ? { status } : {}) }).then((list) => {
      if (alive) setItems(list);
    });
    return () => {
      alive = false;
    };
  }, [kind, status, reloadKey]);

  const decide = async (item: EvolutionCandidate, decision: "accept" | "reject") => {
    setBusy(item.id);
    try {
      await evolutionCandidateDecide(item.id, decision);
      // 待确认列表只展示 pending：处理完立即移出，空态即时出现；其它列表保留并更新状态。
      setItems((prev) =>
        status === "pending"
          ? (prev ?? []).filter((it) => it.id !== item.id)
          : (prev ?? []).map((it) => (it.id === item.id ? { ...it, status: decision === "accept" ? "accepted" : "rejected" } : it)),
      );
      onToast?.(t("evo.decided"));
    } catch (e) {
      onToast?.(t("evo.failed", { error: errText(e) }));
    } finally {
      setBusy(null);
    }
  };

  if (items === null) return <p className="evo-center__empty">{t("evo.loading")}</p>;
  if (items.length === 0) return <p className="evo-center__empty" data-testid="evolution-empty">{empty}</p>;
  return (
    <ul className="evo-list">
      {items.map((item) => (
        <li key={item.id} className="evo-item" data-testid="evolution-item">
          <div className="evo-item__main">
            <div className="evo-item__title">
              <span className="evo-item__kind">{t(`evo.kind.${item.kind}`)}</span>
              {item.title}
            </div>
            {item.summary && <p className="evo-item__summary">{item.summary}</p>}
            {item.detail && (
              <details className="evo-item__detail">
                <summary>{item.source ?? fmtTime(item.createdAt)}</summary>
                <pre>{item.detail}</pre>
              </details>
            )}
          </div>
          {decidable && item.status === "pending" ? (
            <div className="evo-item__actions">
              <button type="button" className="settings-btn" disabled={busy === item.id} onClick={() => void decide(item, "reject")}>
                {t("evo.reject")}
              </button>
              <button type="button" className="settings-btn settings-btn--primary" disabled={busy === item.id} onClick={() => void decide(item, "accept")}>
                {t("evo.accept")}
              </button>
            </div>
          ) : (
            <span className="evo-item__meta">{fmtTime(item.createdAt)}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

const KNOWN_SIGNALS = new Set([
  "feedback", "regenerate", "edit_resend", "abort", "artifact_copied", "followup_clicked", "remember_request", "memory_reverted",
]);

function EvolutionLog({ reloadKey, onToast }: { reloadKey?: number; onToast?: (message: string) => void }) {
  const { t } = useLocale();
  const [history, setHistory] = useState<EvolutionHistoryItem[] | null>(null);
  const [signals, setSignals] = useState<EvolutionSignal[]>([]);
  const [reverted, setReverted] = useState<Set<string>>(() => new Set());

  const load = useCallback(async () => {
    const [list, recent] = await Promise.all([
      evolutionHistoryList(50),
      evolutionSignalsList({ days: 7 }).catch(() => [] as EvolutionSignal[]),
    ]);
    setHistory(list);
    setSignals((Array.isArray(recent) ? recent : []).filter((s) => s.kind !== "turn").slice(-20).reverse());
  }, []);

  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  const revert = async (item: EvolutionHistoryItem) => {
    try {
      await evolutionRevert(item.id);
      setReverted((prev) => new Set(prev).add(item.id));
      onToast?.(t("evo.reverted"));
    } catch (e) {
      onToast?.(t("evo.failed", { error: errText(e) }));
    }
  };

  if (history === null) return <p className="evo-center__empty">{t("evo.loading")}</p>;
  return (
    <div className="evo-log">
      {history.length === 0 ? (
        <p className="evo-center__empty" data-testid="evolution-empty">{t("evo.empty.log")}</p>
      ) : (
        <ul className="evo-list">
          {history.map((item) => (
            <li key={item.id} className="evo-item" data-testid="evolution-history-item">
              <div className="evo-item__main">
                <div className="evo-item__title">
                  <span className="evo-item__kind">{t(`evo.kind.${item.kind}`)}</span>
                  {item.title}
                </div>
                <span className="evo-item__meta">{item.action} · {fmtTime(item.at)}</span>
              </div>
              {item.revertible && (
                <button
                  type="button"
                  className="settings-btn"
                  disabled={reverted.has(item.id)}
                  onClick={() => void revert(item)}
                  data-testid="evolution-revert"
                >
                  {reverted.has(item.id) ? t("evo.reverted") : t("evo.revert")}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {signals.length > 0 && (
        <section className="evo-log__signals">
          <h3 className="evo-log__subtitle">{t("evo.signals")}</h3>
          <ul className="evo-list evo-list--compact">
            {signals.map((s, i) => (
              <li key={`${s.ts}-${i}`} className="evo-item evo-item--compact" data-testid="evolution-signal">
                <span>{t(`evo.signal.${KNOWN_SIGNALS.has(s.kind) ? s.kind : "other"}`)}{s.kind === "feedback" && s.value ? ` ${s.value === "up" ? "👍" : "👎"}` : ""}</span>
                <span className="evo-item__meta">{fmtTime(s.ts)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
