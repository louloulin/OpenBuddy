import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const list = vi.fn();
const create = vi.fn();
const validate = vi.fn();
const openPath = vi.fn();
const startCreateByChat = vi.fn();

vi.mock("@openbuddy/client/api/discover", () => ({
  pluginDraftsList: (...args: unknown[]) => list(...args),
  pluginDraftCreate: (...args: unknown[]) => create(...args),
  pluginDraftValidate: (...args: unknown[]) => validate(...args),
}));
vi.mock("@openbuddy/client/api/files", () => ({ openPath: (...args: unknown[]) => openPath(...args) }));
vi.mock("../../shared/create-by-chat", () => ({
  CREATE_SLOT: "X",
  CREATE_PLUGIN_PROMPT: "创建一个插件",
  startCreateByChat: (...args: unknown[]) => startCreateByChat(...args),
}));

import { PluginDeveloperPanel } from "../PluginDeveloperPanel";

const draft = { id: "demo", name: "demo", path: "/app/plugins/drafts/demo", updatedAt: "2026-12-02T00:00:00.000Z", fileCount: 2 };

beforeEach(() => {
  list.mockReset().mockResolvedValue([draft]);
  create.mockReset();
  validate.mockReset();
  openPath.mockReset();
  startCreateByChat.mockReset();
});

describe("PluginDeveloperPanel (20261202-plugin-dev)", () => {
  it("列出草稿，点校验后展示 errors / warnings", async () => {
    validate.mockResolvedValue({
      ok: false,
      path: draft.path,
      errors: [{ file: ".openbuddy-plugin/plugin.json", message: "缺少 name" }],
      warnings: [{ message: "version 建议用 x.y.z" }],
      findings: [],
      executable: { mcpServers: [], hookCount: 0, extensions: [] },
      needsTrust: false,
    });
    render(<PluginDeveloperPanel onToast={vi.fn()} />);
    expect(await screen.findByText("demo")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "校验" }));
    await waitFor(() => expect(validate).toHaveBeenCalledWith("demo"));
    expect(await screen.findByText("缺少 name")).toBeInTheDocument();
    expect(screen.getByText("version 建议用 x.y.z")).toBeInTheDocument();
    expect(screen.getByText("未通过")).toBeInTheDocument();
  });

  it("从表单创建草稿（模板默认 skill）", async () => {
    create.mockResolvedValue({ ...draft, id: "meeting", name: "meeting" });
    list.mockResolvedValue([]);
    render(<PluginDeveloperPanel onToast={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("插件名"), { target: { value: "meeting" } });
    fireEvent.click(screen.getByRole("button", { name: /创建草稿/ }));
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ name: "meeting", template: "skill" })));
  });

  it("打开草稿目录", async () => {
    openPath.mockResolvedValue(undefined);
    render(<PluginDeveloperPanel onToast={vi.fn()} />);
    await screen.findByText("demo");
    fireEvent.click(screen.getByRole("button", { name: "打开位置" }));
    await waitFor(() => expect(openPath).toHaveBeenCalledWith(draft.path));
  });
});
