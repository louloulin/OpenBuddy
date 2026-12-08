/**
 * CDP target / frame 的稳定数值映射（20261207 BR-3）。
 *
 * 模型只看到数字 tabId / frameId（引用 `t<tab>.f<frame>.r<ref>`），
 * 字符串 targetId / frameId 留在后端内部。映射一旦分配就保持稳定，
 * 直到标签页或 frame 被明确移除；这样租约与快照引用不会因为重新枚举而漂移。
 */

/** CDP targetId → 稳定数字 tabId。 */
export class TabIdRegistry {
  private readonly byTarget = new Map<string, number>();
  private readonly byId = new Map<number, string>();
  private next = 1;

  idFor(targetId: string): number {
    const existing = this.byTarget.get(targetId);
    if (existing !== undefined) return existing;
    const id = this.next++;
    this.byTarget.set(targetId, id);
    this.byId.set(id, targetId);
    return id;
  }

  targetFor(tabId: number): string | undefined {
    return this.byId.get(tabId);
  }

  peek(targetId: string): number | undefined {
    return this.byTarget.get(targetId);
  }

  forget(tabId: number): void {
    const targetId = this.byId.get(tabId);
    if (targetId === undefined) return;
    this.byId.delete(tabId);
    this.byTarget.delete(targetId);
  }

  entries(): Array<{ tabId: number; targetId: string }> {
    return [...this.byId.entries()].map(([tabId, targetId]) => ({ tabId, targetId }));
  }
}

/**
 * 单个标签页内的 frame 映射：主文档固定为 0，子 frame 从 1 递增。
 * Chrome 的 frameId 会随导航变化；旧映射保留，新 frame 分配新数字，
 * 已失效的数字在 `toCdp` 仍能取回旧 id，由调用方用 frame tree 校验。
 */
export class FrameIdRegistry {
  private rootId: string | undefined;
  private readonly byCdp = new Map<string, number>();
  private readonly byNum = new Map<number, string>();
  private next = 1;

  bindRoot(cdpFrameId: string): number {
    this.rootId = cdpFrameId;
    this.byCdp.set(cdpFrameId, 0);
    this.byNum.set(0, cdpFrameId);
    return 0;
  }

  root(): string | undefined {
    return this.rootId;
  }

  /** 主文档返回 0；子 frame 保持已有编号或分配下一个。 */
  toNumeric(cdpFrameId: string): number {
    if (this.rootId !== undefined && cdpFrameId === this.rootId) return 0;
    const existing = this.byCdp.get(cdpFrameId);
    if (existing !== undefined) return existing;
    const id = this.next++;
    this.byCdp.set(cdpFrameId, id);
    this.byNum.set(id, cdpFrameId);
    return id;
  }

  toCdp(frameId: number): string | undefined {
    if (frameId === 0) return this.rootId;
    return this.byNum.get(frameId);
  }
}
