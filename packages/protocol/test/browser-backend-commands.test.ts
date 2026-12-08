// @vitest-environment node
/**
 * 执行后端命令（20261207 BR-3 / BR-5）：命令登记与 payload 校验。
 * 策略枚举、profile 名称 1..40、UUID 形态 id、headless 布尔都在协议层 fail-closed。
 */
import { describe, expect, it } from "vitest";
import { COMMAND_REGISTRY, mobileAccessOf } from "../src/command-registry.js";
import { validateCommandPayload } from "../src/validate.js";

const PROFILE_ID = "12345678-1234-1234-1234-123456789012";

describe("执行后端命令登记（BR-3 / BR-5）", () => {
  it("全部是桌面命令，手机端最多只读", () => {
    for (const name of [
      "browser_use_backends",
      "browser_use_set_policy",
      "browser_use_profiles_list",
      "browser_use_profiles_create",
      "browser_use_profiles_rename",
      "browser_use_profiles_delete",
      "browser_use_managed_launch",
      "browser_use_managed_stop",
    ] as const) {
      expect(COMMAND_REGISTRY[name].origin, name).toBe("desktop");
    }
    // 只读状态与档案列表手机端可见；改策略 / 改档案 / 启动停止一律拒绝。
    expect(mobileAccessOf("browser_use_backends")).toBe("read");
    expect(mobileAccessOf("browser_use_profiles_list")).toBe("read");
    for (const name of [
      "browser_use_set_policy",
      "browser_use_profiles_create",
      "browser_use_profiles_rename",
      "browser_use_profiles_delete",
      "browser_use_managed_launch",
      "browser_use_managed_stop",
    ]) {
      expect(mobileAccessOf(name), name).toBe("denied");
    }
  });
});

describe("browser_use_set_policy", () => {
  it("accepts exactly the three policies", () => {
    for (const policy of ["required", "preferred", "allow-cdp"] as const) {
      expect(validateCommandPayload("browser_use_set_policy", { policy })).toMatchObject({ policy });
    }
  });

  it("rejects unknown or missing policies", () => {
    expect(() => validateCommandPayload("browser_use_set_policy", {})).toThrow(/invalid_payload: policy/);
    expect(() => validateCommandPayload("browser_use_set_policy", { policy: "yolo" })).toThrow(/invalid_payload: policy/);
    expect(() => validateCommandPayload("browser_use_set_policy", { policy: true })).toThrow(/invalid_payload: policy/);
  });
});

describe("profile 命令", () => {
  it("creates with an optional 1..40 char name", () => {
    expect(validateCommandPayload("browser_use_profiles_create", {})).toEqual({});
    expect(validateCommandPayload("browser_use_profiles_create", { name: "工作" })).toMatchObject({ name: "工作" });
    expect(validateCommandPayload("browser_use_profiles_create", { name: "x".repeat(40) })).toMatchObject({ name: "x".repeat(40) });
  });

  it("rejects blank, over-long and NUL names", () => {
    expect(() => validateCommandPayload("browser_use_profiles_create", { name: "" })).toThrow(/invalid_payload: name/);
    expect(() => validateCommandPayload("browser_use_profiles_create", { name: "   " })).toThrow(/invalid_payload: name/);
    expect(() => validateCommandPayload("browser_use_profiles_create", { name: "x".repeat(41) })).toThrow(/invalid_payload: name/);
    expect(() => validateCommandPayload("browser_use_profiles_create", { name: "a\0b" })).toThrow(/invalid_payload: name/);
  });

  it("renames only with a UUID id and a bounded name", () => {
    expect(validateCommandPayload("browser_use_profiles_rename", { id: PROFILE_ID, name: "新名字" })).toMatchObject({ id: PROFILE_ID });
    expect(() => validateCommandPayload("browser_use_profiles_rename", { id: "../escape", name: "x" })).toThrow(/invalid_payload: id/);
    expect(() => validateCommandPayload("browser_use_profiles_rename", { id: PROFILE_ID })).toThrow(/invalid_payload: name/);
    expect(() => validateCommandPayload("browser_use_profiles_rename", { id: PROFILE_ID, name: "" })).toThrow(/invalid_payload: name/);
  });

  it("deletes only with a UUID id", () => {
    expect(validateCommandPayload("browser_use_profiles_delete", { id: PROFILE_ID })).toMatchObject({ id: PROFILE_ID });
    expect(() => validateCommandPayload("browser_use_profiles_delete", { id: "not-an-id" })).toThrow(/invalid_payload: id/);
    expect(() => validateCommandPayload("browser_use_profiles_delete", {})).toThrow(/invalid_payload: id/);
  });
});

describe("受管 Chrome 启动 / 停止", () => {
  it("launch accepts an optional UUID profile and a boolean headless", () => {
    expect(validateCommandPayload("browser_use_managed_launch", {})).toEqual({});
    expect(validateCommandPayload("browser_use_managed_launch", { profileId: PROFILE_ID, headless: true })).toMatchObject({ profileId: PROFILE_ID, headless: true });
    expect(() => validateCommandPayload("browser_use_managed_launch", { profileId: "x" })).toThrow(/invalid_payload: profileId/);
    expect(() => validateCommandPayload("browser_use_managed_launch", { headless: "yes" })).toThrow(/invalid_payload: headless/);
  });

  it("stop accepts an optional UUID profile", () => {
    expect(validateCommandPayload("browser_use_managed_stop", {})).toEqual({});
    expect(validateCommandPayload("browser_use_managed_stop", { profileId: PROFILE_ID })).toMatchObject({ profileId: PROFILE_ID });
    expect(() => validateCommandPayload("browser_use_managed_stop", { profileId: 42 })).toThrow(/invalid_payload: profileId/);
  });
});
