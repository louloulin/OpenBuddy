import { bool, text } from "@openbuddy/services/settings/settings";
import { buildSkillList, claudeSkillRoots, importClaudeSkills, setPreferredSkill } from "@openbuddy/services/plugins/skills";
import { join } from "node:path";
import type { Handler, HostContext, HostModule } from "../module.js";
/** §5.3 `skills` module. Skills, the 技能目录 (W2.7) and 我的指令 prompt templates (W2.7 / S8). */
export function skillsModule(ctx: HostContext): HostModule {
  const { engine } = ctx;
  // 内置技能包目录：目录只读扫描，随应用分发（asar 内也能读），用来填充技能市场的「精选技能」。
  const builtinSkillsRoot = ctx.options.builtinSkillsRoot;
  // 内置技能判定的根目录 (B1-10)：物化后的 <plugins>/builtin 与随应用分发的只读目录。按需读取，
  // 模块工厂在测试里可能没有 settings（modules.test.ts）。
  const builtinRootsOf = () => [join(ctx.settings.dir, "plugins", "builtin"), ...(builtinSkillsRoot ? [builtinSkillsRoot] : [])];
  const cwdOf = (p: Record<string, unknown>) => (typeof p.cwd === "string" && p.cwd ? p.cwd : engine.currentCwd);
  const commands: Record<string, Handler> = {
    // Skills 打通 (B1-10): 旧加载器的技能与注册表插件合并，同名按「项目 > 用户创建 > 市场 > 内置」标出生效的一份。
    skills_list: (p) => {
      const cwd = typeof p.cwd === "string" ? p.cwd : engine.currentCwd;
      const legacy = engine.skills.list(cwd);
      try {
        return buildSkillList(ctx.plugins(), legacy, { cwd, builtinRoots: builtinRootsOf() });
      } catch {
        return legacy;
      }
    },
    skills_set_preferred: async (p) => {
      const cwd = cwdOf(p);
      const list = setPreferredSkill(ctx.plugins(), engine.skills.list(cwd), { cwd, builtinRoots: builtinRootsOf() }, text(p.name), typeof p.path === "string" && p.path ? p.path : undefined);
      await engine.reload();
      return list;
    },
    // 导入 Claude Code 技能 (B1-10): ~/.claude/skills 与 <cwd>/.claude/skills 原地登记为单技能插件。
    skills_import_claude: async (p) => {
      const result = importClaudeSkills(ctx.plugins(), claudeSkillRoots(cwdOf(p)));
      if (result.imported.some((item) => !item.already)) await engine.reload();
      return result;
    },
    skills_add: async (p) => {
      await engine.skills.add(text(p.path));
      await engine.reload();
    },
    skills_remove: async (p) => {
      await engine.skills.remove(text(p.path));
      await engine.reload();
    },
    skills_toggle: async (p) => {
      engine.skills.toggle(text(p.name), bool(p.enabled));
      await engine.reload();
    },
    // 技能市场安装 (B1c): copy into <pi>/skills (idempotent), then reload so Pi discovers it.
    skills_install_from_catalog: async (p) => {
      const dirs = Array.isArray(p.dirs) ? p.dirs.filter((dir): dir is string => typeof dir === "string") : [];
      const result = await engine.skills.installFromCatalog(dirs, cwdOf(p));
      await engine.reload();
      return result;
    },
    // 导出 ZIP (B1c): only a discovered skill directory; the renderer chooses the target.
    skills_export_zip: (p) => engine.skills.exportZip(text(p.path), text(p.target), cwdOf(p)),
    commands_list: () => engine.commands(),
    // 技能目录 (pii W2.7): scan a marketplace root, read a SKILL.md before import.
    skills_catalog_default_root: () => engine.skillCatalog.defaultRoot(),
    skills_catalog_list_roots: (p) => engine.skillCatalog.listRoots(text(p.root)),
    skills_catalog_load: (p) => {
      // 渲染层没指定 builtinRoot 时用随应用分发的内置技能目录，技能市场才能把内置技能列为「精选」。
      const requested = typeof p.builtinRoot === "string" && p.builtinRoot ? p.builtinRoot : undefined;
      return engine.skillCatalog.load(
        typeof p.root === "string" && p.root ? p.root : undefined,
        requested ?? builtinSkillsRoot,
      );
    },
    skills_catalog_read_skill: (p) => engine.skillCatalog.readSkill(text(p.dir)),
    // 我的指令 (pii W2.7 / S8): Pi prompt templates in <agentDir>/prompts and trusted <cwd>/.pi/prompts.
    prompts_list: (p) => engine.prompts.list(cwdOf(p)),
    prompts_get: (p) => engine.prompts.get(p.scope === "workspace" ? "workspace" : "global", text(p.name), cwdOf(p)),
    prompts_save: (p) =>
      engine.prompts.save(
        p.scope === "workspace" ? "workspace" : "global",
        {
          name: text(p.name),
          ...(typeof p.description === "string" ? { description: p.description } : {}),
          ...(typeof p.argumentHint === "string" ? { argumentHint: p.argumentHint } : {}),
          content: typeof p.content === "string" ? p.content : "",
        },
        cwdOf(p),
      ),
    prompts_delete: (p) => engine.prompts.delete(p.scope === "workspace" ? "workspace" : "global", text(p.name), cwdOf(p)),
  };
  return { id: "skills", commands };
}
