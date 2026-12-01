import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseDeckSpec, type DeckSpec } from "../DeckPreview";
import { BLOCK_NAMES, ReferenceCompare, reportBlocks } from "../ReferenceCompare";

const fixture = readFileSync(join(__dirname, "../../../../../../packages/services/test/fixtures/industry-deck.json"), "utf8");

describe("D-7 参考资料对比视图", () => {
  const spec = parseDeckSpec(fixture).spec as DeckSpec;

  it("解析参考资料画像：只接受块标签与页数", () => {
    const withRefs = parseDeckSpec(JSON.stringify({
      schemaVersion: 1, title: "t", asOf: "2026-11-30", sources: [], slides: spec.slides,
      references: [
        { docId: "printing-3d", blocks: ["B1", "B3", "B16"], pageCount: 33 },
        { docId: "hog-b", pages: [{ blocks: ["B2"], primary: "B2" }], pageCount: 28 },
        { docId: "", blocks: ["B1"] },
      ],
    })).spec as DeckSpec;
    expect(withRefs.references).toHaveLength(2);
    expect(withRefs.references![0]!.docId).toBe("printing-3d");
    expect(withRefs.references![0]!.blocks).toEqual(["B1", "B16", "B3"]);
    expect(withRefs.references![0]!.pageCount).toBe(33);
    // upup 画像形状（pages[].blocks / primary）同样能读
    expect(withRefs.references![1]).toMatchObject({ docId: "hog-b", blocks: ["B2"], pageCount: 28 });
  });

  it("没有可对比的块时给出空态", () => {
    render(<ReferenceCompare slides={[{ title: "空", layout: "content", blocks: [] }]} references={[]} />);
    expect(screen.getByText(/没有标注内容块/)).toBeTruthy();
  });

  it("画出内容块 × 资料矩阵，并标出参考资料有而本报告没有的块", () => {
    const mine = reportBlocks(spec.slides);
    expect(mine.size).toBeGreaterThan(0);
    const missing = "B21";
    render(<ReferenceCompare slides={spec.slides} references={[{ docId: "reference", blocks: [...mine, missing], pageCount: 30 }]} />);
    expect(screen.getByText(/内容块 × 资料/)).toBeTruthy();
    // 缺块在矩阵里出现，并在脚注里点名
    expect(screen.getAllByText(new RegExp(`${missing} ${BLOCK_NAMES[missing]}`)).length).toBeGreaterThan(0);
    expect(screen.getByText(/参考资料覆盖但本报告没有/)).toBeTruthy();
  });

  it("点击本报告覆盖的块跳到对应页", () => {
    const mine = reportBlocks(spec.slides);
    const block = [...mine][0]!;
    const page = spec.slides.findIndex((slide) => (slide.contentBlocks ?? []).includes(block));
    render(<ReferenceCompare slides={spec.slides} references={[{ docId: "reference", blocks: [block], pageCount: 30 }]} onJump={() => {}} />);
    expect(screen.getByText(new RegExp(`第 ${page + 1} 页`))).toBeTruthy();
  });
});
