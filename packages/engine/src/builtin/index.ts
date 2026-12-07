import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { EngineContext } from "../engine-context.js";
import { todoBuiltin } from "./todo.js";
import { modeExtension } from "./mode.js";
import { persona } from "./persona.js";
import { memoryBuiltin } from "./memory.js";
import { evolutionBuiltin } from "./evolution.js";
import { subagentBuiltin } from "./subagent.js";
import { officeBuiltin } from "./office.js";
import { appRecommendBuiltin } from "./app-recommend.js";
import { recommendBuiltin } from "./recommend.js";
import { pluginCreatorBuiltin } from "./plugin-creator.js";
import { personalizationBuiltin } from "./personalization.js";
import { RENDER_UI_TOOL, createRenderUiExtension } from "./render-ui.js";
import { COMPUTER_USE_TOOL, createComputerUseExtension } from "./computer-use.js";
import { BROWSER_USE_TOOL, createBrowserUseExtension } from "./browser-use.js";
import { KNOWLEDGE_PROPOSE_TOOL, KNOWLEDGE_READ_TOOL, createKnowledgeProposeExtension, createKnowledgeReadExtension } from "./knowledge-use.js";
import { trackBuiltinTools } from "./reserved-tools.js";

/**
 * Built-in extension channel (20261116-pii §5, W0.5): trusted, app-provided Pi extensions such as
 * mode persistence, expert persona, todo/plan, memory and sub-agents.
 *
 * - They are registered after the permission gate, checkpoints and MCP, and before user
 *   extensions, so every tool they add still goes through the permission gate.
 * - They are NOT governed by the user-extension master switch or folder trust (they are the
 *   app's own code), but each can be turned off individually through `enabled` (W0.4 settings).
 * - Tools they register must start with `ob_` and be declared in `tools`; the session tool
 *   allowlist names the declared tools of the enabled built-ins, and extensions loaded from disk
 *   cannot register `ob_*` names (reserved-tools.ts).
 * - Per-session state belongs in session entries (custom entries or tool-result `details`), so
 *   forks, branch switches and regenerations stay correct; only cross-session data (experts,
 *   memory) lives in files.
 */
export interface BuiltinContext {
  engine: EngineContext;
  sessionId: string;
  cwd: string;
}

export interface BuiltinExtension {
  /** Stable id; also the key used to switch it off in the agent settings. */
  id: string;
  /** Name and one-line explanation shown in 设置 · 智能体 (Chinese UI). */
  label?: string;
  description?: string;
  /** Tool names it registers (each must start with `ob_`), for documentation and settings UI. */
  tools?: readonly string[];
  create(ctx: BuiltinContext): ExtensionFactory;
}

/** Each built-in appends itself here (one file per built-in under `builtin/`). */
export const BUILTIN_EXTENSIONS: BuiltinExtension[] = [
  {
    id: "mode",
    label: "模式记忆",
    description: "把做一做 / 想一想 / 问一问记在会话里：重新打开、分叉或切换分支后自动恢复",
    create: (ctx) => modeExtension(ctx),
  },
  persona, // 专家人设 (W2.2)
];
// W3.1 plan / todo (`ob_todo`).
BUILTIN_EXTENSIONS.push(todoBuiltin);
// W5.2 / W5.3 memory injection and `ob_remember`.
BUILTIN_EXTENSIONS.push(memoryBuiltin);
// 20261130-buddy B3-1 进化信号：回合结束写 `turn` 记录（refs + 计数，不存正文）。
BUILTIN_EXTENSIONS.push(evolutionBuiltin);
// W3.4 sub-agents (`ob_subagent`): child sessions in the pool, parallel or chained.
BUILTIN_EXTENSIONS.push(subagentBuiltin);
// B2b office artifacts (`ob_docx` / `ob_xlsx` / `ob_pptx`): real OOXML through officegen.
BUILTIN_EXTENSIONS.push(officeBuiltin);
// U5 / UP-6.1 应用推荐 (`ob_app_recommend`)：只读，结果驱动聊天里的推荐卡。
BUILTIN_EXTENSIONS.push(appRecommendBuiltin);
// 20261130-buddy B2-8 对话中推荐 (`ob_recommend`)：应用 / 技能 / 专家 / 未连接的连接器 / 做成插件。
BUILTIN_EXTENSIONS.push(recommendBuiltin);
// §8.5 M2-5 AI2UI 卡片 (`ob_render_ui`)：模型发声明式 JSON，宿主校验后渲染成卡片。
// 这里内联注册（而不是从 render-ui.ts 导入 builtin 对象），避免 index ↔ render-ui 的循环导入。
BUILTIN_EXTENSIONS.push({
  id: "render-ui",
  label: "AI2UI 卡片",
  description: "模型用声明式 JSON 描述卡片，界面校验后渲染（只读；不写文件、不发请求）",
  tools: [RENDER_UI_TOOL] as readonly string[],
  create: () => createRenderUiExtension(),
});
// B2-1 / B2-2 Plugin Creator：内置创建技能 + `ob_plugin_scaffold / validate / try / package`、`ob_skill_manage`。
BUILTIN_EXTENSIONS.push(pluginCreatorBuiltin);
// 20261130-buddy B1-8 个性化：称呼、回复风格、长期指令、人设、简洁模式追加到系统提示词。
BUILTIN_EXTENSIONS.push(personalizationBuiltin);
// 20261204-cu 电脑操控：原生能力由桌面宿主经 `engine.computerUse` 端口提供；没有端口的宿主不注册工具。
BUILTIN_EXTENSIONS.push({
  id: "computer-use",
  label: "电脑操控",
  description: "在已授权的本机应用里读界面并执行点击、输入等操作；每次调用都由用户在本机确认",
  tools: [COMPUTER_USE_TOOL] as readonly string[],
  create: (ctx) => createComputerUseExtension(ctx.engine.computerUse),
});
// 20261206 BR-2 浏览器操控：能力来自用户 Chrome 里的 OpenBuddy 扩展，经 `engine.browserUse` 端口提供；
// 扩展没连上就没有端口可用，工具不注册（fail-closed，不退回隔离浏览器）。
BUILTIN_EXTENSIONS.push({
  id: "browser-use",
  label: "浏览器操控",
  description: "在用户 Chrome 里读页面并执行点击、输入等操作；扩展未连接时不提供该能力",
  tools: [BROWSER_USE_TOOL] as readonly string[],
  create: (ctx) => createBrowserUseExtension(ctx.engine.browserUse),
});

// 20261206 KB-5 知识空间：只读检索 / 读取 / 证据 + 只产待审提案（改写 / 链接 / 创建）。
// 宿主经 `engine.knowledgeUse` 注入实现；每次调用按 KB-3 的 tool 平面授权判定。
BUILTIN_EXTENSIONS.push({
  id: "knowledge-read",
  label: "知识检索",
  description: "检索并读取已批准的投研知识，从资料舱取证据（外部内容套不可信信封）；受模型读授权约束",
  tools: [KNOWLEDGE_READ_TOOL] as readonly string[],
  create: (ctx) => createKnowledgeReadExtension(ctx.engine.knowledgeUse),
});
BUILTIN_EXTENSIONS.push({
  id: "knowledge-propose",
  label: "知识提案",
  description: "把创建 / 改写 / 加链接写成待审提案，批准前不写笔记；受模型写授权约束",
  tools: [KNOWLEDGE_PROPOSE_TOOL] as readonly string[],
  create: (ctx) => createKnowledgeProposeExtension(ctx.engine.knowledgeUse),
});

/**
 * Factories for one session, in registration order, skipping the ones switched off. Their tool
 * definitions are recorded (reserved-tools.ts) so the permission gate can tell them from look-alikes.
 */
export function builtinFactories(ctx: BuiltinContext, enabled: (id: string) => boolean = () => true): ExtensionFactory[] {
  return BUILTIN_EXTENSIONS.filter((b) => enabled(b.id)).map((b) => trackBuiltinTools(b.id, b.tools ?? [], b.create(ctx)));
}
/** Tool names of the enabled built-ins: the session tool allowlist names exactly these (no `ob_*`). */
export function builtinToolNames(enabled: (id: string) => boolean = () => true): string[] {
  return BUILTIN_EXTENSIONS.filter((b) => enabled(b.id)).flatMap((b) => [...(b.tools ?? [])]);
}
export { isBuiltinToolDefinition, reserveBuiltinToolNames } from "./reserved-tools.js";
export { readBranchHistory, readBranchState, writeBranchState } from "./session-state.js";
export type { BranchReader, EntryWriter } from "./session-state.js";
