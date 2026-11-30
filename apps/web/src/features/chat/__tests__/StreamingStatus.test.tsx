import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { StreamingStatus, phaseForTool, streamingVerb, type StreamingPhase } from "../StreamingStatus";

describe("§7.2 StreamingStatus", () => {
  it("maps each phase to a short verb", () => {
    expect(streamingVerb("preparing")).toBe("准备");
    expect(streamingVerb("thinking")).toBe("思考");
    expect(streamingVerb("reading")).toBe("读取文件");
    expect(streamingVerb("editing")).toBe("编辑文件");
    expect(streamingVerb("command")).toBe("运行命令");
    expect(streamingVerb("searching")).toBe("搜索");
    expect(streamingVerb("delegating")).toBe("委派子任务");
    expect(streamingVerb("answering")).toBe("回答");
    expect(streamingVerb("awaiting")).toBe("等待你确认");
    expect(streamingVerb("retrying")).toBe("重试");
    expect(streamingVerb("compacting")).toBe("压缩上下文");
    expect(streamingVerb("working")).toBe("处理");
  });

  it("falls back to 处理 for an unknown phase", () => {
    expect(streamingVerb("mystery" as StreamingPhase)).toBe("处理");
    render(<StreamingStatus phase={"mystery" as StreamingPhase} />);
    expect(screen.getByRole("status")).toHaveTextContent("正在处理");
  });

  it("renders verb, elapsed time and tokens", () => {
    render(<StreamingStatus phase="thinking" elapsedMs={12_000} tokens={320} />);
    expect(screen.getByRole("status")).toHaveTextContent("正在思考 · 12s · 320 tokens");
  });

  it("shows only the time when tokens are missing", () => {
    render(<StreamingStatus phase="reading" elapsedMs={5_000} />);
    const line = screen.getByRole("status");
    expect(line).toHaveTextContent("正在读取文件 · 5s");
    expect(line.textContent).not.toContain("tokens");
  });

  it("formats long durations in minutes", () => {
    render(<StreamingStatus phase="command" elapsedMs={72_000} tokens={0} />);
    expect(screen.getByRole("status")).toHaveTextContent("正在运行命令 · 1m 12s");
  });

  it("derives the phase from a tool kind", () => {
    expect(phaseForTool("read")).toBe("reading");
    expect(phaseForTool("edit")).toBe("editing");
    expect(phaseForTool("bash")).toBe("command");
    expect(phaseForTool("web_search")).toBe("searching");
    expect(phaseForTool("task")).toBe("delegating");
    expect(phaseForTool("mcp__x__y")).toBe("working");
  });
});
