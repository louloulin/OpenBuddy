import { useEffect, useState } from "react";
import { Markdown, type MarkdownConfig } from "@openbuddy/markdown";
import { useTheme } from "@openbuddy/ui/ThemeProvider";
import { formatDuration } from "@openbuddy/chat-core/tool-summary";
import { ChevronGlyph } from "../../shared/agent-ui/icons";

/**
 * How long each thinking block ran, measured while it streams (keyed by part).
 * Replayed history has no per-block timing and keeps the plain label.
 */
const thoughtTimes = new Map<string, { start: number; end?: number }>();
const THOUGHT_TIMES_MAX = 400;

function useThoughtDuration(key: string, live: boolean): number | undefined {
  const [, bump] = useState(0);
  useEffect(() => {
    const record = thoughtTimes.get(key);
    if (live) {
      if (!record) {
        thoughtTimes.set(key, { start: Date.now() });
        // Oldest entries first (Map keeps insertion order).
        if (thoughtTimes.size > THOUGHT_TIMES_MAX) thoughtTimes.delete(thoughtTimes.keys().next().value!);
      }
      return;
    }
    if (record && record.end === undefined) {
      record.end = Date.now();
      bump((n) => n + 1);
    }
  }, [key, live]);
  const record = thoughtTimes.get(key);
  return record?.end !== undefined ? record.end - record.start : undefined;
}

/** A thinking block: one line while folded; the live block previews its last line. */
export function ThoughtRow({ text, live, timingKey, markdownConfig, findHit }: { text: string; live: boolean; timingKey: string; markdownConfig?: MarkdownConfig; findHit?: boolean }) {
  const [open, setOpen] = useState(false);
  // U3.5: the in-chat find's current hit is in this thinking block — unfold it.
  useEffect(() => { if (findHit) setOpen(true); }, [findHit]);
  const { theme } = useTheme();
  const took = useThoughtDuration(timingKey, live);
  const preview = text.trim().split("\n").filter(Boolean).at(-1) ?? "";
  const label = live ? "思考中" : took !== undefined && took >= 1000 ? `已思考 ${formatDuration(took)}` : "思考过程";
  return (
    <div className={"thought" + (open ? " thought--open" : "") + (live ? " thought--live" : "")}>
      <button type="button" className="thought__head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <ChevronGlyph open={open} />
        <span className={"thought__label" + (live ? " ob-shining-text" : "")}>{label}</span>
        {!open && live && preview && <span className="thought__preview">{preview}</span>}
      </button>
      {open && (
        <div className="thought__body">
          <Markdown complete={!live} markdownTheme="reasoning" theme={theme} config={markdownConfig}>{text}</Markdown>
        </div>
      )}
    </div>
  );
}
