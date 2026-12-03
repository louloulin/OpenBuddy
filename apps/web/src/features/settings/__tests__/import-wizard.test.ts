import { beforeEach, describe, expect, it } from "vitest";
import {
  conversationRisk,
  duplicateTitles,
  loadImportHistory,
  pushImportHistory,
  sourceName,
  IMPORT_HISTORY_KEY,
  IMPORT_HISTORY_LIMIT,
} from "../sections/import-wizard";

const conversation = (id: string, title: string, messageCount = 4) => ({ id, title, messageCount });

describe("外部会话导入 · 风险与历史 (20261202-buddy C5-10)", () => {
  beforeEach(() => localStorage.clear());

  it("flags oversized conversations, duplicate titles and unknown exports", () => {
    const list = [conversation("a", "周报", 250), conversation("b", "周报", 3), conversation("c", "复盘")];
    const duplicates = duplicateTitles(list);
    expect([...duplicates]).toEqual(["周报"]);
    expect(conversationRisk(list[0], { format: "chatgpt", duplicates })).toEqual(["large", "conflict"]);
    expect(conversationRisk(list[1], { format: "chatgpt", duplicates })).toEqual(["conflict"]);
    expect(conversationRisk(list[2], { format: "unknown", duplicates })).toEqual(["unknown"]);
    expect(conversationRisk(list[2], { format: "claude", duplicates })).toEqual([]);
  });

  it("keeps the newest 10 imports and ignores corrupt storage", () => {
    localStorage.setItem(IMPORT_HISTORY_KEY, "{not json");
    expect(loadImportHistory()).toEqual([]);
    for (let i = 0; i < IMPORT_HISTORY_LIMIT + 3; i++) {
      pushImportHistory({ at: `2026-12-03T08:0${i}:00.000Z`, format: "chatgpt", total: 2, written: 2, skipped: 0, sourceName: `export-${i}.json` });
    }
    const history = loadImportHistory();
    expect(history).toHaveLength(IMPORT_HISTORY_LIMIT);
    expect(history[0].sourceName).toBe(`export-${IMPORT_HISTORY_LIMIT + 2}.json`);
  });

  it("derives a file name from either separator", () => {
    expect(sourceName("/tmp/chatgpt/export.json")).toBe("export.json");
    expect(sourceName("C:\\Users\\me\\export.json")).toBe("export.json");
    expect(sourceName("export.json")).toBe("export.json");
  });
});
