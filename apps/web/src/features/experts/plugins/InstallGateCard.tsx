import { useMemo, useState } from "react";
import { ShieldAlertIcon, ShieldCheckIcon } from "@openbuddy/ui/icon/icons/index";
import type { PluginScanFinding } from "@openbuddy/client/agent-client";
import "./plugins.css";

/** A `plugin_blocked` install error (services/plugins/service.ts): the gate refused without allowRisky. */
export function isBlockedError(error: unknown): boolean {
  return /plugin_blocked|安装门禁拦截/.test(String(error));
}

/**
 * Findings recovered from a `plugin_blocked` message (`安装门禁拦截 N 处高危内容：file:line rule；…`),
 * used when the source cannot be inspected beforehand (git 市场源). At most the first three are listed.
 */
export function findingsFromBlockedError(error: unknown): PluginScanFinding[] {
  const text = String(error);
  const list = text.split(/高危内容[:：]/)[1] ?? "";
  return list
    .split(/[；;]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const m = /^(.+?):(\d+)\s+(.+)$/.exec(part);
      return m
        ? { file: m[1], line: Number(m[2]), rule: m[3], severity: "block" as const, excerpt: "" }
        : { file: "", line: 0, rule: part, severity: "block" as const, excerpt: "" };
    });
}

const keyOf = (f: PluginScanFinding, i: number) => `${f.file}:${f.line}:${f.rule}:${i}`;

/**
 * 安全检测结果卡 (20261130-buddy B1-7 / §7.5)：安装前的门禁结果。
 * `block` 级每一项都要勾选确认后，「仍然安装」才可点（调用方据此传 allowRisky）；`warn` 级只提示。
 */
export function InstallGateCard({ name, findings, busy, onConfirm, onCancel }: {
  name: string;
  findings: PluginScanFinding[];
  busy?: boolean;
  /** `allowRisky` is true when the card had block-level findings the user confirmed. */
  onConfirm: (allowRisky: boolean) => void;
  onCancel: () => void;
}) {
  const blocks = useMemo(() => findings.filter((f) => f.severity === "block"), [findings]);
  const warns = useMemo(() => findings.filter((f) => f.severity !== "block"), [findings]);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const allChecked = blocks.every((f, i) => checked.has(keyOf(f, i)));
  const toggle = (k: string) => setChecked((prev) => {
    const next = new Set(prev);
    if (next.has(k)) next.delete(k); else next.add(k);
    return next;
  });
  const risky = blocks.length > 0;

  return (
    <section className={`gate-card${risky ? " gate-card--block" : ""}`} aria-label="安全检测结果">
      <div className="gate-card-head">
        {risky || warns.length ? <ShieldAlertIcon size="md" /> : <ShieldCheckIcon size="md" />}
        <span>
          {risky
            ? `「${name}」含 ${blocks.length} 处高风险内容`
            : warns.length
              ? `「${name}」有 ${warns.length} 处需要留意`
              : `「${name}」未发现风险`}
        </span>
      </div>
      {risky && <p className="gate-card-sub">逐项确认你了解这些操作的后果后才能继续安装。</p>}
      {blocks.length > 0 && (
        <ul className="gate-list" aria-label="高风险">
          {blocks.map((f, i) => {
            const k = keyOf(f, i);
            return (
              <li key={k} className="gate-item">
                <input type="checkbox" checked={checked.has(k)} onChange={() => toggle(k)}
                  aria-label={`确认 ${f.rule}${f.file ? `（${f.file}:${f.line}）` : ""}`} />
                <div className="gate-item-body">
                  <span className="gate-item-rule"><span className="pl-tag pl-tag--danger">高风险</span> {f.rule}</span>
                  {f.file && <span className="gate-item-loc">{f.file}:{f.line}</span>}
                  {f.excerpt && <code className="gate-item-excerpt">{f.excerpt}</code>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {warns.length > 0 && (
        <ul className="gate-list" aria-label="提示">
          {warns.map((f, i) => (
            <li key={keyOf(f, i)} className="gate-item">
              <div className="gate-item-body">
                <span className="gate-item-rule"><span className="pl-tag pl-tag--warn">提示</span> {f.rule}</span>
                {f.file && <span className="gate-item-loc">{f.file}:{f.line}</span>}
                {f.excerpt && <code className="gate-item-excerpt">{f.excerpt}</code>}
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="gate-actions">
        <button type="button" className="um-btn um-btn--grey" onClick={onCancel} disabled={busy}>取消</button>
        <button type="button" className="um-btn um-btn--primary" disabled={busy || (risky && !allChecked)}
          onClick={() => onConfirm(risky)}>
          {busy ? "安装中…" : risky ? "仍然安装" : "安装"}
        </button>
      </div>
    </section>
  );
}
