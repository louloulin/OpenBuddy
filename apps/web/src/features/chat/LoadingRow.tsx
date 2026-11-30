import "./loading-row.css";

/**
 * 首 token 前的占位：三个依次呼吸的点（§7.2）。
 * 更细的阶段文案由 `StreamingStatus` 在回合头部展示，本组件只负责“开始输出了没”。
 */
export function LoadingRow() {
  return (
    <div className="msg__loading msg__loading--dots" role="status" aria-label="正在准备">
      <span className="msg__loading-dot" />
      <span className="msg__loading-dot" />
      <span className="msg__loading-dot" />
    </div>
  );
}
