import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { PptxPreviewError, previewPptx } from "../src/office/pptx-preview.js";
import { buildPptx } from "../src/office/index.js";

const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const slideRel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide";
const notesRel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide";

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
</Types>`;
const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`;
const PRESENTATION = `<?xml version="1.0" encoding="UTF-8"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst>
<p:sldSz cx="12192000" cy="6858000"/>
</p:presentation>`;
const PRES_RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="${REL_NS}"><Relationship Id="rId2" Type="${slideRel}" Target="slides/slide1.xml"/></Relationships>`;
const SLIDE = `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<p:cSld><p:spTree>
<p:sp><p:nvSpPr><p:cNvPr id="1" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="3200"/><a:t>季度回顾</a:t></a:r></a:p></p:txBody></p:sp>
<p:sp><p:nvSpPr><p:cNvPr id="2" name="Body 1"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
<p:txBody><a:bodyPr/><a:p><a:pPr lvl="0"><a:buChar char="•"/></a:pPr><a:r><a:t>收入增长</a:t></a:r></a:p>
<a:p><a:pPr lvl="1"><a:buNone/></a:pPr><a:r><a:t>华东区领先</a:t></a:r></a:p></p:txBody></p:sp>
<p:sp><p:nvSpPr><p:cNvPr id="3" name="Page"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
<p:txBody><a:bodyPr/><a:p><a:r><a:t>01</a:t></a:r></a:p></p:txBody></p:sp>
<p:pic><p:nvPicPr><p:cNvPr id="4" name="Picture"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip/><p:stretch/></p:blipFill><p:spPr/></p:pic>
</p:spTree></p:cSld>
</p:sld>`;
const SLIDE_RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${notesRel}" Target="../notesSlides/notesSlide1.xml"/></Relationships>`;
const NOTES = `<?xml version="1.0" encoding="UTF-8"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
<p:cSld><p:spTree>
<p:sp><p:nvSpPr><p:cNvPr id="1" name="Slide Image 1"/><p:cNvSpPr/><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:txBody><a:bodyPr/><a:p/></p:txBody></p:sp>
<p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes 2"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>讲稿要点</a:t></a:r></a:p></p:txBody></p:sp>
</p:spTree></p:cSld>
</p:notes>`;
const THEME = `<?xml version="1.0" encoding="UTF-8"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office">
<a:themeElements>
<a:clrScheme name="Office">
<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>
<a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
<a:accent1><a:srgbClr val="4F81BD"/></a:accent1>
<a:accent2><a:srgbClr val="C0504D"/></a:accent2>
</a:clrScheme>
<a:fontScheme name="Office"><a:majorFont><a:latin typeface="Calibri Light"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/></a:minorFont></a:fontScheme>
</a:themeElements>
</a:theme>`;
const CORE = `<?xml version="1.0" encoding="UTF-8"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>季度回顾演示</dc:title></cp:coreProperties>`;

const build = () => zipSync({
  "[Content_Types].xml": strToU8(CONTENT_TYPES),
  "_rels/.rels": strToU8(ROOT_RELS),
  "ppt/presentation.xml": strToU8(PRESENTATION),
  "ppt/_rels/presentation.xml.rels": strToU8(PRES_RELS),
  "ppt/slides/slide1.xml": strToU8(SLIDE),
  "ppt/slides/_rels/slide1.xml.rels": strToU8(SLIDE_RELS),
  "ppt/notesSlides/notesSlide1.xml": strToU8(NOTES),
  "ppt/theme/theme1.xml": strToU8(THEME),
  "docProps/core.xml": strToU8(CORE),
}, { level: 6 });

describe("previewPptx (OF-4)", () => {
  it("读取标题、正文层级、备注、主题与尺寸，并过滤页码", () => {
    const preview = previewPptx(build());
    expect(preview.title).toBe("季度回顾演示");
    expect(preview.meta.slideCount).toBe(1);
    expect(preview.meta.width).toBe(12192000);
    expect(preview.meta.height).toBe(6858000);
    expect(preview.meta.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(preview.meta.partCount).toBe(9);

    const slide = preview.slides[0]!;
    expect(slide.index).toBe(1);
    expect(slide.title).toBe("季度回顾");
    expect(slide.images).toBe(1);
    // 正文：第一段是项目符号，第二段缩进且明确取消项目符号；页码「01」被过滤。
    expect(slide.paragraphs).toEqual([
      { text: "收入增长", level: 0, bullet: true },
      { text: "华东区领先", level: 1, bullet: false },
    ]);
    expect(slide.notes).toBe("讲稿要点");
    expect(preview.theme.accent1).toBe("4F81BD");
    expect(preview.theme.background).toBe("FFFFFF");
    expect(preview.theme.majorFont).toBe("Calibri Light");
    expect(preview.meta.warnings.some((warning) => warning.includes("图片"))).toBe(true);
    expect(preview.text).toContain("收入增长");
  });

  it("不是 PPTX 时给出可读的错误", () => {
    try {
      previewPptx(strToU8("not a zip"));
      throw new Error("expected invalid_pptx");
    } catch (error) {
      expect(error).toBeInstanceOf(PptxPreviewError);
      expect((error as PptxPreviewError).code).toBe("invalid_pptx");
    }
  });

  it("解析 OpenBuddy 自己 buildPptx 生成的真实文件", async () => {
    const bytes = await buildPptx({
      title: "年度回顾",
      slides: [
        { title: "封面", layout: "cover", bullets: ["本地可审计"] },
        { title: "要点", layout: "content", bullets: ["要点 A", "要点 B"] },
      ],
    });
    expect(bytes.length).toBeGreaterThan(1000);
    const preview = previewPptx(bytes);
    expect(preview.meta.slideCount).toBe(2);
    expect(preview.slides.length).toBe(2);
    expect(preview.slides[0]!.title.length).toBeGreaterThan(0);
    const all = preview.slides.map((slide) => slide.paragraphs.map((paragraph) => paragraph.text).join(" ")).join(" ");
    expect(all).toContain("要点 A");
    expect(all).toContain("要点 B");
  }, 30_000);
});
