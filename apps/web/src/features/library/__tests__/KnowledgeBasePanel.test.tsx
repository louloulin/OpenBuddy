import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const openDialog = vi.fn();
vi.mock("@openbuddy/client", () => ({
  openDialog: (options?: unknown) => openDialog(options),
  hasPreloadBridge: () => true,
}));

// 知识源在宿主侧（KB-1），面板只经命令层访问。
const knowledgeSourcesList = vi.fn(async (_p?: unknown) => [] as Array<{ id: string; label: string; stats: { fileCount?: number; lastRebuiltAt?: number } }>);
const knowledgeSourcesAdd = vi.fn(async (_path?: string) => ({ id: "/my/notes", kind: "folder" as const, label: "notes", path: "/my/notes", addedAt: "" }));
const knowledgeSourcesRemove = vi.fn(async (_id?: string) => true);
const knowledgeSourcesRebuild = vi.fn(async (_p?: unknown) => [] as Array<{ id: string; count?: number }>);
const knowledgeSourcesSearch = vi.fn(async (_q?: string) => [] as Array<{ id: string; title: string; snippet?: string; source?: string; url?: string }>);
// KB-2：知识空间笔记检索（块级命中）。
const knowledgeSearch = vi.fn(async (_q?: string, _o?: unknown) => ({
  hits: [] as Array<{ chunkId: string; noteId: string; noteTitle: string; section: string; snippet: string; headingPath: string }>,
  mode: "fts" as const,
  candidates: 0,
  tookMs: 0,
}));
vi.mock("@openbuddy/client/agent-client", () => ({
  knowledgeSourcesList: () => knowledgeSourcesList(),
  knowledgeSourcesAdd: (path: string) => knowledgeSourcesAdd(path),
  knowledgeSourcesRemove: (id: string) => knowledgeSourcesRemove(id),
  knowledgeSourcesRebuild: () => knowledgeSourcesRebuild(),
  knowledgeSourcesSearch: (q: string) => knowledgeSourcesSearch(q),
  knowledgeSearch: (q: string, o?: unknown) => knowledgeSearch(q, o),
}));

import { KnowledgeBasePanel } from "../KnowledgeBasePanel";

describe("KnowledgeBasePanel（知识源在宿主侧）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    knowledgeSourcesList.mockResolvedValue([]);
    knowledgeSourcesAdd.mockResolvedValue({ id: "/my/notes", kind: "folder", label: "notes", path: "/my/notes", addedAt: "" });
    knowledgeSourcesRemove.mockResolvedValue(true);
    knowledgeSourcesRebuild.mockResolvedValue([]);
    knowledgeSourcesSearch.mockResolvedValue([]);
    knowledgeSearch.mockResolvedValue({ hits: [], mode: "fts", candidates: 0, tookMs: 0 });
    openDialog.mockReset();
  });

  it("无知识源显示未配置", () => {
    render(<KnowledgeBasePanel />);
    expect(screen.getByText("未配置知识源")).toBeInTheDocument();
  });

  it("有知识源显示源数与名称", async () => {
    knowledgeSourcesList.mockResolvedValue([{ id: "/notes", label: "本地文件夹", stats: {} }]);
    render(<KnowledgeBasePanel />);
    await waitFor(() => expect(screen.getByText(/1 个源/)).toBeInTheDocument());
    expect(screen.getByRole("button", { name: /添加本地文件夹/ })).toBeInTheDocument();
  });

  it("搜索命中显示结果(source + title)", async () => {
    knowledgeSourcesSearch.mockResolvedValue([{ id: "1", title: "React 指南", snippet: " Hooks", source: "docs" }]);
    render(<KnowledgeBasePanel />);
    fireEvent.change(screen.getByRole("textbox", { name: "搜索知识库" }), { target: { value: "React" } });
    await waitFor(() => expect(screen.getByText("React 指南")).toBeInTheDocument());
    expect(screen.getByText("docs")).toBeInTheDocument();
    expect(knowledgeSourcesSearch).toHaveBeenCalledWith("React");
  });

  it("搜索无匹配显示空态", async () => {
    render(<KnowledgeBasePanel />);
    fireEvent.change(screen.getByRole("textbox", { name: "搜索知识库" }), { target: { value: "不存在" } });
    await waitFor(() => expect(screen.getByText("无匹配结果")).toBeInTheDocument());
  });

  it("点击结果回调 onOpen", async () => {
    const onOpen = vi.fn();
    knowledgeSourcesSearch.mockResolvedValue([{ id: "9", title: "T", url: "https://x/9" }]);
    render(<KnowledgeBasePanel onOpen={onOpen} />);
    fireEvent.change(screen.getByRole("textbox", { name: "搜索知识库" }), { target: { value: "T" } });
    await waitFor(() => expect(screen.getByText("T")).toBeInTheDocument());
    fireEvent.click(screen.getByText("T"));
    expect(onOpen).toHaveBeenCalledWith("9", "https://x/9");
  });

  it("「添加本地文件夹」弹出目录选择并登记知识源", async () => {
    openDialog.mockResolvedValue("/my/notes");
    render(<KnowledgeBasePanel onToast={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /添加本地文件夹/ }));
    await waitFor(() => expect(knowledgeSourcesAdd).toHaveBeenCalledWith("/my/notes"));
    expect(openDialog).toHaveBeenCalledWith({ directory: true, multiple: false });
  });

  it("取消选择(返回 null)不登记知识源", async () => {
    openDialog.mockResolvedValue(null);
    render(<KnowledgeBasePanel onToast={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /添加本地文件夹/ }));
    await waitFor(() => expect(openDialog).toHaveBeenCalled());
    expect(knowledgeSourcesAdd).not.toHaveBeenCalled();
  });

  it("「移除知识源」按钮注销已登记知识源", async () => {
    knowledgeSourcesList.mockResolvedValue([{ id: "/notes", label: "本地文件夹", stats: {} }]);
    render(<KnowledgeBasePanel onToast={vi.fn()} />);
    await waitFor(() => expect(screen.getByText("本地文件夹")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "移除知识源 本地文件夹" }));
    await waitFor(() => expect(knowledgeSourcesRemove).toHaveBeenCalledWith("/notes"));
  });

  it("「刷新索引」按钮重建索引并 toast 条目数", async () => {
    knowledgeSourcesList.mockResolvedValue([{ id: "/notes", label: "本地文件夹", stats: {} }]);
    knowledgeSourcesRebuild.mockResolvedValue([{ id: "/notes", count: 5 }]);
    const onToast = vi.fn();
    render(<KnowledgeBasePanel onToast={onToast} />);
    const refreshBtn = await screen.findByRole("button", { name: /刷新索引/ });
    fireEvent.click(refreshBtn);
    await waitFor(() => expect(knowledgeSourcesRebuild).toHaveBeenCalledTimes(1));
    expect(onToast).toHaveBeenCalledWith(expect.stringContaining("5 项"));
  });

  it("无知识源时不显示「刷新索引」按钮", () => {
    render(<KnowledgeBasePanel onToast={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /刷新索引/ })).toBeNull();
  });

  it("知识空间命中显示笔记标题、语义章节与标题路径（KB-2）", async () => {
    knowledgeSearch.mockResolvedValue({
      hits: [
        {
          chunkId: "n1#0",
          noteId: "n1",
          noteTitle: "贵州茅台点评",
          section: "risk",
          snippet: "渠道库存降至 1.5 个月",
          headingPath: "渠道库存跟踪 > 1.5 个月",
        },
      ],
      mode: "fts",
      candidates: 1,
      tookMs: 3,
    });
    render(<KnowledgeBasePanel />);
    fireEvent.change(screen.getByRole("textbox", { name: "搜索知识库" }), { target: { value: "渠道" } });
    await waitFor(() => expect(screen.getByText("贵州茅台点评")).toBeInTheDocument());
    expect(screen.getByText("风险")).toBeInTheDocument();
    expect(screen.getByText("渠道库存跟踪 > 1.5 个月")).toBeInTheDocument();
    expect(screen.getByText(/渠道库存降至/)).toBeInTheDocument();
    expect(knowledgeSearch).toHaveBeenCalledWith("渠道", { limit: 20 });
  });

  it("索引状态指示:显示已索引文件数 + 最近更新时间", async () => {
    knowledgeSourcesList.mockResolvedValue([{ id: "/notes", label: "本地文件夹", stats: { fileCount: 12, lastRebuiltAt: Date.now() - 60000 } }]);
    render(<KnowledgeBasePanel onToast={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(/已索引 12 个文件/)).toBeInTheDocument());
    expect(screen.getByText(/分钟前/)).toBeInTheDocument();
  });

  it("索引状态:无 fileCount 时显示 0,无 lastRebuiltAt 时不显示时间", async () => {
    knowledgeSourcesList.mockResolvedValue([{ id: "/notes", label: "本地文件夹", stats: {} }]);
    render(<KnowledgeBasePanel onToast={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(/已索引 0 个文件/)).toBeInTheDocument());
    expect(screen.queryByText(/分钟前|小时前|刚刚|天前/)).toBeNull();
  });
});
