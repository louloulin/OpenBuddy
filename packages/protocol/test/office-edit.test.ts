import { describe, expect, it } from "vitest";
import { validateCommandPayload } from "../src/contract";

const base = { sessionId: "s1", path: "/work/a.xlsx", sheet: "Sales" };

describe("artifact_edit_docx payload (OF-3)", () => {
  const docx = { sessionId: "s1", path: "/work/a.docx" };

  it("接受段落序号与文字，以及可选的 expectedHash", () => {
    expect(() => validateCommandPayload("artifact_edit_docx", {
      ...docx,
      edits: [{ paragraph: 0, text: "标题" }, { paragraph: 2, text: "两行\n文字" }],
      expectedHash: "b".repeat(64),
    })).not.toThrow();
  });

  it("拒绝缺失/空 edits、非法序号与超长文字", () => {
    expect(() => validateCommandPayload("artifact_edit_docx", docx)).toThrow("invalid_payload");
    expect(() => validateCommandPayload("artifact_edit_docx", { ...docx, edits: [] })).toThrow("invalid_payload");
    expect(() => validateCommandPayload("artifact_edit_docx", { ...docx, edits: [{ paragraph: -1, text: "x" }] })).toThrow("invalid_payload");
    expect(() => validateCommandPayload("artifact_edit_docx", { ...docx, edits: [{ paragraph: 1.5, text: "x" }] })).toThrow("invalid_payload");
    expect(() => validateCommandPayload("artifact_edit_docx", { ...docx, edits: [{ paragraph: 0, text: "x".repeat(20_001) }] })).toThrow("invalid_payload");
    expect(() => validateCommandPayload("artifact_edit_docx", { ...docx, edits: [{ paragraph: 0, text: "a\0b" }] })).toThrow("invalid_payload");
    expect(() => validateCommandPayload("artifact_edit_docx", { ...docx, edits: [{ paragraph: 0, text: "x" }], expectedHash: "xyz" })).toThrow("invalid_payload");
  });
});

describe("artifact_edit_cells payload (OF-2)", () => {
  it("接受字符串/数值/布尔/清空，以及可选的 expectedHash", () => {
    expect(() => validateCommandPayload("artifact_edit_cells", {
      ...base,
      edits: [{ ref: "B2", value: 99 }, { ref: "A1", value: "x" }, { ref: "C3", value: true }, { ref: "D4", value: null }],
      expectedHash: "a".repeat(64),
    })).not.toThrow();
  });

  it("拒绝缺失或空 edits", () => {
    expect(() => validateCommandPayload("artifact_edit_cells", base)).toThrow("invalid_payload");
    expect(() => validateCommandPayload("artifact_edit_cells", { ...base, edits: [] })).toThrow("invalid_payload");
  });

  it("拒绝非法单元格地址", () => {
    expect(() => validateCommandPayload("artifact_edit_cells", { ...base, edits: [{ ref: "1A", value: 1 }] })).toThrow("invalid_payload");
    expect(() => validateCommandPayload("artifact_edit_cells", { ...base, edits: [{ ref: "A0", value: 1 }] })).toThrow("invalid_payload");
  });

  it("拒绝非法值类型", () => {
    expect(() => validateCommandPayload("artifact_edit_cells", { ...base, edits: [{ ref: "A1", value: {} }] })).toThrow("invalid_payload");
    expect(() => validateCommandPayload("artifact_edit_cells", { ...base, edits: [{ ref: "A1", value: Number.NaN }] })).toThrow("invalid_payload");
  });

  it("拒绝非法 expectedHash 与超长 sheet", () => {
    expect(() => validateCommandPayload("artifact_edit_cells", { ...base, edits: [{ ref: "A1", value: 1 }], expectedHash: "xyz" })).toThrow("invalid_payload");
    expect(() => validateCommandPayload("artifact_edit_cells", { ...base, sheet: "x".repeat(256), edits: [{ ref: "A1", value: 1 }] })).toThrow("invalid_payload");
  });
});
