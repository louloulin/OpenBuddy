/**
 * 知识源注册表（20261206 KB-1）。
 *
 * 从渲染层搬到服务层：原来 `apps/web/src/features/library/knowledge-base.ts` 里的 provider
 * 注册表住在渲染进程，引擎与手机端都用不上；现在它是宿主侧的一份，命令层对外暴露。
 *
 * provider 无关：本地文件夹、网盘、文档库都可以注册。索引状态（已索引文件数 / 最近重建时间）
 * 由注册表维护，重建失败不影响其它 provider。
 */

import type { KnowledgeSourceEntry, KnowledgeSourceStats } from "@openbuddy/protocol/knowledge";

export type { KnowledgeSourceEntry, KnowledgeSourceStats };

/** 知识源 provider 接口（任意实现：本地文件夹、网盘、文档库）。 */
export interface KbProvider {
  id: string;
  /** 显示名。 */
  label: string;
  /** 是否可用（未授权 / 未配置返回 false）。 */
  isEnabled(): boolean;
  /** 列出条目（可带 query 过滤；source 可缺省，由 searchKb 填充）。允许 async。 */
  list(query?: string): KnowledgeSourceEntry[] | Promise<KnowledgeSourceEntry[]>;
  /** 重建索引 / 刷新缓存。返回新的条目数（可选）。 */
  rebuild?(): Promise<number | void>;
  /** 查询当前索引覆盖范围。 */
  getStats?(): KnowledgeSourceStats | Promise<KnowledgeSourceStats>;
}

/** 知识源注册表（宿主侧一份，命令层对外暴露）。 */
export class KnowledgeSourceRegistry {
  private providers: KbProvider[] = [];
  private readonly statsById = new Map<string, KnowledgeSourceStats>();

  /** 注册一个知识源（按 id 去重）。 */
  register(provider: KbProvider): void {
    if (this.providers.some((p) => p.id === provider.id)) return;
    this.providers.push(provider);
  }

  /** 注销一个知识源。返回是否实际移除了。 */
  unregister(id: string): boolean {
    const before = this.providers.length;
    this.providers = this.providers.filter((p) => p.id !== id);
    const removed = this.providers.length < before;
    if (removed) this.statsById.delete(id);
    return removed;
  }

  /** 清空（测试用）。 */
  reset(): void {
    this.providers = [];
    this.statsById.clear();
  }

  /** 记录索引状态（重建 / 首次扫描后调用）。 */
  recordIndexStats(id: string, fileCount: number | undefined, ts: number = Date.now()): void {
    this.statsById.set(id, { fileCount, lastRebuiltAt: ts });
  }

  /** 取一个 provider 的索引状态（未记录返回 {}）。 */
  getIndexStats(id: string): KnowledgeSourceStats {
    return this.statsById.get(id) ?? {};
  }

  /** 已启用 provider 的索引状态（id → stats）。 */
  getAllIndexStats(): Record<string, KnowledgeSourceStats> {
    const out: Record<string, KnowledgeSourceStats> = {};
    for (const provider of this.providers) {
      if (!provider.isEnabled()) continue;
      const stats = this.statsById.get(provider.id);
      if (stats) out[provider.id] = stats;
    }
    return out;
  }

  /** 列出已启用 provider 的 id + label。 */
  listProviders(): Array<{ id: string; label: string }> {
    return this.providers.filter((p) => p.isEnabled()).map((p) => ({ id: p.id, label: p.label }));
  }

  /** 列出已启用 provider + 索引状态。 */
  async listProvidersWithStats(): Promise<Array<{ id: string; label: string; stats: KnowledgeSourceStats }>> {
    const out: Array<{ id: string; label: string; stats: KnowledgeSourceStats }> = [];
    for (const p of this.providers) {
      if (!p.isEnabled()) continue;
      let stats = this.getIndexStats(p.id);
      if (p.getStats) {
        try {
          stats = { ...stats, ...(await p.getStats()) };
        } catch {
          /* provider 故障不影响其它 */
        }
      }
      out.push({ id: p.id, label: p.label, stats });
    }
    return out;
  }

  /**
   * 重建已启用 provider 的索引。返回每个 provider 重建后的条目数。
   *
   * `allow` 用于访问控制（KB-3）：只重建已授权的知识源，被撤销的源不扫描。
   */
  async rebuildAll(allow?: (id: string) => boolean): Promise<Array<{ id: string; count: number | undefined }>> {
    const out: Array<{ id: string; count: number | undefined }> = [];
    for (const p of this.providers) {
      if (!p.isEnabled() || !p.rebuild) continue;
      if (allow && !allow(p.id)) continue;
      try {
        const count = await p.rebuild();
        const c = typeof count === "number" ? count : undefined;
        out.push({ id: p.id, count: c });
        this.recordIndexStats(p.id, c);
      } catch {
        /* provider 重建失败不影响其它 */
      }
    }
    return out;
  }

  /**
   * 跨启用 provider 搜索（每条带 source 标识），按 provider 顺序返回。
   *
   * `allow` 用于访问控制（KB-3）：未授权 / 已撤销的源不参与检索。
   */
  async search(query: string, allow?: (id: string) => boolean): Promise<KnowledgeSourceEntry[]> {
    const out: KnowledgeSourceEntry[] = [];
    for (const p of this.providers) {
      if (!p.isEnabled()) continue;
      if (allow && !allow(p.id)) continue;
      try {
        const list = await p.list(query);
        for (const e of list) out.push({ ...e, source: e.source || p.id });
      } catch {
        /* provider 故障不影响其它 */
      }
    }
    return out;
  }

  /** 统计：启用 provider 数 + 条目总数。 */
  async stats(): Promise<{ providers: number; entries: number }> {
    const enabled = this.providers.filter((p) => p.isEnabled());
    let entries = 0;
    for (const p of enabled) {
      try {
        entries += (await p.list()).length;
      } catch {
        /* noop */
      }
    }
    return { providers: enabled.length, entries };
  }
}
