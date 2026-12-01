import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PluginStudio, setFrontMatter, splitFrontMatter } from "../PluginStudio";
import { PluginStudioHost } from "../PluginStudioHost";
import { openPluginStudio } from "../open";

const source = (rel: string) => readFileSync(join(__dirname, rel), "utf8");
const hostSource = source("../PluginStudioHost.tsx");
const indexSource = source("../index.ts");
const appSource = source("../../../app/App.tsx");

const api = vi.hoisted(() => ({
  pluginDraftsList: vi.fn(),
  pluginDraftGet: vi.fn(),
  pluginDraftRead: vi.fn(),
  pluginDraftWrite: vi.fn(),
  pluginDraftValidate: vi.fn(),
}));
vi.mock("@openbuddy/client/api/discover", () => api);

const MANIFEST = ".openbuddy-plugin/plugin.json";
const files: Record<string, string> = {
  [MANIFEST]: JSON.stringify({ name: "demo", version: "0.1.0", description: "示例" }, null, 2) + "\n",
  "skills/demo/SKILL.md": "---\nname: demo\ndescription: 处理表格\n---\n正文\n",
};

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.pluginDraftsList.mockResolvedValue([{ id: "demo", name: "demo", path: "/x/drafts/demo" }]);
  api.pluginDraftGet.mockResolvedValue({
    id: "demo",
    name: "demo",
    version: "0.1.0",
    path: "/x/drafts/demo",
    files: [
      { path: ".openbuddy-plugin", kind: "dir" },
      { path: MANIFEST, kind: "file" },
      { path: "skills/demo/SKILL.md", kind: "file" },
    ],
  });
  api.pluginDraftRead.mockImplementation(async (_d: string, path: string) => ({ path, content: files[path] ?? "", binary: false, size: 1 }));
  api.pluginDraftWrite.mockResolvedValue({ path: MANIFEST, size: 1, draft: { id: "demo", name: "demo" } });
  api.pluginDraftValidate.mockResolvedValue({
    ok: true, path: "/x/drafts/demo", errors: [], warnings: [], findings: [],
    executable: { mcpServers: [], hookCount: 0, extensions: [] }, needsTrust: false,
  });
});

describe("插件工作室懒加载 (B2-6)", () => {
  it("only reaches PluginStudio through a dynamic import", () => {
    expect(hostSource).toMatch(/lazy\(\(\) => import\("\.\/PluginStudio"\)/);
    expect(hostSource).not.toMatch(/from "\.\/PluginStudio"/);
    expect(indexSource).not.toMatch(/PluginStudio"/);
    expect(appSource).toMatch(/import \{ PluginStudioHost \} from "\.\.\/features\/plugin-studio"/);
    expect(appSource).not.toMatch(/plugin-studio\/PluginStudio"/);
  });
});

describe("front matter helpers", () => {
  it("splits and updates keys", () => {
    const text = "---\nname: a\ndescription: \"b\"\n---\nbody\n";
    expect(splitFrontMatter(text)).toEqual({ meta: { name: "a", description: "b" }, body: "body\n" });
    expect(splitFrontMatter("plain")).toEqual({ meta: {}, body: "plain" });
    expect(setFrontMatter(text, "name", "z")).toBe("---\nname: z\ndescription: \"b\"\n---\nbody\n");
    expect(setFrontMatter(text, "when", "x")).toContain("when: x\n---");
    expect(setFrontMatter("body", "name", "n")).toBe("---\nname: n\n---\nbody");
  });
});

describe("PluginStudio", () => {
  it("opens the manifest, edits through the form, saves and checks", async () => {
    render(<PluginStudio initialDraft="demo" onClose={() => {}} />);
    const editor = (await screen.findByLabelText("文件内容")) as HTMLTextAreaElement;
    await waitFor(() => expect(editor.value).toContain("\"name\": \"demo\""));
    fireEvent.change(screen.getByDisplayValue("示例"), { target: { value: "新简介" } });
    expect(editor.value).toContain("新简介");
    fireEvent.click(screen.getByRole("button", { name: "检查" }));
    await waitFor(() => expect(api.pluginDraftValidate).toHaveBeenCalledWith("demo"));
    expect(api.pluginDraftWrite).toHaveBeenCalledWith("demo", MANIFEST, expect.stringContaining("新简介"));
    expect(await screen.findByText("检查通过，可以安装")).toBeInTheDocument();
  });

  it("switches to a skill file and previews its front matter", async () => {
    render(<PluginStudio initialDraft="demo" onClose={() => {}} />);
    fireEvent.click(await screen.findByTitle("skills/demo/SKILL.md"));
    expect(await screen.findByText("处理表格", { selector: ".ps-preview__desc" })).toBeInTheDocument();
    expect(screen.queryByText(/SKILL\.md/, { selector: ".ps-tree__tag" })).toBeNull();
  });

  it("host mounts the studio only after the open event", async () => {
    render(<PluginStudioHost />);
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => openPluginStudio("/x/drafts/demo"));
    expect(await screen.findByRole("dialog", { name: "插件工作室" })).toBeInTheDocument();
    await waitFor(() => expect(api.pluginDraftGet).toHaveBeenCalledWith("/x/drafts/demo"));
  });
});
