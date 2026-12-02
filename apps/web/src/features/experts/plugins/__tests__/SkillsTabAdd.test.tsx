import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const calls = vi.hoisted(() => ({ load: [] as unknown[], added: [] as string[], dialog: vi.fn(async () => "/tmp/my-skill" as string | null) }));

vi.mock("@openbuddy/client/agent-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@openbuddy/client/agent-client")>();
  return {
    ...actual,
    skillsList: vi.fn(async () => []),
    skillsAdd: vi.fn(async (p: string) => { calls.added.push(p); }),
    skillsCatalogDefaultRoot: vi.fn(async () => ""),
    skillsCatalogLoad: vi.fn(async (root?: string) => {
      calls.load.push(root);
      return {
        root: "",
        categories: [{ id: "office", zh: "办公" }],
        skills: Array.from({ length: 10 }, (_, i) => ({
          id: `skill-${i}`,
          name: `技能${i}`,
          desc: `示例技能 ${i}`,
          cat: "office",
          featured: true,
        })),
      };
    }),
  };
});
vi.mock("@openbuddy/client/ipc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@openbuddy/client/ipc")>()),
  open: calls.dialog,
}));

import { SkillsTab } from "../../skills/SkillsTab";

beforeEach(() => {
  calls.load = [];
  calls.added = [];
  calls.dialog.mockClear();
  localStorage.removeItem("skillsCatalogRoot");
});

describe("技能页首屏 (20261130-buddy B1-6)", () => {
  it("首次打开直接展示内置和精选技能，不弹目录选择", async () => {
    render(<SkillsTab pills={null} />);
    expect(await screen.findByText("精选技能")).toBeInTheDocument();
    expect(calls.load).toEqual([undefined]);
    expect(calls.dialog).not.toHaveBeenCalled();
    expect(screen.getByText("来源：内置技能")).toBeInTheDocument();
  });

  it("「添加」菜单含查找 / 上传 zip / 用对话创建 / 从文件夹导入", async () => {
    const onGoHome = vi.fn();
    render(<SkillsTab pills={null} onGoHome={onGoHome} />);
    await screen.findByText("精选技能");
    fireEvent.click(screen.getByRole("button", { name: /添加/ }));
    const labels = screen.getAllByRole("menuitem").map((m) => m.firstChild?.textContent);
    expect(labels).toEqual(["查找", "上传 zip", "用对话创建", "从文件夹导入", "导入 Claude Code 技能"]);
    fireEvent.click(screen.getByRole("menuitem", { name: /从文件夹导入/ }));
    await waitFor(() => expect(calls.added).toEqual(["/tmp/my-skill"]));
    fireEvent.click(screen.getByRole("button", { name: /添加/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /用对话创建/ }));
    expect(onGoHome).toHaveBeenCalled();
  });

  it("精选超过一屏时可以换一批", async () => {
    render(<SkillsTab pills={null} />);
    await screen.findByText("精选技能");
    expect(screen.getByText("技能0")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "换一批" }));
    expect(screen.getByText("技能8")).toBeInTheDocument();
  });
});
