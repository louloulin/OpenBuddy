import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ThemeProvider } from "@openbuddy/ui/ThemeProvider";
import { DEFAULT_PERSONALIZATION, type AgentSettings } from "@openbuddy/protocol/agent-settings";

const mocks = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), list: vi.fn() }));
vi.mock("@openbuddy/client/api/model", () => ({ settingsAgentGet: mocks.get, settingsAgentSet: mocks.set }));
vi.mock("@openbuddy/client/api/providers", async (orig) => ({ ...(await orig<object>()), providersList: mocks.list }));

import { Info } from "@/shared/icons/lucide";
import { SettingGroup, SettingRow, SettingSwitch } from "../sections/shared";
import { SettingsPanel } from "../SettingsPanel";
import { PersonalizeSettingsPanel } from "../sections/PersonalizeSettingsPanel";
import { setLocale } from "../../../shared/i18n";

/** 20261130-buddy B0-2：设置行组件的结构与 WorkBuddy 实测数值（§3）。 */
describe("SettingGroup / SettingRow (B0-2)", () => {
  it("renders the group card, row text and control with the shared class names", () => {
    const onChange = vi.fn();
    const { container } = render(
      <SettingGroup title="分组">
        <SettingRow title="标题" desc="描述" control={<SettingSwitch label="开关" checked={false} onChange={onChange} />} />
        <SettingRow title="展开" testId="stacked"><div>内容</div></SettingRow>
      </SettingGroup>,
    );
    expect(screen.getByRole("heading", { name: "分组" }).className).toBe("setting-group__title");
    const card = container.querySelector(".setting-group.pref-card")!;
    expect(card.querySelectorAll(".setting-row.pref-row")).toHaveLength(2);
    expect(screen.getByText("标题").className).toContain("setting-row__title");
    expect(screen.getByText("描述").className).toContain("setting-row__desc");
    expect(screen.getByTestId("stacked").className).toContain("setting-row--stacked");
    fireEvent.click(screen.getByRole("switch", { name: "开关" }));
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("locks the measured values in the stylesheet: r12, 12px 16px, 14/500 title, 14/400 desc, 34×20 switch", () => {
    const css = readFileSync(join(__dirname, "../sections/setting-rows.css"), "utf8");
    const block = (selector: string) => css.slice(css.indexOf(selector)).split("}")[0];
    expect(block(".setting-group.setting-group")).toContain("border-radius: 12px");
    expect(block(".setting-row.setting-row,")).toContain("padding: 12px 16px");
    const title = block(".setting-row__title.setting-row__title {");
    expect(title).toContain("font-size: 14px");
    expect(title).toContain("font-weight: 500");
    const desc = block(".setting-row__desc.setting-row__desc {");
    expect(desc).toContain("font-size: 14px");
    expect(desc).toContain("font-weight: 400");
    expect(css).toContain("rgba(0, 0, 0, 0.7)");
    expect(css).toMatch(/\.setting-switch \.ob-switch__track\.ob-switch__track \{ width: 34px; height: 20px; \}/);
  });

  it("B0-3: the window variant fills the window and closes the window rather than an overlay", () => {
    const close = vi.spyOn(window, "close").mockImplementation(() => {});
    const { container } = render(
      <ThemeProvider>
        <SettingsPanel
          sections={[{ id: "about", label: "关于", icon: Info, render: () => <p>内容</p> }]}
          open
          initialSection="about"
          variant="window"
          onClose={() => {}}
        />
      </ThemeProvider>,
    );
    expect(container.querySelector(".settings-window-root")).toBeTruthy();
    expect(container.querySelector(".settings-modal--window")).toBeTruthy();
    expect(container.querySelector(".settings-modal-overlay")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(close).toHaveBeenCalled();
    close.mockRestore();
  });
});

const settings = (): AgentSettings => ({
  autoCompaction: { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 },
  autoRetry: { enabled: true, maxRetries: 3 },
  steeringMode: "one-at-a-time",
  followUpMode: "one-at-a-time",
  cacheWarming: "idle",
  favoriteModels: [],
  builtins: [],
  personalization: { ...DEFAULT_PERSONALIZATION },
  auxModel: null,
});

describe("PersonalizeSettingsPanel (B1-8)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    setLocale("zh-CN");
    let saved = settings();
    mocks.get.mockImplementation(async () => structuredClone(saved));
    mocks.set.mockImplementation(async (patch: { personalization?: object; auxModel?: string | null }) => {
      saved = { ...saved, personalization: { ...saved.personalization, ...patch.personalization }, ...(patch.auxModel !== undefined ? { auxModel: patch.auxModel } : {}) };
      return structuredClone(saved);
    });
    mocks.list.mockResolvedValue({
      providers: [{ id: "fixture", label: "Fixture", providerKind: "custom" }],
      models: [{ modelId: "fast", providerId: "fixture", name: "Fast" }],
    });
  });

  it("saves reply style, names and the auxiliary model through settings_agent_set", async () => {
    render(<ThemeProvider><PersonalizeSettingsPanel /></ThemeProvider>);
    const style = await screen.findByRole("combobox", { name: "回复风格" });
    await waitFor(() => expect(style).not.toBeDisabled());
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toContain("直言不讳");
    fireEvent.change(style, { target: { value: "socratic" } });
    await waitFor(() => expect(mocks.set).toHaveBeenCalledWith({ personalization: { replyStyle: "socratic" } }));
    expect(await screen.findByText("用提问引导思考、授人以渔")).toBeTruthy();

    const name = screen.getByRole("textbox", { name: "助手如何称呼你" });
    fireEvent.change(name, { target: { value: "老王" } });
    fireEvent.blur(name);
    await waitFor(() => expect(mocks.set).toHaveBeenCalledWith({ personalization: { userCallName: "老王" } }));

    const aux = screen.getByRole("combobox", { name: "辅助任务模型" });
    await screen.findByRole("option", { name: "Fast · Fixture" });
    fireEvent.change(aux, { target: { value: "model:fixture/fast" } });
    await waitFor(() => expect(mocks.set).toHaveBeenCalledWith({ auxModel: "model:fixture/fast" }));
  });
});
