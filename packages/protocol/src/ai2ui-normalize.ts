/**
 * AI2UI 归一化（20261128-ui §8.5 M2-2）：把两种输入统一成扁平邻接表表面。
 *
 * 1) 本仓库的扁平写法 `{version:1, root, components:[{id,type,children,props}]}`
 * 2) Google A2UI 消息：`beginRendering` / `surfaceUpdate` / `dataModelUpdate` / `deleteSurface`，
 *    组件写成 `{id, component:{Text:{text:{literalString:"x"}}}}`，children 写成
 *    `{explicitList:[...]}` 或 `[{id:"..."}]`。
 *
 * 只做语法层归一化：白名单、上限、循环、链接安全在 `validate.ts`。这里不会抛异常，
 * 不认识的字段尽量保留（前向兼容），但结构错误会返回 errors 供调用方回退。
 */
import type { A2uiServerMessage, A2uiWireComponent, Ai2uiComponent, Ai2uiSurface } from "./ai2ui";
import { setDataModelPath } from "./ai2ui-model";

export interface Ai2uiNormalizeIssue {
  code: "shape" | "root" | "surface-id" | "component";
  message: string;
  componentId?: string;
}

export type Ai2uiNormalizeResult =
  | { ok: true; surface: Ai2uiSurface }
  | { ok: false; errors: Ai2uiNormalizeIssue[] };

export type Ai2uiMessagesResult =
  | { ok: true; surface: Ai2uiSurface | null; deleted?: boolean }
  | { ok: false; errors: Ai2uiNormalizeIssue[] };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const COMPONENT_KEYS = new Set(["id", "type", "children", "props"]);

/**
 * A2UI 的 literal / path 包装拆开：`{literalString:"x"}` → `"x"`，
 * `{path:"/form/region"}` → `{$bind:"/form/region"}`。其余对象原样递归。
 */
function unwrapValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(unwrapValue);
  if (!isObject(value)) return value;
  if (typeof value.literalString === "string") return value.literalString;
  if (typeof value.literalNumber === "number") return value.literalNumber;
  if (typeof value.literalBoolean === "boolean") return value.literalBoolean;
  if (Array.isArray(value.literalArray)) return value.literalArray.map(unwrapValue);
  if (typeof value.path === "string" && Object.keys(value).length === 1) return { $bind: value.path };
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) out[key] = unwrapValue(inner);
  return out;
}

/** A2UI 的 children 写法统一成 id 数组。 */
function normalizeChildren(raw: unknown): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (Array.isArray(raw)) {
    const ids = raw
      .map((item) => (typeof item === "string" ? item : isObject(item) && typeof item.id === "string" ? item.id : null))
      .filter((id): id is string => Boolean(id));
    return ids;
  }
  if (isObject(raw)) {
    const list = raw.explicitList ?? raw.list ?? raw.children;
    if (Array.isArray(list)) return normalizeChildren(list);
  }
  return undefined;
}

/** 把各种组件写法归一成 `{id,type,children,props}`。结构不合法返回 null。 */
function normalizeComponent(raw: unknown): Ai2uiComponent | null {
  if (!isObject(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!id) return null;

  // Google A2UI：{id, component:{Type:{...props}}}
  if (isObject(raw.component)) {
    const entries = Object.entries(raw.component);
    const first = entries[0];
    if (!first) return null;
    const [type, body] = first;
    const props: Record<string, unknown> = {};
    if (isObject(body)) {
      for (const [key, value] of Object.entries(body)) {
        if (key === "children") continue;
        props[key] = unwrapValue(value);
      }
    }
    const children = normalizeChildren(isObject(body) ? body.children : undefined);
    return { id, type, ...(children ? { children } : {}), ...(Object.keys(props).length ? { props } : {}) };
  }

  const type = typeof raw.type === "string" ? raw.type : "";
  if (!type) return null;

  const children = normalizeChildren(raw.children);
  if (isObject(raw.props)) {
    const props: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(raw.props)) props[key] = unwrapValue(value);
    return { id, type, ...(children ? { children } : {}), ...(Object.keys(props).length ? { props } : {}) };
  }

  // Lumos 扁平写法：{id,type,...props}，除保留键外都当 props。
  const props: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (COMPONENT_KEYS.has(key)) continue;
    props[key] = unwrapValue(value);
  }
  return { id, type, ...(children ? { children } : {}), ...(Object.keys(props).length ? { props } : {}) };
}

function normalizeComponents(raw: unknown, errors: Ai2uiNormalizeIssue[]): Ai2uiComponent[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    errors.push({ code: "shape", message: "components 必须是数组" });
    return [];
  }
  const out: Ai2uiComponent[] = [];
  for (const item of raw) {
    const component = normalizeComponent(item);
    if (!component) {
      errors.push({ code: "component", message: "组件缺少 id 或 type，已丢弃" });
      continue;
    }
    out.push(component);
  }
  return out;
}

function normalizeFlat(raw: unknown): Ai2uiNormalizeResult {
  if (!isObject(raw)) return { ok: false, errors: [{ code: "shape", message: "surface 必须是对象" }] };
  const errors: Ai2uiNormalizeIssue[] = [];
  const surfaceId = typeof raw.surfaceId === "string" ? raw.surfaceId.trim() : "";
  const root = typeof raw.root === "string" ? raw.root.trim() : "";
  if (!surfaceId) errors.push({ code: "surface-id", message: "surfaceId 不能为空" });
  if (!root) errors.push({ code: "root", message: "root 不能为空" });
  const components = normalizeComponents(raw.components, errors);
  if (errors.length) return { ok: false, errors };
  const surface: Ai2uiSurface = {
    version: 1,
    surfaceId,
    root,
    components,
    ...(typeof raw.title === "string" ? { title: raw.title } : {}),
    ...(raw.catalog === "ob" || raw.catalog === "core" ? { catalog: raw.catalog } : {}),
    ...(isObject(raw.dataModel) ? { dataModel: raw.dataModel } : {}),
  };
  return { ok: true, surface };
}

/** 判断输入是不是 A2UI 消息（而不是扁平 surface）。 */
function isA2uiMessages(raw: unknown): raw is A2uiServerMessage | A2uiServerMessage[] {
  const list = Array.isArray(raw) ? raw : [raw];
  return list.some(
    (item) =>
      isObject(item) &&
      ("beginRendering" in item || "surfaceUpdate" in item || "deleteSurface" in item || "dataModelUpdate" in item),
  );
}

/** dataModel 路径写入统一在 model.ts，这里转出以保持旧引用可用。 */
export { setDataModelPath } from "./ai2ui-model";

function applySurfaceUpdate(surface: Ai2uiSurface, update: unknown): void {
  if (!isObject(update) || !Array.isArray(update.components)) return;
  const incoming = normalizeComponents(update.components as A2uiWireComponent[], []);
  const index = new Map(surface.components.map((c) => [c.id, c]));
  for (const component of incoming) index.set(component.id, component);
  surface.components = [...index.values()];
}

function applyDataModelUpdate(surface: Ai2uiSurface, update: unknown): void {
  if (!isObject(update)) return;
  let model = { ...(surface.dataModel ?? {}) };
  const path = typeof update.path === "string" ? update.path : "";
  // A2UI contents: [{path:"/form/region", value:{...}}] 或 [{key, value}]
  if (Array.isArray(update.contents)) {
    for (const entry of update.contents) {
      if (!isObject(entry)) continue;
      const entryPath =
        typeof entry.path === "string" ? entry.path : typeof entry.key === "string" ? `/${entry.key}` : "";
      if (!entryPath) continue;
      model = setDataModelPath(model, path && entryPath.startsWith("/") ? `${path}${entryPath}` : entryPath, unwrapValue(entry.value));
    }
  } else if ("value" in update) {
    if (path) model = setDataModelPath(model, path, unwrapValue(update.value));
  }
  surface.dataModel = model;
}

function normalizeMessages(raw: unknown, previous?: Ai2uiSurface | null): Ai2uiMessagesResult {
  const messages = Array.isArray(raw) ? raw : [raw];
  const first = messages.find((m) => isObject(m) && isObject(m.beginRendering));
  const begin = first && isObject(first.beginRendering) ? first.beginRendering : null;
  const surfaceId =
    typeof begin?.surfaceId === "string"
      ? begin.surfaceId.trim()
      : typeof previous?.surfaceId === "string"
        ? previous.surfaceId
        : "";
  if (!surfaceId) {
    return { ok: false, errors: [{ code: "surface-id", message: "beginRendering 缺少 surfaceId" }] };
  }
  const surface: Ai2uiSurface = previous
    ? { ...previous, components: [...previous.components] }
    : { version: 1, surfaceId, root: "", components: [] };

  let deleted = false;
  for (const message of messages) {
    if (!isObject(message)) continue;
    if (isObject(message.beginRendering)) {
      const root = message.beginRendering.root;
      if (typeof root === "string" && root.trim()) surface.root = root.trim();
      const catalogId = message.beginRendering.catalogId;
      if (catalogId === "ob" || catalogId === "core") surface.catalog = catalogId;
    }
    if ("surfaceUpdate" in message) applySurfaceUpdate(surface, message.surfaceUpdate);
    if ("dataModelUpdate" in message) applyDataModelUpdate(surface, message.dataModelUpdate);
    if ("deleteSurface" in message) deleted = true;
  }
  if (deleted) return { ok: true, surface: null, deleted: true };
  if (!surface.root) return { ok: false, errors: [{ code: "root", message: "beginRendering 缺少 root" }] };
  if (!surface.components.length) {
    return { ok: false, errors: [{ code: "component", message: "没有可渲染的组件" }] };
  }
  return { ok: true, surface };
}

/**
 * 归一化任意 AI2UI 输入。`previous` 用于增量消息（同一 surfaceId 的后续更新）。
 */
export function normalizeAi2ui(input: unknown, previous?: Ai2uiSurface | null): Ai2uiMessagesResult {
  if (isA2uiMessages(input)) return normalizeMessages(input, previous);
  const flat = normalizeFlat(input);
  if (!flat.ok) return flat;
  if (previous && previous.surfaceId === flat.surface.surfaceId) {
    // 扁平写法整体替换，但保留未出现在本次输入里的 dataModel（增量表单场景常见）。
    return {
      ok: true,
      surface: { ...flat.surface, dataModel: { ...(previous.dataModel ?? {}), ...(flat.surface.dataModel ?? {}) } },
    };
  }
  return flat;
}
