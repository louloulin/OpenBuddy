/**
 * §8 M2-8 AI2UI 画廊示例数据（fixture）。
 *
 * 只放数据，不放渲染逻辑：每个 sample 是一块合法的 Ai2uiSurface，覆盖白名单里的
 * 布局 / 内容 / 数据 / 输入 / ob 扩展组件。按钮一律用 local 动作（面板回调 noop），
 * 不会真的发送消息。`types` 仅用于画廊的覆盖清单与测试断言。
 */
import type { Ai2uiSurface } from "@openbuddy/protocol/ai2ui";

export interface GallerySample {
  id: string;
  title: string;
  description?: string;
  /** 该 sample 覆盖的组件类型（用于覆盖清单与测试）。 */
  types: string[];
  surface: Ai2uiSurface;
}

const TINY_IMAGE =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    "<svg xmlns='http://www.w3.org/2000/svg' width='160' height='72'><rect width='160' height='72' rx='10' fill='#3d7bfd'/><text x='80' y='42' font-size='16' fill='#fff' text-anchor='middle'>AI2UI</text></svg>",
  );

const layoutSample: GallerySample = {
  id: "layout",
  title: "布局",
  description: "Column / Row / Card / Divider / Tabs / List",
  types: ["Column", "Row", "Card", "Divider", "Tabs", "List"],
  surface: {
    version: 1,
    surfaceId: "gallery-layout",
    title: "布局组件",
    root: "root",
    components: [
      { id: "root", type: "Column", children: ["h", "row", "divider", "tabs", "list"] },
      { id: "h", type: "Heading", props: { text: "布局组件", level: 2 } },
      { id: "row", type: "Row", children: ["cardA", "cardB"] },
      { id: "cardA", type: "Card", props: { title: "卡片 A" }, children: ["ta"] },
      { id: "ta", type: "Text", props: { text: "Row 内的第一张卡片。" } },
      { id: "cardB", type: "Card", props: { title: "卡片 B" }, children: ["tb"] },
      { id: "tb", type: "Text", props: { text: "Row 内的第二张卡片。" } },
      { id: "divider", type: "Divider" },
      {
        id: "tabs",
        type: "Tabs",
        props: {
          tabs: [
            { label: "概览", content: "这是概览标签页的内容。" },
            { label: "详情", content: "这是详情标签页的内容。" },
          ],
        },
      },
      { id: "list", type: "List", children: ["li1", "li2", "li3"] },
      { id: "li1", type: "Text", props: { text: "列表项一" } },
      { id: "li2", type: "Text", props: { text: "列表项二" } },
      { id: "li3", type: "Text", props: { text: "列表项三" } },
    ],
  },
};

const contentSample: GallerySample = {
  id: "content",
  title: "内容",
  description: "Heading / Text / Markdown / Badge / Icon / Image / KeyValue / Stat / Progress / Steps / Alert",
  types: ["Heading", "Text", "Markdown", "Badge", "Icon", "Image", "KeyValue", "Stat", "Progress", "Steps", "Alert"],
  surface: {
    version: 1,
    surfaceId: "gallery-content",
    title: "内容组件",
    root: "root",
    components: [
      { id: "root", type: "Column", children: ["h", "text", "md", "row", "kv", "stat", "progress", "steps", "alert"] },
      { id: "h", type: "Heading", props: { text: "内容组件", level: 2 } },
      { id: "text", type: "Text", props: { text: "普通文本段落，用来展示一段说明。" } },
      { id: "md", type: "Markdown", props: { markdown: "**加粗**、`行内代码`、以及列表：\n\n- 第一项\n- 第二项" } },
      { id: "row", type: "Row", children: ["badge", "icon", "image"] },
      { id: "badge", type: "Badge", props: { text: "新", tone: "success" } },
      { id: "icon", type: "Icon", props: { name: "星标", glyph: "★" } },
      { id: "image", type: "Image", props: { src: TINY_IMAGE, alt: "示例图片" } },
      {
        id: "kv",
        type: "KeyValue",
        props: {
          items: [
            { label: "项目", value: "AI2UI 画廊" },
            { label: "金额", value: 12800, format: "currency" },
            { label: "创建日期", value: "2026-11-30", format: "date" },
          ],
        },
      },
      { id: "stat", type: "Stat", props: { label: "本月营收", value: 1280000, format: "currency", delta: 12.5 } },
      { id: "progress", type: "Progress", props: { value: 64 } },
      {
        id: "steps",
        type: "Steps",
        props: {
          items: [
            { label: "收集需求", status: "done" },
            { label: "生成方案", status: "active" },
            { label: "评审交付", status: "pending" },
          ],
        },
      },
      { id: "alert", type: "Alert", props: { text: "这是一条提示信息。", tone: "info" } },
    ],
  },
};

const tableSample: GallerySample = {
  id: "table",
  title: "表格",
  description: "Table：文本 / 数字 / 金额 / 百分比 / 日期 五种格式",
  types: ["Table"],
  surface: {
    version: 1,
    surfaceId: "gallery-table",
    title: "数据表格",
    root: "root",
    components: [
      { id: "root", type: "Column", children: ["h", "table"] },
      { id: "h", type: "Heading", props: { text: "数据表格", level: 2 } },
      {
        id: "table",
        type: "Table",
        props: {
          columns: [
            { key: "name", label: "名称" },
            { key: "count", label: "数量", format: "number" },
            { key: "amount", label: "金额", format: "currency" },
            { key: "share", label: "占比", format: "percent" },
            { key: "date", label: "日期", format: "date" },
          ],
          rows: [
            { name: "华东区", count: 1280, amount: 98000, share: 0.42, date: "2026-11-01" },
            { name: "华北区", count: 860, amount: 64000, share: 0.31, date: "2026-11-08" },
            { name: "华南区", count: 540, amount: 38000, share: 0.27, date: "2026-11-15" },
          ],
        },
      },
    ],
  },
};

const chartsSample: GallerySample = {
  id: "charts",
  title: "图表",
  description: "Chart：line / bar / area / pie / scatter",
  types: ["Chart"],
  surface: {
    version: 1,
    surfaceId: "gallery-charts",
    title: "图表",
    root: "root",
    components: [
      { id: "root", type: "Column", children: ["h", "line", "bar", "area", "pie", "scatter"] },
      { id: "h", type: "Heading", props: { text: "图表", level: 2 } },
      { id: "line", type: "Chart", props: { kind: "line", title: "折线图", points: [{ x: 1, y: 12 }, { x: 2, y: 18 }, { x: 3, y: 15 }, { x: 4, y: 24 }] } },
      { id: "bar", type: "Chart", props: { kind: "bar", title: "柱状图", points: [{ x: 1, y: 8 }, { x: 2, y: 14 }, { x: 3, y: 11 }] } },
      { id: "area", type: "Chart", props: { kind: "area", title: "面积图", points: [{ x: 1, y: 5 }, { x: 2, y: 9 }, { x: 3, y: 7 }, { x: 4, y: 13 }] } },
      { id: "pie", type: "Chart", props: { kind: "pie", title: "饼图", values: [{ label: "直接访问", value: 40 }, { label: "搜索引擎", value: 35 }, { label: "社交媒体", value: 25 }] } },
      { id: "scatter", type: "Chart", props: { kind: "scatter", title: "散点图", points: [{ x: 1, y: 3 }, { x: 2, y: 8 }, { x: 3, y: 5 }, { x: 4, y: 11 }, { x: 5, y: 7 }] } },
    ],
  },
};

const inputsSample: GallerySample = {
  id: "inputs",
  title: "输入",
  description: "TextField / TextArea / Select / Checkbox / RadioGroup / Slider / DateField / Button",
  types: ["TextField", "TextArea", "Select", "Checkbox", "RadioGroup", "Slider", "DateField", "Button"],
  surface: {
    version: 1,
    surfaceId: "gallery-inputs",
    title: "输入组件",
    root: "root",
    dataModel: {
      form: { name: "张三", bio: "", region: "east", tags: ["a"], plan: "basic", level: 3, due: "2026-12-31" },
    },
    components: [
      { id: "root", type: "Column", children: ["h", "name", "bio", "region", "tags", "plan", "level", "due", "submit"] },
      { id: "h", type: "Heading", props: { text: "输入组件", level: 2 } },
      { id: "name", type: "TextField", props: { label: "姓名", placeholder: "请输入姓名", value: { $bind: "/form/name" } } },
      { id: "bio", type: "TextArea", props: { label: "简介", rows: 3, placeholder: "简单介绍一下", value: { $bind: "/form/bio" } } },
      {
        id: "region",
        type: "Select",
        props: {
          label: "区域",
          placeholder: "请选择区域",
          value: { $bind: "/form/region" },
          options: [
            { label: "华东", value: "east" },
            { label: "华北", value: "north" },
            { label: "华南", value: "south" },
          ],
        },
      },
      {
        id: "tags",
        type: "Checkbox",
        props: {
          label: "关注标签",
          value: { $bind: "/form/tags" },
          options: [
            { label: "产品", value: "a" },
            { label: "设计", value: "b" },
            { label: "技术", value: "c" },
          ],
        },
      },
      {
        id: "plan",
        type: "RadioGroup",
        props: {
          label: "套餐",
          value: { $bind: "/form/plan" },
          options: [
            { label: "基础版", value: "basic" },
            { label: "专业版", value: "pro" },
          ],
        },
      },
      { id: "level", type: "Slider", props: { label: "优先级", min: 1, max: 5, step: 1, value: { $bind: "/form/level" } } },
      { id: "due", type: "DateField", props: { label: "到期日", value: { $bind: "/form/due" } } },
      { id: "submit", type: "Button", props: { label: "提交（演示）", variant: "primary", action: { name: "demo-submit", kind: "local" } } },
    ],
  },
};

const obSample: GallerySample = {
  id: "ob-extension",
  title: "ob 扩展",
  description: "通过 extensions 注入的命名组件（真实适配层：ob:FinanceQuote）",
  types: ["ob:FinanceQuote"],
  surface: {
    version: 1,
    surfaceId: "gallery-ob",
    title: "ob 扩展示例",
    catalog: "ob",
    root: "root",
    components: [
      { id: "root", type: "Column", children: ["h", "text", "quote"] },
      { id: "h", type: "Heading", props: { text: "ob 扩展示例", level: 2 } },
      { id: "text", type: "Text", props: { text: "下面这块由调用方通过 extensions 渲染，这里接的是真实的 ob: 适配层（投研数据卡）。" } },
      {
        id: "quote",
        type: "ob:FinanceQuote",
        props: {
          kind: "quote",
          title: "贵州茅台",
          asOf: "2026-12-06",
          source: "画廊样例",
          rows: [
            { key: "price", label: "价格", value: "1680.00", tone: "up" },
            { key: "changePct", label: "涨跌幅", value: "+1.23%", tone: "up" },
          ],
        },
      },
    ],
  },
};

export const AI2UI_GALLERY_SAMPLES: GallerySample[] = [
  layoutSample,
  contentSample,
  tableSample,
  chartsSample,
  inputsSample,
  obSample,
];

/** 所有示例覆盖的组件类型（去重，保持展示顺序）。 */
export const ALL_GALLERY_TYPES: string[] = Array.from(
  new Set(AI2UI_GALLERY_SAMPLES.flatMap((sample) => sample.types)),
);
