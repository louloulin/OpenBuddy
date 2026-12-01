import { describe, expect, it } from "vitest";
import {
  AI2UI_CORE_COMPONENTS,
  AI2UI_LIMITS,
  AI2UI_OB_COMPONENTS,
  ai2uiSurfaceJsonSchema,
  type Ai2uiComponent,
  type Ai2uiSurface,
} from "@openbuddy/protocol/ai2ui";
import { normalizeAi2ui, setDataModelPath } from "@openbuddy/protocol/ai2ui-normalize";
import { isJsonPointer, validateAi2uiSurface } from "../ai2ui/validate";

const comp = (id: string, type: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  type,
  ...extra,
});

const surface = (components: Record<string, unknown>[], over: Record<string, unknown> = {}): Record<string, unknown> => ({
  version: 1,
  surfaceId: "s1",
  root: (components[0]?.id as string) ?? "root",
  components,
  ...over,
});

const codes = (issues: { code: string }[]) => issues.map((issue) => issue.code);

describe("normalizeAi2ui 扁平写法", () => {
  it("保留 id/type/children/props", () => {
    const result = normalizeAi2ui(surface([comp("root", "Column", { children: ["a"] }), comp("a", "Text", { props: { text: "hi" } })]));
    expect(result.ok).toBe(true);
    if (!result.ok || !result.surface) throw new Error("expected surface");
    expect(result.surface.components[1]).toEqual({ id: "a", type: "Text", props: { text: "hi" } });
  });

  it("把 Lumos 扁平写法的额外字段收进 props", () => {
    const result = normalizeAi2ui(surface([comp("root", "Text", { text: "hello", bold: true })]));
    if (!result.ok || !result.surface) throw new Error("expected surface");
    expect(result.surface.components[0]!.props).toEqual({ text: "hello", bold: true });
  });

  it("接受 dataModel 与 catalog", () => {
    const result = normalizeAi2ui(surface([comp("root", "Column")], { dataModel: { form: { region: "华东" } }, catalog: "ob" }));
    if (!result.ok || !result.surface) throw new Error("expected surface");
    expect(result.surface.dataModel).toEqual({ form: { region: "华东" } });
    expect(result.surface.catalog).toBe("ob");
  });

  it("缺少 surfaceId 报错", () => {
    const result = normalizeAi2ui(surface([comp("root", "Column")], { surfaceId: "" }));
    expect(result.ok).toBe(false);
  });

  it("缺少 root 报错", () => {
    const result = normalizeAi2ui(surface([comp("root", "Column")], { root: "" }));
    expect(result.ok).toBe(false);
  });

  it("非对象输入报错", () => {
    expect(normalizeAi2ui("nope").ok).toBe(false);
    expect(normalizeAi2ui(null).ok).toBe(false);
  });

  it("组件缺少 type 报错", () => {
    const result = normalizeAi2ui(surface([{ id: "root" }]));
    expect(result.ok).toBe(false);
  });

  it("增量更新保留未覆盖的 dataModel", () => {
    const previous: Ai2uiSurface = {
      version: 1,
      surfaceId: "s1",
      root: "root",
      components: [{ id: "root", type: "Column" }],
      dataModel: { form: { a: 1 } },
    };
    const result = normalizeAi2ui(surface([comp("root", "Column")], { dataModel: { form: { b: 2 } } }), previous);
    if (!result.ok || !result.surface) throw new Error("expected surface");
    expect(result.surface.dataModel).toEqual({ form: { b: 2 } });
  });
});

describe("normalizeAi2ui A2UI 消息", () => {
  it("beginRendering + surfaceUpdate 归一化 literal 与 children", () => {
    const result = normalizeAi2ui([
      { beginRendering: { surfaceId: "s1", root: "root" } },
      {
        surfaceUpdate: {
          surfaceId: "s1",
          components: [
            { id: "root", component: { Column: { children: { explicitList: ["t"] } } } },
            { id: "t", component: { Text: { text: { literalString: "你好" } } } },
          ],
        },
      },
    ]);
    if (!result.ok || !result.surface) throw new Error("expected surface");
    expect(result.surface.root).toBe("root");
    expect(result.surface.components[0]).toEqual({ id: "root", type: "Column", children: ["t"] });
    expect(result.surface.components[1]!.props).toEqual({ text: "你好" });
  });

  it("children 支持 [{id}] 写法", () => {
    const result = normalizeAi2ui({
      beginRendering: { surfaceId: "s1", root: "root" },
      surfaceUpdate: { surfaceId: "s1", components: [{ id: "root", component: { Row: { children: [{ id: "a" }, "b"] } } }, { id: "a", component: { Text: { text: { literalString: "a" } } } }, { id: "b", component: { Text: { text: { literalString: "b" } } } }] },
    });
    if (!result.ok || !result.surface) throw new Error("expected surface");
    expect(result.surface.components[0]!.children).toEqual(["a", "b"]);
  });

  it("literalNumber / literalBoolean 拆包", () => {
    const result = normalizeAi2ui({
      beginRendering: { surfaceId: "s1", root: "root" },
      surfaceUpdate: { surfaceId: "s1", components: [{ id: "root", component: { Slider: { value: { literalNumber: 3 }, disabled: { literalBoolean: true } } } }] },
    });
    if (!result.ok || !result.surface) throw new Error("expected surface");
    expect(result.surface.components[0]!.props).toEqual({ value: 3, disabled: true });
  });

  it("path 绑定转成 $bind", () => {
    const result = normalizeAi2ui({
      beginRendering: { surfaceId: "s1", root: "root" },
      surfaceUpdate: { surfaceId: "s1", components: [{ id: "root", component: { TextField: { value: { path: "/form/region" } } } }] },
    });
    if (!result.ok || !result.surface) throw new Error("expected surface");
    expect(result.surface.components[0]!.props).toEqual({ value: { $bind: "/form/region" } });
  });

  it("dataModelUpdate 按 path 合并", () => {
    const result = normalizeAi2ui([
      { beginRendering: { surfaceId: "s1", root: "root" } },
      { surfaceUpdate: { surfaceId: "s1", components: [{ id: "root", component: { Column: {} } }] } },
      { dataModelUpdate: { surfaceId: "s1", path: "/form", contents: [{ key: "region", value: { literalString: "华东" } }] } },
      { dataModelUpdate: { surfaceId: "s1", path: "/form", contents: [{ key: "quarter", value: { literalString: "Q3" } }] } },
    ]);
    if (!result.ok || !result.surface) throw new Error("expected surface");
    expect(result.surface.dataModel).toEqual({ form: { region: "华东", quarter: "Q3" } });
  });

  it("deleteSurface 返回 null", () => {
    const result = normalizeAi2ui([{ beginRendering: { surfaceId: "s1", root: "root" } }, { deleteSurface: { surfaceId: "s1" } }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.surface).toBeNull();
    expect(result.deleted).toBe(true);
  });

  it("增量消息沿用 previous 的组件", () => {
    const previous: Ai2uiSurface = {
      version: 1,
      surfaceId: "s1",
      root: "root",
      components: [{ id: "root", type: "Column", children: ["a"] }, { id: "a", type: "Text", props: { text: "旧" } }],
    };
    const result = normalizeAi2ui(
      { surfaceUpdate: { surfaceId: "s1", components: [{ id: "a", component: { Text: { text: { literalString: "新" } } } }] } },
      previous,
    );
    if (!result.ok || !result.surface) throw new Error("expected surface");
    expect(result.surface.components.find((c) => c.id === "a")!.props).toEqual({ text: "新" });
    expect(result.surface.root).toBe("root");
  });

  it("beginRendering 缺少 root 报错", () => {
    const result = normalizeAi2ui([{ beginRendering: { surfaceId: "s1" } }, { surfaceUpdate: { surfaceId: "s1", components: [{ id: "a", component: { Text: {} } }] } }]);
    expect(result.ok).toBe(false);
  });

  it("setDataModelPath 不会改动原对象", () => {
    const source = { form: { region: "华东" } };
    const next = setDataModelPath(source, "/form/quarter", "Q3");
    expect(next).toEqual({ form: { region: "华东", quarter: "Q3" } });
    expect(source).toEqual({ form: { region: "华东" } });
  });
});

describe("协议与 schema", () => {
  it("schema 的组件类型就是白名单", () => {
    const schema = ai2uiSurfaceJsonSchema() as {
      properties: { components: { items: { properties: { type: { enum: string[] } } } } };
    };
    expect(schema.properties.components.items.properties.type.enum).toEqual([...AI2UI_CORE_COMPONENTS, ...AI2UI_OB_COMPONENTS]);
  });

  it("schema 声明了必填字段与上限", () => {
    const schema = ai2uiSurfaceJsonSchema() as {
      required: string[];
      properties: { components: { maxItems: number } };
    };
    expect(schema.required).toEqual(["version", "surfaceId", "root", "components"]);
    expect(schema.properties.components.maxItems).toBe(AI2UI_LIMITS.components);
  });

  it("JSON Pointer 判定", () => {
    expect(isJsonPointer("")).toBe(true);
    expect(isJsonPointer("/form/region")).toBe(true);
    expect(isJsonPointer("/a~0b/c~1d")).toBe(true);
    expect(isJsonPointer("form/region")).toBe(false);
    expect(isJsonPointer("/a~2b")).toBe(false);
  });
});

describe("validateAi2uiSurface fatal", () => {
  it("未知版本 fatal", () => {
    const result = validateAi2uiSurface(surface([comp("root", "Column")], { version: 2 }));
    expect(result.fatal).toBe(true);
    expect(codes(result.errors)).toContain("version");
  });

  it("重复 id fatal", () => {
    const result = validateAi2uiSurface(surface([comp("root", "Column"), comp("root", "Text")]));
    expect(result.fatal).toBe(true);
    expect(codes(result.errors)).toContain("duplicate-id");
  });

  it("根组件不存在 fatal", () => {
    const result = validateAi2uiSurface(surface([comp("root", "Column")], { root: "nope" }));
    expect(result.fatal).toBe(true);
    expect(codes(result.errors)).toContain("root");
  });

  it("空组件列表 fatal", () => {
    const result = validateAi2uiSurface({ version: 1, surfaceId: "s", root: "root", components: [] });
    expect(result.fatal).toBe(true);
  });

  it("自引用 fatal", () => {
    const result = validateAi2uiSurface(surface([comp("root", "Column", { children: ["root"] })]));
    expect(result.fatal).toBe(true);
    expect(codes(result.errors)).toContain("cycle");
  });

  it("间接循环 fatal", () => {
    const result = validateAi2uiSurface(surface([comp("root", "Column", { children: ["a"] }), comp("a", "Row", { children: ["root"] })]));
    expect(result.fatal).toBe(true);
    expect(codes(result.errors)).toContain("cycle");
  });

  it("结构错误 fatal", () => {
    const result = validateAi2uiSurface(42);
    expect(result.fatal).toBe(true);
    expect(codes(result.errors)).toContain("shape");
  });
});

describe("validateAi2uiSurface 截断与丢弃", () => {
  it("未知组件被丢弃并告警", () => {
    const result = validateAi2uiSurface(surface([comp("root", "Column", { children: ["x"] }), comp("x", "Marquee")]));
    expect(result.fatal).toBe(false);
    expect(codes(result.warnings)).toContain("unknown-component");
    expect(result.surface.components.map((c) => c.id)).toEqual(["root"]);
  });

  it("组件数超过 128 截断", () => {
    const children = Array.from({ length: AI2UI_LIMITS.components + 5 }, (_, i) => `c${i}`);
    const components = [comp("root", "Column", { children }), ...children.map((id) => comp(id, "Text", { props: { text: id } }))];
    const result = validateAi2uiSurface(surface(components));
    expect(result.truncated).toBe(true);
    expect(result.surface.components.length).toBeLessThanOrEqual(AI2UI_LIMITS.components);
  });

  it("单容器子节点超过 32 截断", () => {
    const children = Array.from({ length: 40 }, (_, i) => `c${i}`);
    const components = [comp("root", "Column", { children }), ...children.map((id) => comp(id, "Text", { props: { text: id } }))];
    const result = validateAi2uiSurface(surface(components));
    expect(result.surface.components[0]!.children!.length).toBe(AI2UI_LIMITS.childrenPerContainer);
    expect(result.truncated).toBe(true);
  });

  it("缺失子组件告警并移除引用", () => {
    const result = validateAi2uiSurface(surface([comp("root", "Column", { children: ["ghost"] })]));
    expect(result.fatal).toBe(false);
    expect(codes(result.warnings)).toContain("missing-child");
    expect(result.surface.components[0]!.children).toEqual([]);
  });

  it("嵌套超过 8 层截断", () => {
    const ids = Array.from({ length: 10 }, (_, i) => `n${i}`);
    const components = ids.map((id, i) => comp(id, i === 0 ? "Column" : "Row", i < ids.length - 1 ? { children: [ids[i + 1]!] } : {}));
    const result = validateAi2uiSurface(surface(components, { root: "n0" }));
    expect(codes(result.warnings)).toContain("depth");
    expect(result.truncated).toBe(true);
  });

  it("标题超过 200 截断", () => {
    const result = validateAi2uiSurface(surface([comp("root", "Column")], { title: "x".repeat(260) }));
    expect(result.surface.title!.length).toBe(200);
    expect(result.truncated).toBe(true);
  });

  it("从根不可达的组件告警", () => {
    const result = validateAi2uiSurface(surface([comp("root", "Column"), comp("orphan", "Text", { props: { text: "x" } })]));
    expect(codes(result.warnings)).toContain("missing-child");
  });

  it("未声明 catalog 之外的未知 catalog 告警", () => {
    const result = validateAi2uiSurface(surface([comp("root", "Column")], { catalog: "weird" }));
    expect(codes(result.warnings)).toContain("catalog");
    expect(result.surface.catalog).toBeUndefined();
  });

  it("payload 超过 128KB 从尾部丢弃组件", () => {
    const children = Array.from({ length: 40 }, (_, i) => `t${i}`);
    const big = "x".repeat(AI2UI_LIMITS.textBytes - 8);
    const components = [comp("root", "Column", { children }), ...children.map((id) => comp(id, "Text", { props: { text: big } }))];
    const result = validateAi2uiSurface(surface(components));
    expect(result.truncated).toBe(true);
    expect(result.surface.components.length).toBeLessThan(components.length);
    expect(result.surface.components[0]!.children!.length).toBeLessThan(children.length);
  });
});

describe("validateAi2uiSurface props 清理", () => {
  it("非法 JSON Pointer 绑定被移除", () => {
    const result = validateAi2uiSurface(surface([comp("root", "TextField", { props: { value: { $bind: "form/region" } } })]));
    expect(codes(result.warnings)).toContain("pointer");
    expect(result.surface.components[0]!.props).toEqual({});
  });

  it("合法 JSON Pointer 绑定保留", () => {
    const result = validateAi2uiSurface(surface([comp("root", "TextField", { props: { value: { $bind: "/form/region" } } })]));
    expect(result.surface.components[0]!.props).toEqual({ value: { $bind: "/form/region" } });
  });

  it("javascript: 链接被移除", () => {
    const result = validateAi2uiSurface(surface([comp("root", "Button", { props: { href: "javascript:alert(1)", label: "x" } })]));
    expect(codes(result.warnings)).toContain("unsafe-link");
    expect(result.surface.components[0]!.props).toEqual({ label: "x" });
  });

  it("file: 链接被移除", () => {
    const result = validateAi2uiSurface(surface([comp("root", "Text", { props: { href: "file:///etc/passwd" } })]));
    expect(result.surface.components[0]!.props).toEqual({});
  });

  it("https 与 mailto 链接保留", () => {
    const result = validateAi2uiSurface(surface([comp("root", "Text", { props: { href: "https://example.com", url: "mailto:a@b.c" } })]));
    expect(result.surface.components[0]!.props).toEqual({ href: "https://example.com", url: "mailto:a@b.c" });
  });

  it("未知协议的链接被移除", () => {
    const result = validateAi2uiSurface(surface([comp("root", "Text", { props: { href: "ftp://example.com" } })]));
    expect(result.surface.components[0]!.props).toEqual({});
  });

  it("正文中的危险 Markdown 链接被中和", () => {
    const result = validateAi2uiSurface(surface([comp("root", "Markdown", { props: { markdown: "[点我](javascript:alert(1))" } })]));
    expect(codes(result.warnings)).toContain("unsafe-link");
    expect(result.surface.components[0]!.props!.markdown).toBe("[点我](#)");
  });

  it("默认丢弃远程图片", () => {
    const result = validateAi2uiSurface(surface([comp("root", "Image", { props: { src: "https://tracker.example/p.gif" } })]));
    expect(codes(result.warnings)).toContain("remote-image");
    expect(result.surface.components[0]!.props).toEqual({});
  });

  it("允许远程图片后保留 https 图片", () => {
    const result = validateAi2uiSurface(surface([comp("root", "Image", { props: { src: "https://img.example/a.png" } })]), {
      allowRemoteImages: true,
    });
    expect(result.surface.components[0]!.props).toEqual({ src: "https://img.example/a.png" });
  });

  it("data:image 与 ob-file 图片保留", () => {
    const result = validateAi2uiSurface(
      surface([comp("root", "Column", { children: ["a", "b"] }), comp("a", "Image", { props: { src: "data:image/png;base64,AA" } }), comp("b", "Image", { props: { src: "ob-file:///work/a.png" } })]),
    );
    expect(result.surface.components[1]!.props).toEqual({ src: "data:image/png;base64,AA" });
    expect(result.surface.components[2]!.props).toEqual({ src: "ob-file:///work/a.png" });
  });

  it("表格行数超过 500 截断", () => {
    const rows = Array.from({ length: AI2UI_LIMITS.tableRows + 3 }, (_, i) => ({ i }));
    const result = validateAi2uiSurface(surface([comp("root", "Table", { props: { rows } })]));
    expect((result.surface.components[0]!.props!.rows as unknown[]).length).toBe(AI2UI_LIMITS.tableRows);
    expect(result.truncated).toBe(true);
  });

  it("图表点数超过 2000 截断", () => {
    const points = Array.from({ length: AI2UI_LIMITS.chartPoints + 3 }, (_, i) => ({ x: i, y: i }));
    const result = validateAi2uiSurface(surface([comp("root", "Chart", { props: { points } })]));
    expect((result.surface.components[0]!.props!.points as unknown[]).length).toBe(AI2UI_LIMITS.chartPoints);
  });

  it("单字段文本超过 8KB 截断", () => {
    const text = "汉".repeat(AI2UI_LIMITS.textBytes);
    const result = validateAi2uiSurface(surface([comp("root", "Text", { props: { text } })]));
    const kept = result.surface.components[0]!.props!.text as string;
    expect(kept.length).toBeLessThan(text.length);
    expect(new TextEncoder().encode(kept).length).toBeLessThanOrEqual(AI2UI_LIMITS.textBytes);
    expect(result.truncated).toBe(true);
  });

  it("超过 3 个输入控件且无 Heading 告警", () => {
    const children = ["a", "b", "c", "d"];
    const components = [comp("root", "Column", { children }), ...children.map((id) => comp(id, "TextField", { props: { label: id } }))];
    const result = validateAi2uiSurface(surface(components));
    expect(codes(result.warnings)).toContain("warning-inputs");
  });

  it("有 Heading 时不告警", () => {
    const children = ["h", "a", "b", "c", "d"];
    const components = [comp("root", "Column", { children }), comp("h", "Heading", { props: { text: "筛选" } }), ...["a", "b", "c", "d"].map((id) => comp(id, "TextField", { props: { label: id } }))];
    const result = validateAi2uiSurface(surface(components));
    expect(codes(result.warnings)).not.toContain("warning-inputs");
  });

  it("保留 submit 动作名称", () => {
    const action = { name: "submit-filters", kind: "submit" };
    const result = validateAi2uiSurface(surface([comp("root", "Button", { props: { label: "提交", action } })]));
    expect(result.surface.components[0]!.props!.action).toEqual(action);
  });

  it("正常的多层 surface 无错误无告警", () => {
    const result = validateAi2uiSurface(
      surface([
        comp("root", "Card", { children: ["col"] }),
        comp("col", "Column", { children: ["h", "s", "t"] }),
        comp("h", "Heading", { props: { text: "Q3 汇总" } }),
        comp("s", "Stat", { props: { label: "销售额", value: 123, format: "currency" } }),
        comp("t", "Table", { props: { columns: [{ key: "region", label: "区域" }], rows: [{ region: "华东" }] } }),
      ]),
    );
    expect(result.fatal).toBe(false);
    expect(result.errors).toEqual([]);
    expect(result.warnings.filter((w) => w.code !== "warning-inputs")).toEqual([]);
  });

  it("children 不是数组时归一化丢弃，不影响渲染", () => {
    const result = validateAi2uiSurface(surface([comp("root", "Column", { children: "a" })]));
    expect(result.fatal).toBe(false);
    expect(result.surface.components[0]!.children).toBeUndefined();
  });

  it("渲染器必须使用裁剪后的 surface", () => {
    const input = surface([comp("root", "Column", { children: ["x"] }), comp("x", "Text", { props: { text: "a", href: "javascript:1" } })]);
    const result = validateAi2uiSurface(input);
    const original = (input.components as Record<string, unknown>[])[1]!;
    expect((original.props as Record<string, unknown>).href).toBe("javascript:1");
    expect(result.surface.components[1]!.props).toEqual({ text: "a" });
  });
});

describe("Ai2uiComponent 类型", () => {
  it("ob 目录组件在白名单内", () => {
    const component: Ai2uiComponent = { id: "f", type: AI2UI_OB_COMPONENTS[0] };
    const result = validateAi2uiSurface(surface([{ id: component.id, type: component.type }]));
    expect(result.fatal).toBe(false);
    expect(result.errors).toEqual([]);
  });
});
