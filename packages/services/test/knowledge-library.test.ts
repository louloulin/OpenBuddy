/**
 * Obsidian 式知识库（20261206 KB-6）：Markdown 解析 + 库服务（路径即身份 / 双链 / 反链 / 冲突）。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KnowledgeLibrary, isValidNotePath, noteIdOf } from "../src/knowledge/library";
import {
  composeMarkdown,
  extractHeadings,
  extractTags,
  extractWikiLinks,
  parseFrontMatter,
  parseMarkdown,
  resolveTitle,
  serializeFrontMatter,
} from "../src/knowledge/markdown";
import type { Settings } from "../src/settings/settings";

let dir = "";
let vault = "";
const settings = () => ({ dir } as unknown as Settings);
const lib = () => new KnowledgeLibrary(settings());

const write = (rel: string, content: string) => {
  const abs = join(vault, rel);
  mkdirSync(join(abs, ".."), { recursive: true });
  writeFileSync(abs, content, "utf8");
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ob-kb6-"));
  vault = mkdtempSync(join(tmpdir(), "ob-kb6-vault-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(vault, { recursive: true, force: true });
});

describe("Markdown 解析（Obsidian 语义）", () => {
  it("front matter 可选；没有也能解析", () => {
    const parsed = parseMarkdown("# 标题\n\n正文");
    expect(parsed.hasFrontMatter).toBe(false);
    expect(parsed.body).toContain("# 标题");
    expect(parsed.meta).toEqual({});
  });

  it("最小 YAML 子集：标量 / 行内数组 / 块数组", () => {
    const parsed = parseFrontMatter('title: "茅台"\ncount: 3\nflag: true\ntags: [白酒, 食品]\naliases:\n  - 老茅台\n  - 酱香');
    expect(parsed.data.title).toBe("茅台");
    expect(parsed.data.count).toBe(3);
    expect(parsed.data.flag).toBe(true);
    expect(parsed.data.tags).toEqual(["白酒", "食品"]);
    expect(parsed.data.aliases).toEqual(["老茅台", "酱香"]);
  });

  it("回写时保留未识别的键", () => {
    const original = parseMarkdown("---\ntitle: A\ncustom_key: keep me\ntags: [x]\n---\n\n正文");
    const out = composeMarkdown({ ...original.meta, title: "B" }, original.body, original);
    expect(out).toContain("custom_key: keep me");
    expect(out).toContain("title: B");
  });

  it("标题优先级：正文 H1 > front matter > 文件名", () => {
    expect(resolveTitle({ title: "FM" }, "# H1\n", "a.md")).toBe("H1");
    expect(resolveTitle({ title: "FM" }, "正文", "a.md")).toBe("FM");
    expect(resolveTitle({}, "正文", "a.md")).toBe("a");
  });

  it("wikilink：目标 / 别名 / 锚点 / 嵌入", () => {
    const links = extractWikiLinks("看 [[贵州茅台]] 与 [[五粮液|五粮]] 还有 [[某笔记#风险]] 和 ![[图片]]");
    expect(links.map((l) => l.target)).toEqual(["贵州茅台", "五粮液", "某笔记", "图片"]);
    expect(links[1].alias).toBe("五粮");
    expect(links[2].heading).toBe("风险");
    expect(links[3].embed).toBe(true);
  });

  it("标签：正文 #tag（不含代码块）", () => {
    expect(extractTags("#白酒\n\n正文 #渠道\n```\n#代码块里的标签\n```")).toEqual(["白酒", "渠道"]);
  });

  it("大纲：标题层级 + 行号（不含代码块）", () => {
    const headings = extractHeadings("# 一\n\n## 二\n\n```\n# 不是标题\n```\n\n### 三");
    expect(headings.map((h) => h.text)).toEqual(["一", "二", "三"]);
    expect(headings[0].line).toBe(1);
  });
});

describe("库服务：路径即身份", () => {
  it("路径校验：必须 .md、相对、无 ..", () => {
    expect(isValidNotePath("研报/茅台.md")).toBe(true);
    expect(isValidNotePath("a/b/茅台.md")).toBe(true);
    expect(isValidNotePath("../evil.md")).toBe(false);
    expect(isValidNotePath("/abs.md")).toBe(false);
    expect(isValidNotePath("notes.txt")).toBe(false);
    expect(isValidNotePath(".obsidian/a.md")).toBe(false);
  });

  it("未选择库时一切为空", () => {
    const status = lib().status();
    expect(status.exists).toBe(false);
    expect(lib().tree()).toEqual([]);
    expect(lib().read("a.md")).toBeNull();
  });

  it("选库后能扫到子目录与中文文件名；隐藏目录被忽略", () => {
    write("研报/贵州茅台 2025年报.md", "# 茅台\n\n内容");
    write("渠道.md", "# 渠道");
    write(".obsidian/config.md", "# 不该出现");
    const status = lib().setRoot(vault);
    expect(status.exists).toBe(true);
    expect(status.notes).toBe(2);
    const tree = lib().tree();
    const names = tree.map((n) => n.name);
    expect(names).toContain("渠道.md");
    expect(names).toContain("研报");
  });

  it("读一篇笔记：路径即 id，标题取 H1", () => {
    lib().setRoot(vault);
    write("研报/茅台.md", "# 贵州茅台年报\n\n渠道库存低。");
    const doc = lib().read("研报/茅台.md");
    expect(doc?.path).toBe("研报/茅台");
    expect(doc?.title).toBe("贵州茅台年报");
    expect(doc?.fileName).toBe("茅台.md");
    expect(doc?.hash).toHaveLength(16);
  });

  it("写：外部改动后带旧哈希写会冲突，不会覆盖", () => {
    lib().setRoot(vault);
    write("a.md", "# A\n\n原始");
    const doc = lib().read("a.md")!;
    write("a.md", "# A\n\n外部改过了");
    const result = lib().write("a.md", "# A\n\n我的版本", { expectedHash: doc.hash });
    expect(result.conflict).toBeTruthy();
    expect(result.conflict?.actualHash).not.toBe(doc.hash);
    // 磁盘内容没被动。
    expect(readFileSync(join(vault, "a.md"), "utf8")).toContain("外部改过了");
    // 不带哈希则直接写。
    const ok = lib().write("a.md", "# A\n\n我的版本");
    expect(ok.conflict).toBeUndefined();
    expect(readFileSync(join(vault, "a.md"), "utf8")).toContain("我的版本");
  });

  it("新建 / 删除 / 移动", () => {
    lib().setRoot(vault);
    lib().create("新笔记.md", "# 新\n");
    expect(existsSync(join(vault, "新笔记.md"))).toBe(true);
    expect(() => lib().create("新笔记.md", "# 重复\n")).toThrow(/knowledge_library_exists/);
    lib().move("新笔记.md", "归档/新笔记.md");
    expect(existsSync(join(vault, "归档/新笔记.md"))).toBe(true);
    expect(lib().remove("归档/新笔记.md")).toBe(true);
    expect(lib().remove("归档/新笔记.md")).toBe(false);
  });

  it("路径穿越被拒", () => {
    lib().setRoot(vault);
    expect(lib().read("../escape.md")).toBeNull();
    expect(() => lib().write("../escape.md", "x")).toThrow(/knowledge_library_invalid_path/);
  });
});

describe("库服务：双链与反链", () => {
  it("正文里的 [[wikilink]] 生成反链；未解析的被标出来", () => {
    lib().setRoot(vault);
    write("茅台.md", "# 茅台\n\n## 渠道\n\n见 [[渠道纪要]]。");
    write("渠道纪要.md", "# 渠道纪要\n\n库存降到 1.5 个月。");
    write("其它.md", "# 其它\n\n指向 [[不存在的笔记]]。");

    const backlinks = lib().backlinks("渠道纪要");
    expect(backlinks.map((b) => b.from)).toEqual(["茅台"]);
    expect(backlinks[0].context).toContain("渠道纪要");

    const outgoing = lib().outgoing("其它");
    expect(outgoing[0].resolved).toBeUndefined();
    const resolved = lib().outgoing("茅台");
    expect(resolved[0].resolved).toBe("渠道纪要");
  });

  it("同目录优先 + 文件名匹配 + 别名匹配", () => {
    lib().setRoot(vault);
    write("A/笔记.md", "# 笔记\n");
    write("B/笔记.md", "# 另一个笔记\n");
    write("C/别名.md", "---\naliases: [老茅台]\n---\n\n# 茅台\n");
    // 同目录优先：B/里的「笔记」链接到 B/笔记。
    write("B/引用.md", "# 引用\n\n[[笔记]]");
    expect(lib().resolveLink("笔记", "B/引用")).toBe("B/笔记");
    // 别名可解析。
    write("C/引用.md", "# 引用\n\n[[老茅台]]");
    expect(lib().resolveLink("老茅台", "C/引用")).toBe("C/别名");
  });

  it("状态里的未解析链接计数", () => {
    lib().setRoot(vault);
    write("a.md", "# A\n\n[[不存在]]");
    expect(lib().status().unresolvedLinks).toBe(1);
  });
});

describe("库服务：检索与旧库导入", () => {
  it("库内检索能命中正文", async () => {
    lib().setRoot(vault);
    write("茅台.md", "# 茅台\n\n## 渠道\n\n渠道库存降至 1.5 个月。");
    const hits = await lib().search("渠道库存");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].path).toBe("茅台");
    expect(hits[0].snippet).toContain("渠道");
  });

  it("换库后旧索引不串味", async () => {
    lib().setRoot(vault);
    write("a.md", "# A\n\n渠道库存");
    await lib().search("渠道库存");
    const other = mkdtempSync(join(tmpdir(), "ob-kb6-other-"));
    writeFileSync(join(other, "b.md"), "# B\n\n完全不同的内容", "utf8");
    lib().setRoot(other);
    const hits = await lib().search("渠道库存");
    expect(hits.length).toBe(0);
    rmSync(other, { recursive: true, force: true });
  });

  it("旧隐藏库导入到库内子目录，不删旧库", () => {
    lib().setRoot(vault);
    const result = lib().importLegacy([
      { id: "view-1", title: "旧笔记", body: "内容", content: "# 旧笔记\n\n内容\n" },
    ]);
    expect(result.imported).toEqual(["OpenBuddy 导入/view-1"]);
    expect(existsSync(join(vault, "OpenBuddy 导入", "view-1.md"))).toBe(true);
    // 重复导入被跳过而不是覆盖。
    const again = lib().importLegacy([
      { id: "view-1", title: "旧笔记", body: "内容", content: "# 旧笔记\n\n内容\n" },
    ]);
    expect(again.skipped).toEqual(["OpenBuddy 导入/view-1"]);
  });
});

describe("笔记 id 工具", () => {
  it("去扩展名 / 补扩展名", () => {
    expect(noteIdOf("a/b.md")).toBe("a/b");
    expect(noteIdOf("a/b")).toBe("a/b");
  });
});
