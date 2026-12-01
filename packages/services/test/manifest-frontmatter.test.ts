import { describe, expect, it } from "vitest";
import { frontMatter } from "../src/plugins/manifest";

/** YAML 块标量（`|` / `>`）常被用来写中文 description；解析不能把 "|" / ">" 本身当地描述。 */
describe("frontMatter block scalars", () => {
  it("literal block (|) becomes multi-line text", () => {
    const md = ["---", "name: expert-manager", "description: |", "  第一行", "  第二行", "version: 1.0.0", "---", "body"].join("\n");
    const meta = frontMatter(md);
    expect(meta.description).toBe("第一行\n第二行");
    expect(meta.version).toBe("1.0.0");
  });

  it("folded block (>) joins lines with spaces", () => {
    const md = ["---", "name: x", "description: >", "  一段很长的", "  说明文字", "---", ""].join("\n");
    expect(frontMatter(md).description).toBe("一段很长的 说明文字");
  });

  it("stripped block (|-) and quoted scalars", () => {
    const md = ["---", "description: |-", "  a", "  b", 'name: "q"', "---", ""].join("\n");
    const meta = frontMatter(md);
    expect(meta.description).toBe("a\nb");
    expect(meta.name).toBe("q");
  });
});
