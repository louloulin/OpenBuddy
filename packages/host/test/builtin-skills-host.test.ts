// @vitest-environment node
/**
 * WorkBuddy 内置技能包在真实宿主上的接线 (20261130-buddy 补充)：
 * - `skills_catalog_load` 不传 builtinRoot 时用随应用分发的目录，技能市场才能把内置技能列为「精选」；
 * - `skills_list` 通过注册表把内置包里的技能列成 builtin tier；
 * - 技能被物化到 `<userData>/plugins/builtin/openbuddy-workbuddy-skills/skills/`。
 */
import { afterEach, expect, it } from "vitest";
import { mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createEngineHandlers } from "@openbuddy/host/handlers";

const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

const builtinSkillsRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "services", "builtin-skills");

it("内置技能包：技能市场精选、技能列表 builtin tier、物化到 plugins/builtin", { timeout: 120_000 }, async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "openbuddy-builtin-skills-")));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const userData = join(root, "userData");
  const cwd = join(root, "workspace");
  const app = await createEngineHandlers({
    userDataDir: userData,
    builtinSkillsRoot,
    safeStorage: { isEncryptionAvailable: () => true, encryptString: (v: string) => Buffer.from(v), decryptString: (b: Buffer) => b.toString() },
    emit: () => {},
    shell: { openPath: async () => "", showItemInFolder: () => {}, openExternal: async () => {} },
  });
  cleanups.push(() => app.dispose());
  const h = app.handlers as Record<string, (p: Record<string, unknown>) => Promise<any>>;

  // 技能市场：默认 builtinRoot 让内置技能成为精选。
  const catalog = await h.skills_catalog_load({});
  const featured = catalog.skills.filter((s: { featured?: boolean }) => s.featured);
  expect(featured.length).toBeGreaterThanOrEqual(25);
  const names = featured.map((s: { name: string }) => s.name);
  expect(names).toContain("sites");
  expect(names).toContain("workbuddy-pdf");
  expect(names).toContain("workbuddy-pptx");

  // 技能列表：注册表把内置包列成 builtin tier。
  const list = await h.skills_list({ cwd });
  const builtin = list.filter((s: { tier?: string }) => s.tier === "builtin");
  expect(builtin.length).toBeGreaterThanOrEqual(25);
  expect(builtin.every((s: { pluginId?: string }) => s.pluginId === "openbuddy-workbuddy-skills")).toBe(true);

  // 物化：技能目录落在 userData 下，Pi 从磁盘读取。
  const skillsRoot = join(userData, "pi", "plugins", "builtin", "openbuddy-workbuddy-skills", "skills");
  const dirs = readdirSync(skillsRoot).filter((name) => statSync(join(skillsRoot, name)).isDirectory());
  expect(dirs.length).toBeGreaterThanOrEqual(25);
});
