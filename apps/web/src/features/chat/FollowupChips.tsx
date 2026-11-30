import type { FollowUpSuggestion } from "@openbuddy/chat-core/follow-up-suggestions";
import "./followup-chips.css";

/** §7.3: up to three next-step chips; clicking one sends its prompt directly. */
export function FollowupChips({
  suggestions,
  onSend,
  onHide,
}: {
  suggestions: FollowUpSuggestion[];
  onSend: (prompt: string) => void;
  onHide?: () => void;
}) {
  const items = suggestions.slice(0, 3);
  if (!items.length) return null;
  return (
    <div className="followup-chips" aria-label="下一步建议">
      {items.map((suggestion) => (
        <button key={suggestion.id} type="button" className="followup-chips__chip" onClick={() => onSend(suggestion.prompt)}>
          {suggestion.label}
          <span className="followup-chips__arrow" aria-hidden>↗</span>
        </button>
      ))}
      {onHide && (
        <button type="button" className="followup-chips__close" aria-label="隐藏建议" onClick={onHide}>×</button>
      )}
    </div>
  );
}
