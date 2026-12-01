import { describe, expect, it } from "vitest";
import { readPptxTheme } from "../src/office/index";

const themeXml = (colors: { dk1?: string; lt1?: string; accent1?: string; accent2?: string }, font = "Microsoft YaHei") => `<?xml version="1.0"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <a:themeElements>
    <a:clrScheme name="Custom">
      <a:dk1><a:srgbClr val="${colors.dk1 ?? "000000"}"/></a:dk1>
      <a:lt1><a:srgbClr val="${colors.lt1 ?? "FFFFFF"}"/></a:lt1>
      <a:accent1><a:srgbClr val="${colors.accent1 ?? "1F4E79"}"/></a:accent1>
      <a:accent2><a:srgbClr val="${colors.accent2 ?? "2E75B6"}"/></a:accent2>
      <a:accent3><a:srgbClr val="9DC3E6"/></a:accent3>
      <a:accent4><a:srgbClr val="F4B183"/></a:accent4>
      <a:accent5><a:srgbClr val="A9D18E"/></a:accent5>
      <a:accent6><a:srgbClr val="FFD966"/></a:accent6>
    </a:clrScheme>
    <a:fontScheme name="Custom">
      <a:majorFont><a:latin typeface="${font}"/></a:majorFont>
      <a:minorFont><a:latin typeface="${font}"/></a:minorFont>
    </a:fontScheme>
  </a:themeElements>
</a:theme>`;

describe("P3-2 读取 PPTX 模板主题", () => {
  it("读出配色与字体并映射到最接近的内置主题", () => {
    const result = readPptxTheme(themeXml({ accent1: "1F4E79", accent2: "2E75B6" }));
    expect(result.ok).toBe(true);
    expect(result.scheme.accent1).toBe("1F4E79");
    expect(result.scheme.accent2).toBe("2E75B6");
    expect(result.fonts.major).toBe("Microsoft YaHei");
    expect(result.nearest).toBe("business");
  });

  it("深蓝模板映射到 tech（accent 接近 0369A1）", () => {
    const result = readPptxTheme(themeXml({ dk1: "0F172A", lt1: "F8FAFC", accent1: "0369A1", accent2: "0891B2" }));
    expect(result.ok).toBe(true);
    expect(result.nearest).toBe("tech");
  });

  it("酒红模板映射到 academic（accent 接近 7F1D1D）", () => {
    const result = readPptxTheme(themeXml({ accent1: "7F1D1D", accent2: "B45309" }));
    expect(result.nearest).toBe("academic");
  });

  it("空或非主题文本返回 ok=false，不猜主题", () => {
    expect(readPptxTheme("").ok).toBe(false);
    expect(readPptxTheme("<xml>not a theme</xml>").ok).toBe(false);
    expect(readPptxTheme(null).nearest).toBe("business");
  });

  it("仍能读出 sysClr 的 lastClr", () => {
    const xml = `<a:clrScheme><a:dk1><a:sysClr val="windowText" lastClr="123456"/></a:dk1><a:accent1><a:srgbClr val="1F4E79"/></a:accent1></a:clrScheme>`;
    const result = readPptxTheme(xml);
    expect(result.scheme.dk1).toBe("123456");
  });
});
