import { describe, expect, it } from "vitest";
import { validateCommandPayload } from "../src/validate";

describe("office_preview_docx payload (OF-3)", () => {
  it("只接受一个文件路径", () => {
    expect(() => validateCommandPayload("office_preview_docx", { path: "/w/report.docx" })).not.toThrow();
    expect(() => validateCommandPayload("office_preview_docx", { path: "report.docx" })).not.toThrow();
    expect(() => validateCommandPayload("office_preview_docx", {})).toThrow("invalid_payload");
    expect(() => validateCommandPayload("office_preview_docx", { path: "" })).toThrow("invalid_payload");
    expect(() => validateCommandPayload("office_preview_docx", { path: "   " })).toThrow("invalid_payload");
    expect(() => validateCommandPayload("office_preview_docx", { path: 42 })).toThrow("invalid_payload");
    expect(() => validateCommandPayload("office_preview_docx", { path: "a\0b" })).toThrow("invalid_payload");
    expect(() => validateCommandPayload("office_preview_docx", { path: "x".repeat(4097) })).toThrow("invalid_payload");
  });
});

describe("office_preview_pptx payload (OF-4)", () => {
  it("只接受一个文件路径", () => {
    expect(() => validateCommandPayload("office_preview_pptx", { path: "/w/deck.pptx" })).not.toThrow();
    expect(() => validateCommandPayload("office_preview_pptx", { path: "deck.pptx" })).not.toThrow();
    expect(() => validateCommandPayload("office_preview_pptx", {})).toThrow("invalid_payload");
    expect(() => validateCommandPayload("office_preview_pptx", { path: "" })).toThrow("invalid_payload");
    expect(() => validateCommandPayload("office_preview_pptx", { path: 42 })).toThrow("invalid_payload");
    expect(() => validateCommandPayload("office_preview_pptx", { path: "x".repeat(4097) })).toThrow("invalid_payload");
  });
});
