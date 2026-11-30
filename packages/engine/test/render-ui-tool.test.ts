// @vitest-environment node
// §8.5 M2-5: ob_render_ui is a normal Pi tool; validation drives success/retry.
import { describe, expect, it } from "vitest";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { BUILTIN_EXTENSIONS, builtinToolNames } from "../src/builtin/index.js";
import { createRenderUiExtension, RENDER_UI_TOOL, type RenderUiDetails } from "../src/builtin/render-ui.js";

type Result = { isError?: boolean; content: Array<{ type: string; text: string }>; details: RenderUiDetails };
type Executor = { execute: (id: string, params: unknown) => Promise<Result>; parameters: Record<string, unknown>; name: string };

function captureTool(): Executor {
  const tools: ToolDefinition[] = [];
  createRenderUiExtension()({ registerTool: (definition: ToolDefinition) => tools.push(definition) } as never);
  expect(tools).toHaveLength(1);
  return tools[0] as unknown as Executor;
}

const validSurface = {
  version: 1,
  surfaceId: "s1",
  title: "概览",
  root: "root",
  components: [
    { id: "root", type: "Column", children: ["h", "kv"] },
    { id: "h", type: "Heading", props: { text: "概览" } },
    { id: "kv", type: "KeyValue", props: { items: [{ label: "A", value: "1" }] } },
  ],
};

describe("ob_render_ui (AI2UI 工具)", () => {
  it("is registered as a built-in with a schema", () => {
    const builtin = BUILTIN_EXTENSIONS.find((b) => b.id === "render-ui");
    expect(builtin?.tools).toEqual([RENDER_UI_TOOL]);
    expect(builtinToolNames()).toContain("ob_render_ui");
    const tool = captureTool();
    expect(tool.name).toBe("ob_render_ui");
    expect(tool.parameters.required).toEqual(["version", "surfaceId", "root", "components"]);
  });

  it("returns 已渲染 with the validated surface", async () => {
    const tool = captureTool();
    const result = await tool.execute("t1", validSurface);
    expect(result.isError).toBeFalsy();
    expect(result.details.ok).toBe(true);
    expect(result.details.fatal).toBe(false);
    expect(result.details.surface?.surfaceId).toBe("s1");
    expect(result.content[0].text).toContain("已渲染");
  });

  it("rejects unsupported versions and returns errors for a retry", async () => {
    const tool = captureTool();
    const result = await tool.execute("t2", { ...validSurface, version: 2 });
    expect(result.isError).toBe(true);
    expect(result.details.ok).toBe(false);
    expect(result.details.errors?.some((issue) => issue.code === "version")).toBe(true);
    expect(result.content[0].text).toContain("修正参数后重试");
  });

  it("treats only non-fatal warnings as a successful render", async () => {
    const tool = captureTool();
    const result = await tool.execute("t3", {
      ...validSurface,
      components: [
        ...validSurface.components,
        { id: "bad", type: "Text", props: { text: "x", href: "javascript:alert(1)" } },
      ],
    });
    expect(result.isError).toBeFalsy();
    expect(result.details.ok).toBe(true);
    expect(result.details.warnings?.some((issue) => issue.code === "unsafe-link")).toBe(true);
  });

  it("fails when no component can be rendered", async () => {
    const tool = captureTool();
    const result = await tool.execute("t4", {
      version: 1,
      surfaceId: "s2",
      root: "r",
      components: [{ id: "r", type: "Nope" }],
    });
    expect(result.isError).toBe(true);
    expect(result.details.errors?.length).toBeGreaterThan(0);
  });
});
