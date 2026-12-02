/**
 * 插件开发者面板（20261202-plugin-dev，对标 lumos 的 PluginDeveloperPanel + NewPluginDialog）。
 *
 * 复用已有的 PluginCreator.scaffold / validate：从模板在 `<appData>/plugins/drafts/` 生成草稿，
 * 列出草稿、逐个校验并展示 errors / warnings，可打开目录。只写草稿目录，沿用服务端的
 * id 校验、`..`/绝对路径/符号链接拒绝与单文件大小上限。
 */
import { useCallback, useEffect, useState } from "react";
import { AddCircleIcon, ChatBubbleIcon, PluginsIcon, RefreshCwIcon } from "@openbuddy/ui/icon/icons/index";
import { openPath } from "@openbuddy/client/api/files";
import {
  pluginDraftCreate,
  pluginDraftValidate,
  pluginDraftsList,
  type PluginDraftValidation,
  type PluginStudioDraftSummary,
  type PluginStudioTemplate,
} from "@openbuddy/client/api/discover";
import { CREATE_PLUGIN_PROMPT, startCreateByChat } from "../shared/create-by-chat";
import { PLUGIN_TEMPLATE_OPTIONS } from "./plugin-templates";
import "./plugins.css";

const TEMPLATES = PLUGIN_TEMPLATE_OPTIONS.map((t) => ({ id: t.id as PluginStudioTemplate, name: t.name }));
const errText = (e: unknown) => String(e).replace(/^Error:\s*/, "");

interface Props {
  onToast?: (message: string) => void;
  onGoHome?: () => void;
}

export function PluginDeveloperPanel({ onToast, onGoHome }: Props) {
  const [drafts, setDrafts] = useState<PluginStudioDraftSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [name, setName] = useState("");
  const [template, setTemplate] = useState<PluginStudioTemplate>("skill");
  const [description, setDescription] = useState("");
  const [creating, setCreating] = useState(false);
  const [validation, setValidation] = useState<{ target: string; result: PluginDraftValidation } | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setDrafts(await pluginDraftsList());
    } catch (e) {
      onToast?.(`读取草稿失败：${errText(e)}`);
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => { void reload(); }, [reload]);

  const create = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      onToast?.("请先填写插件名");
      return;
    }
    setCreating(true);
    try {
      const draft = await pluginDraftCreate({
        name: trimmed,
        template,
        ...(description.trim() ? { description: description.trim() } : {}),
      });
      onToast?.(`已创建草稿：${draft.id}`);
      setName("");
      setDescription("");
      await reload();
    } catch (e) {
      onToast?.(`创建失败：${errText(e)}`);
    } finally {
      setCreating(false);
    }
  };

  const validate = async (draft: PluginStudioDraftSummary) => {
    try {
      setValidation({ target: draft.id, result: await pluginDraftValidate(draft.id) });
    } catch (e) {
      onToast?.(`校验失败：${errText(e)}`);
    }
  };

  const openDir = (draft: PluginStudioDraftSummary) => {
    void openPath(draft.path).catch((e) => onToast?.(`无法打开目录：${errText(e)}`));
  };

  return (
    <section className="pl-dev" aria-label="插件开发">
      <header className="pl-dev-head">
        <div className="pl-dev-head-text">
          <h3 className="pl-section-title">插件开发</h3>
          <p className="pl-muted">从模板生成草稿，校验后安装。草稿放在应用数据目录的 plugins/drafts，不会自动安装。</p>
        </div>
        <div className="pl-actions">
          <button type="button" className="um-btn um-btn--grey" onClick={() => startCreateByChat(CREATE_PLUGIN_PROMPT, onGoHome)}>
            <ChatBubbleIcon size="sm" /> 用对话创建
          </button>
          <button type="button" className="um-btn um-btn--grey" onClick={() => void reload()} disabled={loading} aria-label="刷新草稿">
            <RefreshCwIcon size="sm" />
          </button>
        </div>
      </header>

      <div className="pl-dev-form" role="group" aria-label="新建草稿">
        <input
          className="pl-dev-input"
          aria-label="插件名"
          placeholder="插件名，例如 meeting-notes"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void create(); }}
        />
        <select className="pl-dev-select" aria-label="模板" value={template} onChange={(e) => setTemplate(e.target.value as PluginStudioTemplate)}>
          {TEMPLATES.map((t) => <option key={t.id} value={t.id}>{t.name}（{t.id}）</option>)}
        </select>
        <input
          className="pl-dev-input pl-dev-input--desc"
          aria-label="描述"
          placeholder="一句话描述（可选）"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
        <button type="button" className="um-btn" onClick={() => void create()} disabled={creating || !name.trim()}>
          <AddCircleIcon size="sm" /> {creating ? "创建中…" : "创建草稿"}
        </button>
      </div>

      {drafts.length === 0 ? (
        <p className="pl-muted">{loading ? "正在读取草稿…" : "还没有草稿。用上面的表单创建一个，或用「用对话创建」。"}</p>
      ) : (
        <ul className="pl-items" aria-label="草稿列表">
          {drafts.map((draft) => (
            <li key={draft.id} className="pl-item pl-dev-draft">
              <span className="pl-row-icon"><PluginsIcon size="md" /></span>
              <span className="pl-dev-draft-main">
                <span className="pl-dev-draft-name">
                  {draft.name}
                  {draft.version && <span className="pl-tag">v{draft.version}</span>}
                </span>
                <span className="pl-muted pl-dev-draft-path">{draft.path}</span>
              </span>
              <button type="button" className="um-btn um-btn--grey" onClick={() => void validate(draft)}>校验</button>
              <button type="button" className="um-btn um-btn--grey" onClick={() => openDir(draft)}>打开位置</button>
            </li>
          ))}
        </ul>
      )}

      {validation && <ValidationPanel target={validation.target} result={validation.result} onClose={() => setValidation(null)} />}
    </section>
  );
}

function ValidationPanel({ target, result, onClose }: { target: string; result: PluginDraftValidation; onClose: () => void }) {
  const issues = [
    ...result.errors.map((issue) => ({ severity: "error" as const, ...issue })),
    ...result.warnings.map((issue) => ({ severity: "warning" as const, ...issue })),
  ];
  return (
    <section className="pl-dev-validation" aria-label="校验结果">
      <header className="pl-dev-validation-head">
        <div className="pl-dev-head-text">
          <span className="pl-section-title">校验结果</span>
          <span className="pl-muted pl-dev-draft-path">{target}</span>
        </div>
        <div className="pl-actions">
          <span className={`pl-tag ${result.ok ? "pl-tag--ok" : "pl-tag--danger"}`}>{result.ok ? "通过" : "未通过"}</span>
          <button type="button" className="um-btn um-btn--grey" onClick={onClose}>关闭</button>
        </div>
      </header>
      {issues.length === 0 ? (
        <p className="pl-muted">没有发现问题。</p>
      ) : (
        <ul className="pl-items">
          {issues.map((issue, i) => (
            <li key={`${issue.file ?? ""}:${i}`} className="pl-item">
              <span className={`pl-tag ${issue.severity === "error" ? "pl-tag--danger" : "pl-tag--warn"}`}>{issue.severity === "error" ? "错误" : "警告"}</span>
              <span className="pl-dev-issue-msg">{issue.message}</span>
              {issue.file && <span className="pl-muted pl-dev-draft-path">{issue.file}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
