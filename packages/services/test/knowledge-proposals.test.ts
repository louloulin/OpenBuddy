/**
 * 编译提案（20261206 KB-4）：AI 只产待审提案，批准前不写笔记；结论强制绑定来源。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KnowledgeProposalStore, normalizeProposalDraft } from "../src/knowledge/proposals";
import type { Settings } from "../src/settings/settings";

let dir = "";
const store = () => new KnowledgeProposalStore({ dir } as unknown as Settings);

const draft = (over: Record<string, unknown> = {}) => ({
  id: "view-600519",
  title: "贵州茅台：渠道库存回落",
  kind: "view",
  body: "渠道库存降至 1.5 个月。",
  tags: ["白酒"],
  entities: [],
  links: [],
  source: { title: "渠道调研", page: 12 },
  ...over,
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ob-kb4-prop-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("编译提案", () => {
  it("创建提案：状态 pending，落盘但不会写笔记", () => {
    const s = store();
    const proposal = s.create({ draft: draft(), producedBy: "model" });
    expect(proposal.status).toBe("pending");
    expect(proposal.producedBy).toBe("model");
    expect(proposal.draft.source.page).toBe(12);
    expect(s.list("pending")).toHaveLength(1);
    expect(existsSync(join(dir, "knowledge", "notes"))).toBe(false);
    expect(existsSync(join(dir, "knowledge", "proposals", "proposals.json"))).toBe(true);
  });

  it("缺来源页码 / 表号 / URL 的结论被拒", () => {
    const s = store();
    expect(() => s.create({ draft: draft({ source: { title: "研报" } }) })).toThrow(/knowledge_proposal_missing_source/);
    expect(() => s.create({ draft: draft({ source: {} }) })).toThrow(/knowledge_proposal_missing_source/);
    // 表号或 URL 也算来源。
    expect(s.create({ draft: draft({ source: { title: "研报", table: "表 3" } }) }).status).toBe("pending");
    expect(s.create({ draft: draft({ id: "view-2", source: { title: "网页", url: "https://x/1" } }) }).status).toBe("pending");
  });

  it("标题 / 正文 / id / 大小校验", () => {
    const s = store();
    expect(() => s.create({ draft: draft({ id: "../evil" }) })).toThrow(/knowledge_proposal_invalid_id/);
    expect(() => s.create({ draft: draft({ title: " " }) })).toThrow(/knowledge_proposal_invalid/);
    expect(() => s.create({ draft: draft({ body: "" }) })).toThrow(/knowledge_proposal_invalid/);
    expect(() => s.create({ draft: draft({ body: "x".repeat(512 * 1024 + 1) }) })).toThrow(/knowledge_proposal_too_large/);
  });

  it("拒绝提案只改状态，不写笔记", () => {
    const s = store();
    const p = s.create({ draft: draft() });
    const rejected = s.reject(p.id, "证据不足");
    expect(rejected.status).toBe("rejected");
    expect(rejected.decisionNote).toBe("证据不足");
    expect(() => s.approve(p.id, { noteId: "view-600519" })).toThrow(/knowledge_proposal_not_pending/);
    expect(existsSync(join(dir, "knowledge", "notes"))).toBe(false);
  });

  it("批准标记后可查 noteId；重复处理被拒", () => {
    const s = store();
    const p = s.create({ draft: draft() });
    const approved = s.approve(p.id, { noteId: p.draft.id, note: "核对无误" });
    expect(approved.status).toBe("approved");
    expect(approved.noteId).toBe("view-600519");
    expect(() => s.approve(p.id, { noteId: "x" })).toThrow(/knowledge_proposal_not_pending/);
    expect(() => s.reject(p.id)).toThrow(/knowledge_proposal_not_pending/);
    expect(s.counts()).toEqual({ pending: 0, approved: 1, rejected: 0 });
  });

  it("持久化：重建 store 后提案还在；未知 id 报 not_found", () => {
    const s = store();
    const p = s.create({ draft: draft() });
    const reopened = store();
    expect(reopened.get(p.id)?.draft.title).toBe("贵州茅台：渠道库存回落");
    expect(() => reopened.reject("prop-nope")).toThrow(/knowledge_proposal_not_found/);
  });

  it("normalizeProposalDraft 丢弃非法字段并按默认值收敛", () => {
    const normalized = normalizeProposalDraft({
      id: "n1",
      title: " T ",
      kind: "not-a-kind",
      body: "b",
      entities: [{ kind: "instrument", id: "600519.SH" }, { kind: "x", id: "" }],
      links: [{ kind: "supports", to: "n2" }, { kind: "bad", to: "" }],
      tags: [" a ", ""],
      source: { title: " S ", page: 3 },
    });
    expect(normalized.kind).toBe("view");
    expect(normalized.entities).toHaveLength(1);
    expect(normalized.links).toEqual([{ kind: "supports", to: "n2", target: undefined, note: undefined }]);
    expect(normalized.tags).toEqual(["a"]);
    expect(normalized.source).toEqual({ title: "S", page: 3, table: undefined, url: undefined });
  });
});
