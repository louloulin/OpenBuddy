import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PluginCreator } from "../src/plugins/creator";
import { PluginService } from "../src/plugins/service";
import { PluginStudio, draftRelPath } from "../src/plugins/studio";

let appData: string;
let studio: PluginStudio;
let drafts: string;
beforeEach(() => {
  appData = mkdtempSync(join(tmpdir(), "ob-studio-"));
  const plugins = join(appData, "plugins");
  const creator = new PluginCreator({ pluginsRoot: plugins, appData, service: new PluginService(plugins) });
  studio = new PluginStudio(creator);
  drafts = creator.draftsRoot;
  const put = (rel: string, content: string) => {
    mkdirSync(dirname(join(drafts, rel)), { recursive: true });
    writeFileSync(join(drafts, rel), content);
  };
  put("meeting-notes/.openbuddy-plugin/plugin.json", JSON.stringify({ name: "meeting-notes", version: "0.1.0", description: "会议纪要" }));
  put("meeting-notes/skills/meeting-notes/SKILL.md", "---\nname: meeting-notes\ndescription: 整理会议纪要。\n---\n\n# 纪要\n");
});
afterEach(() => rmSync(appData, { recursive: true, force: true }));

describe("plugin studio", () => {
  it("lists drafts and reads the file tree", () => {
    const list = studio.list();
    expect(list.map((d) => d.id)).toEqual(["meeting-notes"]);
    expect(list[0]).toMatchObject({ name: "meeting-notes", version: "0.1.0", fileCount: 2 });
    const draft = studio.get("meeting-notes");
    expect(draft.files.map((f) => f.path)).toContain("skills/meeting-notes/SKILL.md");
    expect(studio.get(join(drafts, "meeting-notes")).id).toBe("meeting-notes");
  });

  it("reads and writes files inside the draft", () => {
    expect(studio.read("meeting-notes", "skills/meeting-notes/SKILL.md").content).toContain("# 纪要");
    const res = studio.write("meeting-notes", "skills/meeting-notes/references/a.md", "hello");
    expect(res).toMatchObject({ path: "skills/meeting-notes/references/a.md", size: 5 });
    expect(readFileSync(join(drafts, "meeting-notes/skills/meeting-notes/references/a.md"), "utf8")).toBe("hello");
    expect(studio.validate("meeting-notes")).toHaveProperty("ok");
  });

  it("rejects ../, absolute and backslash paths", () => {
    for (const bad of ["../x.md", "a/../../x", "/etc/passwd", "a\\b", "C:/x", "a\0b"]) expect(() => draftRelPath(bad)).toThrow(/plugin_path_outside_drafts/);
    expect(() => studio.write("meeting-notes", "../other/x.md", "x")).toThrow(/plugin_path_outside_drafts/);
    expect(() => studio.read("../meeting-notes", "x")).toThrow(/plugin_path_outside_drafts/);
    expect(() => studio.get("/tmp/meeting-notes")).toThrow(/plugin_path_outside_drafts/);
  });

  it("refuses symlinks on the draft, path segments and target", () => {
    const outside = join(appData, "outside");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "secret.txt"), "secret");
    symlinkSync(outside, join(drafts, "linked-draft"));
    expect(() => studio.get("linked-draft")).toThrow(/plugin_path_outside_drafts/);
    expect(studio.list().map((d) => d.id)).toEqual(["meeting-notes"]);

    symlinkSync(outside, join(drafts, "meeting-notes/skills/escape"));
    expect(() => studio.read("meeting-notes", "skills/escape/secret.txt")).toThrow(/plugin_path_outside_drafts/);
    expect(() => studio.write("meeting-notes", "skills/escape/new.txt", "x")).toThrow(/plugin_path_outside_drafts/);
    symlinkSync(join(outside, "secret.txt"), join(drafts, "meeting-notes/link.txt"));
    expect(() => studio.read("meeting-notes", "link.txt")).toThrow(/plugin_path_outside_drafts/);
    expect(() => studio.write("meeting-notes", "link.txt", "x")).toThrow(/plugin_path_outside_drafts/);
    expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("secret");
    expect(studio.get("meeting-notes").files.find((f) => f.path === "link.txt")?.kind).toBe("symlink");
  });

  it("enforces size limits and missing drafts", () => {
    expect(() => studio.write("meeting-notes", "big.txt", "x".repeat(600 * 1024))).toThrow(/plugin_file_too_large/);
    expect(() => studio.get("missing-one")).toThrow(/plugin_not_found/);
    expect(() => studio.read("meeting-notes", "nope.md")).toThrow(/plugin_not_found/);
  });
});
