import { describe, expect, it } from "vitest";
import { PLUGIN_STUDIO_TEMPLATES, pluginStudioPayload } from "../src/plugin-studio";

describe("plugin_draft_create payload (20261202-plugin-dev)", () => {
  it("接受合法的创建入参（描述可省略或为空）", () => {
    expect(() => pluginStudioPayload("plugin_draft_create", { name: "meeting-notes", template: "skill" })).not.toThrow();
    expect(() => pluginStudioPayload("plugin_draft_create", { name: "x1", template: "blank", description: "一句话" })).not.toThrow();
    expect(() => pluginStudioPayload("plugin_draft_create", { name: "x1", template: "blank", description: "" })).not.toThrow();
  });

  it("拒绝缺少名字、未知模板、非法描述", () => {
    expect(() => pluginStudioPayload("plugin_draft_create", { template: "skill" })).toThrow(/name/);
    expect(() => pluginStudioPayload("plugin_draft_create", { name: "x", template: "nope" })).toThrow(/template/);
    expect(() => pluginStudioPayload("plugin_draft_create", { name: "x", template: "skill", description: 1 })).toThrow(/description/);
    expect(() => pluginStudioPayload("plugin_draft_create", { name: "x", template: "skill", overwrite: "yes" })).toThrow(/overwrite/);
  });

  it("模板白名单与服务端 PLUGIN_TEMPLATES 一致", () => {
    expect([...PLUGIN_STUDIO_TEMPLATES]).toEqual(["blank", "skill", "expert", "team", "connector", "command", "workflow", "app", "assistant"]);
  });
});
