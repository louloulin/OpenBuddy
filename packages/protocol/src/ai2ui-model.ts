/**
 * AI2UI 数据模型与绑定（20261128-ui §8.5 M2-3 的纯函数部分）。
 *
 * 输入组件用 `{$bind:"/form/region"}` 绑定 surface.dataModel；提交时收集这些字段。
 * 路径是 JSON Pointer（RFC 6901），只支持对象/数组下标，不做原型链写入。
 */
import type { Ai2uiComponent, Ai2uiSurface } from "./ai2ui";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function isBinding(value: unknown): value is { $bind: string } {
  return isObject(value) && typeof value.$bind === "string";
}

function segments(pointer: string): string[] {
  if (!pointer.startsWith("/")) return [];
  return pointer
    .split("/")
    .slice(1)
    .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
}

/** 读取 JSON Pointer；不存在返回 undefined。 */
export function getDataModelPath(model: Record<string, unknown> | undefined, pointer: string): unknown {
  let cursor: unknown = model;
  for (const key of segments(pointer)) {
    if (Array.isArray(cursor)) {
      const index = Number(key);
      if (!Number.isInteger(index) || index < 0 || index >= cursor.length) return undefined;
      cursor = cursor[index];
    } else if (isObject(cursor)) {
      cursor = cursor[key];
    } else {
      return undefined;
    }
  }
  return cursor;
}

/** 不可变写入 JSON Pointer；中间节点缺失时创建对象。 */
export function setDataModelPath(
  model: Record<string, unknown> | undefined,
  pointer: string,
  value: unknown,
): Record<string, unknown> {
  const keys = segments(pointer);
  const root: Record<string, unknown> = { ...(model ?? {}) };
  if (!keys.length) return isObject(value) ? value : root;
  let cursor: Record<string, unknown> = root;
  for (let i = 0; i < keys.length - 1; i += 1) {
    const key = keys[i]!;
    const child = cursor[key];
    const copy = isObject(child) ? { ...child } : {};
    cursor[key] = copy;
    cursor = copy;
  }
  cursor[keys[keys.length - 1]!] = value;
  return root;
}

/** 解析属性值：绑定取 dataModel，其余递归拆数组/对象。 */
export function resolveValue(value: unknown, model: Record<string, unknown> | undefined): unknown {
  if (isBinding(value)) return getDataModelPath(model, value.$bind);
  if (Array.isArray(value)) return value.map((item) => resolveValue(item, model));
  if (isObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) out[key] = resolveValue(inner, model);
    return out;
  }
  return value;
}

export function resolveProps(props: Record<string, unknown> | undefined, model: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props ?? {})) out[key] = resolveValue(value, model);
  return out;
}

/** 组件（含子树）上声明的全部绑定路径，按首次出现顺序去重。 */
export function collectBindingPaths(surface: Ai2uiSurface): string[] {
  const byId = new Map(surface.components.map((component) => [component.id, component]));
  const seen = new Set<string>();
  const paths: string[] = [];
  const walkValue = (value: unknown): void => {
    if (isBinding(value)) {
      if (!seen.has(value.$bind)) {
        seen.add(value.$bind);
        paths.push(value.$bind);
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) walkValue(item);
      return;
    }
    if (isObject(value)) for (const inner of Object.values(value)) walkValue(inner);
  };
  const visited = new Set<string>();
  const walkComponent = (id: string): void => {
    if (visited.has(id)) return;
    visited.add(id);
    const component = byId.get(id);
    if (!component) return;
    walkValue(component.props ?? {});
    for (const child of component.children ?? []) walkComponent(child);
  };
  walkComponent(surface.root);
  return paths;
}

/** 提交时收集被绑定字段的当前值。 */
export function collectFormData(surface: Ai2uiSurface, model: Record<string, unknown> | undefined): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const pointer of collectBindingPaths(surface)) {
    const value = getDataModelPath(model, pointer);
    if (value !== undefined) data[pointer] = value;
  }
  return data;
}

/**
 * 合并模型更新（§8.6）：只覆盖模型显式写出的路径，用户已输入但模型没提的字段保留。
 * 嵌套对象按一层合并，避免整块替换丢输入。
 */
export function mergeDataModel(
  previous: Record<string, unknown> | undefined,
  incoming: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(previous ?? {}) };
  for (const [key, value] of Object.entries(incoming ?? {})) {
    const before = out[key];
    out[key] = isObject(before) && isObject(value) ? { ...before, ...value } : value;
  }
  return out;
}

/** 判断某组件是否是可提交的输入控件。 */
export function isFormComponent(component: Ai2uiComponent): boolean {
  return (
    component.type === "TextField" ||
    component.type === "TextArea" ||
    component.type === "Select" ||
    component.type === "Checkbox" ||
    component.type === "RadioGroup" ||
    component.type === "Slider" ||
    component.type === "DateField"
  );
}
