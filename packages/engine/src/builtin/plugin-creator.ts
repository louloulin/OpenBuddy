import { join } from "node:path";
import { SessionManager, type ExtensionFactory, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { PLUGIN_TEMPLATES, PluginCreator, materializeCreatorSkills, type DraftValidation, type PluginTemplate } from "@openbuddy/services/plugins/creator";
import { PluginService } from "@openbuddy/services/plugins/service";
import type { EngineContext } from "../engine-context.js";
import type { Slot } from "../types.js";

/**
 * Plugin Creator 内置扩展 (20261130-buddy §7.3 / §7.4，B2-1 / B2-2)：
 * - 把内置的 plugin-creator / skill-creator / expert-creator 技能写到 `<appData>/plugins/builtin/` 并经
 *   `resources_discover` 交给 Pi；
 * - 注册 `ob_plugin_scaffold / validate / try / package` 与 `ob_skill_manage`。文件逻辑都在
 *   `@openbuddy/services/plugins/creator`，这里只做参数解析与试跑会话编排。
 * 安装、卸载、启停、信任不提供给模型（§7.4）。
 */
export const PLUGIN_TOOLS = ["ob_plugin_scaffold", "ob_plugin_validate", "ob_plugin_try", "ob_plugin_package", "ob_skill_manage"] as const;

const TRY_TIMEOUT_MS = 10 * 60_000;
/** Trial sessions may not start trials of their own. */
const trialSessions = new Set<string>();

export interface PluginCreatorContext {
  engine: EngineContext;
  sessionId: string;
  cwd: string;
}

type Result = { content: Array<{ type: "text"; text: string }>; details: Record<string, unknown>; isError?: boolean };

const text = (value: string, details: Record<string, unknown> = {}, isError = false): Result => ({ content: [{ type: "text", text: value }], details, ...(isError ? { isError } : {}) });
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const str = (value: unknown) => (typeof value === "string" ? value : undefined);
const schema = (value: Record<string, unknown>) => value as unknown as ToolDefinition["parameters"];

function summary(check: DraftValidation): string {
  const lines = [check.ok ? `校验通过：${check.path}` : `校验未通过：${check.path}`];
  if (check.manifest) {
    const m = check.manifest;
    const parts = [
      m.skillNames.length ? `技能 ${m.skillNames.join("、")}` : "",
      m.agentNames.length ? `专家 ${m.agentNames.join("、")}` : "",
      m.commandNames.length ? `命令 ${m.commandNames.join("、")}` : "",
      Object.keys(m.mcpServers).length ? `连接器 ${Object.keys(m.mcpServers).join("、")}` : "",
      m.hookCount ? `hooks ${m.hookCount} 个` : "",
      m.extensions.length ? `扩展 ${m.extensions.join("、")}` : "",
    ].filter(Boolean);
    lines.push(`插件 ${m.name}（${m.id} ${m.version}）：${parts.join("；") || "暂无组成部分"}`);
  }
  for (const issue of check.errors) lines.push(`✗ ${issue.file ? `${issue.file}：` : ""}${issue.message}`);
  for (const issue of check.warnings) lines.push(`! ${issue.file ? `${issue.file}：` : ""}${issue.message}`);
  if (check.needsTrust) lines.push("含可执行部分（连接器 / hooks / 扩展）：安装后默认不信任，需用户在插件页点「信任」才会运行。");
  return lines.join("\n");
}

/**
 * 草稿卡数据 (B2-4)：前端 PluginDraftCard 只读这份结构，不解析文本摘要。
 * 组成部分 / 权限（可执行部分需信任）/ 校验结果都来自同一次 validate。
 */
export interface PluginDraftCardData {
  path: string;
  name: string;
  id?: string;
  version?: string;
  description?: string;
  parts: { skills: string[]; agents: string[]; commands: string[]; connectors: string[]; hookCount: number; extensions: string[] };
  needsTrust: boolean;
  validation: { ok: boolean; errors: string[]; warnings: string[] };
  trial?: { status: "done" | "failed" | "cancelled"; summary: string; error?: string; ms: number };
}

const issueText = (issue: { file?: string; message: string }) => `${issue.file ? `${issue.file}：` : ""}${issue.message}`;

export function draftCardOf(check: DraftValidation, trial?: PluginDraftCardData["trial"]): PluginDraftCardData {
  const m = check.manifest;
  return {
    path: check.path,
    name: m?.name ?? check.path.split(/[\\/]/).filter(Boolean).pop() ?? check.path,
    ...(m ? { id: m.id, version: m.version, ...(m.description ? { description: m.description } : {}) } : {}),
    parts: {
      skills: m?.skillNames ?? [],
      agents: m?.agentNames ?? [],
      commands: m?.commandNames ?? [],
      connectors: m ? Object.keys(m.mcpServers) : check.executable.mcpServers,
      hookCount: m?.hookCount ?? check.executable.hookCount,
      extensions: m?.extensions ?? check.executable.extensions,
    },
    needsTrust: check.needsTrust,
    validation: { ok: check.ok, errors: check.errors.map(issueText), warnings: check.warnings.map(issueText) },
    ...(trial ? { trial } : {}),
  };
}

function answerOf(slot: Slot): string {
  const messages = slot.session.sessionManager.buildSessionContext().messages ?? [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i] as { role?: string; content?: unknown };
    if (message.role !== "assistant") continue;
    if (typeof message.content === "string") return message.content.trim();
    if (Array.isArray(message.content))
      return message.content
        .filter((part): part is { type: "text"; text: string } => !!part && part.type === "text" && typeof part.text === "string")
        .map((part) => part.text)
        .join("\n")
        .trim();
  }
  return "";
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function createPluginCreatorExtension({ engine, sessionId, cwd }: PluginCreatorContext): ExtensionFactory {
  const pluginsRoot = join(engine.settings.dir, "plugins");
  const creator = () => new PluginCreator({ pluginsRoot, appData: engine.settings.dir, service: new PluginService(pluginsRoot) });

  return (pi) => {
    pi.on("resources_discover", () => {
      try {
        return { skillPaths: materializeCreatorSkills(pluginsRoot).skillPaths };
      } catch {
        return {};
      }
    });

    pi.registerTool({
      name: "ob_plugin_scaffold",
      label: "生成插件草稿",
      description: [
        "Create an OpenBuddy plugin draft under <appData>/plugins/drafts/<name>/ from a template, then write files into it.",
        "Pass `files` (paths relative to the draft) to write real content; with an existing draft, `files` alone adds or replaces files.",
        "Only the drafts directory can be written. Skills need front matter with name, description (third person: what it does + when to use), agent_created: true and exactly 3 quickPrompts.",
      ].join(" "),
      promptSnippet: "Create or update a plugin draft (templates: blank, skill, expert, team, connector, command, workflow, app, assistant)",
      parameters: schema({
        type: "object",
        properties: {
          template: { type: "string", enum: [...PLUGIN_TEMPLATES], description: "Skeleton to start from" },
          name: { type: "string", description: "Plugin name (lowercase-dashed; also the draft folder name)" },
          description: { type: "string", description: "One-line plugin description" },
          files: {
            type: "array",
            items: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"], additionalProperties: false },
            description: "Files to write into the draft (relative paths)",
          },
          overwrite: { type: "boolean", description: "Recreate an existing draft from the template" },
        },
        required: ["template", "name"],
        additionalProperties: false,
      }),
      executionMode: "sequential",
      async execute(_id, params) {
        const value = (params ?? {}) as Record<string, unknown>;
        try {
          const files = Array.isArray(value.files)
            ? value.files.flatMap((item) => {
                const file = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
                return typeof file.path === "string" && typeof file.content === "string" ? [{ path: file.path, content: file.content }] : [];
              })
            : undefined;
          const result = creator().scaffold({
            template: String(value.template) as PluginTemplate,
            name: String(value.name ?? ""),
            ...(str(value.description) ? { description: str(value.description) } : {}),
            ...(files ? { files } : {}),
            overwrite: value.overwrite === true,
          });
          return text(`草稿已写入 ${result.path}\n${result.files.map((file) => `- ${file}`).join("\n")}\n下一步：替换占位内容后调用 ob_plugin_validate。`, result);
        } catch (error) {
          return text(errorText(error), {}, true);
        }
      },
    });

    pi.registerTool({
      name: "ob_plugin_validate",
      label: "校验插件草稿",
      description:
        "Validate a plugin draft (read-only): manifest schema, skill front matter (name, description, agent_created, 3 quickPrompts), name conflicts, file sizes, referenced paths and the security scan. Fix the errors and validate again (at most 3 rounds).",
      promptSnippet: "Validate a plugin draft before trying or packaging it",
      parameters: schema({
        type: "object",
        properties: { path: { type: "string", description: "Draft name or path under the drafts directory" } },
        required: ["path"],
        additionalProperties: false,
      }),
      async execute(_id, params) {
        try {
          const check = creator().validate(String((params as Record<string, unknown>)?.path ?? ""));
          return text(summary(check), { ok: check.ok, path: check.path, errors: check.errors, warnings: check.warnings, executable: check.executable, needsTrust: check.needsTrust, draft: draftCardOf(check) });
        } catch (error) {
          return text(errorText(error), {}, true);
        }
      },
    });

    pi.registerTool({
      name: "ob_plugin_try",
      label: "试跑插件草稿",
      description:
        "Try a plugin draft in a temporary isolated session: only its skills, commands and agent personas are loaded (MCP servers, hooks and extensions never run during a trial), the given prompt is sent, and the answer comes back here. The trial inherits this session's mode.",
      promptSnippet: "Run a plugin draft once in an isolated trial session",
      parameters: schema({
        type: "object",
        properties: {
          path: { type: "string", description: "Draft name or path under the drafts directory" },
          prompt: { type: "string", description: "The user's original request to try the draft with" },
        },
        required: ["path", "prompt"],
        additionalProperties: false,
      }),
      executionMode: "sequential",
      async execute(_id, params, signal) {
        const value = (params ?? {}) as Record<string, unknown>;
        const prompt = str(value.prompt)?.trim();
        if (!prompt) return text("缺少 prompt。", {}, true);
        if (trialSessions.has(sessionId)) return text("试跑会话里不能再开试跑。", {}, true);
        let trial: ReturnType<PluginCreator["trial"]>;
        try {
          trial = creator().trial(String(value.path ?? ""));
        } catch (error) {
          return text(errorText(error), {}, true);
        }
        const sections = [
          `你正在试跑插件草稿「${trial.validation.manifest?.name ?? trial.path}」。只按下面加载的内容工作；这是一次试跑，不要安装或修改插件文件。`,
          ...trial.agents.map((agent) => `## 专家人设：${agent.name}\n\n${agent.body}`),
          ...trial.skills.map((skill) => `## 已加载技能：${skill.name}\n\n${skill.description}\n\n${skill.body}`),
          ...trial.commands.map((command) => `## 斜杠命令 /${command.name}\n\n${command.body}`),
          `---\n\n${prompt}`,
        ];
        const untrusted = trial.untrusted;
        const skipped = [
          untrusted.mcpServers.length ? `连接器 ${untrusted.mcpServers.join("、")}` : "",
          untrusted.hookCount ? `hooks ${untrusted.hookCount} 个` : "",
          untrusted.extensions.length ? `扩展 ${untrusted.extensions.join("、")}` : "",
        ].filter(Boolean);
        const started = Date.now();
        let slot: Slot | undefined;
        let status: "done" | "failed" | "cancelled" = "failed";
        let answer = "";
        let failure: string | undefined;
        try {
          slot = await engine.open(SessionManager.inMemory(cwd), undefined, undefined, undefined, { parentId: sessionId, agentName: "插件试跑" });
          trialSessions.add(slot.id);
          const parentMode = engine.modes.get(sessionId);
          if (parentMode && parentMode !== "craft") engine.setMode(slot.id, parentMode);
          engine.emit("agent://subagent", { parentId: sessionId, childId: slot.id, status: "started", agent: "插件试跑", index: 0, task: prompt.slice(0, 500) });
          const turn = engine.send(slot.id, sections.join("\n\n"));
          const deadline = started + TRY_TIMEOUT_MS;
          while (slot.busy && Date.now() < deadline && !signal?.aborted) await sleep(100);
          if (slot.busy) {
            slot.cancelledGeneration = slot.generation;
            await slot.session.abort();
            status = "cancelled";
            failure = signal?.aborted ? "试跑已取消" : "试跑超时";
          } else {
            await turn.catch(() => {});
            answer = answerOf(slot);
            status = answer ? "done" : "failed";
            if (!answer) failure = "试跑没有给出回答";
          }
        } catch (error) {
          failure = errorText(error);
        } finally {
          if (slot) {
            engine.emit("agent://subagent", { parentId: sessionId, childId: slot.id, status, agent: "插件试跑", index: 0, summary: answer.slice(0, 500), error: failure, ms: Date.now() - started });
            trialSessions.delete(slot.id);
            await engine.close(slot.id).catch(() => {});
          }
        }
        const head = [
          status === "done" ? "试跑完成。" : `试跑未完成：${failure ?? status}`,
          skipped.length ? `试跑时未运行（需安装并信任后才会运行）：${skipped.join("；")}` : "",
          trial.validation.ok ? "" : `注意：草稿还有 ${trial.validation.errors.length} 个校验错误。`,
        ].filter(Boolean);
        return text(`${head.join("\n")}${answer ? `\n\n试跑回答：\n${answer}` : ""}`, {
          status,
          answer,
          error: failure,
          skipped: untrusted,
          ms: Date.now() - started,
          draft: draftCardOf(trial.validation, { status, summary: answer.slice(0, 500), ...(failure ? { error: failure } : {}), ms: Date.now() - started }),
        }, status !== "done");
      },
    });

    pi.registerTool({
      name: "ob_plugin_package",
      label: "打包插件草稿",
      description: "Package a validated plugin draft: write checksums.json into the draft and a zip under the drafts directory. Does not install anything.",
      promptSnippet: "Package a validated plugin draft into a zip",
      parameters: schema({
        type: "object",
        properties: { path: { type: "string", description: "Draft name or path under the drafts directory" } },
        required: ["path"],
        additionalProperties: false,
      }),
      executionMode: "sequential",
      async execute(_id, params) {
        try {
          const result = creator().package(String((params as Record<string, unknown>)?.path ?? ""));
          return text(`已打包：${result.zipPath}（${result.files.length} 个文件，${result.bytes} 字节）。安装需用户在插件页确认。`, { zipPath: result.zipPath, bytes: result.bytes, files: result.files });
        } catch (error) {
          return text(errorText(error), {}, true);
        }
      },
    });

    pi.registerTool({
      name: "ob_skill_manage",
      label: "管理技能",
      description: [
        "List skills (drafts, installed, built-in) and improve them.",
        "patch applies directly only to drafts and to installed skills with agent_created: true that the user has not edited; manifests, hooks, MCP config and scripts can never be patched.",
        "For any other skill use propose: it records a diff with your reason as an evolution candidate for the user to review.",
      ].join(" "),
      promptSnippet: "List skills, patch agent-created skills, or propose improvements to others",
      parameters: schema({
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "patch", "propose"] },
          target: { type: "string", description: "patch / propose: `<pluginId>/<skillName>` from list, or a draft path" },
          file: { type: "string", description: "File inside the skill directory (default SKILL.md)" },
          old_text: { type: "string", description: "Exact text to replace (must occur once)" },
          new_text: { type: "string", description: "Replacement text" },
          content: { type: "string", description: "Whole new file content (instead of old_text / new_text)" },
          reason: { type: "string", description: "Why the change helps (required for propose)" },
        },
        required: ["action"],
        additionalProperties: false,
      }),
      executionMode: "sequential",
      async execute(_id, params) {
        const value = (params ?? {}) as Record<string, unknown>;
        try {
          const manager = creator();
          if (value.action === "list") {
            const skills = manager.listSkills();
            const lines = skills.map((skill) => `- ${skill.target}（${skill.kind === "draft" ? "草稿" : skill.kind === "builtin" ? "内置" : "已安装"}${skill.userEdited ? "，用户改过" : ""}${skill.agentCreated ? "，智能体创建" : ""}）${skill.patchable ? "可直接修改" : "只能提建议"}${skill.description ? `：${skill.description.slice(0, 80)}` : ""}`);
            return text(lines.join("\n") || "还没有技能。", { skills });
          }
          const patch = {
            target: String(value.target ?? ""),
            ...(str(value.file) ? { file: str(value.file) } : {}),
            ...(str(value.old_text) !== undefined ? { oldText: str(value.old_text) } : {}),
            ...(str(value.new_text) !== undefined ? { newText: str(value.new_text) } : {}),
            ...(str(value.content) !== undefined ? { content: str(value.content) } : {}),
            ...(str(value.reason) ? { reason: str(value.reason) } : {}),
          };
          if (value.action === "patch") {
            const result = manager.patchSkill(patch);
            return text(`已修改 ${result.target} 的 ${result.file}：\n${result.diff}`, result);
          }
          if (value.action === "propose") {
            if (!patch.reason) return text("propose 需要 reason：说明这个改动为什么有帮助。", {}, true);
            const result = manager.proposeSkillPatch(patch);
            return text(`已提交改进建议（${result.id}），用户可在进化中心确认：\n${result.diff}`, result);
          }
          return text("action 只能是 list、patch 或 propose。", {}, true);
        } catch (error) {
          return text(errorText(error), {}, true);
        }
      },
    });
  };
}

/** Registered in `BUILTIN_EXTENSIONS` (builtin/index.ts). */
export const pluginCreatorBuiltin = {
  id: "plugin-creator",
  label: "插件创建",
  description: "用对话把想法做成插件、技能或专家：生成草稿、检查、试跑和打包；安装仍由你在插件页确认",
  tools: PLUGIN_TOOLS as readonly string[],
  create: (ctx: PluginCreatorContext): ExtensionFactory => createPluginCreatorExtension(ctx),
};
