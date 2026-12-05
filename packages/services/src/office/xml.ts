/**
 * 极简 XML 解析（OOXML 子集）—— 给 DOCX 预览用。
 *
 * 不引入 DOM 依赖：`services` 层不碰浏览器 API，Node 侧也没有 DOMParser。
 * 只支持 OOXML 用到的结构：声明、注释、CDATA、自闭合标签、命名空间前缀
 * （前缀原样保留，如 `w:p` / `r:id`）、实体与字符引用。
 */

export interface XmlElement {
  /** 标签名（含前缀，如 `w:p`）。 */
  name: string;
  /** 属性表（键含前缀，如 `r:id`）。 */
  attrs: Record<string, string>;
  /** 子元素。 */
  children: XmlElement[];
  /** 直接文本内容（不含子元素的文本）。 */
  text: string;
}

export class XmlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XmlError";
  }
}

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'",
};

/** 反转义 XML 实体与字符引用。 */
export function decodeEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X"
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return whole;
      try {
        return String.fromCodePoint(code);
      } catch {
        return whole;
      }
    }
    const known = ENTITIES[body];
    return known ?? whole;
  });
}

const NAME = /[A-Za-z_:][-A-Za-z0-9_:.]*/y;

/** 解析一段 XML，返回根元素。 */
export function parseXml(source: string): XmlElement {
  const root: XmlElement = { name: "#root", attrs: {}, children: [], text: "" };
  const stack: XmlElement[] = [root];
  let index = 0;
  const push = (el: XmlElement) => stack[stack.length - 1].children.push(el);
  while (index < source.length) {
    const lt = source.indexOf("<", index);
    if (lt < 0) {
      appendText(stack[stack.length - 1], source.slice(index));
      break;
    }
    if (lt > index) appendText(stack[stack.length - 1], source.slice(index, lt));
    if (source.startsWith("<!--", lt)) {
      const end = source.indexOf("-->", lt + 4);
      if (end < 0) throw new XmlError("XML 注释未闭合");
      index = end + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", lt)) {
      const end = source.indexOf("]]>", lt + 9);
      if (end < 0) throw new XmlError("CDATA 未闭合");
      stack[stack.length - 1].text += source.slice(lt + 9, end);
      index = end + 3;
      continue;
    }
    if (source.startsWith("<?", lt)) {
      const end = source.indexOf("?>", lt + 2);
      if (end < 0) throw new XmlError("XML 声明未闭合");
      index = end + 2;
      continue;
    }
    if (source.startsWith("<!", lt)) {
      const end = source.indexOf(">", lt + 2);
      if (end < 0) throw new XmlError("XML 指令未闭合");
      index = end + 1;
      continue;
    }
    if (source.startsWith("</", lt)) {
      const end = source.indexOf(">", lt);
      if (end < 0) throw new XmlError("结束标签未闭合");
      const name = source.slice(lt + 2, end).trim();
      const open = stack.pop();
      if (!open || open.name !== name) throw new XmlError(`标签不匹配：${name}`);
      index = end + 1;
      continue;
    }
    // 开始标签
    NAME.lastIndex = lt + 1;
    const nameMatch = NAME.exec(source);
    if (!nameMatch) throw new XmlError("标签名非法");
    const name = nameMatch[0];
    let cursor = NAME.lastIndex;
    const attrs: Record<string, string> = {};
    let selfClosing = false;
    while (cursor < source.length) {
      while (cursor < source.length && /\s/.test(source[cursor])) cursor++;
      if (source[cursor] === "/") {
        selfClosing = true;
        cursor++;
        continue;
      }
      if (source[cursor] === ">") {
        cursor++;
        break;
      }
      NAME.lastIndex = cursor;
      const attrMatch = NAME.exec(source);
      if (!attrMatch) throw new XmlError("属性名非法");
      const attrName = attrMatch[0];
      cursor = NAME.lastIndex;
      while (cursor < source.length && /\s/.test(source[cursor])) cursor++;
      if (source[cursor] !== "=") throw new XmlError(`属性缺少取值：${attrName}`);
      cursor++;
      while (cursor < source.length && /\s/.test(source[cursor])) cursor++;
      const quote = source[cursor];
      if (quote !== '"' && quote !== "'") throw new XmlError(`属性引号非法：${attrName}`);
      const end = source.indexOf(quote, cursor + 1);
      if (end < 0) throw new XmlError(`属性未闭合：${attrName}`);
      attrs[attrName] = decodeEntities(source.slice(cursor + 1, end));
      cursor = end + 1;
    }
    const element: XmlElement = { name, attrs, children: [], text: "" };
    push(element);
    if (!selfClosing) stack.push(element);
    index = cursor;
  }
  if (stack.length !== 1) throw new XmlError("XML 结构不完整");
  const element = root.children[0];
  if (!element) throw new XmlError("XML 为空");
  return element;
}

function appendText(element: XmlElement, raw: string): void {
  if (!raw) return;
  element.text += decodeEntities(raw);
}

/** 直接子元素（按标签名过滤）。 */
export function childrenNamed(element: XmlElement | undefined, name: string): XmlElement[] {
  if (!element) return [];
  return element.children.filter((child) => child.name === name);
}

/** 第一个直接子元素。 */
export function firstChild(element: XmlElement | undefined, name: string): XmlElement | undefined {
  if (!element) return undefined;
  return element.children.find((child) => child.name === name);
}

/** 递归找第一个同名后代（深度优先）。 */
export function findDescendant(element: XmlElement | undefined, name: string): XmlElement | undefined {
  if (!element) return undefined;
  for (const child of element.children) {
    if (child.name === name) return child;
    const found = findDescendant(child, name);
    if (found) return found;
  }
  return undefined;
}

/** 属性取值。 */
export function attr(element: XmlElement | undefined, name: string): string | undefined {
  return element?.attrs[name];
}

/** 元素（含后代）的全部文本。 */
export function textOf(element: XmlElement | undefined): string {
  if (!element) return "";
  let out = element.text;
  for (const child of element.children) out += textOf(child);
  return out;
}
