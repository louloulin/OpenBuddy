import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EvolutionSettingsPanel } from "../EvolutionSettingsPanel";

const api = vi.hoisted(() => ({
  memoryProfileGet: vi.fn(),
  memoryProfileSave: vi.fn(),
  memoryGet: vi.fn(),
  memorySave: vi.fn(),
  memoryImportPrompt: vi.fn(),
  memoryImportApply: vi.fn(),
}));
vi.mock("@openbuddy/client/agent-client", () => api);
const confirm = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/shared/ui/AppDialog", () => ({ appConfirm: confirm }));

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  confirm.mockReset().mockResolvedValue(true);
  api.memoryProfileGet.mockResolvedValue({
    enabled: true,
    content: "## 工作背景\n做投研",
    sections: { 工作背景: "做投研", 偏好与习惯: "", 当前关注: "", 近期动态: "" },
  });
  api.memoryProfileSave.mockImplementation(async (input: { content?: string; enabled?: boolean }) => ({
    enabled: input.enabled ?? true,
    content: input.content ?? "## 工作背景\n做投研",
  }));
  api.memoryGet.mockResolvedValue("- 用中文回答");
  api.memorySave.mockResolvedValue(undefined);
  api.memoryImportPrompt.mockResolvedValue({ prompt: "请列出你记得的关于我的信息" });
  api.memoryImportApply.mockResolvedValue({ profile: { enabled: true, content: "## 工作背景\n导入后" }, updated: ["工作背景"], skipped: 1 });
});

describe("EvolutionSettingsPanel", () => {
  it("画像按四段编辑，保存时合成 Markdown；用户规则单独保存", async () => {
    const onToast = vi.fn();
    render(<EvolutionSettingsPanel onToast={onToast} />);
    const background = (await screen.findByTestId("evolution-settings-profile-background")) as HTMLTextAreaElement;
    await waitFor(() => expect(background.value).toBe("做投研"));
    expect((screen.getByTestId("evolution-settings-profile-preferences") as HTMLTextAreaElement).value).toBe("");
    expect((screen.getByTestId("evolution-settings-rules") as HTMLTextAreaElement).value).toBe("- 用中文回答");
    expect(api.memoryGet).toHaveBeenCalledWith("global", "MEMORY.md");

    fireEvent.change(background, { target: { value: "新画像" } });
    fireEvent.click(screen.getByTestId("evolution-settings-profile-save"));
    await waitFor(() => expect(api.memoryProfileSave).toHaveBeenCalledWith({ content: "## 工作背景\n新画像\n" }));

    fireEvent.change(screen.getByTestId("evolution-settings-rules"), { target: { value: "- 少用术语" } });
    fireEvent.click(screen.getByTestId("evolution-settings-rules-save"));
    await waitFor(() => expect(api.memorySave).toHaveBeenCalledWith("global", "MEMORY.md", "- 少用术语"));
    expect(onToast).toHaveBeenCalledWith("已保存");
  });

  it("没有改动时「保存」不可用；改动后出现「未保存」，保存后恢复", async () => {
    render(<EvolutionSettingsPanel />);
    const background = (await screen.findByTestId("evolution-settings-profile-background")) as HTMLTextAreaElement;
    await waitFor(() => expect(background.value).toBe("做投研"));
    expect((screen.getByTestId("evolution-settings-profile-save") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId("evolution-settings-profile-dirty")).toBeNull();

    fireEvent.change(background, { target: { value: "新画像" } });
    expect((screen.getByTestId("evolution-settings-profile-save") as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId("evolution-settings-profile-dirty").textContent).toBe("未保存");

    fireEvent.click(screen.getByTestId("evolution-settings-profile-save"));
    await waitFor(() => expect(screen.queryByTestId("evolution-settings-profile-dirty")).toBeNull());
    expect((screen.getByTestId("evolution-settings-profile-save") as HTMLButtonElement).disabled).toBe(true);
  });

  it("可切到原始 Markdown 编辑，保存走原始内容", async () => {
    render(<EvolutionSettingsPanel />);
    await screen.findByTestId("evolution-settings-profile-background");
    fireEvent.click(screen.getByTestId("evolution-settings-profile-mode"));
    const raw = (await screen.findByTestId("evolution-settings-profile")) as HTMLTextAreaElement;
    expect(raw.value).toBe("## 工作背景\n做投研");
    fireEvent.change(raw, { target: { value: "## 偏好与习惯\n爱简洁" } });
    fireEvent.click(screen.getByTestId("evolution-settings-profile-save"));
    await waitFor(() => expect(api.memoryProfileSave).toHaveBeenCalledWith({ content: "## 偏好与习惯\n爱简洁" }));
  });

  it("重置画像需要确认，确认后清空", async () => {
    const onToast = vi.fn();
    render(<EvolutionSettingsPanel onToast={onToast} />);
    await waitFor(() => expect((screen.getByTestId("evolution-settings-profile-background") as HTMLTextAreaElement).value).toBe("做投研"));
    fireEvent.click(screen.getByTestId("evolution-settings-profile-reset"));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    await waitFor(() => expect(api.memoryProfileSave).toHaveBeenCalledWith({ content: "" }));
    await waitFor(() => expect((screen.getByTestId("evolution-settings-profile-background") as HTMLTextAreaElement).value).toBe(""));
    expect(onToast).toHaveBeenCalledWith("画像已重置");
  });

  it("进化开关写回 enabled", async () => {
    render(<EvolutionSettingsPanel />);
    const row = await screen.findByTestId("evolution-settings-enabled");
    const sw = row.querySelector("[role='switch'], input[type='checkbox'], button") as HTMLElement;
    await waitFor(() => expect(sw.hasAttribute("disabled")).toBe(false));
    fireEvent.click(sw);
    await waitFor(() => expect(api.memoryProfileSave).toHaveBeenCalledWith({ enabled: false }));
  });

  it("超出字数时禁止保存", async () => {
    render(<EvolutionSettingsPanel />);
    const background = await screen.findByTestId("evolution-settings-profile-background");
    await waitFor(() => expect((background as HTMLTextAreaElement).disabled).toBe(false));
    fireEvent.change(background, { target: { value: "字".repeat(1501) } });
    expect((screen.getByTestId("evolution-settings-profile-save") as HTMLButtonElement).disabled).toBe(true);
  });

  it("导入记忆：取提示词、粘贴回答、合并到画像四段", async () => {
    const onToast = vi.fn();
    render(<EvolutionSettingsPanel onToast={onToast} />);
    fireEvent.click(await screen.findByTestId("evolution-import-open"));
    await waitFor(() => expect(screen.getByTestId("evolution-import-prompt").textContent).toContain("请列出"));
    expect(api.memoryImportPrompt).toHaveBeenCalledWith("chatgpt");
    fireEvent.change(screen.getByTestId("evolution-import-source"), { target: { value: "claude" } });
    await waitFor(() => expect(api.memoryImportPrompt).toHaveBeenCalledWith("claude"));
    fireEvent.change(screen.getByTestId("evolution-import-text"), { target: { value: "你在做投研" } });
    fireEvent.click(screen.getByTestId("evolution-import-apply"));
    await waitFor(() => expect(api.memoryImportApply).toHaveBeenCalledWith({ source: "claude", text: "你在做投研" }));
    await waitFor(() => expect((screen.getByTestId("evolution-settings-profile-background") as HTMLTextAreaElement).value).toBe("导入后"));
    expect(onToast).toHaveBeenCalledWith("已更新 1 段画像，跳过 1 条。");
  });
});
