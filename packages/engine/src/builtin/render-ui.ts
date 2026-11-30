import type { ExtensionFactory, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { Ai2uiSurface } from "@openbuddy/protocol/ai2ui";
import { ai2uiSurfaceJsonSchema } from "@openbuddy/protocol/ai2ui";
import { validateAi2uiSurface, type Ai2uiIssue } from "@openbuddy/protocol/ai2ui-validate";

/**
 * AI2UI 渲染工具 (20261128-ui §8.5 M2-5)。
 *
 * 模型把一块声明式 UI 作为工具参数发来，宿主校验后由聊天界面渲染成卡片。
 * 成功时返回 `details.ok = true` 与裁剪后的 surface（聊天侧据此出卡片，活动行不再
 * 显示这次工具调用）；校验致命失败时返回 `isError: true` 与 errors/warnings，
 * 让模型可以修正参数后重试——只有这种重试步骤才在活动行显示「修正卡片格式」。
 *
 * 只读：不写文件、不发起请求，因此不需要 EngineContext/Core 依赖。
 */
export const RENDER_UI_TOOL = "ob_render_ui";

export interface RenderUiDetails {
  ok: boolean;
  /** 校验并裁剪后的 surface，交给聊天界面渲染。 */
  surface?: Ai2uiSurface;
  errors?: Ai2uiIssue[];
  warnings?: Ai2uiIssue[];
  fatal?: boolean;
}

const MAX_ISSUES_IN_TEXT = 12;

function issueLine(issue: Ai2uiIssue): string {
  const where = issue.componentId ? `（组件 ${issue.componentId}${issue.path ? ` · ${issue.path}` : ""}）` : issue.path ? `（${issue.path}）` : "";
  return `- ${issue.code}: ${issue.message}${where}`;
}

/** 参数就是一块 Ai2uiSurface，因此入参 schema 直接来自协议层。 */
const PARAMETERS = ai2uiSurfaceJsonSchema() as unknown as ToolDefinition["parameters"];

export function createRenderUiExtension(): ExtensionFactory {
  return (pi) => {
    pi.registerTool({
      name: RENDER_UI_TOOL,
      label: "渲染卡片",
      description:
        "Render one declarative AI2UI surface (a small JSON UI) in the chat. Use it for structured results that are easier to read as a card than as prose: key/value summaries, small tables, charts, progress, short forms. The host validates and renders it; do not repeat the card's content in text afterwards.",
      promptSnippet: "Render a small AI2UI card (layout + content/data/input components) in the chat",
      promptGuidelines: [
        "Call ob_render_ui with a single surface object: { version: 1, surfaceId, root, components }. Components use the allowed types from the schema; children reference other component ids.",
        "Keep cards focused: one card for one logical block, at most a few per answer. Prefer Text/Heading/KeyValue/Table/Chart for display and only add input components when you actually need the user's input.",
        "If validation fails you get a list of errors or warnings; fix the arguments and retry. Do not fall back to dumping raw JSON to the user.",
        "Links must be http(s)/mailto/tel/relative and images must be data: URLs (or ob-file:) unless the user allowed remote images.",
      ],
      parameters: PARAMETERS,
      executionMode: "sequential",
      async execute(_toolCallId, params) {
        const validation = validateAi2uiSurface(params);
        const details: RenderUiDetails = {
          ok: !validation.fatal,
          surface: validation.surface,
          errors: validation.errors,
          warnings: validation.warnings,
          fatal: validation.fatal,
        };

        if (validation.fatal) {
          const issues = [...validation.errors, ...validation.warnings].slice(0, MAX_ISSUES_IN_TEXT);
          const text = issues.length
            ? `卡片未通过校验，请修正参数后重试：\n${issues.map(issueLine).join("\n")}`
            : "卡片未通过校验，请修正参数后重试。";
          return { content: [{ type: "text" as const, text }], isError: true, details };
        }

        const warningNote = validation.warnings.length
          ? `（有 ${validation.warnings.length} 条已自动处理的提示，例如截断或不可达组件。）`
          : "";
        return {
          content: [{ type: "text" as const, text: `已渲染卡片，用户现在能看到它。不要再用文字重复卡片内容；如需补充，简短一句即可。${warningNote}` }],
          details,
        };
      },
    });
  };
}
