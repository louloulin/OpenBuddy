import type { ComputerHistoryStep } from '@openbuddy/protocol/computer-use';

/**
 * 电脑操控的执行历史（20261208 BD-3，与 BrowserHistory 同构）。
 *
 * 每条记录一次模型动作：只记目标应用、成功与否和输入长度，不落输入内容；
 * 截图带缩略图。每个会话各自最多保留 100 条，最新在前（A 会话不会把 B 挤掉）。
 * 抽成独立类是为了让 computer-use-service 保持在 600 行内。
 */
const MAX_STEPS_PER_SESSION = 100;
const MAX_ERROR_LENGTH = 200;

export interface ComputerHistoryStepInput {
  sessionId: string;
  command: string;
  app?: string;
  ok: boolean;
  error?: string;
  textLength?: number;
  image?: string;
  imageOmitted?: boolean;
}

export class ComputerHistory {
  private readonly steps: ComputerHistoryStep[] = [];

  recordStep(input: ComputerHistoryStepInput): void {
    this.push({
      at: Date.now(),
      sessionId: input.sessionId,
      command: input.command,
      ...(input.app !== undefined ? { app: input.app } : {}),
      ok: input.ok,
      ...(input.error !== undefined ? { error: input.error.slice(0, MAX_ERROR_LENGTH) } : {}),
      ...(input.textLength !== undefined ? { textLength: input.textLength } : {}),
      ...(input.image !== undefined ? { image: input.image } : {}),
      ...(input.imageOmitted === true ? { imageOmitted: true } : {}),
    });
  }

  list(sessionId?: string): ComputerHistoryStep[] {
    return sessionId ? this.steps.filter((step) => step.sessionId === sessionId) : this.steps.slice();
  }

  /** 会话被删除时清空它的全部历史步骤，避免删除后仍能回看记录。 */
  forgetSession(sessionId: string): void {
    for (let i = this.steps.length - 1; i >= 0; i--) {
      if (this.steps[i]!.sessionId === sessionId) this.steps.splice(i, 1);
    }
  }

  private push(step: ComputerHistoryStep): void {
    // 界面只展示最近一张截图；新图进来时丢掉同会话旧图，避免主进程常驻上百 MB base64。
    if (step.image !== undefined) {
      for (const existing of this.steps) if (existing.sessionId === step.sessionId) delete existing.image;
    }
    this.steps.unshift(step);
    // 每个会话独立限量：只裁剪本会话最旧的步骤，保留其它会话的尾巴。
    let excess = 0;
    for (const existing of this.steps) if (existing.sessionId === step.sessionId) excess += 1;
    excess -= MAX_STEPS_PER_SESSION;
    for (let i = this.steps.length - 1; i >= 0 && excess > 0; i--) {
      if (this.steps[i]!.sessionId !== step.sessionId) continue;
      this.steps.splice(i, 1);
      excess -= 1;
    }
  }
}
