import { describe, expect, it } from "vitest";
import {
  ai2uiActionPrompt,
  ai2uiActionSummary,
  isAi2uiActionPart,
  toAi2uiActionPart,
  type Ai2uiActionPart,
} from "../src/ai2ui";

const action = {
  surfaceId: "filter",
  name: "筛选条件",
  kind: "submit" as const,
  data: { "/region": "华东", "/type": "全部" },
};

describe("AI2UI action part (§8 M2-6)", () => {
  it("builds a visible capsule summary", () => {
    expect(ai2uiActionSummary(action)).toBe("提交了『筛选条件』：region=华东，type=全部");
    expect(ai2uiActionSummary({ ...action, data: undefined })).toBe("提交了『筛选条件』");
  });

  it("builds a model-readable prompt preserving the structure", () => {
    const prompt = ai2uiActionPrompt(action);
    expect(prompt).toContain("用户在 AI2UI 卡片上完成了操作");
    expect(prompt).toContain('"surfaceId": "filter"');
    expect(prompt).toContain('"region": "华东"');
    expect(prompt).toContain("提交了『筛选条件』");
  });

  it("serialises to a part and survives a JSON round-trip", () => {
    const part = toAi2uiActionPart(action);
    expect(part).toMatchObject({ type: "ai2ui_action", surfaceId: "filter", kind: "submit", text: "提交了『筛选条件』：region=华东，type=全部" });
    const restored = JSON.parse(JSON.stringify(part)) as Ai2uiActionPart;
    expect(isAi2uiActionPart(restored)).toBe(true);
    expect(isAi2uiActionPart({ type: "text", text: "x" })).toBe(false);
  });
});
