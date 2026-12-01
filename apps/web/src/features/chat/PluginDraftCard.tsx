import { memo, useState } from "react";
import { PluginsIcon } from "@openbuddy/ui/icon/icons/index";
import { pluginsAction, pluginsInspect, type PluginScanFinding } from "@openbuddy/client/agent-client";
import type { ToolCallView } from "@/features/chat/state/session-store";
import { appConfirm } from "@/shared/ui/AppDialog";
import { InstallGateCard, findingsFromBlockedError, isBlockedError } from "../experts/plugins/InstallGateCard";
import "./plugin-draft-card.css";

/** 插件草稿卡数据：`ob_plugin_validate` / `ob_plugin_try` 的 `details.draft`（engine/builtin/plugin-creator.ts `draftCardOf`）。 */
export interface PluginDraft {
  path: string;
  name: string;
  id?: string;
  version?: string;
  description?: string;
  parts: { skills: string[]; agents: string[]; commands: string[]; connectors: string[]; hookCount: number; extensions: string[] };
  needsTrust: boolean;
  validation: { ok: boolean; errors: string[]; warnings: string[] };
  trial?: { status: "done" | "failed" | "cancelled"; summary: string; error?: string; ms: number };
}

export const PLUGIN_DRAFT_TOOLS = ["ob_plugin_validate", "ob_plugin_try"] as const;

/** 插件工作室入口 (B2-6，studio 约定)：工作室监听此事件打开草稿。 */
export const PLUGIN_STUDIO_EVENT = "openbuddy:plugin-studio";

function isDraft(value: unknown): value is PluginDraft {
  const d = value as PluginDraft | undefined;
  return !!d && typeof d.path === "string" && !!d.path && typeof d.name === "string" && !!d.parts && !!d.validation;
}

/**
 * 一轮里最后一张草稿卡：同一草稿以最后一次校验为准，并带上本轮最近一次试跑的摘要
 * （试跑结果自身也带 validation，所以只有试跑时也能出卡）。
 */
export function pluginDraftOf(toolCalls: ToolCallView[]): { toolCallId: string; draft: PluginDraft } | null {
  let latest: { toolCallId: string; draft: PluginDraft } | null = null;
  const trials = new Map<string, PluginDraft["trial"]>();
  for (const tc of toolCalls) {
    if (!(PLUGIN_DRAFT_TOOLS as readonly string[]).includes(tc.kind) || tc.status !== "completed") continue;
    const draft = (tc.details as { draft?: unknown } | undefined)?.draft;
    if (!isDraft(draft)) continue;
    if (draft.trial) trials.set(draft.path, draft.trial);
    latest = { toolCallId: tc.toolCallId, draft };
  }
  if (!latest) return null;
  const trial = latest.draft.trial ?? trials.get(latest.draft.path);
  return { toolCallId: latest.toolCallId, draft: trial ? { ...latest.draft, trial } : latest.draft };
}

/** 组成部分的一行文案（空的部分不显示）。 */
export function draftPartsText(parts: PluginDraft["parts"]): string[] {
  return [
    parts.skills.length ? `技能 ${parts.skills.join("、")}` : "",
    parts.agents.length ? `专家 ${parts.agents.join("、")}` : "",
    parts.commands.length ? `命令 ${parts.commands.map((c) => `/${c}`).join("、")}` : "",
    parts.connectors.length ? `连接器 ${parts.connectors.join("、")}` : "",
    parts.hookCount ? `钩子 ${parts.hookCount} 个` : "",
    parts.extensions.length ? `扩展 ${parts.extensions.length} 个` : "",
  ].filter(Boolean);
}

/** 权限说明：可执行部分（连接器 / 钩子 / 扩展）安装后默认不信任。 */
export function draftPermissionText(draft: PluginDraft): string {
  if (!draft.needsTrust) return "只含技能、专家和命令，不运行本机程序";
  const exec = [
    draft.parts.connectors.length ? "连接器" : "",
    draft.parts.hookCount ? "钩子" : "",
    draft.parts.extensions.length ? "扩展" : "",
  ].filter(Boolean);
  return `含可执行部分（${exec.join("、") || "连接器"}），安装后需在插件页点「信任」才会运行`;
}

const TRIAL_LABEL: Record<NonNullable<PluginDraft["trial"]>["status"], string> = { done: "试跑完成", failed: "试跑失败", cancelled: "试跑未完成" };

/**
 * AI2UI 插件草稿卡 (20261130-buddy §7.3 / B2-4)：名称、组成部分、权限、校验结果、试跑摘要，
 * 按钮「安装 / 继续修改 / 试跑 / 打包」。安装必须用户确认 (§7.4)：先走安装门禁预检，
 * 有命中出 InstallGateCard，否则弹确认框，确认后才调 `plugins_action install`（草稿目录路径）。
 */
export const PluginDraftCard = memo(function PluginDraftCard({
  draft,
  onSendPrompt,
  onToast,
}: {
  draft: PluginDraft;
  onSendPrompt?: (text: string) => void;
  onToast?: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [installed, setInstalled] = useState(false);
  const [gate, setGate] = useState<PluginScanFinding[] | null>(null);
  const parts = draftPartsText(draft.parts);
  const { validation, trial } = draft;

  const doInstall = async (allowRisky: boolean) => {
    setBusy(true);
    try {
      await pluginsAction(undefined, { type: "install", path: draft.path, allowRisky });
      setGate(null);
      setInstalled(true);
      onToast?.(draft.needsTrust ? `已安装「${draft.name}」，可执行部分需在插件页信任后才会运行` : `已安装「${draft.name}」`);
    } catch (error) {
      if (isBlockedError(error)) setGate(findingsFromBlockedError(error));
      else onToast?.(`安装失败：${String(error).replace(/^Error:\s*/, "")}`);
    } finally {
      setBusy(false);
    }
  };

  const install = async () => {
    if (busy) return;
    try {
      const { findings } = await pluginsInspect(draft.path);
      if (findings?.length) { setGate(findings); return; }
    } catch {
      // 预检不可用：宿主安装时仍会过门禁。
    }
    const ok = await appConfirm({
      title: `安装「${draft.name}」？`,
      message: [parts.length ? `包含：${parts.join("；")}` : "", `权限：${draftPermissionText(draft)}`].filter(Boolean).join("\n"),
      confirmLabel: "安装",
    });
    if (ok) await doInstall(false);
  };

  const edit = () => {
    window.dispatchEvent(new CustomEvent(PLUGIN_STUDIO_EVENT, { detail: { draft: draft.path } }));
  };

  return (
    <section className="plugin-draft" aria-label={`插件草稿 ${draft.name}`} data-draft-path={draft.path}>
      <header className="plugin-draft__head">
        <span className="plugin-draft__icon" aria-hidden><PluginsIcon size="sm" /></span>
        <div className="plugin-draft__title">
          <strong>{draft.name}</strong>
          <span className="plugin-draft__meta">{draft.version ? `草稿 · ${draft.version}` : "草稿"}</span>
        </div>
        <span className={"plugin-draft__badge" + (validation.ok ? " plugin-draft__badge--ok" : " plugin-draft__badge--err")}>
          {validation.ok ? "校验通过" : `${validation.errors.length} 个问题`}
        </span>
      </header>
      {draft.description && <p className="plugin-draft__desc">{draft.description}</p>}
      <dl className="plugin-draft__rows">
        <dt>组成部分</dt>
        <dd>{parts.length ? parts.join("；") : "暂无组成部分"}</dd>
        <dt>权限</dt>
        <dd>{draftPermissionText(draft)}</dd>
        <dt>校验结果</dt>
        <dd>
          {validation.ok ? (validation.warnings.length ? `通过，${validation.warnings.length} 条提醒` : "通过") : "未通过"}
          {(validation.errors.length > 0 || validation.warnings.length > 0) && (
            <ul className="plugin-draft__issues">
              {validation.errors.slice(0, 3).map((issue, i) => <li key={`e${i}`} className="plugin-draft__issue--err">{issue}</li>)}
              {validation.warnings.slice(0, 2).map((issue, i) => <li key={`w${i}`}>{issue}</li>)}
            </ul>
          )}
        </dd>
        <dt>试跑</dt>
        <dd>
          {trial ? (
            <>
              <span>{TRIAL_LABEL[trial.status]}{trial.error ? `：${trial.error}` : ""}</span>
              {trial.summary && <p className="plugin-draft__trial">{trial.summary}</p>}
            </>
          ) : "还没试跑"}
        </dd>
      </dl>
      {gate && (
        <InstallGateCard name={draft.name} findings={gate} busy={busy} onCancel={() => setGate(null)} onConfirm={(allowRisky) => void doInstall(allowRisky)} />
      )}
      <div className="plugin-draft__actions">
        <button type="button" className="plugin-draft__btn plugin-draft__btn--primary" disabled={busy || installed || !validation.ok} onClick={() => void install()}>
          {installed ? "已安装" : "安装"}
        </button>
        <button type="button" className="plugin-draft__btn" onClick={edit}>继续修改</button>
        <button type="button" className="plugin-draft__btn" disabled={!onSendPrompt} onClick={() => onSendPrompt?.(`用一个典型请求试跑插件草稿「${draft.name}」（${draft.path}），告诉我效果。`)}>
          试跑
        </button>
        <button type="button" className="plugin-draft__btn" disabled={!onSendPrompt || !validation.ok} onClick={() => onSendPrompt?.(`把插件草稿「${draft.name}」（${draft.path}）打包成 zip。`)}>
          打包
        </button>
      </div>
    </section>
  );
});
