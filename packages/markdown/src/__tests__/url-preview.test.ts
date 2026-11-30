import { describe, expect, it } from "vitest";
import {
  domainOf,
  isStandaloneUrlLine,
  skeletonMeta,
  standaloneUrlLines,
  standaloneUrlOf,
} from "../url-preview";

describe("URL 预览卡：独立成行判定 (§7.5)", () => {
  it("只有整行是一个 URL 才算独立行", () => {
    const md = [
      "看这个 https://example.com/a", // 行内有字，不算
      "https://example.com/a", // 独占行，算
      "",
      "<https://example.com/b>", // 尖括号独占行，算
      "  https://example.com/c  ", // 前后空白仍算
    ].join("\n");
    const lines = standaloneUrlLines(md);
    expect([...lines].sort((a, b) => a - b)).toEqual([2, 4, 5]);
  });

  it("isStandaloneUrlLine / standaloneUrlOf", () => {
    expect(isStandaloneUrlLine("https://a.dev/x")).toBe(true);
    expect(isStandaloneUrlLine("see https://a.dev")).toBe(false);
    expect(standaloneUrlOf("https://a.dev/x")).toBe("https://a.dev/x");
    expect(standaloneUrlOf("<https://a.dev/x>")).toBe("https://a.dev/x");
    expect(standaloneUrlOf("nope")).toBeNull();
  });
});

describe("domainOf：域名提取", () => {
  it("去协议与 www", () => {
    expect(domainOf("https://www.example.com/a?b=1")).toBe("example.com");
    expect(domainOf("http://sub.example.com")).toBe("sub.example.com");
  });

  it("非 http(s) 或非法返回 null（回退普通链接的依据）", () => {
    expect(domainOf("mailto:a@b.com")).toBeNull();
    expect(domainOf("file:///etc/passwd")).toBeNull();
    expect(domainOf("not a url")).toBeNull();
  });
});

describe("skeletonMeta：无主进程抓取时的骨架", () => {
  it("标题取域名，描述取路径（无路径用整条 URL）", () => {
    expect(skeletonMeta("https://example.com/docs/intro")).toEqual({
      title: "example.com",
      description: "/docs/intro",
    });
    expect(skeletonMeta("https://example.com/")).toEqual({
      title: "example.com",
      description: "https://example.com/",
    });
  });

  it("非 http(s) 返回 null（调用方回退普通链接）", () => {
    expect(skeletonMeta("mailto:a@b.com")).toBeNull();
  });
});
