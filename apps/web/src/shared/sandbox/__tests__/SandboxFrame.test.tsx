import { describe, it, expect, vi } from "vitest";
import { render, act } from "@testing-library/react";
import { SandboxFrame, parseSandboxMessage, sandboxPickerCommand } from "../SandboxFrame";

describe("SandboxFrame (§10.3)", () => {
  it("serves inline HTML from the isolated preview origin with scripts only", () => {
    const { container } = render(<SandboxFrame title="t" html="<p>hi & bye</p>" />);
    const frame = container.querySelector("iframe")!;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("src")).toBe("ob-preview://inline/doc?html=" + encodeURIComponent("<p>hi & bye</p>"));
    expect(frame.hasAttribute("srcdoc")).toBe(false);
  });

  it("uses a file preview URL as is", () => {
    const { container } = render(<SandboxFrame title="t" src="ob-preview://local/a/b.html" />);
    expect(container.querySelector("iframe")!.getAttribute("src")).toBe("ob-preview://local/a/b.html");
  });

  it("accepts height and errors only from its own frame and clamps the height", () => {
    const onError = vi.fn();
    const { container } = render(<SandboxFrame title="t" html="<p/>" autoHeight={{ min: 120, max: 400 }} onError={onError} />);
    const frame = container.querySelector("iframe")!;
    const own = frame.contentWindow;
    const post = (data: unknown, source: MessageEventSource | null) => act(() => { window.dispatchEvent(new MessageEvent("message", { data, source })); });
    expect(frame.style.height).toBe("120px");
    post({ source: "ob-sandbox", type: "height", height: 260 }, own);
    expect(frame.style.height).toBe("260px");
    post({ source: "ob-sandbox", type: "height", height: 5000 }, own);
    expect(frame.style.height).toBe("400px");
    post({ source: "ob-sandbox", type: "height", height: 200 }, window);
    expect(frame.style.height).toBe("400px");
    post({ source: "ob-sandbox", type: "error", message: "boom" }, window);
    expect(onError).not.toHaveBeenCalled();
    post({ source: "ob-sandbox", type: "error", message: "boom" }, own);
    expect(onError).toHaveBeenCalledWith("boom");
  });

  it("rejects malformed messages", () => {
    expect(parseSandboxMessage(null)).toBeNull();
    expect(parseSandboxMessage({ type: "height", height: 1 })).toBeNull();
    expect(parseSandboxMessage({ source: "ob-sandbox", type: "height", height: "1" })).toBeNull();
    expect(parseSandboxMessage({ source: "ob-sandbox", type: "height", height: -1 })).toBeNull();
    expect(parseSandboxMessage({ source: "ob-sandbox", type: "navigate", url: "x" })).toBeNull();
    expect(parseSandboxMessage({ source: "ob-sandbox", type: "error", message: "x".repeat(900) })).toEqual({ type: "error", message: "x".repeat(500), line: undefined });
  });

  it("accepts element selections only from its own frame (§10.4)", () => {
    const onSelectElement = vi.fn();
    const { container } = render(<SandboxFrame title="t" html="<p/>" picker onSelectElement={onSelectElement} />);
    const own = container.querySelector("iframe")!.contentWindow;
    const post = (data: unknown, source: MessageEventSource | null) => act(() => { window.dispatchEvent(new MessageEvent("message", { data, source })); });
    post({ source: "ob-sandbox", type: "select", selector: "#hero .title", label: "h1", text: "欢迎" }, window);
    expect(onSelectElement).not.toHaveBeenCalled();
    post({ source: "ob-sandbox", type: "select", selector: "#hero .title", label: "h1", text: "欢迎" }, own);
    expect(onSelectElement).toHaveBeenCalledWith({ selector: "#hero .title", label: "h1", text: "欢迎" });
  });

  it("builds the picker command and rejects empty selectors", () => {
    expect(sandboxPickerCommand(true)).toEqual({ source: "ob-sandbox-parent", type: "picker", enabled: true });
    expect(parseSandboxMessage({ source: "ob-sandbox", type: "select", selector: "   " })).toBeNull();
  });
});
