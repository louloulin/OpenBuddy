import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { Markdown } from "../index";
import { tableToCsv } from "../TableActions";
import { MarkdownHostProvider, getMarkdownHost, setMarkdownHost, type MarkdownHost } from "../host";

const table = [
  "| 项目 | 内容 |",
  "| --- | --- |",
  "| 会议号 | 655121522 |",
].join("\n");

/** Minimal host whose clipboard succeeds, so the 复制为 CSV label can flip. */
function copyHost(copied: string[]): MarkdownHost {
  return {
    copyText: async (text: string) => { copied.push(text); },
  } as unknown as MarkdownHost;
}

describe("tableToCsv (RFC 4180)", () => {
  it("用逗号分隔行与单元格", () => {
    const el = document.createElement("table");
    el.innerHTML = "<tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr>";
    expect(tableToCsv(el)).toBe("A,B\n1,2");
  });

  it("含逗号/引号的单元格加引号并转义；单元格内换行折叠为空格", () => {
    const el = document.createElement("table");
    el.innerHTML = '<tr><td>a,b</td><td>say "hi"</td></tr><tr><td>line\nbreak</td><td>x</td></tr>';
    expect(tableToCsv(el)).toBe('"a,b","say ""hi"""\nline break,x');
  });

  it("空表返回空串", () => {
    expect(tableToCsv(document.createElement("table"))).toBe("");
    expect(tableToCsv(null)).toBe("");
  });
});

describe("表格块菜单 (§7.5)", () => {
  const original = getMarkdownHost();
  afterEach(() => setMarkdownHost(original));

  it("复制为 CSV 把 CSV 写到剪贴板并短暂显示已复制", async () => {
    const copied: string[] = [];
    render(
      <MarkdownHostProvider host={copyHost(copied)}>
        <Markdown config={{}}>{table}</Markdown>
      </MarkdownHostProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "复制为 CSV" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "复制为 CSV" })).toHaveTextContent("已复制"));
    expect(copied[0]).toBe("项目,内容\n会议号,655121522");
  });

  it("提供右侧面板目标时才渲染「在右侧面板打开」", () => {
    const onOpenPanel = vi.fn();
    const { rerender } = render(<Markdown config={{ onTableOpenPanel: onOpenPanel }}>{table}</Markdown>);
    const btn = screen.getByRole("button", { name: "在右侧面板打开" });
    fireEvent.click(btn);
    expect(onOpenPanel).toHaveBeenCalledWith(expect.stringContaining("655121522"));

    rerender(<Markdown config={{}}>{table}</Markdown>);
    expect(screen.queryByRole("button", { name: "在右侧面板打开" })).toBeNull();
  });
});
