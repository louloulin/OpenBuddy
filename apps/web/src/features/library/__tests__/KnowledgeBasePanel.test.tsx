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
// KB-3：访问控制。
type Mount = { id: string; kind: "space" | "folder"; label: string; path: string; owner: { read: boolean; write: boolean }; tool: { read: boolean; write: boolean } };
const SPACE_MOUNT: Mount = { id: "space", kind: "space", label: "知识空间", path: "/data/knowledge", owner: { read: true, write: true }, tool: { read: false, write: false } };
const knowledgeMountsList = vi.fn(async (): Promise<Mount[]> => []);
const knowledgeMountGrant = vi.fn(async (_id?: string, _plane?: string, _grants?: unknown) => SPACE_MOUNT);
const knowledgeMountRevoke = vi.fn(async (_id?: string) => true);
const knowledgeSessionPrivacy = vi.fn(async (_sessionId?: string, _incognito?: boolean) => ({ sessionId: "s1", incognito: true }));
const decision = (allowed: boolean, reason = allowed ? "granted" : "knowledge_read_not_granted") => ({ allowed, reason });
const knowledgeAccessStatus = vi.fn(async (_sessionId?: string) => ({
  sessionId: null as string | null,
  incognito: false,
  planes: ["owner", "tool"] as Array<"owner" | "tool">,
  actions: ["read", "write"] as Array<"read" | "write">,
  mounts: [] as Array<{ id: string; kind: "space" | "folder"; label: string; path: string; owner: Record<string, { allowed: boolean; reason: string }>; tool: Record<string, { allowed: boolean; reason: string }> }>,
}));
// KB-4：资料舱与待审提案。
type VaultSource = { id: string; title: string; origin: { kind: "text" | "file"; ref?: string }; createdAt: string; updatedAt: string; latestVersion: number; versionCount: number; hash: string; bytes: number; untrusted: true };
const VAULT_SOURCE: VaultSource = { id: "src-1", title: "茅台年报", origin: { kind: "text" }, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", latestVersion: 2, versionCount: 2, hash: "abc", bytes: 10, untrusted: true };
const PENDING_PROPOSAL = {
  id: "prop-1",
  sourceId: "src-1",
  sourceVersion: 2,
  draft: {
    id: "view-600519",
    title: "贵州茅台：渠道库存回落",
    kind: "view",
    body: "渠道库存降至 1.5 个月。",
    ticker: "600519.SH",
    tags: [],
    entities: [],
    links: [],
    source: { title: "渠道调研", page: 12 },
  },
  status: "pending",
  createdAt: "2026-12-01T00:00:00.000Z",
  producedBy: "model",
};
const knowledgeVaultList = vi.fn(async (): Promise<VaultSource[]> => []);
const knowledgeVaultStats = vi.fn(async () => ({ sources: 0, versions: 0, pendingProposals: 0, approvedProposals: 0, rejectedProposals: 0, unsourcedRatio: 0 }));
const knowledgeProposalsList = vi.fn(async (_status?: string) => [] as typeof PENDING_PROPOSAL[]);
const knowledgeVaultImportText = vi.fn(async (_title?: string, _content?: string) => ({ source: VAULT_SOURCE, created: true, version: 1 }));
const knowledgeVaultImportFile = vi.fn(async (_path?: string) => ({ source: VAULT_SOURCE, created: true, version: 1 }));
const knowledgeVaultRead = vi.fn(async (_id?: string) => ({ id: "src-1", version: 2, content: "渠道库存降至 1.5 个月。", untrusted: true as const }));
const knowledgeVaultDiff = vi.fn(async (_id?: string) => ({ id: "src-1", diff: "-库存 2.0\n+库存 1.5" }));
const knowledgeVaultRefresh = vi.fn(async (_id?: string) => ({ source: VAULT_SOURCE, created: true, version: 3 }));
const knowledgeVaultRemove = vi.fn(async (_id?: string) => true);
const knowledgeProposalPreview = vi.fn(async (_id?: string) => ({
  proposal: PENDING_PROPOSAL,
  noteId: "view-600519",
  exists: false,
  stale: false,
  content: "---\nid: view-600519\n---\n\n渠道库存降至 1.5 个月。",
  sourceExcerpt: "渠道库存降至 1.5 个月。",
  existingBody: undefined as string | undefined,
}));
const knowledgeProposalApprove = vi.fn(async (_id?: string, _opts?: unknown) => ({ ...PENDING_PROPOSAL, status: "approved", noteId: "view-600519" }));
const knowledgeProposalReject = vi.fn(async (_id?: string, _note?: string) => ({ ...PENDING_PROPOSAL, status: "rejected" }));
vi.mock("@openbuddy/client/agent-client", () => ({
  knowledgeSourcesList: () => knowledgeSourcesList(),
  knowledgeSourcesAdd: (path: string) => knowledgeSourcesAdd(path),
  knowledgeSourcesRemove: (id: string) => knowledgeSourcesRemove(id),
  knowledgeSourcesRebuild: () => knowledgeSourcesRebuild(),
  knowledgeSourcesSearch: (q: string) => knowledgeSourcesSearch(q),
  knowledgeSearch: (q: string, o?: unknown) => knowledgeSearch(q, o),
  knowledgeMountsList: () => knowledgeMountsList(),
  knowledgeAccessStatus: (sessionId?: string) => knowledgeAccessStatus(sessionId),
  knowledgeMountGrant: (id: string, plane: string, grants: unknown) => knowledgeMountGrant(id, plane, grants),
  knowledgeMountRevoke: (id: string) => knowledgeMountRevoke(id),
  knowledgeSessionPrivacy: (sessionId: string, incognito: boolean) => knowledgeSessionPrivacy(sessionId, incognito),
  knowledgeVaultList: () => knowledgeVaultList(),
  knowledgeVaultStats: () => knowledgeVaultStats(),
  knowledgeProposalsList: (status?: string) => knowledgeProposalsList(status),
  knowledgeVaultImportText: (title: string, content: string) => knowledgeVaultImportText(title, content),
  knowledgeVaultImportFile: (path: string) => knowledgeVaultImportFile(path),
  knowledgeVaultRead: (id: string) => knowledgeVaultRead(id),
  knowledgeVaultDiff: (id: string) => knowledgeVaultDiff(id),
  knowledgeVaultRefresh: (id: string) => knowledgeVaultRefresh(id),
  knowledgeVaultRemove: (id: string) => knowledgeVaultRemove(id),
  knowledgeProposalPreview: (id: string) => knowledgeProposalPreview(id),
  knowledgeProposalApprove: (id: string, opts?: unknown) => knowledgeProposalApprove(id, opts),
  knowledgeProposalReject: (id: string, note?: string) => knowledgeProposalReject(id, note),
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
    knowledgeMountsList.mockResolvedValue([]);
    knowledgeAccessStatus.mockResolvedValue({ sessionId: null, incognito: false, planes: ["owner", "tool"], actions: ["read", "write"], mounts: [] });
    knowledgeMountGrant.mockReset();
    knowledgeMountRevoke.mockReset();
    knowledgeSessionPrivacy.mockReset();
    knowledgeVaultList.mockResolvedValue([]);
    knowledgeVaultStats.mockResolvedValue({ sources: 0, versions: 0, pendingProposals: 0, approvedProposals: 0, rejectedProposals: 0, unsourcedRatio: 0 });
    knowledgeProposalsList.mockResolvedValue([]);
    knowledgeVaultImportText.mockClear();
    knowledgeProposalPreview.mockClear();
    knowledgeProposalApprove.mockClear();
    knowledgeProposalReject.mockClear();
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

  // ---- KB-3 访问控制 ----
  it("显示挂载项与双平面读写状态（内置空间受保护，无撤销按钮）", async () => {
    knowledgeMountsList.mockResolvedValue([SPACE_MOUNT]);
    knowledgeAccessStatus.mockResolvedValue({
      sessionId: null,
      incognito: false,
      planes: ["owner", "tool"],
      actions: ["read", "write"],
      mounts: [
        {
          id: "space",
          kind: "space",
          label: "知识空间",
          path: "/data/knowledge",
          owner: { read: decision(true), write: decision(true) },
          tool: { read: decision(false), write: decision(false) },
        },
      ],
    });
    render(<KnowledgeBasePanel />);
    await waitFor(() => expect(screen.getByText("知识空间")).toBeInTheDocument());
    expect(screen.getByText("内置空间")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "模型读取 知识空间" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "模型写入 知识空间" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /撤销挂载/ })).toBeNull();
  });

  it("点击「模型读取」调用授权命令（写蕴含读由服务层保证）", async () => {
    knowledgeMountsList.mockResolvedValue([SPACE_MOUNT]);
    render(<KnowledgeBasePanel onToast={vi.fn()} />);
    const btn = await screen.findByRole("button", { name: "模型读取 知识空间" });
    fireEvent.click(btn);
    await waitFor(() => expect(knowledgeMountGrant).toHaveBeenCalledWith("space", "tool", { read: true }));
  });

  it("文件夹挂载可撤销", async () => {
    const folder: Mount = { id: "folder:/notes", kind: "folder", label: "本地文件夹", path: "/notes", owner: { read: true, write: true }, tool: { read: false, write: false } };
    knowledgeMountsList.mockResolvedValue([SPACE_MOUNT, folder]);
    render(<KnowledgeBasePanel onToast={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "撤销挂载 本地文件夹" }));
    await waitFor(() => expect(knowledgeMountRevoke).toHaveBeenCalledWith("folder:/notes"));
  });

  it("有会话时无痕开关可切换；无会话时禁用", async () => {
    knowledgeMountsList.mockResolvedValue([SPACE_MOUNT]);
    knowledgeAccessStatus.mockResolvedValue({ sessionId: "s1", incognito: false, planes: ["owner", "tool"], actions: ["read", "write"], mounts: [] });
    render(<KnowledgeBasePanel onToast={vi.fn()} />);
    const box = await screen.findByRole("checkbox", { name: "本会话无痕（知识零访问）" });
    expect(box).not.toBeDisabled();
    fireEvent.click(box);
    await waitFor(() => expect(knowledgeSessionPrivacy).toHaveBeenCalledWith("s1", true));
  });

  it("无活动会话时无痕开关禁用", async () => {
    knowledgeMountsList.mockResolvedValue([SPACE_MOUNT]);
    render(<KnowledgeBasePanel />);
    const box = await screen.findByRole("checkbox", { name: "本会话无痕（知识零访问）" });
    expect(box).toBeDisabled();
  });

  // ---- KB-4 资料舱与待审提案 ----
  it("显示资料舱统计、资料与待审提案", async () => {
    knowledgeVaultList.mockResolvedValue([VAULT_SOURCE]);
    knowledgeVaultStats.mockResolvedValue({ sources: 1, versions: 2, pendingProposals: 1, approvedProposals: 0, rejectedProposals: 0, unsourcedRatio: 0.125 });
    knowledgeProposalsList.mockResolvedValue([PENDING_PROPOSAL]);
    render(<KnowledgeBasePanel />);
    expect(await screen.findByText("茅台年报")).toBeInTheDocument();
    expect(screen.getByText("贵州茅台：渠道库存回落")).toBeInTheDocument();
    expect(screen.getByText(/1 份资料 · 2 个版本 · 待审 1/)).toBeInTheDocument();
    expect(screen.getByText(/无来源结论 13%/)).toBeInTheDocument();
  });

  it("导入文本资料", async () => {
    render(<KnowledgeBasePanel onToast={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "+ 导入文本" }));
    fireEvent.change(screen.getByRole("textbox", { name: "资料标题" }), { target: { value: "茅台年报" } });
    fireEvent.change(screen.getByRole("textbox", { name: "资料正文" }), { target: { value: "渠道库存降至 1.5 个月。" } });
    fireEvent.click(screen.getByRole("button", { name: "保存为资料" }));
    await waitFor(() => expect(knowledgeVaultImportText).toHaveBeenCalledWith("茅台年报", "渠道库存降至 1.5 个月。"));
  });

  it("预览提案后批准（批准前只预览，不调用 approve）", async () => {
    knowledgeVaultList.mockResolvedValue([VAULT_SOURCE]);
    knowledgeProposalsList.mockResolvedValue([PENDING_PROPOSAL]);
    render(<KnowledgeBasePanel onToast={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "预览提案 贵州茅台：渠道库存回落" }));
    await waitFor(() => expect(knowledgeProposalPreview).toHaveBeenCalledWith("prop-1"));
    expect(await screen.findByText(/将写入 notes\/view-600519\.md/)).toBeInTheDocument();
    expect(knowledgeProposalApprove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "批准提案 贵州茅台：渠道库存回落" }));
    await waitFor(() => expect(knowledgeProposalApprove).toHaveBeenCalledWith("prop-1", undefined));
  });

  it("模型提案显示「模型」徽标；stale 预览禁用批准并给出提示", async () => {
    knowledgeVaultList.mockResolvedValue([VAULT_SOURCE]);
    knowledgeProposalsList.mockResolvedValue([PENDING_PROPOSAL]);
    knowledgeProposalPreview.mockResolvedValue({
      proposal: PENDING_PROPOSAL,
      noteId: "view-600519",
      exists: true,
      stale: true,
      content: "---\nid: view-600519\n---\n\n新内容",
      existingBody: "旧内容",
      sourceExcerpt: "",
    });
    render(<KnowledgeBasePanel onToast={vi.fn()} />);
    expect(await screen.findByText("模型")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "预览提案 贵州茅台：渠道库存回落" }));
    await waitFor(() => expect(knowledgeProposalPreview).toHaveBeenCalledWith("prop-1"));
    expect(await screen.findByText(/批准会被拒绝/)).toBeInTheDocument();
    const approve = screen.getByRole("button", { name: "批准提案 贵州茅台：渠道库存回落" });
    expect(approve).toBeDisabled();
    expect(approve).toHaveTextContent("已过期");
  });

  it("拒绝提案 / 对比版本 / 删除资料都走命令层", async () => {
    knowledgeVaultList.mockResolvedValue([VAULT_SOURCE]);
    knowledgeProposalsList.mockResolvedValue([PENDING_PROPOSAL]);
    render(<KnowledgeBasePanel onToast={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "对比版本 茅台年报" }));
    await waitFor(() => expect(knowledgeVaultDiff).toHaveBeenCalledWith("src-1"));
    expect(await screen.findByText(/库存 1\.5/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "拒绝提案 贵州茅台：渠道库存回落" }));
    await waitFor(() => expect(knowledgeProposalReject).toHaveBeenCalledWith("prop-1", "用户在资料舱拒绝"));
    fireEvent.click(screen.getByRole("button", { name: "删除资料 茅台年报" }));
    await waitFor(() => expect(knowledgeVaultRemove).toHaveBeenCalledWith("src-1"));
  });
});
