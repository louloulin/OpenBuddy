// @vitest-environment node
import { describe, expect, it } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { fileHandlers } from "../src/files/files.js";

const MINIMAL_DOCX = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>宿主预览</w:t></w:r></w:p>
</w:body></w:document>`;

describe("office_preview_docx (OF-3)", () => {
  it("从磁盘读取 DOCX 并返回结构化预览，不写回文件", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ob-docx-"));
    const path = join(dir, "report.docx");
    const bytes = zipSync({
      "[Content_Types].xml": strToU8(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`),
      "word/document.xml": strToU8(MINIMAL_DOCX),
    }, { level: 6 });
    await writeFile(path, bytes);

    const handlers = fileHandlers({} as never, () => dir);
    const preview = (await handlers.office_preview_docx({ path })) as { text: string; blocks: unknown[] };
    expect(preview.text).toContain("宿主预览");
    expect(preview.blocks.length).toBeGreaterThan(0);

    // 预览是只读的：文件内容没有变化。
    const { readFile } = await import("node:fs/promises");
    expect(Buffer.from(await readFile(path))).toEqual(Buffer.from(bytes));
  });

  it("不是 DOCX 时给出可读错误", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ob-docx-"));
    const path = join(dir, "plain.docx");
    await writeFile(path, "not a docx");
    const handlers = fileHandlers({} as never, () => dir);
    await expect(handlers.office_preview_docx({ path })).rejects.toThrow(/invalid_docx|不是有效的 DOCX|不是有效的 ZIP/);
  });
});
