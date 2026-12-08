import { basename } from 'node:path';
import type { BrowserBackend, BrowserHistoryStep, BrowserUseInput, BrowserUseResult } from '@openbuddy/protocol/browser-use';
import { parseBrowserRef } from '@openbuddy/protocol/browser-use';

/**
 * 浏览器执行历史（20261206 UI-2，BR-4/BR-7 复用）。
 *
 * 逐步记录 navigate / snapshot / act / screenshot / stop / download；填写内容只记长度，
 * 截图带缩略图；每个会话各自最多保留 100 条，最新在前（A 会话不会把 B 挤掉）。
 * 抽成独立类是为了让 browser-service 保持在 600 行内。
 */
export interface TabMeta {
  url?: string;
  title?: string;
}

const MAX_STEPS_PER_SESSION = 100;

export class BrowserHistory {
  private readonly steps: BrowserHistoryStep[] = [];
  private readonly metaById = new Map<number, TabMeta>();

  /** 记住标签页的地址 / 标题，后续历史条目带上。 */
  setMeta(tabId: number, meta: TabMeta): void {
    this.metaById.set(tabId, meta);
  }

  meta(tabId: number): TabMeta | undefined {
    return this.metaById.get(tabId);
  }

  /** 标签页释放 / 关闭后丢弃其地址标题，避免同一 tabId 复用把旧会话元数据带给新会话。 */
  forgetTab(tabId: number): void {
    this.metaById.delete(tabId);
  }

  /** 一次模型动作的结果；`backend` 是实际执行（或因策略等待）的后端。 */
  recordStep(input: BrowserUseInput, sessionId: string, result: BrowserUseResult, backend: BrowserBackend): void {
    const text = result.content.find((item) => item.type === 'text');
    const image = result.content.find((item) => item.type === 'image');
    const ref = input.ref ? parseBrowserRef(input.ref) : undefined;
    const tabId = input.tabId ?? ref?.tabId;
    const meta = tabId === undefined ? undefined : this.metaById.get(tabId);
    const isTextAction = input.command === 'act' && (input.action === 'fill' || input.action === 'clip');
    this.push({
      at: Date.now(),
      sessionId,
      command: input.command,
      backend,
      action: input.command === 'act' ? input.action : undefined,
      tabId,
      url: input.command === 'navigate' ? input.url : meta?.url,
      title: meta?.title,
      ok: !result.isError,
      error: result.isError && text?.type === 'text' ? text.text.slice(0, 200) : undefined,
      // 填写内容一律不落库 / 不落界面，只记长度。
      textLength: isTextAction ? (input.value ?? '').length : undefined,
      image: image?.type === 'image' ? `data:${image.mimeType};base64,${image.data.slice(0, 600_000)}` : undefined,
    });
  }

  /** 用户在页面 / 弹窗点「停止」：租约已由调用方释放。 */
  recordUserStop(sessionId: string, tabId: number, backend: BrowserBackend): void {
    const meta = this.metaById.get(tabId);
    this.push({
      at: Date.now(),
      sessionId,
      command: 'stop',
      backend,
      action: 'user-stop',
      tabId,
      url: meta?.url,
      title: meta?.title,
      ok: true,
    });
  }

  /** 受控标签页触发的下载落地。 */
  recordDownload(input: { sessionId: string; tabId?: number; url?: string; path: string; managed: boolean; backend: BrowserBackend }): void {
    this.push({
      at: Date.now(),
      sessionId: input.sessionId,
      command: 'download',
      backend: input.backend,
      action: input.managed ? 'managed' : 'saved',
      tabId: input.tabId,
      url: input.url,
      title: input.path ? basename(input.path) : undefined,
      ok: true,
    });
  }

  list(sessionId?: string): BrowserHistoryStep[] {
    return sessionId ? this.steps.filter((step) => step.sessionId === sessionId) : this.steps.slice();
  }

  /** 会话被删除时清空它的全部历史步骤（标签页 meta 由调用方在释放租约时清理）。 */
  forgetSession(sessionId: string): void {
    for (let i = this.steps.length - 1; i >= 0; i--) {
      if (this.steps[i].sessionId === sessionId) this.steps.splice(i, 1);
    }
  }

  private push(step: BrowserHistoryStep): void {
    this.steps.unshift(step);
    // 每个会话独立限量：只裁剪本会话最旧的步骤，保留其它会话的尾巴。
    let excess = 0;
    for (const existing of this.steps) if (existing.sessionId === step.sessionId) excess += 1;
    excess -= MAX_STEPS_PER_SESSION;
    for (let i = this.steps.length - 1; i >= 0 && excess > 0; i--) {
      if (this.steps[i].sessionId !== step.sessionId) continue;
      this.steps.splice(i, 1);
      excess -= 1;
    }
  }
}
