import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pluginTemplateFiles, type PluginTemplate } from "./templates.js";

/**
 * OpenBuddy 官方内置市场 (20261130-buddy B4-3)：随应用分发的本地市场。
 * electron-builder 只打包 dist 产物，所以这里在启动时用插件创建器模板（PLUGIN_TEMPLATES）
 * 把示例插件物化到 `<plugins>/builtin-marketplace/`，并写 `marketplace.json` 索引；内容不变则不重写。
 * 示例全部是纯文本（技能 / 专家 / 命令），不含可执行部分，安装后默认可信。
 */
export const BUILTIN_MARKETPLACE_NAME = "openbuddy-official";
export const BUILTIN_MARKETPLACE_VERSION = "1.0.0";

interface Example {
  id: string;
  template: PluginTemplate;
  description: string;
  category: string;
  tags: string[];
  /** Custom file set (relative path → content); used instead of the template skeleton. */
  files?: Record<string, string>;
}

/** Dataflare 知识库接入（20261202-dataflare-kb-plugin）：纯文本技能 + 命令，无可执行部分。 */
const DATAFLARE_KB_FILES: Record<string, string> = {
  ".openbuddy-plugin/plugin.json": `${JSON.stringify(
    { name: "dataflare-kb", version: BUILTIN_MARKETPLACE_VERSION, description: "接入 Dataflare 企业知识库：检索与使用引导", author: "OpenBuddy", skills: "skills", commands: "commands" },
    null,
    2,
  )}\n`,
  "skills/dataflare-kb/SKILL.md": `---
name: dataflare-kb
description: 使用 Dataflare 企业知识库查找公司云文档与内部资料。当用户提到 Dataflare、企业知识库、云文档、按权限检索公司资料时使用。
quickPrompts:
  - 在 Dataflare 知识库查一下……
  - 帮我找公司关于……的文档
  - Dataflare 里……的最新资料
---

# Dataflare 知识库

## 何时使用

- 用户要查公司内部文档、云文档或企业知识库里的资料。
- 用户提到 Dataflare，或应用「发现」页里的知识库。

## 怎么用

1. 应用内一级导航「发现」页内嵌了 Dataflare 知识库（\`https://aiwork-next.000878.xyz/\`）；登录状态保存在本机，重新打开应用后无需重复登录。
2. 引导用户在「发现」页登录并检索；需要精确引用时，让用户把命中的原文贴回来。
3. 页面空白或站点不允许内嵌时，提示用户点右上角「在新窗口打开」。

## 边界

- 不直接调用 Dataflare 的私有接口，也不保存账号或密码。
- 不编造文档内容；引用时以用户提供或页面展示的原文为准。
`,
  "commands/dataflare-kb.md": `---
description: 打开并使用 Dataflare 知识库
---

帮我使用 Dataflare 知识库：先说明在应用「发现」页或浏览器 https://aiwork-next.000878.xyz/ 打开并登录，再针对「$ARGUMENTS」给出检索关键词与建议。
`,
};

export const BUILTIN_EXAMPLES: Example[] = [
  { id: "dataflare-kb", template: "skill", description: "接入 Dataflare 企业知识库：技能 + 命令", category: "知识库", tags: ["知识库", "Dataflare", "检索"], files: DATAFLARE_KB_FILES },
  { id: "example-skill", template: "skill", description: "示例技能：从模板起步，写清触发场景、步骤与产出", category: "示例", tags: ["技能", "模板"] },
  { id: "example-expert", template: "expert", description: "示例专家：定义一个有固定人设与边界的专家", category: "示例", tags: ["专家", "模板"] },
  { id: "example-team", template: "team", description: "示例团队：拆解、执行、复核三位专家协作", category: "示例", tags: ["专家", "团队"] },
  { id: "example-command", template: "command", description: "示例命令：一个可用斜杠调用的命令模板", category: "示例", tags: ["命令", "模板"] },
  { id: "example-workflow", template: "workflow", description: "示例工作流：技能加定时命令，适合周期任务", category: "示例", tags: ["工作流", "定时"] },
  { id: "example-app", template: "app", description: "示例应用：用卡片展示结果的技能", category: "示例", tags: ["应用", "卡片"] },
  { id: "example-assistant", template: "assistant", description: "示例数字助理：专家人设加配套技能", category: "示例", tags: ["数字助理"] },
];

/** All files of the built-in marketplace (relative paths → content). */
export function builtinMarketplaceFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  const plugins: Array<Record<string, unknown>> = [];
  for (const example of BUILTIN_EXAMPLES) {
    const exampleFiles = example.files ?? pluginTemplateFiles(example.template, example.id, example.description);
    for (const [rel, content] of Object.entries(exampleFiles)) {
      // Official examples carry the author + a release version instead of the draft 0.1.0.
      files[`plugins/${example.id}/${rel}`] = rel.endsWith("plugin.json")
        ? `${JSON.stringify({ ...(JSON.parse(content) as Record<string, unknown>), version: BUILTIN_MARKETPLACE_VERSION, author: "OpenBuddy" }, null, 2)}\n`
        : content;
    }
    plugins.push({ name: example.id, source: `./plugins/${example.id}`, description: example.description, category: example.category, tags: example.tags });
  }
  files["marketplace.json"] = `${JSON.stringify({ name: BUILTIN_MARKETPLACE_NAME, owner: { name: "OpenBuddy" }, plugins }, null, 2)}\n`;
  return files;
}

/** Write (or refresh) the built-in marketplace under `dir`; stale files from older releases are removed. */
export function materializeBuiltinMarketplace(dir: string): string {
  const files = builtinMarketplaceFiles();
  const pluginsDir = join(dir, "plugins");
  if (existsSync(pluginsDir))
    for (const entry of readdirSync(pluginsDir)) if (!BUILTIN_EXAMPLES.some((example) => example.id === entry)) rmSync(join(pluginsDir, entry), { recursive: true, force: true });
  for (const [rel, content] of Object.entries(files)) {
    const path = join(dir, rel);
    if (existsSync(path) && readFileSync(path, "utf8") === content) continue;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  return dir;
}
