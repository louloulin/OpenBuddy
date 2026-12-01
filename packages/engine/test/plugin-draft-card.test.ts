// @vitest-environment node
/** 插件草稿卡数据 (20261130-buddy B2-4)：ob_plugin_validate / ob_plugin_try 的 details.draft。 */
import { describe, expect, it } from "vitest";
import type { DraftValidation } from "@openbuddy/services/plugins/creator";
import { draftCardOf } from "../src/builtin/plugin-creator";

const check = (over: Partial<DraftValidation> = {}): DraftValidation =>
  ({
    ok: true,
    path: "/data/plugins/drafts/weekly",
    errors: [],
    warnings: [],
    findings: [],
    executable: { mcpServers: ["gh"], hookCount: 1, extensions: [] },
    needsTrust: true,
    ...over,
  }) as DraftValidation;

describe("draftCardOf", () => {
  it("没有 manifest 时用目录名和可执行部分", () => {
    const card = draftCardOf(check({ ok: false, errors: [{ file: "plugin.json", message: "缺少 name" }] as never }));
    expect(card).toMatchObject({
      path: "/data/plugins/drafts/weekly",
      name: "weekly",
      parts: { skills: [], agents: [], commands: [], connectors: ["gh"], hookCount: 1, extensions: [] },
      needsTrust: true,
      validation: { ok: false, errors: ["plugin.json：缺少 name"], warnings: [] },
    });
    expect(card.trial).toBeUndefined();
  });

  it("带上试跑摘要", () => {
    const trial = { status: "done" as const, summary: "生成了周报", ms: 900 };
    expect(draftCardOf(check(), trial).trial).toEqual(trial);
  });
});
