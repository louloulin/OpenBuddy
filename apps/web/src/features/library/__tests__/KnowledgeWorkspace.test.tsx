/**
 * Obsidian 式知识库工作区（20261206 KB-6）。
 *
 * 覆盖：未选库的引导页、选库后的三栏、文件树打开笔记、双链反链面板、
 * 编辑自动保存与外部改动冲突提示。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

type Doc = {
  path: string;
  fileName: string;
  title: string;
  content: string;
  body: string;
  frontMatter: string;
  meta: Record<string, unknown>;
  tags: string[];
  links: Array<{ target: string; alias?: string; heading?: string; embed: boolean; line: number }>;
  headings: Array<{ level: number; text: string; line: number }>;
  aliases: string[];
  hash: string;
  bytes: number;
  updatedAt: string;
};

const DOC: Doc = {
  path: "研报/茅台",
  fileName: "茅台.md",
  title: "贵州茅台年报",
  content: "# 贵州茅台年报\n\n渠道库存降至 1.5 个月。见 [[渠道纪要]]。",
  body: "# 贵州茅台年报\n\n渠道库存降至 1.5 个月。见 [[渠道纪要]]。",
  frontMatter: "",
  meta: { ticker: "600519.SH" },
  tags: ["白酒"],
  links: [{ target: "渠道纪要", embed: false, line: 3 }],
  headings: [{ level: 1, text: "贵州茅台年报", line: 1 }],
  aliases: [],
  hash: "hash123",
  bytes: 100,
  updatedAt: "2026-12-06T00:00:00.000Z",
};

const knowledgeLibraryStatus = vi.fn(async (): Promise<{
  root?: string;
  exists: boolean;
  name?: string;
  notes: number;
  dirs: number;
  unresolvedLinks: number;
  mounted?: string;
}> => ({
  root: "/Users/me/Vault",
  exists: true,
  name: "Vault",
  notes: 2,
  dirs: 1,
  unresolvedLinks: 0,
  mounted: "folder:/Users/me/Vault",
}));
const knowledgeLibrarySetRoot = vi.fn(async (_path?: string) => ({
  root: "/Users/me/Vault",
  exists: true,
  name: "Vault",
  notes: 2,
  dirs: 1,
  unresolvedLinks: 0,
}));
const knowledgeLibraryTree = vi.fn(async (_?: string) => [
  {
    type: "dir" as const,
    name: "研报",
    path: "研报",
    children: [
      { type: "note" as const, name: "茅台.md", path: "研报/茅台", title: "贵州茅台年报", tags: ["白酒"] },
    ],
  },
  { type: "note" as const, name: "渠道纪要.md", path: "渠道纪要", title: "渠道纪要", tags: [] },
]);
const knowledgeLibraryRead = vi.fn(async (_path?: string) => DOC);
const knowledgeLibraryWrite = vi.fn(async (_path?: string, _content?: string, _hash?: string) => ({
  path: DOC.path,
  hash: "hash456",
  updatedAt: DOC.updatedAt,
}));
const knowledgeLibraryBacklinks = vi.fn(async (_path?: string) => [
  { from: "渠道纪要", title: "渠道纪要", line: 3, context: "库存降至 1.5 个月" },
]);
const knowledgeLibraryOutgoing = vi.fn(async (_path?: string) => [
  { target: "渠道纪要", raw: "[[渠道纪要]]", line: 3, resolved: "渠道纪要" },
]);
const knowledgeLibrarySearch = vi.fn(async (_query?: string, _limit?: number) => [
  { path: "研报/茅台", title: "贵州茅台年报", snippet: "渠道库存降至 1.5 个月", score: 1, headingPath: "贵州茅台年报" },
]);
const knowledgeLibraryCreate = vi.fn(async (_path?: string, _content?: string) => ({ path: "新笔记", hash: "h", updatedAt: "" }));
const knowledgeLibraryRemove = vi.fn(async (_path?: string) => true);
const knowledgeLibraryMove = vi.fn(async (_from?: string, _to?: string) => ({ path: "x", hash: "h", updatedAt: "" }));
const knowledgeLibraryImportLegacy = vi.fn(async (_folder?: string) => ({ imported: ["a"], skipped: [], folder: "OpenBuddy 导入" }));

vi.mock("@openbuddy/client/agent-client", () => ({
  knowledgeLibraryStatus: () => knowledgeLibraryStatus(),
  knowledgeLibrarySetRoot: (path: string) => knowledgeLibrarySetRoot(path),
  knowledgeLibraryClearRoot: async () => ({ exists: false, notes: 0, dirs: 0, unresolvedLinks: 0 }),
  knowledgeLibraryTree: () => knowledgeLibraryTree(),
  knowledgeLibraryRead: (path: string) => knowledgeLibraryRead(path),
  knowledgeLibraryWrite: (path: string, content: string, hash?: string) =>
    knowledgeLibraryWrite(path, content, hash),
  knowledgeLibraryCreate: (path: string, content?: string) => knowledgeLibraryCreate(path, content),
  knowledgeLibraryRemove: (path: string) => knowledgeLibraryRemove(path),
  knowledgeLibraryMove: (from: string, to: string) => knowledgeLibraryMove(from, to),
  knowledgeLibraryBacklinks: (path: string) => knowledgeLibraryBacklinks(path),
  knowledgeLibraryOutgoing: (path: string) => knowledgeLibraryOutgoing(path),
  knowledgeLibrarySearch: (query: string, limit?: number) => knowledgeLibrarySearch(query, limit),
  knowledgeLibraryImportLegacy: (folder?: string) => knowledgeLibraryImportLegacy(folder),
  // UI-3：对话面板默认不渲染（右栏默认大纲），但模块导入时要能拿到这个导出。
  knowledgeAssistant: async () => ({ sessionId: "assistant" }),
}));

vi.mock("@openbuddy/client", () => ({
  hasPreloadBridge: () => false,
  openDialog: async () => null,
}));

// 抽屉里的资料舱与访问控制不参与本用例。
vi.mock("../KnowledgeVaultPanel", () => ({ KnowledgeVaultPanel: () => null }));
vi.mock("../KnowledgeAccessPanel", () => ({ KnowledgeAccessPanel: () => null }));

import { KnowledgeWorkspace } from "../KnowledgeWorkspace";

describe("KnowledgeWorkspace（Obsidian 式知识库）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    knowledgeLibraryStatus.mockResolvedValue({
      root: "/Users/me/Vault",
      exists: true,
      name: "Vault",
      notes: 2,
      dirs: 1,
      unresolvedLinks: 0,
      mounted: "folder:/Users/me/Vault",
    });
    knowledgeLibraryTree.mockResolvedValue([
      {
        type: "dir" as const,
        name: "研报",
        path: "研报",
        children: [
          { type: "note" as const, name: "茅台.md", path: "研报/茅台", title: "贵州茅台年报", tags: ["白酒"] },
        ],
      },
      { type: "note" as const, name: "渠道纪要.md", path: "渠道纪要", title: "渠道纪要", tags: [] },
    ]);
    knowledgeLibraryRead.mockResolvedValue(DOC);
    knowledgeLibraryWrite.mockResolvedValue({ path: DOC.path, hash: "hash456", updatedAt: DOC.updatedAt });
  });

  it("未选库时显示引导页", async () => {
    knowledgeLibraryStatus.mockResolvedValue({
      root: undefined,
      exists: false,
      name: undefined,
      notes: 0,
      dirs: 0,
      unresolvedLinks: 0,
      mounted: undefined,
    });
    render(<KnowledgeWorkspace />);
    expect(await screen.findByText("选择你的知识库文件夹")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "选择文件夹" })).toBeInTheDocument();
  });

  it("选库后显示三栏：文件树 / 编辑器 / 大纲反链", async () => {
    render(<KnowledgeWorkspace />);
    expect(await screen.findByRole("tree")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "笔记" })).toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "大纲、链接与对话" })).toBeInTheDocument();
    expect(screen.getByText("Vault")).toBeInTheDocument();
  });

  it("点击树里的笔记打开编辑器，并显示反链与出链", async () => {
    render(<KnowledgeWorkspace />);
    fireEvent.click(await screen.findByRole("treeitem", { name: /贵州茅台年报/ }));
    await waitFor(() => expect(knowledgeLibraryRead).toHaveBeenCalledWith("研报/茅台"));
    expect(await screen.findByRole("textbox", { name: "Markdown 编辑器" })).toHaveValue(DOC.content);
    // 反链面板。
    expect(await screen.findByText("反向链接 · 1")).toBeInTheDocument();
    expect(screen.getByText("出链 · 1")).toBeInTheDocument();
    // 属性（front matter）。
    expect(screen.getByText("属性")).toBeInTheDocument();
    expect(screen.getByText("600519.SH")).toBeInTheDocument();
  });

  it("编辑后自动保存（带原哈希）", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<KnowledgeWorkspace />);
      fireEvent.click(await screen.findByRole("treeitem", { name: /贵州茅台年报/ }));
      const editor = await screen.findByRole("textbox", { name: "Markdown 编辑器" });
      fireEvent.change(editor, { target: { value: "# 改过了" } });
      await vi.advanceTimersByTimeAsync(1000);
      await waitFor(() =>
        expect(knowledgeLibraryWrite).toHaveBeenCalledWith("研报/茅台", "# 改过了", "hash123"),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("外部改动导致冲突时给出提示而不是静默覆盖", async () => {
    knowledgeLibraryWrite.mockResolvedValue({
      path: DOC.path,
      hash: "other",
      updatedAt: DOC.updatedAt,
      conflict: { path: DOC.path, expectedHash: "hash123", actualHash: "other", currentContent: "# 磁盘版本" },
    } as never);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<KnowledgeWorkspace />);
      fireEvent.click(await screen.findByRole("treeitem", { name: /贵州茅台年报/ }));
      const editor = await screen.findByRole("textbox", { name: "Markdown 编辑器" });
      fireEvent.change(editor, { target: { value: "# 我的版本" } });
      await vi.advanceTimersByTimeAsync(1000);
      expect(await screen.findByRole("alert")).toHaveTextContent("外部被改过");
      expect(screen.getByRole("button", { name: "载入磁盘版本" })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("库内搜索能列出命中", async () => {
    render(<KnowledgeWorkspace />);
    fireEvent.change(await screen.findByRole("searchbox", { name: "搜索库内笔记" }), {
      target: { value: "渠道库存" },
    });
    expect(await screen.findByText("渠道库存降至 1.5 个月")).toBeInTheDocument();
    await waitFor(() => expect(knowledgeLibrarySearch).toHaveBeenCalledWith("渠道库存", 20));
  });

  it("命中结果打开笔记并定位高亮命中小节（引用回溯）", async () => {
    render(<KnowledgeWorkspace />);
    fireEvent.change(await screen.findByRole("searchbox", { name: "搜索库内笔记" }), {
      target: { value: "渠道库存" },
    });
    const snippet = await screen.findByText("渠道库存降至 1.5 个月");
    fireEvent.click(snippet.closest("button")!);
    await waitFor(() => expect(knowledgeLibraryRead).toHaveBeenCalledWith("研报/茅台"));
    const heading = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-heading="贵州茅台年报"]');
      expect(el).toBeTruthy();
      return el!;
    });
    expect(heading.classList.contains("kbw__hit-flash")).toBe(true);
  });

  it("大纲点击在预览里定位并高亮对应标题", async () => {
    render(<KnowledgeWorkspace />);
    fireEvent.click(await screen.findByRole("treeitem", { name: /贵州茅台年报/ }));
    await screen.findByRole("textbox", { name: "Markdown 编辑器" });
    fireEvent.click(screen.getByRole("button", { name: "预览" }));
    const outline = document.querySelector<HTMLElement>(".kbw__heading");
    expect(outline).toBeTruthy();
    fireEvent.click(outline!);
    await waitFor(() => {
      const heading = document.querySelector<HTMLElement>('[data-heading="贵州茅台年报"]');
      expect(heading?.classList.contains("kbw__hit-flash")).toBe(true);
    });
  });

  it("切换视图：编辑 / 分栏 / 预览", async () => {
    render(<KnowledgeWorkspace />);
    fireEvent.click(await screen.findByRole("treeitem", { name: /贵州茅台年报/ }));
    await screen.findByRole("textbox", { name: "Markdown 编辑器" });
    fireEvent.click(screen.getByRole("button", { name: "预览" }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Markdown 编辑器" })).toBeNull());
    // 预览里 [[双链]] 渲染成可点链接。
    expect(await screen.findByRole("link", { name: "渠道纪要" })).toBeInTheDocument();
  });
});

describe("KnowledgeWorkspace 三栏宽度（KB-6 计划项）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    knowledgeLibraryStatus.mockResolvedValue({
      root: "/Users/me/Vault",
      exists: true,
      name: "Vault",
      notes: 1,
      dirs: 0,
      unresolvedLinks: 0,
      mounted: "folder:/Users/me/Vault",
    });
    knowledgeLibraryTree.mockResolvedValue([
      { type: "note" as const, name: "a.md", path: "a", title: "A", tags: [] },
    ]);
  });

  it("默认三栏宽度固定，并提供拖拽把手", async () => {
    render(<KnowledgeWorkspace />);
    await screen.findByRole("tree");
    expect(screen.getByRole("separator", { name: "调整文件树宽度" })).toBeInTheDocument();
    expect(screen.getByRole("separator", { name: "调整大纲栏宽度" })).toBeInTheDocument();
  });

  it("记住栏宽（写入本地存储）", async () => {
    window.localStorage.setItem("openbuddy.knowledge.layout", JSON.stringify({ left: 300, right: 320 }));
    render(<KnowledgeWorkspace />);
    await screen.findByRole("tree");
    const body = document.querySelector<HTMLElement>(".kbw__body");
    expect(body?.style.gridTemplateColumns).toContain("300px");
    expect(body?.style.gridTemplateColumns).toContain("320px");
  });
});
