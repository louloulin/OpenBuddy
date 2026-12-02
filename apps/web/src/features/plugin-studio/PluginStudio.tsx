import { useCallback, useEffect, useMemo, useState } from "react";
import { X } from "@/shared/icons/lucide";
import {
  pluginDraftGet,
  pluginDraftRead,
  pluginDraftValidate,
  pluginDraftWrite,
  pluginDraftsList,
  type PluginDraftValidation,
  type PluginStudioDraft,
  type PluginStudioDraftSummary,
} from "@openbuddy/client/api/discover";
import { appConfirm } from "@/shared/ui/AppDialog";
import "./plugin-studio.css";

const MANIFEST = ".openbuddy-plugin/plugin.json";

/** 解析 Markdown 开头的 front matter（只取 `key: value` 行，用于预览与表单）。 */
export function splitFrontMatter(text: string): { meta: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (kv) meta[kv[1]!] = kv[2]!.replace(/^["']|["']$/g, "");
  }
  return { meta, body: text.slice(m[0].length) };
}

/** 把 front matter 的一个键改成新值（没有就追加）。 */
export function setFrontMatter(text: string, key: string, value: string): string {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const line = `${key}: ${value}`;
  if (!m) return `---\n${line}\n---\n${text}`;
  const lines = m[1]!.split(/\r?\n/);
  const i = lines.findIndex((l) => l.startsWith(`${key}:`));
  if (i >= 0) lines[i] = line;
  else lines.push(line);
  return `---\n${lines.join("\n")}\n---${text.slice(m[0].length)}`;
}

/** 文件类型的中文名（树里的分组提示）。 */
function kindLabel(path: string): string {
  if (path === MANIFEST) return "清单";
  if (path.startsWith("skills/")) return "技能";
  if (path.startsWith("agents/")) return "专家";
  if (path.startsWith("commands/")) return "命令";
  if (path.startsWith("hooks/")) return "钩子";
  if (path.endsWith(".mcp.json") || path.startsWith(".mcp")) return "连接器";
  return "";
}

function ManifestForm({ content, onChange }: { content: string; onChange: (next: string) => void }) {
  let data: Record<string, unknown> | null = null;
  try {
    data = JSON.parse(content) as Record<string, unknown>;
  } catch {
    data = null;
  }
  if (!data) return <p className="ps-form__hint">清单不是有效的 JSON，请在下方编辑器里修正。</p>;
  const field = (key: "name" | "version" | "description", label: string) => (
    <label className="ps-form__row">
      <span>{label}</span>
      <input
        value={typeof data![key] === "string" ? (data![key] as string) : ""}
        onChange={(e) => onChange(JSON.stringify({ ...data, [key]: e.target.value }, null, 2) + "\n")}
      />
    </label>
  );
  return (
    <div className="ps-form">
      {field("name", "名称")}
      {field("version", "版本")}
      {field("description", "简介")}
    </div>
  );
}

function MarkdownForm({ content, onChange }: { content: string; onChange: (next: string) => void }) {
  const { meta } = splitFrontMatter(content);
  const field = (key: string, label: string) => (
    <label className="ps-form__row">
      <span>{label}</span>
      <input value={meta[key] ?? ""} onChange={(e) => onChange(setFrontMatter(content, key, e.target.value))} />
    </label>
  );
  return (
    <div className="ps-form">
      {field("name", "名称")}
      {field("description", "什么时候用")}
    </div>
  );
}

function Preview({ path, content }: { path: string; content: string }) {
  if (path.endsWith(".md")) {
    const { meta, body } = splitFrontMatter(content);
    return (
      <div className="ps-preview__md">
        {meta.name && <h3>{meta.name}</h3>}
        {meta.description && <p className="ps-preview__desc">{meta.description}</p>}
        <pre>{body.trim()}</pre>
      </div>
    );
  }
  if (path.endsWith(".json")) {
    try {
      return <pre>{JSON.stringify(JSON.parse(content), null, 2)}</pre>;
    } catch (error) {
      return <p className="ps-preview__error">JSON 无法解析：{String((error as Error).message)}</p>;
    }
  }
  return <pre>{content}</pre>;
}

function CheckBar({ result, busy, onCheck }: { result: PluginDraftValidation | null; busy: boolean; onCheck: () => void }) {
  const blocks = result?.findings.filter((f) => f.severity === "block") ?? [];
  const warns = [...(result?.warnings ?? []), ...(result?.findings.filter((f) => f.severity === "warn").map((f) => ({ file: f.file, message: `${f.rule}（第 ${f.line} 行）` })) ?? [])];
  return (
    <div className="ps-check" role="status">
      <button type="button" className="ps-btn" disabled={busy} onClick={onCheck}>
        {busy ? "检查中…" : "检查"}
      </button>
      {!result && <span className="ps-check__idle">保存后点「检查」，确认能否安装。</span>}
      {result && (
        <div className="ps-check__list">
          <span className={result.ok && !blocks.length ? "ps-check__ok" : "ps-check__bad"}>
            {result.ok && !blocks.length ? "检查通过，可以安装" : `有 ${result.errors.length + blocks.length} 个问题需要处理`}
          </span>
          {result.needsTrust && <span className="ps-check__warn">含可执行内容，安装时需要你确认信任</span>}
          {result.errors.map((e, i) => (
            <span key={`e${i}`} className="ps-check__bad">{e.file ? `${e.file}：` : ""}{e.message}</span>
          ))}
          {blocks.map((f, i) => (
            <span key={`b${i}`} className="ps-check__bad">{f.file}：{f.rule}（第 {f.line} 行）</span>
          ))}
          {warns.map((w, i) => (
            <span key={`w${i}`} className="ps-check__warn">{w.file ? `${w.file}：` : ""}{w.message}</span>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * 插件工作室 (20261130-buddy B2-6)：左侧草稿与文件树，中间表单 + 编辑器，右侧预览，底部检查栏。
 * 只读写 `<appData>/plugins/drafts/` 下的草稿；越界路径由宿主拒绝。
 */
export function PluginStudio({ initialDraft, onClose }: { initialDraft?: string; onClose: () => void }) {
  const [drafts, setDrafts] = useState<PluginStudioDraftSummary[]>([]);
  const [draft, setDraft] = useState<PluginStudioDraft | null>(null);
  const [file, setFile] = useState<string | null>(null);
  const [saved, setSaved] = useState("");
  const [text, setText] = useState("");
  const [binary, setBinary] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [check, setCheck] = useState<PluginDraftValidation | null>(null);
  const [checking, setChecking] = useState(false);
  const dirty = text !== saved;

  const openDraft = useCallback(async (id: string) => {
    try {
      const next = await pluginDraftGet(id);
      setDraft(next);
      setCheck(null);
      setError(null);
      const first = next.files.find((f) => f.path === MANIFEST) ?? next.files.find((f) => f.kind === "file");
      setFile(first?.path ?? null);
    } catch (err) {
      setError(`打不开这个草稿：${(err as Error).message}`);
    }
  }, []);

  useEffect(() => {
    void pluginDraftsList()
      .then((list) => {
        setDrafts(list);
        const target = initialDraft ?? list[0]?.id;
        if (target) void openDraft(target);
      })
      .catch((err) => setError(`读取草稿列表失败：${(err as Error).message}`));
  }, [initialDraft, openDraft]);

  useEffect(() => {
    if (!draft || !file) return;
    let alive = true;
    void pluginDraftRead(draft.id, file)
      .then((f) => {
        if (!alive) return;
        setBinary(f.binary);
        setSaved(f.content);
        setText(f.content);
      })
      .catch((err) => alive && setError(`读取文件失败：${(err as Error).message}`));
    return () => {
      alive = false;
    };
  }, [draft, file]);

  const save = useCallback(async () => {
    if (!draft || !file || binary) return;
    try {
      await pluginDraftWrite(draft.id, file, text);
      setSaved(text);
      setError(null);
    } catch (err) {
      setError(`保存失败：${(err as Error).message}`);
    }
  }, [draft, file, text, binary]);

  const runCheck = useCallback(async () => {
    if (!draft) return;
    setChecking(true);
    try {
      if (dirty) await save();
      setCheck(await pluginDraftValidate(draft.id));
    } catch (err) {
      setError(`检查失败：${(err as Error).message}`);
    } finally {
      setChecking(false);
    }
  }, [draft, dirty, save]);

  const guard = useCallback(async (next: () => void) => {
    if (dirty && !(await appConfirm({ title: "放弃未保存的修改？", message: "当前文件有修改还没保存。", confirmLabel: "放弃", danger: true }))) return;
    next();
  }, [dirty]);

  const files = useMemo(() => (draft?.files ?? []).filter((f) => f.kind !== "dir"), [draft]);

  return (
    <div className="ps-overlay" role="dialog" aria-modal="true" aria-label="插件工作室">
      <div className="ps-shell">
        <header className="ps-head">
          <strong>插件工作室</strong>
          {draft && <span className="ps-head__name">{draft.name}{draft.version ? ` · ${draft.version}` : ""}</span>}
          <span className="ps-head__spacer" />
          <button type="button" className="ps-btn" disabled={!dirty || binary} onClick={() => void save()}>保存</button>
          <button type="button" className="ps-icon" aria-label="关闭" onClick={() => void guard(onClose)}>
            <X size={16} />
          </button>
        </header>
        {error && <div className="ps-error">{error}</div>}
        <div className="ps-body">
          <aside className="ps-tree" aria-label="文件">
            <select
              className="ps-tree__drafts"
              aria-label="草稿"
              value={draft?.id ?? ""}
              onChange={(e) => {
                const id = e.target.value;
                void guard(() => void openDraft(id));
              }}
            >
              {!drafts.length && <option value="">还没有草稿</option>}
              {drafts.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
            <ul>
              {files.map((f) => (
                <li key={f.path}>
                  <button
                    type="button"
                    className={f.path === file ? "ps-tree__item is-active" : "ps-tree__item"}
                    disabled={f.kind === "symlink"}
                    onClick={() => void guard(() => setFile(f.path))}
                    title={f.path}
                  >
                    <span className="ps-tree__path">{f.path}</span>
                    {kindLabel(f.path) && <span className="ps-tree__tag">{kindLabel(f.path)}</span>}
                  </button>
                </li>
              ))}
            </ul>
          </aside>
          <section className="ps-edit" aria-label="编辑">
            {file && !binary && file === MANIFEST && <ManifestForm content={text} onChange={setText} />}
            {file && !binary && file.endsWith(".md") && <MarkdownForm content={text} onChange={setText} />}
            {binary ? (
              <p className="ps-form__hint">这是二进制文件，工作室里不能编辑。</p>
            ) : (
              <textarea
                className="ps-editor"
                aria-label="文件内容"
                spellCheck={false}
                value={text}
                disabled={!file}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "s") {
                    e.preventDefault();
                    void save();
                  }
                }}
              />
            )}
          </section>
          <section className="ps-preview" aria-label="预览">
            {file && !binary ? <Preview path={file} content={text} /> : <p className="ps-form__hint">选择左侧文件查看预览。</p>}
          </section>
        </div>
        <CheckBar result={check} busy={checking || !draft} onCheck={() => void runCheck()} />
      </div>
    </div>
  );
}
