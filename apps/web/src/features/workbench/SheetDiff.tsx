import type { SheetDiffResult } from "./sheet-diff";

/** 单元格级差异预览（OF-5）：按工作表列出「单元格 · 旧值 → 新值」。 */
export function SheetDiff({ result, empty = "内容没有变化" }: { result: SheetDiffResult; empty?: string }) {
  if (!result.total) return <div className="bench-diff__empty">{empty}</div>;
  return (
    <div className="sheet-diff">
      <div className="diff__stats">
        <span>{result.total} 个单元格有改动</span>
        {result.truncated && <span className="sheet-diff__more">仅显示前 {result.changes.length} 处</span>}
      </div>
      {result.sheets.map((sheet) => {
        const rows = result.changes.filter((change) => change.sheet === sheet);
        if (!rows.length) return null;
        return (
          <section key={sheet} className="sheet-diff__sheet">
            <h4 className="sheet-diff__title">{sheet}</h4>
            <table className="sheet-diff__table">
              <thead>
                <tr><th>单元格</th><th>修改前</th><th>修改后</th></tr>
              </thead>
              <tbody>
                {rows.map((change) => (
                  <tr key={`${change.sheet}!${change.ref}`} className={`sheet-diff__row sheet-diff__row--${change.kind}`}>
                    <td className="sheet-diff__ref">{change.ref}</td>
                    <td className="sheet-diff__before">{change.before || "（空）"}</td>
                    <td className="sheet-diff__after">{change.after || "（空）"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        );
      })}
    </div>
  );
}
