import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { Ai2uiGallery } from "../gallery";
import { AI2UI_GALLERY_SAMPLES, ALL_GALLERY_TYPES } from "../gallery-samples";

const CORE_TYPES = [
  // 布局
  "Column", "Row", "Card", "Divider", "Tabs", "List",
  // 内容
  "Heading", "Text", "Markdown", "Badge", "Icon", "Image", "KeyValue", "Stat", "Progress", "Steps", "Alert",
  // 数据
  "Table", "Chart",
  // 输入
  "TextField", "TextArea", "Select", "Checkbox", "RadioGroup", "Slider", "DateField", "Button",
  // ob 扩展
  "ob:FinanceQuote",
];

describe("§8 M2-8 AI2UI 开发者画廊", () => {
  it("覆盖清单包含全部白名单组件类型", () => {
    render(<Ai2uiGallery />);
    const covered = screen.getByTestId("ai2ui-gallery-covered-types").textContent ?? "";
    for (const type of CORE_TYPES) expect(covered).toContain(type);
    expect(ALL_GALLERY_TYPES).toEqual(expect.arrayContaining(CORE_TYPES));
  });

  it("渲染每个示例 surface（明暗并排 = 2×）", () => {
    const { container } = render(<Ai2uiGallery />);
    expect(screen.getAllByTestId("ai2ui-gallery-sample")).toHaveLength(AI2UI_GALLERY_SAMPLES.length);
    const previews = screen.getAllByTestId("ai2ui-gallery-preview");
    expect(previews).toHaveLength(AI2UI_GALLERY_SAMPLES.length * 2);
    const themes = new Set(previews.map((el) => el.getAttribute("data-theme")));
    expect(themes).toEqual(new Set(["light", "dark"]));
    // 具体组件确实渲染出来（而非退化为 Markdown 兜底）。
    expect(container.querySelector(".a2ui-card")).toBeTruthy();
    expect(container.querySelector(".a2ui-table")).toBeTruthy();
    expect(container.querySelector(".a2ui-steps")).toBeTruthy();
    expect(container.querySelector(".a2ui-alert")).toBeTruthy();
    expect(container.querySelector(".a2ui-tabs")).toBeTruthy();
    // 5 种图表 × 2 主题。
    expect(container.querySelectorAll(".a2ui-chart").length).toBeGreaterThanOrEqual(5);
    expect(container.querySelector('[data-ai2ui-fallback]')).toBeNull();
  });

  it("ob: 扩展通过真实适配层渲染业务卡片（不再画假占位）", () => {
    render(<Ai2uiGallery />);
    const cards = screen.getAllByLabelText("数据卡");
    expect(cards.length).toBe(2); // 明暗各一
    expect(cards[0]).toHaveTextContent("贵州茅台");
    expect(cards[0]).toHaveTextContent("1680.00");
    expect(cards[0]).toHaveTextContent("+1.23%");
    // 旧占位（gallery-ob-finance-quote）已下线。
    expect(screen.queryByTestId("gallery-ob-finance-quote")).toBeNull();
  });

  it("输入组件可交互，按钮为 local 演示（不会提交）", () => {
    render(<Ai2uiGallery initialMode="light" />);
    // 单态下每个控件唯一。
    expect(screen.getByLabelText("姓名")).toBeInTheDocument();
    expect(screen.getByLabelText("简介")).toBeInTheDocument();
    expect(screen.getByLabelText("区域")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "基础版" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "产品" })).toBeInTheDocument();
    expect(screen.getByLabelText(/优先级/)).toBeInTheDocument();
    expect(screen.getByLabelText("到期日")).toBeInTheDocument();
    const submit = screen.getByRole("button", { name: "提交（演示）" });
    fireEvent.click(submit);
    // local 动作不会进入「已提交」只读态。
    expect(screen.queryByText(/已提交/)).toBeNull();
  });

  it("明暗切换不崩：深色/浅色只渲染单态，并排恢复两态", () => {
    render(<Ai2uiGallery />);
    const sampleCount = AI2UI_GALLERY_SAMPLES.length;

    fireEvent.click(screen.getByRole("button", { name: "深色" }));
    let previews = screen.getAllByTestId("ai2ui-gallery-preview");
    expect(previews).toHaveLength(sampleCount);
    expect(previews.every((el) => el.getAttribute("data-theme") === "dark")).toBe(true);
    expect(screen.getAllByTestId("ai2ui-gallery-sample")).toHaveLength(sampleCount);

    fireEvent.click(screen.getByRole("button", { name: "浅色" }));
    previews = screen.getAllByTestId("ai2ui-gallery-preview");
    expect(previews).toHaveLength(sampleCount);
    expect(previews.every((el) => el.getAttribute("data-theme") === "light")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "并排" }));
    expect(screen.getAllByTestId("ai2ui-gallery-preview")).toHaveLength(sampleCount * 2);
    // 切换后组件仍正常渲染（并排时明暗各一份标题）。
    const firstSample = screen.getAllByTestId("ai2ui-gallery-sample")[0];
    expect(within(firstSample).getAllByText("布局组件").length).toBeGreaterThan(0);
  });
});
