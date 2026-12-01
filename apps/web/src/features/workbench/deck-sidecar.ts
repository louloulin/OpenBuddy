import { useEffect, useState } from "react";
import { readTextFile } from "@openbuddy/client/api/files";

/**
 * D-2: `ob_pptx` writes `<name>.deck.json` next to `<name>.pptx` when the deck was structured
 * (engine `deckSidecarPath`). The workbench prefers that layout spec over the text extracted from the pptx.
 */
const SIDECAR_LIMIT = 2 * 1024 * 1024;

/** `/w/report.pptx` → `/w/report.deck.json`; null for anything that is not a pptx. */
export function deckSidecarFor(path: string): string | null {
  const match = /^(.*)\.pptx$/i.exec(path);
  return match ? `${match[1]}.deck.json` : null;
}

/** Text of the sidecar, or null when there is none (missing file, read error, not a pptx). `undefined` while loading. */
export function useDeckSidecar(path: string, version: number, enabled = true): string | null | undefined {
  const sidecar = enabled ? deckSidecarFor(path) : null;
  const [text, setText] = useState<string | null | undefined>(sidecar ? undefined : null);
  useEffect(() => {
    if (!sidecar) { setText(null); return; }
    let alive = true;
    setText(undefined);
    readTextFile(sidecar, SIDECAR_LIMIT).then(
      (value) => { if (alive) setText(typeof value === "string" && value.trim() ? value : null); },
      () => { if (alive) setText(null); },
    );
    return () => { alive = false; };
  }, [sidecar, version]);
  return text;
}
