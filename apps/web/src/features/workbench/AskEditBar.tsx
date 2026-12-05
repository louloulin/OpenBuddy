import { useEffect, useRef, useState } from "react";
import { describeAskEditTarget, type AskEditRequest, type AskEditTarget } from "./ask-edit";
import "./ask-edit.css";

/**
 * §10.4 「让 AI 修改这里」输入条：在右栏/全屏预览里浮出，收集一句修改要求。
 * 只负责收集与提交；真正把消息放进输入框仍由 `onSubmit` 的调用方委托给 onAskEdit。
 */
export function AskEditBar({ target, onSubmit, onCancel, onComment }: {
  target: AskEditTarget;
  onSubmit: (request: AskEditRequest) => void;
  onCancel: () => void;
  /** 保留原有的「批注」能力（写进批注托盘，不发送）。 */
  onComment?: () => void;
}) {
  const [instruction, setInstruction] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { inputRef.current?.focus(); }, [target]);
  const submit = () => {
    const text = instruction.trim();
    if (!text) return;
    onSubmit({ ...target, instruction: text });
    setInstruction("");
  };
  return (
    <div className="bench-ask-edit" role="dialog" aria-label="让 AI 修改这里">
      <div className="bench-ask-edit__target" title={describeAskEditTarget(target)}>
        {target.sheet ? "已选单元格" : target.selector ? "已选元素" : "已选文本"} · {describeAskEditTarget(target)}
      </div>
      <textarea
        ref={inputRef}
        className="bench-ask-edit__input"
        aria-label="修改要求"
        placeholder="描述你想怎么改…（⌘/Ctrl+Enter 发送，Esc 取消）"
        value={instruction}
        onChange={(event) => setInstruction(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); submit(); }
          else if (event.key === "Escape") { event.preventDefault(); onCancel(); }
        }}
      />
      <div className="bench-ask-edit__actions">
        <button type="button" className="bench-btn bench-btn--ghost" onClick={onCancel}>取消</button>
        {onComment && <button type="button" className="bench-btn bench-btn--ghost" onClick={onComment}>批注</button>}
        <button type="button" className="bench-btn bench-btn--primary" disabled={!instruction.trim()} onClick={submit}>让 Buddy 修改</button>
      </div>
    </div>
  );
}
