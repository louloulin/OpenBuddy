import { describe, expect, it } from "vitest";
import type { Ai2uiSurface } from "@openbuddy/protocol/ai2ui";
import { ai2uiToMarkdown } from "../ai2ui/markdown";
import {
  collectBindingPaths,
  collectFormData,
  getDataModelPath,
  mergeDataModel,
  resolveProps,
  setDataModelPath,
} from "../ai2ui/model";

const surface = (over: Partial<Ai2uiSurface> = {}): Ai2uiSurface => ({
  version: 1,
  surfaceId: "s1",
  root: "root",
  components: [{ id: "root", type: "Column" }],
  ...over,
});

describe("AI2UI 数据模型", () => {
  it("按 JSON Pointer 读取对象与数组", () => {
    const model = { form: { region: "华东", tags: ["a", "b"] } };
    expect(getDataModelPath(model, "/form/region")).toBe("华东");
    expect(getDataModelPath(model, "/form/tags/1")).toBe("b");
    expect(getDataModelPath(model, "/form/missing")).toBeUndefined();
    expect(getDataModelPath(model, "/form/tags/x")).toBeUndefined();
  });

  it("支持 ~0 / ~1 转义", () => {
    expect(getDataModelPath({ "a/b": { "c~d": 1 } }, "/a~1b/c~0d")).toBe(1);
  });

  it("写入不可变且自动创建中间对象", () => {
    const source = { form: { region: "华东" } };
    const next = setDataModelPath(source, "/form/quarter", "Q3");
    expect(next).toEqual({ form: { region: "华东", quarter: "Q3" } });
    expect(source).toEqual({ form: { region: "华东" } });
  });

  it("resolveProps 递归解析绑定", () => {
    const resolved = resolveProps({ value: { $bind: "/form/region" }, options: [{ value: { $bind: "/form/q" } }] }, { form: { region: "华东", q: "Q3" } });
    expect(resolved).toEqual({ value: "华东", options: [{ value: "Q3" }] });
  });

  it("collectFormData 只收集可达组件的绑定", () => {
    const model = { form: { region: "华东" }, unused: 1 };
    const bound = surface({
      components: [
        { id: "root", type: "Column", children: ["a"] },
        { id: "a", type: "TextField", props: { value: { $bind: "/form/region" } } },
        { id: "orphan", type: "TextField", props: { value: { $bind: "/unused" } } },
      ],
    });
    expect(collectBindingPaths(bound)).toEqual(["/form/region"]);
    expect(collectFormData(bound, model)).toEqual({ "/form/region": "华东" });
  });

  it("mergeDataModel 保留模型没写的用户输入", () => {
    const merged = mergeDataModel({ form: { region: "华东", quarter: "Q3" } }, { form: { region: "华南" } });
    expect(merged).toEqual({ form: { region: "华南", quarter: "Q3" } });
  });
});

describe("AI2UI Markdown 回退", () => {
  it("表格转 Markdown 表格", () => {
    const markdown = ai2uiToMarkdown(
      surface({
        components: [
          { id: "root", type: "Table", props: { columns: [{ key: "region", label: "区域" }, { key: "amount", label: "金额" }], rows: [{ region: "华东", amount: 12 }] } },
        ],
      }),
    );
    expect(markdown).toContain("| 区域 | 金额 |");
    expect(markdown).toContain("| 华东 | 12 |");
  });

  it("输入控件转成请直接回复", () => {
    const markdown = ai2uiToMarkdown(
      surface({ components: [{ id: "root", type: "TextField", props: { label: "区域" } }] }),
    );
    expect(markdown).toBe("请直接回复「区域」");
  });

  it("布局与标题按顺序展开", () => {
    const markdown = ai2uiToMarkdown(
      surface({
        components: [
          { id: "root", type: "Card", children: ["h", "t"], props: { title: "筛选" } },
          { id: "h", type: "Heading", props: { text: "条件" } },
          { id: "t", type: "Text", props: { text: "说明" } },
        ],
      }),
    );
    expect(markdown).toContain("**筛选**");
    expect(markdown).toContain("## 条件");
    expect(markdown).toContain("说明");
  });

  it("空 surface 给出兜底文案", () => {
    expect(ai2uiToMarkdown(surface({ components: [] }))).toBe("（此卡片无法显示）");
  });

  it("循环引用不会死循环", () => {
    const markdown = ai2uiToMarkdown(
      surface({ components: [{ id: "root", type: "Column", children: ["root"] }] }),
    );
    expect(markdown).toBe("（此卡片无法显示）");
  });
});
