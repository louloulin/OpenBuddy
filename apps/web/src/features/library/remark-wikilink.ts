import type { Link, Root, Text } from "mdast";
import { visit } from "unist-util-visit";

/**
 * remark 插件：把 `[[wikilink]]` 变成真正的链接（Obsidian 语义）。
 *
 * - `[[目标]]` → 链接文本「目标」，href `kb-wiki:目标`；
 * - `[[目标|别名]]` → 链接文本「别名」，href 仍指向「目标」；
 * - `![[嵌入]]` → 同样成链（渲染层按普通链接处理，嵌入图片另说）。
 *
 * 用 remark 而不是字符串替换：字符串替换会把代码块里的 `[[x]]` 也改掉。
 */

const WIKILINK_RE = /\[\[([^\[\]]+?)\]\]/g;

/** 目标 → href（统一编码，冒号与斜杠都要转义）。 */
export const wikiHref = (target: string): string => `kb-wiki:${encodeURIComponent(target)}`;

/** href → 目标（解码失败时返回原串）。 */
export const wikiTarget = (href: string): string => {
  if (!href.startsWith("kb-wiki:")) return "";
  try {
    return decodeURIComponent(href.slice("kb-wiki:".length));
  } catch {
    return href.slice("kb-wiki:".length);
  }
};

export function remarkWikiLink() {
  return (tree: Root): void => {
    visit(tree, "text", (node: Text, index, parent) => {
      if (!parent || index === undefined) return;
      // 代码 / 行内代码里的内容不处理。
      if (parent.type === "link" || parent.type === "linkReference") return;
      const value = node.value;
      if (!value.includes("[[")) return;
      const children: Root["children"] = [];
      let last = 0;
      WIKILINK_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = WIKILINK_RE.exec(value)) !== null) {
        if (match.index > last) children.push({ type: "text", value: value.slice(last, match.index) });
        const raw = match[1];
        const [beforeAlias, ...aliasParts] = raw.split("|");
        const [target, ...headingParts] = beforeAlias.split("#");
        const label = (aliasParts.length ? aliasParts.join("|") : target).trim() || target.trim();
        const link: Link = {
          type: "link",
          url: wikiHref(target.trim()),
          children: [{ type: "text", value: label }],
          data: { hProperties: { className: ["kb-wiki-link"], "data-wiki": target.trim() } },
        };
        children.push(link);
        if (headingParts.length) {
          children.push({ type: "text", value: headingParts.map((h) => `#${h}`).join("") });
        }
        last = match.index + match[0].length;
      }
      if (last === 0) return;
      if (last < value.length) children.push({ type: "text", value: value.slice(last) });
      parent.children.splice(index, 1, ...(children as never[]));
      return index + children.length;
    });
  };
}
