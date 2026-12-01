import { dirname } from "node:path";
import type { EvolutionCandidateKind, EvolutionCandidateStatus, EvolutionSignalInput } from "@openbuddy/protocol/evolution";
import { signalStore } from "@openbuddy/services/evolution/signals";
import { EvolutionCenter } from "@openbuddy/services/evolution/candidates";
import { collectDistillDrafts, distillState, markDistillRun } from "@openbuddy/services/evolution/distill";
import type { Handler, HostContext, HostModule } from "../module.js";

/**
 * `evolution` module (20261130-buddy B3-1 / B3-2 / B3-4–B3-7)：信号、画像与进化中心。
 *
 * - `evolution_signal_record`：渲染端的赞/踩（及原因）与隐式计数；未带 refs 时继承同一回合
 *   引擎写下的 `turn` 记录。payload 形状已由 `evolutionPayload` 校验。
 * - `evolution_signals_list`：按会话 / 回合读最近的信号（进化中心与测试用）。
 * - `memory_profile_get` / `memory_profile_save`：`<appData>/memory/profile.md` 与自动生效开关。
 * - `evolution_candidates_list` / `evolution_candidate_decide`：待确认 / 经验 / 技能演进候选。
 * - `evolution_history_list` / `evolution_revert`：进化日志与单条撤销（快照逐字节写回）。
 * - `evolution_distill_run`：手动触发一次夜间蒸馏（也给自动化调度器调用；错过补跑由它传入窗口）。
 */
const str = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

export function evolutionModule(ctx: HostContext): HostModule {
  const { engine } = ctx;
  const store = () => signalStore(dirname(ctx.settings.dir));
  // Built on first use: module factories must not touch the context (modules.test.ts).
  let center: EvolutionCenter | undefined;
  const evolution = () =>
    (center ??= new EvolutionCenter({
      appData: dirname(ctx.settings.dir),
      memory: engine.memory,
      plugins: () => ctx.plugins(),
    }));

  /**
   * 夜间蒸馏调度 (B3-4)：03:00 后每天一次，错过的在启动后第一次检查补跑。回调里才读上下文
   * （工厂阶段不碰 `ctx.settings`），`automationTickMs === 0` 时关闭（测试 / 无头），unref 不吊住进程。
   */
  let distillRunning = false;
  const distillIfDue = async () => {
    if (distillRunning) return;
    distillRunning = true;
    try {
      const appData = dirname(ctx.settings.dir);
      const now = new Date();
      const state = distillState(appData, now);
      if (!state.due) return;
      const drafts = await collectDistillDrafts({ appData, now, windowDays: state.catchUpDays });
      await evolution().addCandidates(drafts);
      markDistillRun(appData, now);
    } finally {
      distillRunning = false;
    }
  };
  if (ctx.options.automationTickMs !== 0) {
    // SAFETY: Node timeouts expose `unref`; the DOM build types them as number (same cast as automation.ts).
    const unref = (timer: ReturnType<typeof setTimeout>) => (timer as unknown as { unref?: () => void }).unref?.();
    unref(setTimeout(() => void distillIfDue().catch(() => undefined), 60_000));
    unref(setInterval(() => void distillIfDue().catch(() => undefined), 10 * 60_000));
  }

  const commands: Record<string, Handler> = {
    evolution_signal_record: (p) => store().record(p as unknown as EvolutionSignalInput),
    evolution_signals_list: (p) =>
      store().list({ sessionId: str(p.sessionId), turnId: str(p.turnId), days: typeof p.days === "number" ? p.days : undefined }),
    memory_profile_get: () => engine.memory.profile(),
    memory_profile_save: (p) =>
      engine.memory.saveProfile({
        ...(typeof p.content === "string" ? { content: p.content } : {}),
        ...(typeof p.enabled === "boolean" ? { enabled: p.enabled } : {}),
      }),
    evolution_candidates_list: (p) =>
      evolution().listCandidates({
        ...(str(p.kind) ? { kind: p.kind as EvolutionCandidateKind } : {}),
        ...(str(p.status) ? { status: p.status as EvolutionCandidateStatus } : {}),
      }),
    evolution_candidate_decide: (p) => evolution().decide(str(p.id)!, p.decision === "accept" ? "accept" : "reject"),
    evolution_history_list: (p) => evolution().listHistory(typeof p.limit === "number" ? p.limit : undefined),
    evolution_revert: (p) => evolution().revert(str(p.id)!),
    evolution_distill_run: async (p) => {
      const appData = dirname(ctx.settings.dir);
      const now = new Date();
      const state = distillState(appData, now);
      const drafts = await collectDistillDrafts({
        appData,
        now,
        windowDays: typeof p.windowDays === "number" ? p.windowDays : state.catchUpDays,
      });
      const created = await evolution().addCandidates(drafts);
      markDistillRun(appData, now);
      return { created: created.length, candidates: created };
    },
  };
  return { id: "evolution", commands };
}
