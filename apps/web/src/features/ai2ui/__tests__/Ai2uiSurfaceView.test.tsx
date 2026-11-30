import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Ai2uiSurfaceView } from "../Ai2uiSurfaceView";

const formSurface = () => ({
  version: 1 as const,
  surfaceId: "s-form",
  title: "筛选条件",
  root: "root",
  components: [
    { id: "root", type: "Column", children: ["h", "region", "btn"] },
    { id: "h", type: "Heading", props: { text: "筛选" } },
    { id: "region", type: "TextField", props: { label: "区域", value: { $bind: "/form/region" } } },
    { id: "btn", type: "Button", props: { label: "提交", action: { name: "submit-filters", kind: "submit" } } },
  ],
  dataModel: { form: { region: "" } },
});

describe("§8 AI2UI 渲染器", () => {
  it("渲染布局、标题与输入控件", () => {
    const { container } = render(<Ai2uiSurfaceView surface={formSurface()} />);
    expect(container.querySelector('[data-ai2ui-surface="s-form"]')).toBeTruthy();
    expect(screen.getByText("筛选条件")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "筛选" })).toBeTruthy();
    expect(screen.getByLabelText("区域")).toBeTruthy();
    expect(screen.getByRole("button", { name: "提交" })).toBeTruthy();
  });

  it("提交时收集绑定字段并只提交一次", () => {
    const onSubmit = vi.fn();
    render(<Ai2uiSurfaceView surface={formSurface()} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText("区域"), { target: { value: "华东" } });
    fireEvent.click(screen.getByRole("button", { name: "提交" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({
      surfaceId: "s-form",
      name: "submit-filters",
      kind: "submit",
      data: { "/form/region": "华东" },
    });
    expect(screen.getByText(/已提交/)).toBeTruthy();
    expect((screen.getByLabelText("区域") as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "提交" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("readonly 时禁用控件且不提交", () => {
    const onSubmit = vi.fn();
    render(<Ai2uiSurfaceView surface={formSurface()} onSubmit={onSubmit} readonly />);
    expect((screen.getByRole("button", { name: "提交" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "提交" }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("local 动作只走 onLocal，不发消息也不进已提交态", () => {
    const onSubmit = vi.fn();
    const onLocal = vi.fn();
    const surface = {
      version: 1 as const,
      surfaceId: "s-local",
      root: "root",
      components: [{ id: "root", type: "Button", props: { label: "导出", action: { name: "export-csv", kind: "local" } } }],
    };
    render(<Ai2uiSurfaceView surface={surface} onSubmit={onSubmit} onLocal={onLocal} />);
    fireEvent.click(screen.getByRole("button", { name: "导出" }));
    expect(onLocal).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.queryByText(/已提交/)).toBeNull();
  });

  it("致命校验错误退化为 Markdown", () => {
    const { container } = render(<Ai2uiSurfaceView surface={{ version: 2, surfaceId: "s", root: "r", components: [{ id: "r", type: "Column" }] }} />);
    expect(container.querySelector('[data-ai2ui-fallback="fatal"]')).toBeTruthy();
    expect(screen.getByText("该卡片无法显示，已简化")).toBeTruthy();
  });

  it("接受 A2UI 消息格式", () => {
    render(
      <Ai2uiSurfaceView
        surface={[
          { beginRendering: { surfaceId: "a2ui", root: "root" } },
          {
            surfaceUpdate: {
              surfaceId: "a2ui",
              components: [{ id: "root", component: { Text: { text: { literalString: "来自 A2UI" } } } }],
            },
          },
        ]}
      />,
    );
    expect(screen.getByText("来自 A2UI")).toBeTruthy();
  });

  it("图表渲染为 img", () => {
    render(
      <Ai2uiSurfaceView
        surface={{
          version: 1,
          surfaceId: "s-chart",
          root: "root",
          components: [{ id: "root", type: "Chart", props: { kind: "bar", title: "销售趋势", points: [{ x: 1, y: 3 }, { x: 2, y: 5 }] } }],
        }}
      />,
    );
    expect(screen.getByRole("img", { name: "销售趋势" })).toBeTruthy();
  });

  it("ob: 扩展组件由调用方注入", () => {
    render(
      <Ai2uiSurfaceView
        surface={{
          version: 1,
          surfaceId: "s-ob",
          root: "root",
          catalog: "ob",
          components: [{ id: "root", type: "ob:AppRecommend", props: { title: "推荐" } }],
        }}
        extensions={{ "ob:AppRecommend": (props) => <div>扩展：{String(props.title)}</div> }}
      />,
    );
    expect(screen.getByText("扩展：推荐")).toBeTruthy();
  });

  it("表格按列格式渲染", () => {
    render(
      <Ai2uiSurfaceView
        surface={{
          version: 1,
          surfaceId: "s-table",
          root: "root",
          components: [
            {
              id: "root",
              type: "Table",
              props: {
                columns: [
                  { key: "region", label: "区域" },
                  { key: "amount", label: "金额", format: "currency" },
                ],
                rows: [{ region: "华东", amount: 1200 }],
              },
            },
          ],
        }}
      />,
    );
    expect(screen.getByRole("columnheader", { name: "区域" })).toBeTruthy();
    expect(screen.getByText(/1,200/)).toBeTruthy();
  });

  it("超限时显示截断提示", () => {
    const children = Array.from({ length: 40 }, (_, i) => `c${i}`);
    render(
      <Ai2uiSurfaceView
        surface={{
          version: 1,
          surfaceId: "s-big",
          root: "root",
          components: [
            { id: "root", type: "Column", children },
            ...children.map((id) => ({ id, type: "Text", props: { text: id } })),
          ],
        }}
      />,
    );
    expect(screen.getByText("内容过多，已截断")).toBeTruthy();
  });

  it("checkbox 多选写回数组", () => {
    const onSubmit = vi.fn();
    render(
      <Ai2uiSurfaceView
        surface={{
          version: 1,
          surfaceId: "s-check",
          root: "root",
          components: [
            { id: "root", type: "Column", children: ["tags", "btn"] },
            {
              id: "tags",
              type: "Checkbox",
              props: {
                label: "区域",
                value: { $bind: "/form/regions" },
                options: [{ value: "east", label: "华东" }, { value: "south", label: "华南" }],
              },
            },
            { id: "btn", type: "Button", props: { label: "提交", action: { name: "go" } } },
          ],
        }}
        onSubmit={onSubmit}
      />,
    );
    fireEvent.click(screen.getByLabelText("华东"));
    fireEvent.click(screen.getByLabelText("华南"));
    fireEvent.click(screen.getByRole("button", { name: "提交" }));
    expect(onSubmit.mock.calls[0]![0].data).toEqual({ "/form/regions": ["east", "south"] });
  });
});
