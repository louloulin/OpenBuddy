/**
 * AI2UI 校验（20261128-ui §8.5 M2-2）：白名单、硬上限、循环引用、JSON Pointer、
 * 链接与图片安全。纯函数，不抛异常；超限截断并记录 `truncated`，无法渲染时 `fatal`。
 *
 * 渲染器必须消费返回的 `surface`（已被裁剪），而不是原始输入。
 */
import {
  AI2UI_INPUT_COMPONENTS,
  AI2UI_KNOWN_TYPES,
  AI2UI_LIMITS,
  type Ai2uiComponent,
  type Ai2uiSurface,
} from "./ai2ui";
import { normalizeAi2ui, type Ai2uiNormalizeIssue } from "./ai2ui-normalize";

export type Ai2uiIssueCode =
  | "shape"
  | "version"
  | "surface-id"
  | "root"
  | "component"
  | "duplicate-id"
  | "unknown-component"
  | "limit"
  | "truncated"
  | "missing-child"
  | "cycle"
  | "depth"
  | "pointer"
  | "unsafe-link"
  | "remote-image"
  | "warning-inputs"
  | "catalog";

export interface Ai2uiIssue {
  code: Ai2uiIssueCode;
  message: string;
  componentId?: string;
  path?: string;
}

export interface Ai2uiValidateOptions {
  /** 设置中开启「允许远程图片」后才加载 https 图片（§8.2）。 */
  allowRemoteImages?: boolean;
}

export interface Ai2uiValidation {
  surface: Ai2uiSurface;
  errors: Ai2uiIssue[];
  warnings: Ai2uiIssue[];
  truncated: boolean;
  fatal: boolean;
}

const FATAL_CODES: ReadonlySet<Ai2uiIssueCode> = new Set<Ai2uiIssueCode>([
  "version",
  "shape",
  "surface-id",
  "root",
  "component",
  "duplicate-id",
  "cycle",
]);

const TEXT_KEYS = ["text", "label", "title", "description", "placeholder", "value", "alt", "caption"];
const LINK_KEYS = new Set(["href", "url", "link"]);
const UNSAFE_SCHEME = /^\s*(?:javascript|vbscript|file)\s*:/i;
const SAFE_SCHEME = /^\s*(?:https?|mailto|tel|ob-file)\s*:/i;
const IMAGE_DATA = /^\s*data:image\//i;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const encoder = typeof TextEncoder === "undefined" ? null : new TextEncoder();

function byteLength(text: string): number {
  return encoder ? encoder.encode(text).length : text.length * 2;
}

function jsonBytes(value: unknown): number {
  try {
    return byteLength(JSON.stringify(value) ?? "");
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function truncateText(text: string, maxBytes: number): string {
  if (byteLength(text) <= maxBytes) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (byteLength(text.slice(0, mid)) <= maxBytes) low = mid;
    else high = mid - 1;
  }
  return text.slice(0, low);
}

function cloneValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cloneValue);
  if (!isObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) out[key] = cloneValue(inner);
  return out;
}

/** JSON Pointer：空串代表整个文档；以 / 开头，~ 只能跟 0/1。 */
export function isJsonPointer(pointer: string): boolean {
  if (pointer === "") return true;
  if (!pointer.startsWith("/")) return false;
  return pointer
    .split("/")
    .slice(1)
    .every((segment) => !/~(?![01])/.test(segment));
}

function mapIssue(issue: Ai2uiNormalizeIssue): Ai2uiIssue {
  const code: Ai2uiIssueCode =
    issue.code === "surface-id" || issue.code === "root" || issue.code === "component" ? issue.code : "shape";
  return { code, message: issue.message, ...(issue.componentId ? { componentId: issue.componentId } : {}) };
}

function emptySurface(): Ai2uiSurface {
  return { version: 1, surfaceId: "", root: "", components: [] };
}

/** 递归处理 props：文本截断、绑定校验、链接与图片安全。 */
function sanitizeProps(
  component: Ai2uiComponent,
  options: Ai2uiValidateOptions,
  issues: Ai2uiIssue[],
  markTruncated: () => void,
): Record<string, unknown> {
  const props = isObject(component.props) ? (cloneValue(component.props) as Record<string, unknown>) : {};
  const push = (issue: Ai2uiIssue) => issues.push({ ...issue, componentId: component.id });

  for (const [key, value] of Object.entries(props)) {
    if (typeof value === "string" && TEXT_KEYS.includes(key) && byteLength(value) > AI2UI_LIMITS.textBytes) {
      props[key] = truncateText(value, AI2UI_LIMITS.textBytes);
      markTruncated();
      push({ code: "limit", message: `字段 ${key} 超过 ${AI2UI_LIMITS.textBytes} 字节，已截断`, path: key });
    }
    if (isObject(value) && typeof value.$bind === "string") {
      if (!isJsonPointer(value.$bind)) {
        delete props[key];
        push({ code: "pointer", message: `JSON Pointer 不合法：${value.$bind}`, path: key });
      }
    }
    if (LINK_KEYS.has(key) && typeof value === "string") {
      if (UNSAFE_SCHEME.test(value)) {
        delete props[key];
        push({ code: "unsafe-link", message: `不允许的链接协议：${value.slice(0, 40)}`, path: key });
      } else if (!SAFE_SCHEME.test(value) && !value.startsWith("#") && !value.startsWith("/")) {
        // 相对链接按站内处理；协议不明的外部链接同样丢弃，避免 shell.openExternal 误开。
        if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
          delete props[key];
          push({ code: "unsafe-link", message: `不支持的链接协议：${value.slice(0, 40)}`, path: key });
        }
      }
    }
  }

  // 图片：data:image / 工作区 ob-file 直接允许；远程 https 需设置开启。
  if (component.type === "Image") {
    const src = props.src;
    if (typeof src === "string") {
      const remote = /^\s*https?:/i.test(src);
      if (IMAGE_DATA.test(src) || /^\s*ob-file:/i.test(src)) {
        // ok
      } else if (remote && options.allowRemoteImages) {
        // ok
      } else if (remote) {
        delete props.src;
        push({ code: "remote-image", message: "默认不加载远程图片（防跟踪像素）", path: "src" });
      } else {
        delete props.src;
        push({ code: "unsafe-link", message: "不允许的图片来源", path: "src" });
      }
    }
  }

  // Markdown / Text 正文里的危险链接：改成不可点的锚点。
  for (const key of ["text", "markdown", "content"]) {
    const value = props[key];
    if (typeof value === "string" && /\]\(\s*(?:javascript|vbscript|file):/i.test(value)) {
      props[key] = value.replace(/\]\(\s*(?:javascript|vbscript|file):(?:[^\s()]|\([^()]*\))*\)/gi, "](#)");
      push({ code: "unsafe-link", message: "正文中的危险链接已移除", path: key });
    }
  }

  return props;
}

/** Table 行数、Chart 点数上限。 */
function limitDataProps(
  component: Ai2uiComponent,
  props: Record<string, unknown>,
  issues: Ai2uiIssue[],
  markTruncated: () => void,
): void {
  const cap = (key: string, max: number, label: string) => {
    const value = props[key];
    if (Array.isArray(value) && value.length > max) {
      props[key] = value.slice(0, max);
      markTruncated();
      issues.push({ code: "limit", message: `${label}超过 ${max}，已截断`, componentId: component.id, path: key });
    }
  };
  if (component.type === "Table") cap("rows", AI2UI_LIMITS.tableRows, "表格行数");
  if (component.type === "Chart") {
    cap("points", AI2UI_LIMITS.chartPoints, "图表点数");
    cap("data", AI2UI_LIMITS.chartPoints, "图表点数");
  }
}

/** payload 超限时从尾部丢弃组件（保留根），并清掉悬空 children。 */
function enforcePayloadLimit(surface: Ai2uiSurface): boolean {
  if (jsonBytes(surface) <= AI2UI_LIMITS.payloadBytes) return false;
  let truncated = false;
  while (surface.components.length > 1 && jsonBytes(surface) > AI2UI_LIMITS.payloadBytes) {
    let dropIndex = -1;
    for (let i = surface.components.length - 1; i >= 0; i -= 1) {
      if (surface.components[i]!.id !== surface.root) {
        dropIndex = i;
        break;
      }
    }
    if (dropIndex < 0) break;
    surface.components.splice(dropIndex, 1);
    truncated = true;
  }
  const ids = new Set(surface.components.map((component) => component.id));
  for (const component of surface.components) {
    if (component.children) component.children = component.children.filter((id) => ids.has(id));
  }
  return truncated;
}

/** 校验并返回可直接渲染的 surface。 */
export function validateAi2uiSurface(input: unknown, options: Ai2uiValidateOptions = {}): Ai2uiValidation {
  const errors: Ai2uiIssue[] = [];
  const warnings: Ai2uiIssue[] = [];
  let truncated = false;
  const markTruncated = () => {
    truncated = true;
  };

  const normalized = normalizeAi2ui(input);
  if (!normalized.ok) {
    const mapped = normalized.errors.map(mapIssue);
    errors.push(...mapped);
    return { surface: emptySurface(), errors, warnings, truncated, fatal: true };
  }
  if (!normalized.surface) {
    errors.push({ code: "shape", message: "surface 已被删除" });
    return { surface: emptySurface(), errors, warnings, truncated, fatal: true };
  }

  const surface: Ai2uiSurface = {
    ...normalized.surface,
    components: normalized.surface.components.map((component) => ({
      ...component,
      ...(component.children ? { children: [...component.children] } : {}),
    })),
  };

  // 版本：只认 1；未知版本让渲染回退 Markdown 并提示升级（§8.6）。
  if (isObject(input) && "version" in input && input.version !== 1) {
    errors.push({ code: "version", message: `不支持的 AI2UI 版本：${String((input as { version?: unknown }).version)}` });
    return { surface: emptySurface(), errors, warnings, truncated, fatal: true };
  }
  if (isObject(input) && input.catalog !== undefined && input.catalog !== "core" && input.catalog !== "ob") {
    warnings.push({ code: "catalog", message: `未知 catalog：${String(input.catalog)}，按 core 处理` });
    delete surface.catalog;
  }
  if (surface.title && surface.title.length > 200) {
    surface.title = surface.title.slice(0, 200);
    markTruncated();
  }

  // 组件数量与 id 去重。
  if (surface.components.length > AI2UI_LIMITS.components) {
    surface.components = surface.components.slice(0, AI2UI_LIMITS.components);
    markTruncated();
    warnings.push({ code: "limit", message: `组件超过 ${AI2UI_LIMITS.components}，已截断` });
  }
  const seen = new Set<string>();
  const kept: Ai2uiComponent[] = [];
  for (const component of surface.components) {
    if (seen.has(component.id)) {
      errors.push({ code: "duplicate-id", message: `组件 id 重复：${component.id}`, componentId: component.id });
      continue;
    }
    seen.add(component.id);
    if (!AI2UI_KNOWN_TYPES.has(component.type)) {
      warnings.push({ code: "unknown-component", message: `未知组件类型：${component.type}`, componentId: component.id });
      continue;
    }
    kept.push(component);
  }
  surface.components = kept;
  if (!surface.components.length) {
    if (!errors.length) errors.push({ code: "component", message: "没有可渲染的组件" });
    return { surface: emptySurface(), errors, warnings, truncated, fatal: true };
  }

  const byId = new Map(surface.components.map((component) => [component.id, component]));
  if (!byId.has(surface.root)) {
    errors.push({ code: "root", message: `根组件不存在：${surface.root}` });
    return { surface, errors, warnings, truncated, fatal: true };
  }

  // children 引用、子节点上限与自引用。
  for (const component of surface.components) {
    if (component.children === undefined) continue;
    if (!Array.isArray(component.children)) {
      warnings.push({ code: "shape", message: "children 必须是数组，已忽略", componentId: component.id });
      delete component.children;
      continue;
    }
    const unique = [...new Set(component.children.filter((id): id is string => typeof id === "string"))];
    if (unique.length > AI2UI_LIMITS.childrenPerContainer) {
      unique.length = AI2UI_LIMITS.childrenPerContainer;
      markTruncated();
      warnings.push({ code: "limit", message: `子节点超过 ${AI2UI_LIMITS.childrenPerContainer}，已截断`, componentId: component.id });
    }
    const children: string[] = [];
    for (const id of unique) {
      if (id === component.id) {
        errors.push({ code: "cycle", message: "组件引用了自身", componentId: component.id, path: id });
        continue;
      }
      if (!byId.has(id)) {
        warnings.push({ code: "missing-child", message: `子组件不存在：${id}`, componentId: component.id, path: id });
        continue;
      }
      children.push(id);
    }
    component.children = children;
  }

  // 从根做 DFS：循环、深度、可达性。
  const reachable = new Set<string>();
  const inStack = new Set<string>();
  let cycle = false;
  const walk = (id: string, depth: number): void => {
    if (inStack.has(id)) {
      cycle = true;
      errors.push({ code: "cycle", message: "组件存在循环引用", componentId: id });
      return;
    }
    if (depth > AI2UI_LIMITS.depth) {
      const node = byId.get(id);
      if (node?.children?.length) {
        delete node.children;
        markTruncated();
      }
      warnings.push({ code: "depth", message: `嵌套超过 ${AI2UI_LIMITS.depth} 层，已截断`, componentId: id });
      return;
    }
    reachable.add(id);
    const node = byId.get(id);
    if (!node?.children) return;
    inStack.add(id);
    for (const child of node.children) walk(child, depth + 1);
    inStack.delete(id);
  };
  walk(surface.root, 1);

  if (cycle) return { surface, errors, warnings, truncated, fatal: true };

  for (const component of surface.components) {
    if (!reachable.has(component.id)) {
      warnings.push({ code: "missing-child", message: "组件从根不可达，不会渲染", componentId: component.id });
    }
  }

  // props 清理：文本、绑定、链接、图片、数据量。
  for (const component of surface.components) {
    const props = sanitizeProps(component, options, warnings, markTruncated);
    limitDataProps(component, props, warnings, markTruncated);
    component.props = props;
  }

  // 「超过 3 种输入控件且无 Heading」提示模型拆分（§8.7）。
  const inputs = surface.components.filter((c) => reachable.has(c.id) && AI2UI_INPUT_COMPONENTS.has(c.type));
  const hasHeading = surface.components.some((c) => reachable.has(c.id) && c.type === "Heading");
  if (inputs.length > 3 && !hasHeading) {
    warnings.push({ code: "warning-inputs", message: "超过 3 个输入控件且没有 Heading，建议拆分卡片" });
  }

  // payload 上限。
  if (enforcePayloadLimit(surface)) {
    markTruncated();
    warnings.push({ code: "limit", message: `payload 超过 ${AI2UI_LIMITS.payloadBytes} 字节，已截断` });
    // 丢弃后可能留下悬空 children，再清一遍。
    for (const component of surface.components) {
      if (!component.children) continue;
      component.children = component.children.filter((id) => surface.components.some((c) => c.id === id));
    }
  }

  const fatal = errors.some((issue) => FATAL_CODES.has(issue.code));
  return { surface, errors, warnings, truncated, fatal };
}
