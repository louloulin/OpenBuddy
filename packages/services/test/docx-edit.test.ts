import { describe, expect, it } from "vitest";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { applyDocxParagraphEdits, DocxEditError, topLevelParagraphs } from "../src/office/docx-edit.js";
import { previewDocx } from "../src/office/docx-preview.js";

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
const DOC_RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com" TargetMode="External"/>
</Relationships>`;
const DOCUMENT = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>标题</w:t></w:r></w:p>
<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="FF0000"/></w:rPr><w:t>普通</w:t></w:r><w:r><w:t>段落</w:t></w:r></w:p>
<w:p><w:hyperlink r:id="rId6"><w:r><w:t>链接</w:t></w:r></w:hyperlink></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>表格内</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:p><w:r><w:br w:type="page"/></w:r><w:r><w:t>第二页</w:t></w:r></w:p>
</w:body></w:document>`;

const build = (document = DOCUMENT): Uint8Array => zipSync({
  "[Content_Types].xml": strToU8(CONTENT_TYPES),
  "_rels/.rels": strToU8(ROOT_RELS),
  "word/_rels/document.xml.rels": strToU8(DOC_RELS),
  "word/document.xml": strToU8(document),
}, { level: 6 });

const documentXml = (bytes: Uint8Array) => strFromU8(unzipSync(bytes)["word/document.xml"]);

describe("applyDocxParagraphEdits (OF-3)", () => {
  it("只重写目标段落，保留 pPr 与首个 run 的 rPr，其它部件逐字节不变", () => {
    const before = build();
    const out = applyDocxParagraphEdits(before, [{ paragraph: 1, text: "改过的\n两行" }]);
    expect(out.changes).toEqual([{ paragraph: 1, before: "普通段落", after: "改过的\n两行" }]);

    const a = unzipSync(before);
    const b = unzipSync(out.bytes);
    expect(Object.keys(b).sort()).toEqual(Object.keys(a).sort());
    for (const name of Object.keys(a)) {
      if (name === "word/document.xml") continue;
      expect(Buffer.from(b[name])).toEqual(Buffer.from(a[name]));
    }
    const xml = strFromU8(b["word/document.xml"]);
    expect(xml).toContain('<w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="FF0000"/></w:rPr>');
    expect(xml).toContain('<w:t xml:space="preserve">改过的</w:t><w:br/><w:t xml:space="preserve">两行</w:t>');
    expect(xml).toContain("<w:t>标题</w:t>");
    expect(xml).toContain("<w:t>表格内</w:t>");
  });

  it("拒绝链接 / 分页段落、越界序号与重复编辑", () => {
    const cases: Array<[Parameters<typeof applyDocxParagraphEdits>[1], string]> = [
      [[{ paragraph: 2, text: "x" }], "unsupported_paragraph"],
      [[{ paragraph: 3, text: "x" }], "unsupported_paragraph"],
      [[{ paragraph: 99, text: "x" }], "paragraph_not_found"],
      [[{ paragraph: 1, text: "a" }, { paragraph: 1, text: "b" }], "invalid_text"],
      [[{ paragraph: 1, text: "a\u0000b" }], "invalid_text"],
    ];
    for (const [edits, code] of cases) {
      try {
        applyDocxParagraphEdits(build(), edits);
        throw new Error(`expected ${code}`);
      } catch (error) {
        expect(error).toBeInstanceOf(DocxEditError);
        expect((error as DocxEditError).code).toBe(code);
      }
    }
  });

  it("段落序号与预览一致：表格内段落不占编号", () => {
    const xml = strFromU8(unzipSync(build())["word/document.xml"]);
    expect(topLevelParagraphs(xml).map((range) => range.inner.includes("表格内"))).toEqual([false, false, false, false]);
    const preview = previewDocx(build());
    const editable = preview.blocks.filter((block) => "paragraph" in block && block.paragraph !== undefined).map((block) => block.paragraph);
    expect(editable).toEqual([0, 1]);
    expect(preview.meta.hash).toMatch(/^[a-f0-9]{64}$/);
  });
});
