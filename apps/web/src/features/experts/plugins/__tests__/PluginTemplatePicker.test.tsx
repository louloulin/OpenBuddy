import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@openbuddy/client/agent-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@openbuddy/client/agent-client")>()),
  pluginsList: vi.fn(async () => ({ plugins: [] })),
  marketplaceList: vi.fn(async () => ({ sources: [] })),
}));
vi.mock("../../../agent-resources/TrustedExtensionsPanel", () => ({ TrustedExtensionsPanel: () => null }));
vi.mock("../../../agent-resources/CapabilityPacksPanel", () => ({ CapabilityPacksPanel: () => null }));

import { PluginsTab } from "../PluginsTab";
import { PluginTemplatePicker } from "../PluginTemplatePicker";
import { PLUGIN_TEMPLATE_OPTIONS } from "../plugin-templates";
import { HomePage } from "../../../home/HomePage";
import { useSessionsStore, HOME_DRAFT_KEY } from "@/features/sessions/state/sessions-store";
import { useSkillChipStore } from "../../../composer/skill-chip-store";
import { CREATE_SLOT } from "../../shared/create-by-chat";

beforeEach(() => {
  useSessionsStore.setState({ independent: [], workspaceSessions: {}, drafts: {} } as never);
  useSkillChipStore.setState({ pending: null });
});

describe("插件模板 (20261130-buddy B2-7)", () => {
  it("九种模板，与宿主模板 id 一致，模板句都带槽位且不含内部名词", () => {
    expect(PLUGIN_TEMPLATE_OPTIONS.map((t) => t.id)).toEqual(["blank", "skill", "expert", "team", "connector", "command", "workflow", "app", "assistant"]);
    for (const t of PLUGIN_TEMPLATE_OPTIONS) {
      expect(t.prompt).toContain(CREATE_SLOT);
      expect(`${t.name}${t.summary}${t.includes.join("")}${t.prompt}`).not.toMatch(/ob_|SKILL\.md|pi\/|agent/i);
    }
  });

  it("普通模板直接进入对话创建", () => {
    const onGoHome = vi.fn();
    render(<PluginTemplatePicker onClose={vi.fn()} onGoHome={onGoHome} />);
    expect(screen.getAllByRole("button").filter((b) => b.hasAttribute("data-template"))).toHaveLength(9);
    fireEvent.click(screen.getByRole("button", { name: /^专家团队/ }));
    expect(onGoHome).toHaveBeenCalledTimes(1);
    expect(useSessionsStore.getState().drafts[HOME_DRAFT_KEY]).toBe(`用「专家团队」模板帮我做一个插件，用来${CREATE_SLOT}`);
    expect(useSkillChipStore.getState().pending?.skill).toBe("plugin-creator");
  });

  it("数字助理先看详情：组成部分和助理页三个页签", () => {
    render(<PluginTemplatePicker onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /^数字助理/ }));
    const detail = screen.getByRole("region", { name: "数字助理模板" });
    for (const text of ["首页", "对话任务", "记忆", "独立记忆：只属于这个助理的经验和工作区约定"]) {
      expect(detail).toHaveTextContent(text);
    }
    fireEvent.click(screen.getByRole("button", { name: "返回模板" }));
    expect(screen.getByRole("region", { name: "选择插件模板" })).toBeInTheDocument();
  });

  it("流程：插件页「新建 → 从模板创建 → 数字助理」创建助理，回首页发起对话", async () => {
    let home = false;
    const { unmount } = render(<PluginsTab pills={null} onGoHome={() => { home = true; }} />);
    fireEvent.click(screen.getByRole("button", { name: /新建/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /从模板创建/ }));
    fireEvent.click(screen.getByRole("button", { name: /^数字助理/ }));
    fireEvent.click(screen.getByRole("button", { name: "用这个模板创建" }));
    expect(home).toBe(true);
    unmount();

    const onSend = vi.fn();
    render(<HomePage streaming={false} apiReady onOpenSettings={vi.fn()} onPlaceholder={vi.fn()} onSend={onSend} />);
    const chip = await screen.findByRole("group", { name: "技能 做插件" });
    expect(chip).toHaveAttribute("data-skill", "plugin-creator");
    const input = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(input.value).toMatch(/^用「数字助理」模板帮我做一个数字助理，负责……/);
    await waitFor(() => expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe(CREATE_SLOT));

    fireEvent.change(input, { target: { value: input.value.replace(CREATE_SLOT, "每周整理团队周报") } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0][0]).toMatch(/^\/skill:plugin-creator 用「数字助理」模板帮我做一个数字助理，负责每周整理团队周报。/);
  });
});
