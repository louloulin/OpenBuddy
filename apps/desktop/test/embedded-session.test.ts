// @vitest-environment node
import { describe, expect, it } from "vitest";
import { KNOWLEDGE_BASE_ORIGIN, KNOWLEDGE_BASE_URL } from "@openbuddy/protocol/knowledge-base";
import {
  isKnowledgeBaseUrl,
  rewriteEmbedResponseHeaders,
  rewriteSetCookieHeaders,
  toEmbeddableSetCookie,
  withoutFrameAncestors,
} from "../src/main/embedded-session.js";

describe("内嵌知识库宿主响应头（20261201-kb）", () => {
  it("把 Set-Cookie 放宽到可跨站内嵌", () => {
    expect(toEmbeddableSetCookie("sid=abc; Path=/; SameSite=Lax")).toBe("sid=abc; Path=/; SameSite=None; Secure");
    expect(toEmbeddableSetCookie("sid=abc; SameSite=Strict; Secure")).toBe("sid=abc; SameSite=None; Secure");
    expect(toEmbeddableSetCookie("sid=abc; Path=/")).toBe("sid=abc; Path=/; SameSite=None; Secure");
    expect(toEmbeddableSetCookie("sid=abc; SameSite=None")).toBe("sid=abc; SameSite=None; Secure");
  });

  it("保留 Partitioned（CHIPS）Cookie 原样", () => {
    const partitioned = "sid=abc; SameSite=None; Secure; Partitioned";
    expect(toEmbeddableSetCookie(partitioned)).toBe(partitioned);
  });

  it("只改写 Set-Cookie 头，其它头不动", () => {
    const next = rewriteSetCookieHeaders({
      "Set-Cookie": ["a=1; SameSite=Lax", "b=2"],
      "Content-Type": ["text/html"],
    });
    expect(next["Set-Cookie"]).toEqual(["a=1; SameSite=None; Secure", "b=2; SameSite=None; Secure"]);
    expect(next["Content-Type"]).toEqual(["text/html"]);
  });

  it("剥掉 X-Frame-Options 与 CSP frame-ancestors", () => {
    const next = rewriteEmbedResponseHeaders({
      "X-Frame-Options": ["DENY"],
      "Content-Security-Policy": ["default-src 'self'; frame-ancestors 'none'; img-src https:"],
    });
    expect(next["X-Frame-Options"]).toBeUndefined();
    expect(next["Content-Security-Policy"]).toEqual(["default-src 'self'; img-src https:"]);
  });

  it("frame-ancestors 是唯一指令时删除整条 CSP", () => {
    expect(withoutFrameAncestors("frame-ancestors 'none'")).toBeNull();
    expect(rewriteEmbedResponseHeaders({ "content-security-policy": ["frame-ancestors 'none'"] })["content-security-policy"]).toBeUndefined();
  });

  it("按 origin 识别知识库 URL", () => {
    expect(isKnowledgeBaseUrl(KNOWLEDGE_BASE_URL)).toBe(true);
    expect(isKnowledgeBaseUrl(`${KNOWLEDGE_BASE_ORIGIN}/api/bases/1/runtime/entry/`)).toBe(true);
    expect(isKnowledgeBaseUrl("https://example.com/")).toBe(false);
    expect(isKnowledgeBaseUrl("not a url")).toBe(false);
  });
});
