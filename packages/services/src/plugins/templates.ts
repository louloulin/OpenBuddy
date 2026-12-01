/**
 * 插件模板骨架 (§7.2)：PluginCreator 与官方内置市场 (B4-3) 共用。纯函数、不依赖 service / creator，
 * 让 builtin-marketplace → templates 与 creator → templates 都是单向依赖。
 */
export const PLUGIN_TEMPLATES = ["blank", "skill", "expert", "team", "connector", "command", "workflow", "app", "assistant"] as const;
export type PluginTemplate = (typeof PLUGIN_TEMPLATES)[number];

const skillFile = (name: string, description: string, prompts: [string, string, string], body: string) =>
  `---\nname: ${name}\ndescription: ${description}\nagent_created: true\nquickPrompts:\n${prompts.map((p) => `  - ${p}`).join("\n")}\n---\n\n${body}\n`;

/** Public view of the PluginCreator skeletons (official built-in marketplace, B4-3). */
export const pluginTemplateFiles = (template: PluginTemplate, id: string, description?: string): Record<string, string> =>
  templateFiles(template, id, description);

/** Skeleton files per template (§7.2). Text only, except `connector` which declares an MCP server (untrusted until installed + trusted). */
export function templateFiles(template: PluginTemplate, id: string, description?: string): Record<string, string> {
  const desc = description?.trim() || "（用一句话写清这个插件做什么）";
  const manifest = (extra: Record<string, unknown> = {}) =>
    `${JSON.stringify({ name: id, version: "0.1.0", description: desc, template, ...extra }, null, 2)}\n`;
  const skill = (name: string) =>
    skillFile(
      name,
      "（第三人称写清它做什么、在什么场景下使用，例如：整理会议纪要。当用户提到会议记录、纪要、待办提取时使用。）",
      ["（示例提问一）", "（示例提问二）", "（示例提问三）"],
      `# ${name}\n\n## 何时使用\n\n- （触发场景）\n\n## 步骤\n\n1. （第一步）\n2. （第二步）\n\n## 产出\n\n- （交付物与格式）`,
    );
  const expert = (name: string, role: string) =>
    `---\nname: ${name}\ndescription: ${role}\n---\n\n你是${role}。\n\n## 工作方式\n\n- （人设、语气、边界）\n\n## 示例\n\n- 用户：（示例问题）\n- 你：（示例回答）\n`;
  switch (template) {
    case "blank":
      return { ".openbuddy-plugin/plugin.json": manifest() };
    case "skill":
      return { ".openbuddy-plugin/plugin.json": manifest({ skills: "skills" }), [`skills/${id}/SKILL.md`]: skill(id) };
    case "expert":
      return { ".openbuddy-plugin/plugin.json": manifest({ agents: "agents" }), [`agents/${id}.md`]: expert(id, "（专家角色）") };
    case "team":
      return {
        ".openbuddy-plugin/plugin.json": manifest({ agents: "agents" }),
        "agents/planner.md": expert("planner", "（负责拆解任务的专家）"),
        "agents/executor.md": expert("executor", "（负责执行的专家）"),
        "agents/reviewer.md": expert("reviewer", "（负责复核的专家）"),
      };
    case "connector":
      return {
        ".openbuddy-plugin/plugin.json": manifest({ mcpServers: ".mcp.json" }),
        ".mcp.json": `${JSON.stringify({ mcpServers: { [id]: { command: "（启动命令）", args: [] } } }, null, 2)}\n`,
      };
    case "command":
      return { ".openbuddy-plugin/plugin.json": manifest({ commands: "commands" }), [`commands/${id}.md`]: `---\ndescription: （这个斜杠命令做什么）\n---\n\n（命令模板正文，可用 $ARGUMENTS）\n` };
    case "workflow":
      return {
        ".openbuddy-plugin/plugin.json": manifest({ skills: "skills", commands: "commands" }),
        [`skills/${id}/SKILL.md`]: skill(id),
        [`commands/${id}.md`]: `---\ndescription: （定时运行时使用的命令）\n---\n\n按 ${id} 技能完成本次定时任务。\n`,
      };
    case "app":
      return {
        ".openbuddy-plugin/plugin.json": manifest({ skills: "skills" }),
        [`skills/${id}/SKILL.md`]: skillFile(
          id,
          "（第三人称写清它做什么、在什么场景下使用；结果用卡片展示。）",
          ["（示例提问一）", "（示例提问二）", "（示例提问三）"],
          `# ${id}\n\n## 步骤\n\n1. （收集输入）\n2. （处理）\n3. 用 AI2UI 卡片展示结果（声明式 JSON，不写文件、不发请求）。`,
        ),
      };
    case "assistant":
      return {
        ".openbuddy-plugin/plugin.json": manifest({ skills: "skills", agents: "agents" }),
        [`agents/${id}.md`]: expert(id, "（数字助理的角色）"),
        [`skills/${id}/SKILL.md`]: skill(id),
      };
  }
}
