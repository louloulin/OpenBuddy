/**
 * AI2UI（20261128-ui §8）：模型用声明式 JSON 描述一块 UI，宿主用白名单组件渲染。
 *
 * 这里只有类型、白名单和上限，没有任何渲染或执行逻辑。归一化（扁平写法 / Google A2UI
 * 消息）与校验在 `@openbuddy/chat-core/ai2ui/*`，渲染在 `apps/web/src/features/ai2ui/`。
 * 单一来源：`ai2uiSurfaceJsonSchema()` 生成的 schema 直接给内置工具 `ob_render_ui` 用。
 */

export const AI2UI_MIME = "application/vnd.openbuddy.ai2ui+json";

/** core 目录：宿主内置组件。新增只能追加，不能改已有语义（§8.6 版本规则）。 */
export const AI2UI_CORE_COMPONENTS = [
  // 布局
  "Column",
  "Row",
  "Card",
  "Divider",
  "Tabs",
  "List",
  // 内容
  "Text",
  "Heading",
  "Markdown",
  "Badge",
  "Icon",
  "Image",
  "KeyValue",
  "Stat",
  "Progress",
  "Steps",
  "Alert",
  // 数据
  "Table",
  "Chart",
  // 输入
  "TextField",
  "TextArea",
  "Select",
  "Checkbox",
  "RadioGroup",
  "Slider",
  "DateField",
  "Button",
] as const;

/** ob 目录：把现有硬编码卡片注册为命名组件（§8.2）。 */
export const AI2UI_OB_COMPONENTS = [
  "ob:FinanceQuote",
  "ob:AppRecommend",
  "ob:AppInstall",
  "ob:FileRef",
  "ob:EmailDraft",
] as const;

export type Ai2uiCoreComponent = (typeof AI2UI_CORE_COMPONENTS)[number];
export type Ai2uiObComponent = (typeof AI2UI_OB_COMPONENTS)[number];
export type Ai2uiComponentType = Ai2uiCoreComponent | Ai2uiObComponent;

export const AI2UI_KNOWN_TYPES: ReadonlySet<string> = new Set<string>([
  ...AI2UI_CORE_COMPONENTS,
  ...AI2UI_OB_COMPONENTS,
]);

/** 输入类组件：用于「超过 3 种输入控件且无 Heading」的提示（§8.7）。 */
export const AI2UI_INPUT_COMPONENTS: ReadonlySet<string> = new Set<string>([
  "TextField",
  "TextArea",
  "Select",
  "Checkbox",
  "RadioGroup",
  "Slider",
  "DateField",
]);

/** 硬上限（§8.2）。超限截断，不报致命错误。 */
export const AI2UI_LIMITS = {
  components: 128,
  depth: 8,
  childrenPerContainer: 32,
  payloadBytes: 128 * 1024,
  tableRows: 500,
  chartPoints: 2_000,
  textBytes: 8 * 1024,
  surfacesPerTurn: 4,
} as const;

/**
 * 扁平邻接表的组件。`children` 用 id 引用；`props` 是组件自身属性。
 * 输入组件用 `{$bind: "/form/region"}` 绑定 `dataModel` 里的 JSON Pointer。
 */
export interface Ai2uiComponent {
  id: string;
  type: string;
  children?: string[];
  props?: Record<string, unknown>;
}

/** 一块可渲染的 surface。同一 surfaceId 的后续消息是增量更新（§8.6）。 */
export interface Ai2uiSurface {
  version: 1;
  surfaceId: string;
  title?: string;
  root: string;
  components: Ai2uiComponent[];
  dataModel?: Record<string, unknown>;
  catalog?: "core" | "ob";
}

/** 用户操作回传（§8.3）：submit 变成一条用户消息，tool 走权限审批，local 纯前端。 */
export interface Ai2uiAction {
  surfaceId: string;
  name: string;
  /** 组件声明的动作类型，缺省 submit。 */
  kind?: "submit" | "tool" | "local";
  payload?: unknown;
  /** 提交时收集的表单字段（JSON Pointer → 值）。 */
  data?: Record<string, unknown>;
}

/** 序列化的用户操作 part（§8.4 / M2-6）：随用户消息存档与重放。 */
export interface Ai2uiActionPart {
  type: "ai2ui_action";
  surfaceId: string;
  name: string;
  kind: "submit" | "tool" | "local";
  payload?: unknown;
  data?: Record<string, unknown>;
  /** 用户可见的胶囊文案。 */
  text: string;
}

const pointerKey = (key: string) => key.replace(/^\//, "").replace(/\//g, ".");

/** 「提交了『筛选条件』：区域=华东，类型=全部」 */
export function ai2uiActionSummary(action: Ai2uiAction): string {
  const kind = action.kind ?? "submit";
  const verb = kind === "local" ? "操作了" : "提交了";
  const title = action.name ? `『${action.name}』` : "卡片";
  const entries = Object.entries(action.data ?? {});
  const data = entries.length
    ? `：${entries.map(([key, value]) => `${pointerKey(key)}=${String(value)}`).join("，")}`
    : "";
  return `${verb}${title}${data}`;
}

/** 模型可读的用户消息（结构化原样保留）。 */
export function ai2uiActionPrompt(action: Ai2uiAction): string {
  const payload = {
    surfaceId: action.surfaceId,
    name: action.name,
    kind: action.kind ?? "submit",
    payload: action.payload,
    // Readable keys for the model; the part keeps the original JSON Pointer keys.
    data: Object.fromEntries(Object.entries(action.data ?? {}).map(([key, value]) => [pointerKey(key), value])),
  };
  return `用户在 AI2UI 卡片上完成了操作。\n结构化动作：\n\`\`\`json\n${JSON.stringify(payload, null, 2)}\n\`\`\`\n用户可见摘要：${ai2uiActionSummary(action)}`;
}

export function toAi2uiActionPart(action: Ai2uiAction): Ai2uiActionPart {
  return {
    type: "ai2ui_action",
    surfaceId: action.surfaceId,
    name: action.name,
    kind: action.kind ?? "submit",
    payload: action.payload,
    data: action.data,
    text: ai2uiActionSummary(action),
  };
}

export function isAi2uiActionPart(value: unknown): value is Ai2uiActionPart {
  const part = value as Ai2uiActionPart | null;
  return !!part && part.type === "ai2ui_action" && typeof part.surfaceId === "string" && typeof part.text === "string";
}

/** 绑定到 dataModel 的属性值。 */
export interface Ai2uiBinding {
  $bind: string;
}

// ---------------------------------------------------------------------------
// Google A2UI 消息格式（§8.1）：{component:{Text:{text:{literalString:"x"}}}}
// 只描述本仓库会消费的字段；未知字段原样保留，由归一化忽略。
// ---------------------------------------------------------------------------

export interface A2uiWireComponent {
  id: string;
  component: Record<string, Record<string, unknown>>;
}

export type A2uiServerMessage =
  | { beginRendering: { surfaceId: string; root: string; catalogId?: string } }
  | { surfaceUpdate: { surfaceId: string; components: A2uiWireComponent[] } }
  | { dataModelUpdate: { surfaceId: string; path?: string; contents?: unknown; value?: unknown } }
  | { deleteSurface: { surfaceId: string } };

// ---------------------------------------------------------------------------
// JSON Schema（给 ob_render_ui 的入参）
// ---------------------------------------------------------------------------

const COMPONENT_TYPES = [...AI2UI_CORE_COMPONENTS, ...AI2UI_OB_COMPONENTS];

/**
 * `Ai2uiSurface` 的 JSON Schema。组件 `props` 故意保持宽松（additionalProperties），
 * 由校验器按类型裁剪；`type` 用 enum 让模型只能选白名单组件。
 */
export function ai2uiSurfaceJsonSchema(): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    required: ["version", "surfaceId", "root", "components"],
    properties: {
      version: { const: 1 },
      surfaceId: { type: "string", minLength: 1, description: "同一 surfaceId 的后续消息为增量更新" },
      title: { type: "string", maxLength: 200 },
      root: { type: "string", minLength: 1, description: "根组件 id" },
      catalog: { enum: ["core", "ob"], default: "core" },
      dataModel: {
        type: "object",
        description: "表单初始值；组件用 {$bind:\"/path\"} 绑定",
        additionalProperties: true,
      },
      components: {
        type: "array",
        maxItems: AI2UI_LIMITS.components,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "type"],
          properties: {
            id: { type: "string", minLength: 1, maxLength: 80 },
            type: { enum: COMPONENT_TYPES },
            children: { type: "array", maxItems: AI2UI_LIMITS.childrenPerContainer, items: { type: "string" } },
            props: { type: "object", additionalProperties: true },
          },
        },
      },
    },
  };
}
