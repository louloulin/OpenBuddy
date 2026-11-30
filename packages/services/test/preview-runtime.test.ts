import { describe, expect, it } from "vitest";
import { INLINE_PREVIEW_CSP, PREVIEW_CSP, SANDBOX_RUNTIME, withSandboxRuntime } from "@openbuddy/services/preview/preview";

describe("沙箱运行时 (§10.3 / §10.4)", () => {
  it("保留高度、异常与 console.error 回传", () => {
    expect(SANDBOX_RUNTIME).toContain('type:"height"');
    expect(SANDBOX_RUNTIME).toContain('type:"error"');
    expect(SANDBOX_RUNTIME).toContain('type:"console"');
  });

  it("内置选中修改开关，且只响应父窗口的 picker 消息", () => {
    expect(SANDBOX_RUNTIME).toContain("ob-sandbox-parent");
    expect(SANDBOX_RUNTIME).toContain('type!=="picker"');
    expect(SANDBOX_RUNTIME).toMatch(/source\s*!==\s*window\.parent/);
    // 只在开关打开时拦截点击并回传 select。
    expect(SANDBOX_RUNTIME).toContain("if(!pick)return;");
    expect(SANDBOX_RUNTIME).toContain('type:"select"');
  });

  it("元素文本截断到 500 字，选择器为稳定路径", () => {
    expect(SANDBOX_RUNTIME).toContain(".slice(0,500)");
    expect(SANDBOX_RUNTIME).toContain('parts.join(" > ")');
    expect(SANDBOX_RUNTIME).toContain(":nth-of-type(");
  });

  it("不引入新能力，CSP 不变", () => {
    expect(SANDBOX_RUNTIME).not.toContain("eval(");
    expect(SANDBOX_RUNTIME).not.toContain("fetch(");
    expect(SANDBOX_RUNTIME).not.toContain("localStorage");
    expect(INLINE_PREVIEW_CSP).toContain("connect-src 'none'");
    expect(INLINE_PREVIEW_CSP).toContain("form-action 'none'");
    expect(PREVIEW_CSP).toContain("script-src");
  });

  it("运行时仍是可解析的脚本（无语法错误）", () => {
    const body = SANDBOX_RUNTIME.replace(/^<script>/, "").replace(/<\/script>$/, "");
    expect(() => new Function(body)).not.toThrow();
  });

  it("运行时仍注入在页面内容之前", () => {
    expect(withSandboxRuntime("<p>x</p>").startsWith("<script>")).toBe(true);
    expect(withSandboxRuntime("<!DOCTYPE html><p>x</p>").startsWith("<!DOCTYPE html><script>")).toBe(true);
  });
});
