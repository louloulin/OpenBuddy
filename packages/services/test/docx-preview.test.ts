import { describe, expect, it } from "vitest";
import { strToU8, unzipSync, zipSync } from "fflate";
import { previewDocx, DocxPreviewError } from "../src/office/docx-preview.js";
import { buildDocx as buildDocxBytes } from "../src/office/docx-xlsx.js";
import { inspectZip, isSafeEntryName, readZipBounded, ZipGuardError } from "../src/office/zip-guard.js";

const PNG = new Uint8Array(Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64",
));

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

const DOC_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>
<Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/openbuddy" TargetMode="External"/>
</Relationships>`;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="标题 2"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/></w:style>
</w:styles>`;

const NUMBERING = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;

const CORE = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:title>季度报告</dc:title></cp:coreProperties>`;

const DOCUMENT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
<w:body>
<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>季度报告</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>一级标题</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>二级标题</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Quote"/></w:pPr><w:r><w:t>引用一句</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">普通段落 </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>粗体</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>斜体</w:t></w:r><w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t>下划线</w:t></w:r><w:r><w:rPr><w:strike/></w:rPr><w:t>删除线</w:t></w:r><w:r><w:rPr><w:color w:val="FF0000"/></w:rPr><w:t>红字</w:t></w:r></w:p>
<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>居中段落</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>编号项</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>项目符号项</w:t></w:r></w:p>
<w:tbl>
<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>
<w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:tcPr><w:shd w:fill="EEEEEE"/></w:tcPr><w:p><w:r><w:t>表头 A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>表头 B</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>合并两列</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr>
</w:tbl>
<w:p><w:r><w:br w:type="page"/></w:r><w:r><w:t>第二页内容</w:t></w:r></w:p>
<w:p><w:r><w:drawing><wp:inline><wp:extent cx="1905000" cy="1270000"/><wp:docPr id="1" name="Picture 1" descr="示例图片"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="rId5"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
<w:p><w:hyperlink r:id="rId6"><w:r><w:t>外部链接</w:t></w:r></w:hyperlink></w:p>
<w:sectPr><w:type w:val="nextPage"/></w:sectPr>
</w:body></w:document>`;

function buildDocx(overrides: Record<string, string | Uint8Array> = {}): Uint8Array {
  const parts: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(CONTENT_TYPES),
    "_rels/.rels": strToU8(ROOT_RELS),
    "word/_rels/document.xml.rels": strToU8(DOC_RELS),
    "word/document.xml": strToU8(DOCUMENT),
    "word/styles.xml": strToU8(STYLES),
    "word/numbering.xml": strToU8(NUMBERING),
    "word/media/image1.png": PNG,
    "docProps/core.xml": strToU8(CORE),
  };
  for (const [name, value] of Object.entries(overrides)) {
    parts[name] = typeof value === "string" ? strToU8(value) : value;
  }
  return zipSync(parts, { level: 6 });
}

describe("previewDocx", () => {
  it("提取标题、段落样式、列表、表格、图片、超链接与分页", () => {
    const preview = previewDocx(buildDocx());
    expect(preview.title).toBe("季度报告");
    const kinds = preview.blocks.map((block) => block.kind);
    expect(kinds).toContain("heading");
    expect(kinds).toContain("paragraph");
    expect(kinds).toContain("quote");
    expect(kinds).toContain("table");
    expect(kinds).toContain("image");
    expect(kinds).toContain("pagebreak");

    const title = preview.blocks.find((block) => block.kind === "heading" && block.title);
    expect(title).toBeTruthy();
    const headings = preview.blocks.filter((block) => block.kind === "heading") as Array<{ level: number; runs: { text: string }[] }>;
    expect(headings.map((h) => h.level)).toEqual([1, 1, 2]); // 标题样式 + 一级 + 二级

    // 行内样式
    const styled = preview.blocks.find((block) => block.kind === "paragraph" && block.runs.length > 3) as { runs: Array<{ text: string; bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean; color?: string }> };
    expect(styled.runs.find((run) => run.text === "粗体")?.bold).toBe(true);
    expect(styled.runs.find((run) => run.text === "斜体")?.italic).toBe(true);
    expect(styled.runs.find((run) => run.text === "下划线")?.underline).toBe(true);
    expect(styled.runs.find((run) => run.text === "删除线")?.strike).toBe(true);
    expect(styled.runs.find((run) => run.text === "红字")?.color).toBe("FF0000");

    // 对齐
    const centered = preview.blocks.find((block) => block.kind === "paragraph" && block.align === "center");
    expect(centered).toBeTruthy();

    // 列表：编号与项目符号
    const lists = preview.blocks.filter((block) => block.kind === "paragraph" && block.list) as Array<{ list: { ordered: boolean } }>;
    expect(lists.map((item) => item.list.ordered)).toEqual([true, false]);

    // 表格：表头、底色、跨列
    const table = preview.blocks.find((block) => block.kind === "table") as { rows: Array<Array<{ header?: boolean; colspan?: number; background?: string }>> };
    expect(table.rows[0][0].header).toBe(true);
    expect(table.rows[0][0].background).toBe("EEEEEE");
    expect(table.rows[1][0].colspan).toBe(2);

    // 图片：离线内联为 data URI
    const image = preview.blocks.find((block) => block.kind === "image") as { src: string; width?: number; height?: number; alt?: string };
    expect(image.src.startsWith("data:image/png;base64,")).toBe(true);
    expect(image.width).toBe(200);
    expect(image.height).toBe(133);
    expect(image.alt).toBe("示例图片");
    expect(preview.meta.imageCount).toBe(1);

    // 超链接
    const link = preview.blocks.find((block) => block.kind === "paragraph" && block.runs.some((run) => run.link)) as { runs: Array<{ link?: string }> };
    expect(link.runs[0].link).toBe("https://example.com/openbuddy");

    // 纯文本用于复制
    expect(preview.text).toContain("季度报告");
    expect(preview.text).toContain("表头 A");
  });

  it("预览是只读的：不改动输入字节，包内部件逐字节保留", () => {
    const bytes = buildDocx();
    const before = unzipSync(bytes);
    previewDocx(bytes);
    const after = unzipSync(bytes);
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
    for (const name of Object.keys(before)) {
      expect(Buffer.from(after[name])).toEqual(Buffer.from(before[name]));
    }
  });

  it("拒绝不是 DOCX 的文件", () => {
    const notDocx = zipSync({ "hello.txt": strToU8("hi") }, { level: 6 });
    expect(() => previewDocx(notDocx)).toThrow(DocxPreviewError);
    try {
      previewDocx(notDocx);
    } catch (error) {
      expect((error as DocxPreviewError).code).toBe("invalid_docx");
    }
  });

  it("拒绝结构损坏的 document.xml", () => {
    const broken = buildDocx({ "word/document.xml": "<w:document><w:body><w:p>" });
    try {
      previewDocx(broken);
      throw new Error("expected failure");
    } catch (error) {
      expect((error as DocxPreviewError).code).toBe("invalid_docx");
    }
  });

  it("记录不支持的内容（批注 / 宏），不静默吞掉", () => {
    const preview = previewDocx(buildDocx({
      "word/comments.xml": "<w:comments/>",
      "word/vbaProject.bin": new Uint8Array([1, 2, 3]),
    }));
    expect(preview.meta.warnings.join(" ")).toContain("批注");
    expect(preview.meta.warnings.join(" ")).toContain("宏");
  });

  it("OpenBuddy 自己生成的 docx 能被预览（标题 / 段落 / 项目符号 / 表格）", async () => {
    const bytes = await buildDocxBytes({
      title: "投研周报",
      blocks: [
        { type: "heading", level: 1, text: "一、结论" },
        { type: "paragraph", text: "本周维持中性判断。" },
        { type: "bullets", items: ["需求端回暖", "库存仍高"] },
        { type: "table", headers: ["标的", "评级"], rows: [["某某公司", "买入"]] },
      ],
    });
    const preview = previewDocx(bytes);
    expect(preview.text).toContain("投研周报");
    expect(preview.text).toContain("一、结论");
    expect(preview.text).toContain("本周维持中性判断。");
    expect(preview.text).toContain("需求端回暖");
    expect(preview.text).toContain("某某公司");
    expect(preview.blocks.some((block) => block.kind === "table")).toBe(true);
  });
});

describe("ZIP 上限（防 ZIP bomb）", () => {
  it("条目过多直接拒绝", () => {
    const parts: Record<string, Uint8Array> = {};
    for (let i = 0; i < 40; i++) parts[`word/p${i}.xml`] = strToU8("<a/>");
    const bomb = zipSync(parts, { level: 6 });
    expect(() => inspectZip(bomb, { maxBytes: 1024 * 1024, maxEntries: 10, maxTotalUncompressed: 1024 * 1024, maxEntryUncompressed: 1024 * 1024, maxRatio: 200 })).toThrow(ZipGuardError);
    try {
      inspectZip(bomb, { maxBytes: 1024 * 1024, maxEntries: 10, maxTotalUncompressed: 1024 * 1024, maxEntryUncompressed: 1024 * 1024, maxRatio: 200 });
    } catch (error) {
      expect((error as ZipGuardError).code).toBe("too_many_entries");
    }
  });

  it("单条目超限被跳过，总量超限仍然拒绝", () => {
    const big = zipSync({ "word/document.xml": strToU8("x".repeat(5000)) }, { level: 9 });
    const entries = inspectZip(big, { maxBytes: 1024 * 1024, maxEntries: 100, maxTotalUncompressed: 1024 * 1024, maxEntryUncompressed: 1000, maxRatio: 10_000 });
    expect(entries[0].oversized).toBe(true);
    try {
      inspectZip(big, { maxBytes: 1024 * 1024, maxEntries: 100, maxTotalUncompressed: 1000, maxEntryUncompressed: 100_000, maxRatio: 10_000 });
      throw new Error("expected failure");
    } catch (error) {
      expect((error as ZipGuardError).code).toBe("too_large");
    }
  });

  it("压缩比异常直接拒绝", () => {
    const bomb = zipSync({ "word/document.xml": strToU8("a".repeat(200_000)) }, { level: 9 });
    try {
      inspectZip(bomb, { maxBytes: 1024 * 1024, maxEntries: 100, maxTotalUncompressed: 1024 * 1024, maxEntryUncompressed: 1024 * 1024, maxRatio: 5 });
      throw new Error("expected failure");
    } catch (error) {
      expect((error as ZipGuardError).code).toBe("ratio_too_high");
    }
  });

  it("包内路径穿越被拒绝", () => {
    expect(isSafeEntryName("../evil.xml")).toBe(false);
    expect(isSafeEntryName("/etc/passwd")).toBe(false);
    expect(isSafeEntryName("word/media/image1.png")).toBe(true);
  });

  it("超大单条目被跳过而不是整体失败", () => {
    const bytes = buildDocx();
    const { files, skipped } = readZipBounded(bytes, {
      maxBytes: 1024 * 1024, maxEntries: 100, maxTotalUncompressed: 1024 * 1024,
      maxEntryUncompressed: 100, maxRatio: 100_000,
    });
    expect(skipped.length).toBeGreaterThan(0);
    expect(Object.keys(files).length).toBeLessThan(Object.keys(unzipSync(bytes)).length);
  });

  it("预览对超限文档给出截断标记而不是崩溃", () => {
    const preview = previewDocx(buildDocx(), { maxBlocks: 2 });
    expect(preview.meta.truncated).toBe(true);
  });
});
