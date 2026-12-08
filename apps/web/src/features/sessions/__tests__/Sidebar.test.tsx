import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Sidebar } from "../Sidebar";
import { useSessionsStore } from "@/features/sessions/state/sessions-store";
import { useProjectsStore } from "@/features/projects/state/projects-store";
import { useStatusStore } from "@/shared/state/status-store";
import { MyFilesIconV2, WbExpertNavIcon, WbProjectNavIcon } from "@openbuddy/ui/icon/icons/index";

// The app passes these from its FeatureRegistry (pii W0.2); see app/routing/__tests__/registry.test.tsx.
const nav = [
  { id: "experts-hub", label: "专家·技能·连接器", icon: WbExpertNavIcon },
  { id: "projects", label: "项目", icon: WbProjectNavIcon },
];
const moreItems = [{ id: "my-files", label: "我的文件", icon: MyFilesIconV2 }];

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

describe("Sidebar", () => {
  it("渲染注册表给出的导航项", () => {
    render(<Sidebar {...base} nav={nav} moreItems={moreItems} />);
    for (const label of ["新建任务", "专家·技能·连接器", "项目", "更多"]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    // 技能与 MCP is a tab of 专家·技能·连接器 now (U7.6), not a sidebar entry.
    expect(screen.queryByText("技能与 MCP")).toBeNull();
  });

  it("没有可用入口时只剩新建任务", () => {
    render(<Sidebar {...base} />);
    expect(screen.getByText("新建任务")).toBeInTheDocument();
    expect(screen.queryByText("项目")).toBeNull();
    expect(screen.queryByText("更多")).toBeNull();
  });

  it("点击导航触发 onNavigate", () => {
    const onNavigate = vi.fn();
    render(<Sidebar {...base} nav={nav} onNavigate={onNavigate} />);
    fireEvent.click(screen.getByText("专家·技能·连接器"));
    expect(onNavigate).toHaveBeenCalledWith("专家·技能·连接器");
  });

  it("渲染会话列表并可选中", () => {
    const onSelect = vi.fn();
    // cwd-less session ⇒ 任务 group (independent). onSelect now also receives cwd.
    useSessionsStore.getState().setIndependent([{ sessionId: "s1", title: "测试会话", cwd: "" } as any]);
    render(<Sidebar {...base} onSelect={onSelect} />);
    fireEvent.click(screen.getByText("测试会话"));
    expect(onSelect).toHaveBeenCalledWith("s1", "");
    useSessionsStore.getState().setIndependent([]);
  });

  it("搜索按钮打开任务搜索(Ctrl/Cmd+K),设置按钮可打开", () => {
    const onOpenSearch = vi.fn();
    const onOpenSettings = vi.fn();
    render(
      <Sidebar {...base} onOpenSearch={onOpenSearch} onOpenSettings={onOpenSettings} />
    );
    fireEvent.click(screen.getByRole("button", { name: "搜索任务" }));
    expect(onOpenSearch).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    expect(onOpenSettings).toHaveBeenCalled();
  });

  it("收起侧边栏按钮触发 onToggleCollapse", () => {
    const onToggleCollapse = vi.fn();
    render(<Sidebar {...base} onToggleCollapse={onToggleCollapse} />);
    fireEvent.click(screen.getByRole("button", { name: "收起侧边栏" }));
    expect(onToggleCollapse).toHaveBeenCalled();
  });

  it("置顶会话独立分组展示，且不与最近列表重复", () => {
    act(() => useSessionsStore.setState({
      independent: [
        { sessionId: "p1", title: "置顶任务", cwd: "", pinned: true } as any,
        { sessionId: "n1", title: "普通任务", cwd: "" } as any,
      ],
      pinnedOpen: true,
      tasksOpen: true,
    }));
    render(<Sidebar {...base} />);

    expect(screen.getByText("置顶 (1)")).toBeInTheDocument();
    expect(screen.getAllByText("置顶任务")).toHaveLength(1);
    expect(screen.getByText("普通任务")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "置顶 (1)" }));
    expect(screen.queryByText("置顶任务")).toBeNull();
    expect(screen.getByText("普通任务")).toBeInTheDocument();

    act(() => useSessionsStore.setState({ independent: [], pinnedOpen: true }));
  });

  it("空间里的项目按置顶优先排序", () => {
    act(() => useProjectsStore.setState({
      projects: [
        { id: "p1", name: "普通项目" } as any,
        { id: "p2", name: "置顶项目", pinned: true } as any,
      ],
    }));
    render(<Sidebar {...base} />);
    const names = Array.from(document.querySelectorAll(".sidebar__node--project .sidebar__node-name"))
      .map((el) => el.textContent);
    expect(names).toEqual(["置顶项目", "普通项目"]);
    act(() => useProjectsStore.setState({ projects: [] }));
  });

  it("侧栏场景标签页与首页共享状态，切换时回首页", () => {
    const onOpenHome = vi.fn();
    useStatusStore.getState().setScene("working");
    render(<Sidebar {...base} onOpenHome={onOpenHome} />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["日常办公", "代码开发", "设计创意"]);
    expect(screen.getByRole("tab", { name: "日常办公" })).toHaveAttribute("aria-selected", "true");

    fireEvent.click(screen.getByRole("tab", { name: "代码开发" }));
    expect(useStatusStore.getState().scene).toBe("coding");
    expect(onOpenHome).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("tab", { name: "代码开发" })).toHaveAttribute("aria-selected", "true");
  });

  it("更多菜单只列注册表给出的入口", async () => {
    const onNavigate = vi.fn();
    const user = userEvent.setup();
    render(<Sidebar {...base} nav={nav} moreItems={moreItems} onNavigate={onNavigate} />);
    await user.hover(screen.getByText("更多"));
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    for (const label of ["灵感", "云存储", "自动化", "腾讯文档", "策略设置"]) {
      expect(screen.queryByText(label)).toBeNull();
    }
    fireEvent.click(screen.getByText("我的文件"));
    expect(onNavigate).toHaveBeenCalledWith("我的文件");
  });
});
