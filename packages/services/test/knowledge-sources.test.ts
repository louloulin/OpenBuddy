import { describe, it, expect, beforeEach, vi } from "vitest";
import { KnowledgeSourceRegistry, type KbProvider } from "../src/knowledge/sources";

/** 每个用例一份注册表（宿主侧一份，这里按用例隔离）。 */
let registry: KnowledgeSourceRegistry;

/** 共享 provider 工厂(模块作用域,供所有 describe 使用)。 */
const provider = (
  id: string,
  entries: Array<{ id: string; title: string; snippet?: string }>,
  enabled = true,
  label?: string,
): KbProvider => ({
  id,
  label: label ?? id,
  isEnabled: () => enabled,
  list: (q) =>
    q ? entries.filter((e) => e.title.includes(q) || e.snippet?.includes(q)) : entries,
});

describe("知识源注册表（KB-1 搬到服务层）", () => {
  beforeEach(() => {
    registry = new KnowledgeSourceRegistry();
  });

  it("注册后可列出(仅启用)", () => {
    registry.register(provider("local", [], true, "本地文件夹"));
    registry.register(provider("cloud", [], false, "云端"));
    expect(registry.listProviders()).toEqual([{ id: "local", label: "本地文件夹" }]);
  });

  it("同 id 不重复注册", () => {
    registry.register(provider("a", []));
    registry.register(provider("a", [{ id: "x", title: "X" }]));
    expect(registry.listProviders()).toHaveLength(1);
  });

  it("unregister 按 id 移除并返回 true", () => {
    registry.register(provider("a", []));
    registry.register(provider("b", []));
    expect(registry.unregister("a")).toBe(true);
    expect(registry.listProviders().map((s) => s.id)).toEqual(["b"]);
  });

  it("unregister 不存在的 id 返回 false", () => {
    registry.register(provider("a", []));
    expect(registry.unregister("nope")).toBe(false);
    expect(registry.listProviders()).toHaveLength(1);
  });

  it("rebuildAllKbProviders 调用每个启用 provider 的 rebuild,返回条目数", async () => {
    const rebuildA = vi.fn(async () => 3);
    const rebuildB = vi.fn(async () => 1);
    registry.register({
      id: "a",
      label: "A",
      isEnabled: () => true,
      list: () => [],
      rebuild: rebuildA,
    });
    registry.register({
      id: "b",
      label: "B",
      isEnabled: () => true,
      list: () => [],
      rebuild: rebuildB,
    });
    // 无 rebuild 能力的 provider 不计入。
    registry.register({ id: "c", label: "C", isEnabled: () => true, list: () => [] });
    // 未启用的 provider 跳过。
    registry.register({
      id: "d",
      label: "D",
      isEnabled: () => false,
      list: () => [],
      rebuild: vi.fn(),
    });
    const res = await registry.rebuildAll();
    expect(res).toEqual([
      { id: "a", count: 3 },
      { id: "b", count: 1 },
    ]);
    expect(rebuildA).toHaveBeenCalledTimes(1);
    expect(rebuildB).toHaveBeenCalledTimes(1);
  });

  it("rebuildAllKbProviders 无可重建 provider 返回空数组", async () => {
    registry.register(provider("a", []));
    expect(await registry.rebuildAll()).toEqual([]);
  });

  it("rebuildAllKbProviders 记录索引状态(getIndexStats 可查)", async () => {
    registry.register({
      id: "a",
      label: "A",
      isEnabled: () => true,
      list: () => [],
      rebuild: async () => 7,
    });
    await registry.rebuildAll();
    const stats = registry.getIndexStats("a");
    expect(stats.fileCount).toBe(7);
    expect(typeof stats.lastRebuiltAt).toBe("number");
  });
});

describe("索引状态(recordIndexStats / getIndexStats / getAllIndexStats)", () => {
  beforeEach(() => {
    registry = new KnowledgeSourceRegistry();
  });

  it("recordIndexStats / getIndexStats 读写", () => {
    registry.recordIndexStats("a", 5);
    expect(registry.getIndexStats("a")).toEqual({ fileCount: 5, lastRebuiltAt: expect.any(Number) });
  });

  it("getIndexStats 未记录返回空对象", () => {
    expect(registry.getIndexStats("nope")).toEqual({});
  });

  it("getAllIndexStats 只返回已启用 provider", () => {
    registry.register(provider("a", []));
    registry.register(provider("b", [], false));
    registry.recordIndexStats("a", 3);
    registry.recordIndexStats("b", 9);
    const all = registry.getAllIndexStats();
    expect(all.a.fileCount).toBe(3);
    expect(all.b).toBeUndefined(); // b 未启用,不计入
  });

  it("unregister 清除该 provider 的索引状态", () => {
    registry.register(provider("a", []));
    registry.recordIndexStats("a", 2);
    registry.unregister("a");
    expect(registry.getIndexStats("a")).toEqual({});
  });

  it("reset 清空索引状态", () => {
    registry.register(provider("a", []));
    registry.recordIndexStats("a", 2);
    registry.reset();
    expect(registry.getIndexStats("a")).toEqual({});
    expect(registry.getAllIndexStats()).toEqual({});
  });
});

describe("listKbProvidersWithStats", () => {
  beforeEach(() => {
    registry = new KnowledgeSourceRegistry();
  });

  it("聚合 provider 的 getStats + registry stats", async () => {
    registry.register({
      id: "a",
      label: "A",
      isEnabled: () => true,
      list: () => [],
      getStats: async () => ({ fileCount: 4, lastRebuiltAt: 100 }),
    });
    const list = await registry.listProvidersWithStats();
    expect(list).toHaveLength(1);
    expect(list[0].stats.fileCount).toBe(4);
    expect(list[0].stats.lastRebuiltAt).toBe(100);
  });

  it("无 getStats 的 provider 用 registry 记录(可能为空)", async () => {
    registry.register(provider("a", []));
    registry.recordIndexStats("a", 6);
    const list = await registry.listProvidersWithStats();
    expect(list[0].stats.fileCount).toBe(6);
  });

  it("未启用 provider 不计入", async () => {
    registry.register(provider("a", [], false));
    expect(await registry.listProvidersWithStats()).toEqual([]);
  });
});

describe("search / stats", () => {
  beforeEach(() => {
    registry = new KnowledgeSourceRegistry();
  });

  it("searchKb 跨启用 provider 聚合,带 source 标识", async () => {
    registry.register(provider("local", [{ id: "1", title: "笔记A", snippet: "内容" }]));
    registry.register(provider("docs", [{ id: "2", title: "文档B" }]));
    const r = await registry.search("");
    expect(r).toHaveLength(2);
    expect(r.map((e) => e.source)).toEqual(["local", "docs"]);
  });

  it("searchKb 带 query 过滤", async () => {
    registry.register(
      provider("local", [
        { id: "1", title: "React 笔记" },
        { id: "2", title: "Vue 笔记" },
      ]),
    );
    expect((await registry.search("React")).map((e) => e.title)).toEqual(["React 笔记"]);
  });

  it("provider 抛错不影响其它 provider", async () => {
    registry.register({
      id: "bad",
      label: "bad",
      isEnabled: () => true,
      list: () => {
        throw new Error("boom");
      },
    });
    registry.register(provider("good", [{ id: "1", title: "OK" }]));
    expect((await registry.search("")).map((e) => e.title)).toEqual(["OK"]);
  });

  it("kbStats 统计启用 provider 数 + 条目数", async () => {
    registry.register(provider("a", [{ id: "1", title: "x" }, { id: "2", title: "y" }]));
    registry.register(provider("b", [{ id: "3", title: "z" }], false));
    const s = await registry.stats();
    expect(s.providers).toBe(1);
    expect(s.entries).toBe(2);
  });

  it("reset 清空", async () => {
    registry.register(provider("a", []));
    registry.reset();
    expect(registry.listProviders()).toEqual([]);
    expect(await registry.stats()).toEqual({ providers: 0, entries: 0 });
  });
});
