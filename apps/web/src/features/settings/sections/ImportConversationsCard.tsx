import { useEffect, useMemo, useState } from "react";
import { Check, Download, History, RotateCcw, Upload } from "@/shared/icons/lucide";
import { invoke, open as openDialog } from "@openbuddy/client/ipc";
import { agentInit } from "@openbuddy/client/agent-client";
import { friendlyError } from "@openbuddy/chat-core/error-format";
import { Alert, Button, Input, Tag } from "@/shared/ui";
import { useExperiments } from "@/app/state/experiments-store";
import { SettingGroup, SettingRow } from "./shared";
import {
  RISK_LABEL,
  conversationRisk,
  duplicateTitles,
  loadImportHistory,
  pushImportHistory,
  sourceName,
  type ImportFormat,
  type ImportHistoryEntry,
  type ImportScan,
} from "./import-wizard";
import "./import-wizard.css";

/**
 * 外部会话导入向导 (G4-3 / 20261202-buddy C5-10)。
 *
 * 三步：选择来源 → 审阅（全选、风险提示、同名冲突）→ 结果与历史。
 * 只读源文件；每个选中的会话写成一个 `.md`（标题、来源、逐条消息），重复导入同一内容会跳过。
 * 这是**迁移资料**：导入后可以搜索、可以让 Buddy 基于它继续，不是伪造的对话历史。
 */

const FORMAT_LABEL: Record<ImportFormat, string> = {
  chatgpt: "ChatGPT 导出",
  claude: "Claude 导出",
  workbuddy: "WorkBuddy / 通用导出",
  unknown: "未知格式",
};

type Step = "source" | "review" | "done";
const STEPS: Array<{ id: Step; label: string }> = [
  { id: "source", label: "选择来源" },
  { id: "review", label: "审阅" },
  { id: "done", label: "完成" },
];

export function ImportConversationsCard({ onToast }: { onToast?: (message: string) => void }) {
  const [step, setStep] = useState<Step>("source");
  const [path, setPath] = useState("");
  const [scan, setScan] = useState<ImportScan | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ written: string[]; skipped: string[] } | null>(null);
  const [history, setHistory] = useState<ImportHistoryEntry[]>(() => loadImportHistory());
  const [pathInput, setPathInput] = useState("");
  // 实验室严格模式 (C5-11)：默认不勾选带风险的会话。
  const strictImport = useExperiments((s) => s.strictImport);

  useEffect(() => {
    setHistory(loadImportHistory());
  }, []);

  const duplicates = useMemo(() => (scan ? duplicateTitles(scan.conversations) : new Set<string>()), [scan]);
  const risky = useMemo(() => {
    if (!scan) return { large: 0, conflict: 0, unknown: 0 };
    const counts = { large: 0, conflict: 0, unknown: 0 };
    for (const conversation of scan.conversations) {
      for (const risk of conversationRisk(conversation, { format: scan.format, duplicates })) counts[risk]++;
    }
    return counts;
  }, [scan, duplicates]);
  const allSelected = !!scan && scan.conversations.length > 0 && selected.size === scan.conversations.length;

  const pick = async () => {
    const chosen = await openDialog({
      multiple: false,
      title: "选择会话导出文件（ChatGPT / Claude / WorkBuddy 的 JSON）",
      filters: [{ name: "会话导出", extensions: ["json", "jsonl"] }],
    }).catch(() => null);
    const file = Array.isArray(chosen) ? chosen[0] : chosen;
    if (file) await scanPath(file);
  };

  /** 也支持直接输入路径：某些环境没有原生文件对话框。 */
  const scanPath = async (file: string) => {
    if (!file.trim()) return;
    setBusy(true); setError(null); setScan(null); setResult(null);
    try {
      const next = await invoke<ImportScan>("data_import_scan", { path: file });
      setPath(file);
      setScan(next);
      const duplicatesForScan = duplicateTitles(next.conversations);
      const initial = strictImport
        ? next.conversations.filter((item) => conversationRisk(item, { format: next.format, duplicates: duplicatesForScan }).length === 0)
        : next.conversations;
      setSelected(new Set(initial.map((item) => item.id)));
      setStep("review");
    } catch (failure) {
      setError(`无法读取：${friendlyError(failure)}`);
      setStep("source");
    } finally {
      setBusy(false);
    }
  };

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = (next: boolean) => {
    if (!scan) return;
    setSelected(next ? new Set(scan.conversations.map((item) => item.id)) : new Set());
  };

  const apply = async () => {
    if (!path || !scan || selected.size === 0) return;
    setBusy(true); setError(null);
    try {
      const init = await agentInit();
      const imported = await invoke<{ written: string[]; skipped: string[] }>("data_import_apply", {
        path,
        ids: [...selected],
        outputDir: init.cwd,
      });
      setResult(imported);
      setHistory(pushImportHistory({
        at: new Date().toISOString(),
        format: scan.format,
        total: scan.conversations.length,
        written: imported.written.length,
        skipped: imported.skipped.length,
        sourceName: sourceName(path),
      }));
      setStep("done");
      onToast?.("导入完成");
    } catch (failure) {
      setError(`导入失败：${friendlyError(failure)}`);
    } finally {
      setBusy(false);
    }
  };

  const restart = () => {
    setStep("source");
    setScan(null);
    setResult(null);
    setSelected(new Set());
    setPath("");
    setPathInput("");
    setError(null);
  };

  return (
    <SettingGroup>
      <SettingRow
        icon={<Download size={16} />}
        title="导入外部会话"
        desc="把 WorkBuddy / ChatGPT / Claude 导出的会话转成工作区 Markdown；只读源文件，重复导入会跳过。"
      >
        <ol className="import-wizard__steps" aria-label="导入步骤">
          {STEPS.map((item, index) => {
            const active = item.id === step;
            const passed = STEPS.findIndex((s) => s.id === step) > index;
            return (
              <li
                key={item.id}
                className={"import-wizard__step" + (active ? " is-active" : "") + (passed ? " is-done" : "")}
                aria-current={active ? "step" : undefined}
              >
                <span className="import-wizard__step-index" aria-hidden="true">{passed ? "✓" : index + 1}</span>
                <span>{item.label}</span>
              </li>
            );
          })}
        </ol>

        {step === "source" && (
          <div className="import-wizard__body">
            <div className="data-card__actions">
              <Button leadingIcon={<Download size={14} />} onClick={() => void pick()} disabled={busy}>
                {busy ? "读取中…" : "选择导出文件"}
              </Button>
              <Input
                type="text"
                aria-label="会话导出文件路径"
                placeholder="或粘贴导出文件路径"
                value={pathInput}
                onChange={(event) => setPathInput(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter") void scanPath(pathInput); }}
              />
              <Button onClick={() => void scanPath(pathInput)} disabled={busy || !pathInput.trim()}>读取</Button>
            </div>
            <p className="import-wizard__hint">支持 ChatGPT、Claude 与 WorkBuddy 导出的 JSON / JSONL；源文件只读。</p>
          </div>
        )}

        {step === "review" && scan && (
          <div className="import-wizard__body">
            <div className="import-wizard__summary">
              <Tag tone="brand">{FORMAT_LABEL[scan.format]}</Tag>
              <span className="import-wizard__count">共 {scan.conversations.length} 个会话</span>
              {risky.large > 0 && <Tag tone="warning">{risky.large} 个{ RISK_LABEL.large }</Tag>}
              {risky.conflict > 0 && <Tag tone="warning">{risky.conflict} 个{RISK_LABEL.conflict}</Tag>}
              {risky.unknown > 0 && <Tag>{RISK_LABEL.unknown}</Tag>}
            </div>

            <label className="import-wizard__select-all">
              <input
                type="checkbox"
                checked={allSelected}
                onChange={(event) => toggleAll(event.target.checked)}
              />
              <span>全选（已选 {selected.size} / {scan.conversations.length}）</span>
            </label>

            <ul className="import-wizard__list" aria-label="待导入会话">
              {scan.conversations.map((conversation) => {
                const risks = conversationRisk(conversation, { format: scan.format, duplicates });
                return (
                  <li className="import-wizard__item" key={conversation.id}>
                    <label className="import-wizard__label">
                      <input
                        type="checkbox"
                        checked={selected.has(conversation.id)}
                        onChange={() => toggle(conversation.id)}
                      />
                      <span className="import-wizard__title">{conversation.title}</span>
                    </label>
                    <span className="import-wizard__meta">
                      {risks.map((risk) => <Tag key={risk} tone={risk === "unknown" ? "default" : "warning"}>{RISK_LABEL[risk]}</Tag>)}
                      <span className="data-card__hint">{conversation.messageCount} 条消息</span>
                    </span>
                  </li>
                );
              })}
            </ul>

            {error && <Alert tone="danger" title="导入失败">{error}</Alert>}

            <div className="import-wizard__footer">
              <Button variant="ghost" onClick={restart} disabled={busy}>返回</Button>
              <Button
                variant="primary"
                leadingIcon={<Upload size={14} />}
                onClick={() => void apply()}
                loading={busy}
                disabled={selected.size === 0}
              >
                {busy ? "导入中…" : `导入 ${selected.size} 个会话`}
              </Button>
            </div>
          </div>
        )}

        {step === "done" && result && (
          <div className="import-wizard__body">
            <Alert tone="success" title="导入完成">
              已导入 {result.written.length} 个会话到工作区
              {result.skipped.length ? `，${result.skipped.length} 个已存在跳过` : ""}。
            </Alert>
            {result.skipped.length > 0 && (
              <ul className="import-wizard__skipped" aria-label="跳过的会话">
                {result.skipped.slice(0, 8).map((name) => <li key={name}>{name}</li>)}
              </ul>
            )}
            <div className="import-wizard__footer">
              <Button variant="ghost" leadingIcon={<RotateCcw size={14} />} onClick={restart}>再导入一个</Button>
              <Button leadingIcon={<Check size={14} />} onClick={restart}>完成</Button>
            </div>
          </div>
        )}

        {step === "source" && error && <Alert tone="danger" title="无法读取">{error}</Alert>}

        {history.length > 0 && step !== "done" && (
          <div className="import-wizard__history">
            <div className="import-wizard__history-title"><History size={14} /> 最近导入</div>
            <ul>
              {history.map((entry) => (
                <li key={`${entry.at}-${entry.sourceName}`}>
                  <span className="import-wizard__history-source">{entry.sourceName}</span>
                  <span className="data-card__hint">
                    {new Date(entry.at).toLocaleString("zh-CN", { hour12: false })} · {FORMAT_LABEL[entry.format]} · 写入 {entry.written}/{entry.total}
                    {entry.skipped ? ` · 跳过 ${entry.skipped}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </SettingRow>
    </SettingGroup>
  );
}
