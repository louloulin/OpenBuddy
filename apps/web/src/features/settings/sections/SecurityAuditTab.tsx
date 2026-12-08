import { useCallback, useEffect, useMemo, useState } from "react";
import { Download, ScrollText, ShieldAlert, ShieldCheck } from "@/shared/icons/lucide";
import {
  permissionPending,
  questionPending,
  securityAuditList,
  securityAuditVerify,
  type AuditEvent,
  type AuditVerifyResult,
  type PendingPermission,
  type PendingQuestion,
} from "@openbuddy/client/api/approvals";
import { useLocale } from "@/shared/i18n";

/**
 * 安全审计日志 (G2-5 / §5.4 #1 / §5.4 #5)：工具调用、权限决策、策略变更的流水。
 *
 * 数据来自主进程按天分段的 JSONL（OpenBuddy 数据目录下的 `security/audit/YYYY-MM-DD.jsonl`），
 * 每行带 sha256 哈希链字段。这里只读不写；顶部展示链校验结果。
 *
 * §5.4 #5（对标 Muse）：左栏「已完成」是审计流水，右栏「计划执行」实时轮询
 * `permission_pending` / `question_pending`，展示仍在等待用户确认的工具调用与问答，
 * 让读者同时看到「做了什么」和「准备做什么 / 卡在哪」。
 */
type Filter = "all" | "deny" | "policy" | "resolve" | "injection";

interface PlannedAction {
  id: string;
  source: "permission" | "question";
  kind: string;
  title: string;
  sessionId?: string;
}

const ACTION_LABEL: Record<string, string> = {
  "tool-allow": "security.audit.action.allow",
  "tool-deny": "security.audit.action.deny",
  "tool-ask": "security.audit.action.ask",
  "tool-resolve": "security.audit.action.resolve",
  "policy-deny": "security.audit.action.policy",
  "policy-change": "security.audit.action.change",
  "skill-review": "security.audit.action.skill",
  "tool-content-blocked": "security.audit.action.injection",
  "tool-content-allowed": "security.audit.action.injectionAllowed",
};

export function SecurityAuditTab() {
  const { t } = useLocale();
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [verification, setVerification] = useState<AuditVerifyResult | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [planned, setPlanned] = useState<PlannedAction[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setEvents(await securityAuditList(200));
      setError(null);
    } catch (e) {
      setError(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setLoading(false);
    }
  }, []);

  /** 右栏「计划执行」：仍在等待用户确认的权限请求与问答，3s 轮询保持实时。 */
  const loadPlanned = useCallback(async () => {
    const [permissions, questions] = await Promise.allSettled([permissionPending(), questionPending()]);
    const next: PlannedAction[] = [];
    if (permissions.status === "fulfilled") {
      for (const item of permissions.value as PendingPermission[]) {
        next.push({
          id: item.requestId,
          source: "permission",
          kind: item.toolKind ?? item.title ?? "tool",
          title: item.title ?? item.toolKind ?? "",
          sessionId: item.sessionId,
        });
      }
    }
    if (questions.status === "fulfilled") {
      for (const item of questions.value as PendingQuestion[]) {
        next.push({
          id: item.requestId,
          source: "question",
          kind: item.kind ?? "question",
          title: item.title ?? "",
          sessionId: item.sessionId,
        });
      }
    }
    setPlanned(next);
  }, []);

  const runVerify = useCallback(async () => {
    setVerifying(true);
    try {
      setVerification(await securityAuditVerify());
      setVerifyError(null);
    } catch (e) {
      setVerifyError(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setVerifying(false);
    }
  }, []);

  useEffect(() => {
    void load();
    void runVerify();
    void loadPlanned();
    const timer = window.setInterval(() => { void loadPlanned(); }, 3000);
    return () => { window.clearInterval(timer); };
  }, [load, runVerify, loadPlanned]);

  const shown = useMemo(() => {
    if (filter === "all") return events;
    if (filter === "deny") return events.filter((event) => event.action === "tool-deny");
    if (filter === "policy") return events.filter((event) => event.action === "policy-deny" || event.action === "policy-change");
    if (filter === "injection") return events.filter((event) => event.action === "tool-content-blocked" || event.action === "tool-content-allowed");
    return events.filter((event) => event.action === "tool-resolve" || event.action === "tool-allow");
  }, [events, filter]);

  const injectionBlocked = useMemo(
    () => events.filter((event) => event.action === "tool-content-blocked").length,
    [events],
  );

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(shown, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "openbuddy-security-audit.json";
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="sec-card">
      <div className="sec-card__head">
        <div className="sec-card__title">
          <ScrollText size={15} />
          <span>{t("security.audit.title")}</span>
        </div>
        <div className="sec-card__hint">{t("security.audit.hint")}</div>
      </div>
      <div
        className={"sec-audit__chain" + (verification ? (verification.ok ? " is-ok" : " is-bad") : "")}
        role="status"
        aria-live="polite"
      >
        <span className="sec-audit__chain-icon">
          {verification && !verification.ok ? <ShieldAlert size={14} /> : <ShieldCheck size={14} />}
        </span>
        <span className="sec-audit__chain-text">
          {verifyError
            ? t("security.audit.chain.error", { message: verifyError })
            : !verification
              ? t("security.audit.chain.checking")
              : verification.ok
                ? t("security.audit.chain.ok", {
                    records: verification.records,
                    files: verification.files.length,
                    days: verification.retentionDays,
                  })
                : t("security.audit.chain.broken", {
                    file: verification.brokenAt?.file ?? "",
                    line: verification.brokenAt?.line ?? 0,
                    reason: verification.brokenAt?.reason ?? "",
                  })}
        </span>
        <button type="button" className="sec-btn" disabled={verifying} onClick={() => void runVerify()}>
          {verifying ? t("security.audit.chain.verifying") : t("security.audit.chain.verify")}
        </button>
      </div>
      {error && <div className="sec-error">{error}</div>}
      <div className="sec-muted">
        {injectionBlocked > 0
          ? t("security.audit.injectionSummary", { count: injectionBlocked })
          : t("security.audit.injectionNone")}
      </div>
      <div className="sec-add">
        <select value={filter} onChange={(e) => setFilter(e.target.value as Filter)} aria-label={t("security.audit.filter")}>
          <option value="all">{t("security.audit.filter.all")}</option>
          <option value="deny">{t("security.audit.filter.deny")}</option>
          <option value="policy">{t("security.audit.filter.policy")}</option>
          <option value="resolve">{t("security.audit.filter.resolve")}</option>
          <option value="injection">{t("security.audit.filter.injection")}</option>
        </select>
        <button type="button" className="sec-btn" onClick={() => { void load(); void loadPlanned(); }}>
          {t("security.audit.refresh")}
        </button>
        <button type="button" className="sec-btn sec-btn--ink" disabled={shown.length === 0} onClick={exportJson}>
          <Download size={14} /> {t("security.audit.export")}
        </button>
      </div>
      <div className="sec-audit-board">
        <section className="sec-audit-col" aria-label={t("security.audit.board.completed")}>
          <header className="sec-audit-col__head">
            <span>{t("security.audit.board.completed")}</span>
            <span className="sec-audit-col__count">{shown.length}</span>
          </header>
          {loading ? (
            <div className="sec-muted">{t("security.loading")}</div>
          ) : shown.length === 0 ? (
            <div className="sec-muted">{t("security.audit.empty")}</div>
          ) : (
            <div className="sec-audit">
              {shown.map((event, index) => (
                <div className="sec-audit__row" key={`${event.ts}-${index}`}>
                  <span className="sec-audit__time">{event.ts.replace("T", " ").slice(0, 19)}</span>
                  <span className={"sec-badge sec-badge--" + (event.action.includes("deny") ? "high" : event.action.includes("policy") ? "medium" : "low")}>
                    {t(ACTION_LABEL[event.action] ?? "security.audit.action.other")}
                  </span>
                  <span className="sec-audit__tool">{event.tool ?? "—"}</span>
                  <span className="sec-audit__target">{event.target ?? event.reason ?? ""}</span>
                </div>
              ))}
            </div>
          )}
        </section>
        <section className="sec-audit-col" aria-label={t("security.audit.board.planned")}>
          <header className="sec-audit-col__head">
            <span>{t("security.audit.board.planned")}</span>
            <span className="sec-audit-col__count">{planned.length}</span>
          </header>
          {planned.length === 0 ? (
            <div className="sec-muted">{t("security.audit.board.plannedEmpty")}</div>
          ) : (
            <div className="sec-audit">
              {planned.map((action) => (
                <div className="sec-plan-item" key={`${action.source}-${action.id}`}>
                  <span className="sec-plan-item__kind">{action.kind}</span>
                  <span className="sec-plan-item__title" title={action.title}>{action.title}</span>
                  {action.sessionId && <span className="sec-plan-item__session">{action.sessionId.slice(0, 8)}</span>}
                  <span className="sec-badge sec-badge--medium">{t("security.audit.board.pending")}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
      <p className="sec-footnote">{t("security.audit.note")}</p>
    </div>
  );
}
