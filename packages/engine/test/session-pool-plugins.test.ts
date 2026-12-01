// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pluginExtensions, shadowedSkills, withoutShadowed } from "../src/session-pool";
import { pluginRuntimeExtension } from "../src/plugins/runtime-extension";

describe("技能屏蔽与插件扩展装载 (B1-10 运行时收尾 / B1-1a 收尾)", () => {
  it("withoutShadowed 去掉被覆盖目录（按真实路径比较），其余保留", () => {
    const root = mkdtempSync(join(tmpdir(), "ob-shadow-"));
    try {
      const legacy = join(root, "legacy", "demo");
      const plugin = join(root, "plugin", "demo");
      mkdirSync(legacy, { recursive: true });
      mkdirSync(plugin, { recursive: true });
      symlinkSync(legacy, join(root, "link"));
      const skills = [
        { name: "demo", baseDir: legacy },
        { name: "demo", baseDir: plugin },
        { name: "other", path: join(root, "other") },
        { name: "nodir" },
      ];
      expect(withoutShadowed(skills, [])).toBe(skills);
      // 旧加载器那份经符号链接登记，也要被认出
      expect(withoutShadowed(skills, [join(root, "link")]).map((s) => s.baseDir ?? s.path ?? s.name)).toEqual([plugin, join(root, "other"), "nodir"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("shadowedSkills / pluginExtensions：宿主回调缺失或抛错都不影响会话", () => {
    expect(shadowedSkills({}, "/w")).toEqual([]);
    expect(shadowedSkills({ skillShadows: () => ["/a"] }, "/w")).toEqual(["/a"]);
    expect(shadowedSkills({ skillShadows: () => { throw Error("boom"); } }, "/w")).toEqual([]);
    expect(pluginExtensions({})).toEqual([]);
    expect(pluginExtensions({ pluginExtensionPaths: () => ["/e.ts"] })).toEqual(["/e.ts"]);
    expect(pluginExtensions({ pluginExtensionPaths: () => { throw Error("boom"); } })).toEqual([]);
  });

  it("resources_discover 有主题目录时交出 themePaths，没有时不带该字段", () => {
    const discover = (themePaths?: string[]) => {
      let handler: (() => unknown) | undefined;
      pluginRuntimeExtension(() => ({ skillPaths: ["/s"], promptPaths: ["/p"], ...(themePaths ? { themePaths } : {}) }))({
        on: (name: string, h: () => unknown) => void (name === "resources_discover" && (handler = h)),
      } as unknown as ExtensionAPI);
      return handler!();
    };
    expect(discover(["/t"])).toEqual({ skillPaths: ["/s"], promptPaths: ["/p"], themePaths: ["/t"] });
    expect(discover([])).toEqual({ skillPaths: ["/s"], promptPaths: ["/p"] });
    expect(discover()).toEqual({ skillPaths: ["/s"], promptPaths: ["/p"] });
  });
});
