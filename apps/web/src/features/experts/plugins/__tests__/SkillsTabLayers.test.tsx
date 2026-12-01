import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { SkillInfo } from "@openbuddy/protocol/dto";

const api = vi.hoisted(() => ({
  skillsList: vi.fn(),
  skillsSetPreferred: vi.fn(),
  skillsImportClaude: vi.fn(),
}));

vi.mock("@openbuddy/client/agent-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@openbuddy/client/agent-client")>()),
  ...api,
  skillsCatalogDefaultRoot: vi.fn(async () => ""),
  skillsCatalogLoad: vi.fn(async () => ({ root: "", categories: [], skills: [] })),
}));

import { SkillsTab } from "../../skills/SkillsTab";
import { useSessionsStore } from "@/features/sessions/state/sessions-store";

const project: SkillInfo = { name: "weekly", enabled: true, path: "/proj/.pi/skills/weekly", tier: "project", active: true, alternatives: ["/u/skills/weekly"] };
const user: SkillInfo = { name: "weekly", enabled: true, path: "/u/skills/weekly", tier: "user", active: false, shadowedBy: "/proj/.pi/skills/weekly", alternatives: ["/proj/.pi/skills/weekly"] };

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.removeItem("skillsCatalogRoot");
  useSessionsStore.setState({ homeCwd: "/proj" });
  api.skillsList.mockResolvedValue([project, user]);
});

async function openInstalled() {
  render(<SkillsTab pills={null} onToast={toast} />);
  fireEvent.click(await screen.findByRole("button", { name: /我安装的/ }));
  await screen.findAllByText("weekly");
}
const toast = vi.fn();

describe("技能层级 (B1-10)", () => {
  it("shows each copy's tier, marks the overridden one and switches with 改用这一份", async () => {
    api.skillsSetPreferred.mockResolvedValue([{ ...project, active: false, shadowedBy: user.path }, { ...user, active: true, shadowedBy: undefined }]);
    await openInstalled();
    expect(api.skillsList).toHaveBeenCalledWith("/proj");
    expect(screen.getByText("项目")).toBeTruthy();
    expect(screen.getByText("用户")).toBeTruthy();
    expect(screen.getByText("已被覆盖").getAttribute("title")).toBe("当前生效的是 /proj/.pi/skills/weekly");
    const buttons = screen.getAllByRole("button", { name: "改用这一份" });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]);
    await waitFor(() => expect(api.skillsSetPreferred).toHaveBeenCalledWith("weekly", "/u/skills/weekly", "/proj"));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("已改用「weekly」的这一份"));
    // The list now reflects the host's answer: the project copy is the overridden one.
    expect(screen.getByText("已被覆盖").getAttribute("title")).toBe("当前生效的是 /u/skills/weekly");
  });

  it("imports Claude Code skills from the 添加 menu", async () => {
    api.skillsImportClaude.mockResolvedValue({
      imported: [{ id: "a", name: "pdf", path: "/u/.claude/skills/pdf", scope: "user", already: false }],
      skipped: [{ path: "/u/.claude/skills/bad", reason: "缺少说明文件" }],
    });
    await openInstalled();
    fireEvent.click(screen.getByRole("button", { name: /添加/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /导入 Claude Code 技能/ }));
    await waitFor(() => expect(api.skillsImportClaude).toHaveBeenCalledWith("/proj"));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("已导入 1 个技能，跳过 1 个"));
  });
});
