/**
 * AI2UI 静态回退（20261128-ui §8.6）：渲染失败、版本不认识、导出 Markdown/PDF 时，
 * 把 surface 退化成可读的 Markdown。纯函数，不依赖 DOM。
 *
 * 只覆盖白名单组件；未知组件跳过。输入应是校验后的 surface（`validateAi2uiSurface`），
 * 但这里仍然防循环与深度，避免坏输入把导出流程拖死。
 */
import type { Ai2uiComponent, Ai2uiSurface } from "./ai2ui";

const MAX_DEPTH = 10;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : fallback;
}

function tableMarkdown(component: Ai2uiComponent): string {
  const props = component.props ?? {};
  const columns = Array.isArray(props.columns) ? props.columns.filter(isObject) : [];
  const rows = Array.isArray(props.rows) ? props.rows.filter(isObject) : [];
  if (!columns.length) return "";
  const head = `| ${columns.map((c) => str(c.label, str(c.key))).join(" | ")} |`;
  const sep = `| ${columns.map(() => "---").join(" | ")} |`;
  const body = rows.map((row) => `| ${columns.map((c) => str(row[str(c.key)])).join(" | ")} |`).join("\n");
  return [head, sep, body].filter(Boolean).join("\n");
}

function keyValueMarkdown(props: Record<string, unknown>): string {
  const items = Array.isArray(props.items) ? props.items.filter(isObject) : [];
  if (items.length) return items.map((item) => `- ${str(item.label, str(item.key))}：${str(item.value)}`).join("\n");
  return "";
}

function one(component: Ai2uiComponent, body: string): string {
  const props = component.props ?? {};
  switch (component.type) {
    case "Heading":
      return `## ${str(props.text)}`;
    case "Text":
      return str(props.text);
    case "Markdown":
      return str(props.markdown ?? props.text);
    case "Badge":
      return str(props.text);
    case "Icon":
      return "";
    case "Image":
      return `![${str(props.alt, "图片")}](${str(props.src)})`;
    case "Divider":
      return "---";
    case "Card":
      return [props.title ? `**${str(props.title)}**` : "", body].filter(Boolean).join("\n\n");
    case "Alert":
      return `> ${str(props.text)}`;
    case "Progress":
      return `进度：${str(props.value, "0")}%`;
    case "Stat":
      return `**${str(props.label)}**：${str(props.value)}${props.delta !== undefined ? `（${str(props.delta)}）` : ""}`;
    case "KeyValue":
      return keyValueMarkdown(props);
    case "Steps": {
      const items = Array.isArray(props.items) ? props.items.filter(isObject) : [];
      return items.map((item, index) => `${index + 1}. ${str(item.label)}`).join("\n");
    }
    case "Table":
      return tableMarkdown(component);
    case "Chart":
      return `[图表：${str(props.kind, "line")}]`;
    case "TextField":
    case "TextArea":
    case "Select":
    case "Checkbox":
    case "RadioGroup":
    case "Slider":
    case "DateField":
      return `请直接回复「${str(props.label, str(props.placeholder, "选项"))}」`;
    case "Button":
      return "";
    default:
      return body;
  }
}

/** 把 surface 转成 Markdown；渲染失败时 UI 也用它兜底。 */
export function ai2uiToMarkdown(surface: Ai2uiSurface): string {
  const byId = new Map(surface.components.map((component) => [component.id, component]));
  const visited = new Set<string>();
  const render = (id: string, depth: number): string => {
    if (depth > MAX_DEPTH || visited.has(id)) return "";
    visited.add(id);
    const component = byId.get(id);
    if (!component) return "";
    const children = (component.children ?? []).map((child) => render(child, depth + 1)).filter(Boolean);
    // Column / Row / List / Tabs 不带自身文案，直接拼子节点。
    if (component.type === "Column" || component.type === "Row" || component.type === "List") return children.join("\n\n");
    if (component.type === "Tabs") {
      const items = Array.isArray(component.props?.tabs) ? component.props.tabs.filter(isObject) : [];
      const tabs = items.map((tab) => `### ${str(tab.label)}\n\n${str(tab.content)}`).join("\n\n");
      return [tabs, children.join("\n\n")].filter(Boolean).join("\n\n");
    }
    if (component.type === "Card") {
      const title = component.props?.title ? `**${str(component.props.title)}**` : "";
      return [title, children.join("\n\n")].filter(Boolean).join("\n\n");
    }
    return one(component, children.join("\n\n"));
  };
  const markdown = render(surface.root, 0).trim();
  return markdown || "（此卡片无法显示）";
}
