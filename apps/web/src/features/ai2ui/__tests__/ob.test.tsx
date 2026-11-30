import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { createObExtensions, type ObExtensionOptions } from "../ob";

function renderExtension(name: string, props: Record<string, unknown>, options: ObExtensionOptions = {}) {
  const extensions = createObExtensions(options);
  const extension = extensions[name];
  expect(extension, `${name} 已注册`).toBeTypeOf("function");
  return render(<div>{extension!(props)}</div>);
}

describe("AI2UI ob: 适配层 (§8 M2-7)", () => {
  it("注册五个 ob: 组件", () => {
    expect(Object.keys(createObExtensions()).sort()).toEqual([
      "ob:AppInstall", "ob:AppRecommend", "ob:EmailDraft", "ob:FileRef", "ob:FinanceQuote",
    ]);
  });

  it("ob:FinanceQuote → FinanceDataCards", () => {
    const { container } = renderExtension("ob:FinanceQuote", {
      title: "贵州茅台",
      kind: "quote",
      asOf: "2026-11-29 15:00",
      source: "UpUp",
      rows: [{ key: "price", label: "现价", value: "1680.00", tone: "up" }],
    });
    expect(container.querySelector(".finance-card")).not.toBeNull();
    expect(screen.getByText("贵州茅台")).toBeInTheDocument();
    expect(screen.getByText("现价")).toBeInTheDocument();
    expect(screen.getByText("1680.00")).toBeInTheDocument();
  });

  it("ob:AppRecommend → AppRecommendCard", () => {
    const { container } = renderExtension("ob:AppRecommend", {
      appId: "upup",
      name: "UpUp",
      tagline: "行情与研究",
      enabled: true,
      matched: ["北向资金"],
      scene: { name: "看北向", prompt: "查北向资金" },
    });
    expect(container.querySelector(".app-rec")).not.toBeNull();
    expect(screen.getByText("UpUp")).toBeInTheDocument();
    expect(screen.getByText(/北向资金/)).toBeInTheDocument();
    expect(container.querySelector(".app-rec__actions button")).not.toBeNull();
  });

  it("ob:AppInstall → AppInstallConfirm，确认时回传预演数据", () => {
    const onInstallConfirm = vi.fn();
    renderExtension("ob:AppInstall", {
      source: "npm:@demo/app",
      extensions: [{ path: "/tmp/demo", tools: ["demo_tool"], commands: ["demo"], shortcuts: [] }],
      skills: [],
      prompts: [],
      failures: [],
      app: { name: "Demo", version: "1.2.0", kind: "app", scenes: 2 },
    }, { onInstallConfirm });
    expect(screen.getByRole("dialog", { name: /安装确认 Demo/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "确认安装" }));
    expect(onInstallConfirm).toHaveBeenCalledOnce();
    expect(onInstallConfirm.mock.calls[0]![0]).toMatchObject({ source: "npm:@demo/app" });
  });

  it("缺少回调时不崩", () => {
    renderExtension("ob:AppInstall", { source: "npm:@demo/app", extensions: [], skills: [], prompts: [], failures: [] });
    expect(() => fireEvent.click(screen.getByRole("button", { name: "确认安装" }))).not.toThrow();
    renderExtension("ob:FinanceQuote", { title: "空卡" });
    expect(screen.getAllByText("空卡").length).toBeGreaterThan(0);
    renderExtension("ob:AppRecommend", { appId: "x", name: "X" });
    expect(screen.getAllByText("X").length).toBeGreaterThan(0);
  });

  it("ob:FileRef 多选：勾选后确认回传路径", () => {
    const onFilePick = vi.fn();
    renderExtension("ob:FileRef", {
      multiple: true,
      files: [{ path: "/w/a.md", label: "a.md" }, { path: "/w/b.ts", label: "b.ts" }],
    }, { onFilePick });
    fireEvent.click(screen.getByLabelText("a.md"));
    fireEvent.click(screen.getByRole("button", { name: "选择 1 个文件" }));
    expect(onFilePick).toHaveBeenCalledWith(["/w/a.md"]);
  });

  it("ob:FileRef 单选：选中即回传；空列表给出提示", () => {
    const onFilePick = vi.fn();
    renderExtension("ob:FileRef", { files: ["/w/a.md"] }, { onFilePick });
    fireEvent.click(screen.getByLabelText("a.md"));
    expect(onFilePick).toHaveBeenCalledWith(["/w/a.md"]);
    renderExtension("ob:FileRef", { files: [] });
    expect(screen.getByText("没有可选文件")).toBeInTheDocument();
  });

  it("ob:EmailDraft 编辑主题/正文后发送草稿", () => {
    const onEmailSend = vi.fn();
    renderExtension("ob:EmailDraft", { to: "a@b.com", subject: "周报", body: "原始内容" }, { onEmailSend });
    fireEvent.change(screen.getByLabelText("主题"), { target: { value: "新主题" } });
    fireEvent.change(screen.getByLabelText("正文"), { target: { value: "新内容" } });
    fireEvent.click(screen.getByRole("button", { name: "发送草稿" }));
    expect(onEmailSend).toHaveBeenCalledWith({ to: "a@b.com", subject: "新主题", body: "新内容" });
  });

  it("ob:EmailDraft 无发送回调时只读可编辑，不出现发送按钮", () => {
    renderExtension("ob:EmailDraft", { to: "a@b.com", subject: "s", body: "b" });
    expect(screen.getByLabelText("收件人")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "发送草稿" })).toBeNull();
  });
});
