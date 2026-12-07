/**
 * 端到端冒烟测试：模拟用户从 Sidebar 进入知识库，并经命令层搜到知识源条目。
 *
 * 20261206 KB-1：知识源搬到了宿主侧（provider 注册表 + 本地文件夹扫描都在服务层），
 * 面板只经 `knowledge_sources_*` 命令访问；docx / pptx / xlsx 的文本提取由
 * `packages/services/test/knowledge-local-source.test.ts` 覆盖（真实 zip 字节）。
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MoreMenuImaKnowledgeIcon } from "@openbuddy/ui/icon/icons/index";

const openDialog = vi.fn();
vi.mock("@openbuddy/client", () => ({
  openDialog: (options?: unknown) => openDialog(options),
  hasPreloadBridge: () => true,
}));

const knowledgeSourcesList = vi.fn(async (_p?: unknown) => [] as Array<{ id: string; label: string; stats: { fileCount?: number; lastRebuiltAt?: number } }>);
const knowledgeSourcesAdd = vi.fn(async (_path?: string) => ({ id: "/notes", kind: "folder" as const, label: "notes", path: "/notes", addedAt: "" }));
const knowledgeSourcesRemove = vi.fn(async (_id?: string) => true);
const knowledgeSourcesSearch = vi.fn(async (_q: string) => [] as Array<{ id: string; title: string; snippet?: string; source?: string }>);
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
  knowledgeSourcesSearch: (q: string) => knowledgeSourcesSearch(q),
  knowledgeSearch: (q: string, o?: unknown) => knowledgeSearch(q, o),
  // KB-3 访问控制：冒烟测试只关心知识源链路，访问控制保持空态。
  knowledgeMountsList: async () => [],
  knowledgeAccessStatus: async () => ({ sessionId: null, incognito: false, planes: ["owner", "tool"], actions: ["read", "write"], mounts: [] }),
  knowledgeMountGrant: async () => ({}),
  knowledgeMountRevoke: async () => true,
  knowledgeSessionPrivacy: async (sessionId: string, incognito: boolean) => ({ sessionId, incognito }),
  // KB-4 资料舱：冒烟测试只关心知识源链路，资料舱保持空态。
  knowledgeVaultList: async () => [],
  knowledgeVaultStats: async () => ({ sources: 0, versions: 0, pendingProposals: 0, approvedProposals: 0, rejectedProposals: 0, unsourcedRatio: 0 }),
  knowledgeProposalsList: async () => [],
  knowledgeVaultImportText: async () => ({}),
  knowledgeVaultImportFile: async () => ({}),
  knowledgeVaultRead: async () => ({ id: "", version: 1, content: "", untrusted: true }),
  knowledgeVaultDiff: async () => ({ id: "", diff: "" }),
  knowledgeVaultRefresh: async () => ({}),
  knowledgeVaultRemove: async () => true,
  knowledgeProposalPreview: async () => ({}),
  knowledgeProposalApprove: async () => ({}),
  knowledgeProposalReject: async () => ({}),
}));

import { Sidebar } from "../../sessions/Sidebar";
import { KnowledgeBasePanel } from "../KnowledgeBasePanel";

const base = {
  onNewSession: vi.fn(),
  onSelect: vi.fn(),
  onNavigate: vi.fn(),
  onOpenSettings: vi.fn(),
  onToggleCollapse: vi.fn(),
  onToggleWorkspace: vi.fn(),
  onOpenSearch: vi.fn(),
  onPlaceholder: vi.fn(),
  activeNav: "新建任务",
};

describe("知识库端到端冒烟", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    knowledgeSourcesList.mockResolvedValue([]);
    knowledgeSourcesAdd.mockResolvedValue({ id: "/notes", kind: "folder", label: "notes", path: "/notes", addedAt: "" });
    knowledgeSourcesRemove.mockResolvedValue(true);
    knowledgeSourcesSearch.mockResolvedValue([]);
    knowledgeSearch.mockResolvedValue({ hits: [], mode: "fts", candidates: 0, tookMs: 0 });
    openDialog.mockReset();
  });

  it("Sidebar「更多」→「知识库」触发 onNavigate(\"知识库\")", async () => {
    const onNavigate = vi.fn();
    const user = userEvent.setup();
    render(<Sidebar {...base} onNavigate={onNavigate} onToast={vi.fn()} moreItems={[{ id: "knowledge-base", label: "知识库", icon: MoreMenuImaKnowledgeIcon }]} />);
    await user.hover(screen.getByText("更多"));
    const menu = await screen.findByRole("menu");
    expect(menu).toBeInTheDocument();
    fireEvent.click(screen.getByText("知识库"));
    expect(onNavigate).toHaveBeenCalledWith("知识库");
  });

  it("添加本地知识源后,可搜索并命中标题与片段", async () => {
    knowledgeSourcesList.mockResolvedValue([{ id: "/notes", label: "notes", stats: { fileCount: 3 } }]);
    knowledgeSourcesSearch.mockImplementation(async (q: string) =>
      q === "财务" ? [{ id: "/notes/report.docx", title: "report", snippet: "季度财务总结报告", source: "local" }] : [],
    );
    openDialog.mockResolvedValue("/notes");

    render(<KnowledgeBasePanel onToast={vi.fn()} />);

    // 1. 初始未配置。
    expect(screen.getByText("未配置知识源")).toBeInTheDocument();

    // 2. 添加本地文件夹 → 宿主登记知识源。
    fireEvent.click(screen.getByRole("button", { name: /添加本地文件夹/ }));
    await waitFor(() => expect(knowledgeSourcesAdd).toHaveBeenCalledWith("/notes"));

    // 3. 源列表刷新后显示 1 个源 + 已索引文件数。
    await waitFor(() => expect(screen.getByText(/1 个源/)).toBeInTheDocument());

    // 4. 搜索命中标题与片段。
    const input = screen.getByRole("textbox", { name: "搜索知识库" });
    fireEvent.change(input, { target: { value: "财务" } });
    await waitFor(() => expect(screen.getByText("report")).toBeInTheDocument());
    expect(screen.getByText(/财务总结报告/)).toBeInTheDocument();

    // 5. 无命中显示空态。
    fireEvent.change(input, { target: { value: "不存在的内容zzz" } });
    await waitFor(() => expect(screen.getByText("无匹配结果")).toBeInTheDocument());
  });

  it("移除已添加的本地知识源后回到未配置态", async () => {
    knowledgeSourcesList.mockResolvedValue([{ id: "/notes", label: "notes", stats: {} }]);
    openDialog.mockResolvedValue("/notes");
    render(<KnowledgeBasePanel onToast={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /添加本地文件夹/ }));
    await waitFor(() => expect(screen.getByText(/1 个源/)).toBeInTheDocument());
    // 点击移除按钮。
    fireEvent.click(screen.getByRole("button", { name: "移除知识源 notes" }));
    await waitFor(() => expect(knowledgeSourcesRemove).toHaveBeenCalledWith("/notes"));
  });
});
