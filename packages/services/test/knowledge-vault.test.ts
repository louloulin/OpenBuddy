/**
 * 资料舱（20261206 KB-4）：原始资料隔离 + 版本化快照 + diff / 刷新。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KnowledgeVault, unifiedDiff } from "../src/knowledge/vault";
import type { Settings } from "../src/settings/settings";

let dir = "";
const settings = () => ({ dir } as unknown as Settings);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ob-kb4-vault-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("资料舱", () => {
  it("导入文本 → v1 落盘（原始资料不在 notes/ 下）", () => {
    const vault = new KnowledgeVault(settings());
    const result = vault.import({ title: "茅台年报", content: "渠道库存降至 1.5 个月。" });
    expect(result.created).toBe(true);
    expect(result.version).toBe(1);
    expect(result.source.latestVersion).toBe(1);
    expect(result.source.versionCount).toBe(1);
    expect(result.source.untrusted).toBe(true);
    const dirPath = join(dir, "knowledge", "vault", result.source.id);
    expect(existsSync(join(dirPath, "source.json"))).toBe(true);
    expect(readFileSync(join(dirPath, "v1.txt"), "utf8")).toContain("渠道库存");
    expect(existsSync(join(dir, "knowledge", "notes"))).toBe(false);
  });

  it("内容未变化不制造空版本", () => {
    const vault = new KnowledgeVault(settings());
    const first = vault.import({ title: "纪要", content: "同一份内容" });
    const again = vault.import({ title: "纪要", content: "同一份内容" });
    expect(again.created).toBe(false);
    expect(again.version).toBe(1);
    expect(vault.get(first.source.id)?.versions).toHaveLength(1);
  });

  it("同一文件按路径认身份：内容变化产生 v2 并可 diff", () => {
    const vault = new KnowledgeVault(settings());
    const file = { kind: "file" as const, ref: "/tmp/report.md" };
    const v1 = vault.import({ title: "report.md", content: "line a\nline b", origin: file });
    const v2 = vault.import({ title: "report.md", content: "line a\nline c", origin: file });
    expect(v2.source.id).toBe(v1.source.id);
    expect(v2.created).toBe(true);
    expect(v2.version).toBe(2);
    const diff = vault.diff(v1.source.id);
    expect(diff).toContain("-line b");
    expect(diff).toContain("+line c");
    expect(diff).toContain("-1,2");
  });

  it("文本修订通过 sourceId 追加版本，版本历史按序返回", () => {
    const vault = new KnowledgeVault(settings());
    const v1 = vault.import({ title: "T", content: "第一版" });
    const v2 = vault.import({ title: "T", content: "第二版", sourceId: v1.source.id });
    expect(v2.version).toBe(2);
    const detail = vault.get(v1.source.id)!;
    expect(detail.versions.map((v) => v.version)).toEqual([1, 2]);
    expect(vault.readContent(v1.source.id, 1)).toBe("第一版");
    expect(vault.readContent(v1.source.id, 2)).toBe("第二版");
    expect(vault.readContent(v1.source.id)).toBe("第二版");
  });

  it("非法 id / 不存在 / 过大内容被拒", () => {
    const vault = new KnowledgeVault(settings());
    expect(vault.get("../../etc/passwd")).toBeNull();
    expect(() => vault.readContent("../x")).toThrow(/knowledge_vault_invalid_id/);
    expect(() => vault.import({ title: "x", content: "y", sourceId: "src-nope" })).toThrow(/knowledge_vault_not_found/);
    expect(() => vault.import({ title: "big", content: "x".repeat(2 * 1024 * 1024 + 1) })).toThrow(/too_large/);
  });

  it("删除资料会连版本一起删除；统计正确", () => {
    const vault = new KnowledgeVault(settings());
    const a = vault.import({ title: "A", content: "a" });
    vault.import({ title: "A", content: "a2", sourceId: a.source.id });
    const b = vault.import({ title: "B", content: "b" });
    expect(vault.stats()).toEqual({ sources: 2, versions: 3 });
    expect(vault.remove(a.source.id)).toBe(true);
    expect(vault.get(a.source.id)).toBeNull();
    expect(vault.stats()).toEqual({ sources: 1, versions: 1 });
    expect(vault.remove(a.source.id)).toBe(false);
    expect(vault.get(b.source.id)?.title).toBe("B");
  });

  it("相同内容的资料能被识别为重复组", () => {
    const vault = new KnowledgeVault(settings());
    vault.import({ title: "A", content: "同一段" });
    vault.import({ title: "B", content: "同一段" });
    const groups = vault.duplicateGroups();
    expect(groups).toHaveLength(1);
    expect(groups[0].ids).toHaveLength(2);
  });

  it("unifiedDiff 对新增 / 删除 / 相同内容都给出合理结果", () => {
    expect(unifiedDiff("a\nb", "a\nb")).toBe("");
    expect(unifiedDiff("", "x")).toContain("+x");
    expect(unifiedDiff("x", "")).toContain("-x");
    expect(unifiedDiff("a\nb\nc", "a\nB\nc")).toContain("-b\n+B");
  });
});
