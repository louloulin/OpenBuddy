import { useMemo } from "react";
import type { DeckReferenceProfile, DeckSlideSpec } from "./deck-spec-types";

/**
 * D-7 参考资料对比视图（计划 20261130-cy §5 D-7）。
 *
 * 画「内容块 × 资料」覆盖矩阵：本报告覆盖了哪些块、参考资料覆盖了哪些块、
 * 本报告相对参考资料缺了哪些块。只显示块名与覆盖标记，不显示资料正文或数值
 * （版权与个人信息约束，见计划 §9）。
 */

/** B1–B28 的块名（与 upup `reference-profile.ts` 的 REFERENCE_BLOCKS 同口径）。 */
export const BLOCK_NAMES: Readonly<Record<string, string>> = {
  B1: "政策矩阵", B2: "市场规模", B3: "竞争格局", B4: "需求客户细分", B5: "产业链环节绩效",
  B6: "效率成本指标", B7: "技术路线参数", B8: "单位经济测算", B9: "投融资事件", B10: "多期财务序列",
  B11: "多公司对比", B12: "品类收入", B13: "并购案例", B14: "行业专属指标", B15: "财务比率趋势",
  B16: "图表", B17: "需求测算", B18: "多方法估值", B19: "估值复盘与时点", B20: "一致预期与自建预测",
  B21: "客户与供应商集中度", B22: "治理与激励", B23: "研发投入与产出", B24: "产能与扩张",
  B25: "技术代际与产品时间线", B26: "政府补助与政策依赖", B27: "外部冲击时间线", B28: "区域格局与政策建议",
};

/** 本报告覆盖的块：取所有页的 contentBlocks 并集。 */
export function reportBlocks(slides: readonly DeckSlideSpec[]): Set<string> {
  const blocks = new Set<string>();
  for (const slide of slides) for (const block of slide.contentBlocks ?? []) blocks.add(block);
  return blocks;
}

export interface ReferenceCompareProps {
  slides: readonly DeckSlideSpec[];
  references: readonly DeckReferenceProfile[];
  /** 点击某一行跳到报告里承载该块的页（0 基页号）；没有对应页时为 undefined。 */
  onJump?: (page: number) => void;
}

/**
 * 覆盖矩阵：行是内容块，列是「本报告 + 每份参考资料」。
 * 缺块（参考资料有、本报告没有）标出来，是这一视图的主要目的。
 */
export function ReferenceCompare({ slides, references, onJump }: ReferenceCompareProps) {
  const mine = useMemo(() => reportBlocks(slides), [slides]);
  const pageOf = useMemo(() => {
    const map = new Map<string, number>();
    slides.forEach((slide, index) => {
      for (const block of slide.contentBlocks ?? []) if (!map.has(block)) map.set(block, index);
    });
    return map;
  }, [slides]);
  const referenceBlocks = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const profile of references) map.set(profile.docId, new Set(profile.blocks));
    return map;
  }, [references]);
  const union = useMemo(() => {
    const blocks = new Set(mine);
    for (const set of referenceBlocks.values()) for (const block of set) blocks.add(block);
    return [...blocks].sort((left, right) => Number(left.slice(1)) - Number(right.slice(1)));
  }, [mine, referenceBlocks]);
  if (union.length === 0) {
    return <div className="deck-compare__empty">这份报告没有标注内容块，也没有可对比的参考资料。</div>;
  }
  const missing = union.filter((block) => referenceBlocks.size > 0 && !mine.has(block) && [...referenceBlocks.values()].some((set) => set.has(block)));

  return (
    <section className="deck-compare" aria-label="参考资料对比">
      <div className="deck-compare__head">
        <span className="deck-compare__title">内容块 × 资料</span>
        <span className="deck-compare__meta">
          本报告覆盖 {mine.size} 块
          {references.length > 0 && ` · 参考资料 ${references.length} 份`}
          {missing.length > 0 && ` · 缺 ${missing.length} 块`}
        </span>
      </div>
      <table className="deck-compare__table">
        <thead>
          <tr>
            <th scope="col">内容块</th>
            <th scope="col">本报告</th>
            {references.map((profile) => <th key={profile.docId} scope="col">{profile.docId}{profile.pageCount ? `（${profile.pageCount} 页）` : ""}</th>)}
          </tr>
        </thead>
        <tbody>
          {union.map((block) => {
            const page = pageOf.get(block);
            const gap = !mine.has(block) && [...referenceBlocks.values()].some((set) => set.has(block));
            return (
              <tr key={block} className={gap ? "deck-compare__row--gap" : undefined}>
                <th scope="row">{`${block} ${BLOCK_NAMES[block] ?? ""}`}</th>
                <td>{mine.has(block)
                  ? (page !== undefined && onJump
                    ? <button type="button" className="deck-compare__jump" onClick={() => onJump(page)}>✓ 第 {page + 1} 页</button>
                    : <span className="deck-compare__yes">✓</span>)
                  : <span className="deck-compare__no">—</span>}</td>
                {references.map((profile) => (
                  <td key={profile.docId}>{referenceBlocks.get(profile.docId)?.has(block) ? <span className="deck-compare__yes">✓</span> : <span className="deck-compare__no">—</span>}</td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      {missing.length > 0 && (
        <p className="deck-compare__note">
          {`参考资料覆盖但本报告没有：${missing.map((block) => `${block} ${BLOCK_NAMES[block] ?? ""}`).join("、")}`}
        </p>
      )}
    </section>
  );
}
