/**
 * §10.4 产物局部修改：选区 / 选择器 → 「让 AI 修改这里」请求的数据结构与文案。
 *
 * 发送仍走既有的 `onAskEdit(path, selected, mode)`；这里把「选区或 CSS 选择器 + 修改要求」
 * 编码成便于引用的文本（真正的结构化胶囊由聊天视图接线后消费 `AskEditRequest`）。
 */
export interface AskEditTarget {
  /** 文件路径（onAskEdit 的 path）。 */
  path: string;
  /** 框选的文本（md / 代码）。 */
  selected?: string;
  /** html 元素选择的 CSS 选择器。 */
  selector?: string;
  /** 元素标签或可读名称，例如 `div#hero`。 */
  label?: string;
  /** 元素自身文本的前若干字。 */
  text?: string;
  /** 表格选区的 A1 地址（单格为 `B2`，范围为 `B2:C5`）。 */
  sheet?: string;
  range?: string;
  /** 选区内的当前值快照（最多若干格），供 AI 理解上下文。 */
  cells?: Array<{ ref: string; value: string }>;
  /** 读到文件时的版本号与内容哈希：写入时用于版本校验。 */
  version?: number;
  fileHash?: string;
}

export interface AskEditRequest extends AskEditTarget {
  instruction: string;
}

function clip(text: string, max: number): string {
  const value = text.replace(/\s+/g, " ").trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

/** 输入条顶部的一行摘要：让用户确认改的是哪块内容。 */
export function describeAskEditTarget(target: AskEditTarget): string {
  if (target.sheet && target.range) return `表格 ${target.sheet}!${target.range}`;
  if (target.selector) return `元素 ${target.label ? `${target.label} ` : ""}${target.selector}`;
  const selected = clip(target.selected ?? "", 80);
  return selected || "（未选择内容）";
}

/** 复用现有 onAskEdit(selected) 通道时使用的文本：选区/选择器 + 修改要求。 */
export function formatAskEditSelection(target: AskEditTarget, instruction: string): string {
  const ask = instruction.trim();
  if (target.sheet && target.range) {
    const cells = (target.cells ?? []).map((cell) => `${cell.ref} = ${cell.value || "（空）"}`);
    const head = [
      `工作表：${target.sheet}`,
      `区域：${target.range}`,
      ...(target.version !== undefined ? [`文件版本：v${target.version}`] : []),
      ...(target.fileHash ? [`版本校验：${target.fileHash}`] : []),
      "当前值：",
      ...(cells.length ? cells : ["（空区域）"]),
      "只修改上述区域；如需写入，请调用 ob_xlsx_edit（path、sheet、edits），并带上版本校验值。",
    ].join("\n");
    return ask ? `${head}\n\n修改要求：${ask}` : head;
  }
  if (target.selector) {
    const head = [`CSS 选择器：\`${target.selector}\``, target.label ? `元素：${target.label}` : "", target.text ? `元素文本：${clip(target.text, 120)}` : ""]
      .filter(Boolean)
      .join("\n");
    return ask ? `${head}\n\n修改要求：${ask}` : head;
  }
  const body = (target.selected ?? "").trim();
  return ask ? `${body}\n\n修改要求：${ask}` : body;
}
