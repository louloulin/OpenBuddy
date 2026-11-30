import { useState, type ComponentProps, type ReactNode } from "react";
import type { FinanceCard, FinanceCardKind, FinanceTone } from "@openbuddy/chat-core/finance-card";
import type { ExtensionPackagePreview } from "@openbuddy/protocol/extensions";
import { AppInstallConfirm } from "@/features/apps";
import { AppRecommendCard, FinanceDataCards } from "@/features/chat";
import "./ob.css";

/**
 * AI2UI `ob:` 命名组件适配层 (20261128-ui §8 M2-7)。
 *
 * 把现有硬编码卡片注册成 AI2UI 组件：只做 props → 现有组件的映射，不复制业务逻辑。
 * `Ai2uiSurfaceView` 的 `extensions` 可直接传入 `createObExtensions(options)`。
 *
 * 过渡期：TurnView 仍直接渲染这些卡片；chat-turn 删除硬编码分支后，卡片统一由
 * AI2UI surface 走 `ob:` 适配层。
 */
export interface ObExtensionOptions {
  onInsertPrompt?: (text: string) => void;
  onToast?: (message: string) => void;
  onInstallConfirm?: (preview: ExtensionPackagePreview) => void;
  onInstallCancel?: (preview: ExtensionPackagePreview) => void;
  onOpenPath?: (path: string) => void;
  onFilePick?: (paths: string[]) => void;
  onEmailSend?: (draft: { to: string; subject: string; body: string }) => void;
}

type Props = Record<string, unknown>;
type Recommendation = ComponentProps<typeof AppRecommendCard>["rec"];

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : fallback;
const num = (value: unknown, fallback = 0): number => {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const obj = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const CARD_KINDS: FinanceCardKind[] = ["quote", "valuation", "risk", "data"];
const CARD_TONES: FinanceTone[] = ["up", "down", "flat"];

/** props → FinanceCard（FinanceDataCards 的数据形状）。 */
export function financeCardFromProps(props: Props): FinanceCard {
  const kind = CARD_KINDS.includes(str(props.kind) as FinanceCardKind) ? (str(props.kind) as FinanceCardKind) : "data";
  const rows = arr(props.rows).map(obj).map((row) => {
    const tone = str(row.tone) as FinanceTone;
    return {
      key: str(row.key, str(row.label)),
      label: str(row.label, str(row.key)),
      value: str(row.value),
      ...(CARD_TONES.includes(tone) ? { tone } : {}),
    };
  });
  const rawTable = obj(props.table);
  const tableRows = arr(rawTable.rows).map((row) => arr(row).map((cell) => str(cell)));
  const table = rawTable.columns !== undefined
    ? { columns: arr(rawTable.columns).map((column) => str(column)), rows: tableRows, total: num(rawTable.total, tableRows.length) }
    : undefined;
  return {
    toolCallId: str(props.toolCallId, "ob-finance"),
    toolName: str(props.toolName, "ob:FinanceQuote"),
    kind,
    title: str(props.title, "数据"),
    asOf: str(props.asOf),
    source: str(props.source),
    ...(str(props.freshness) ? { freshness: str(props.freshness) } : {}),
    rows,
    ...(table ? { table } : {}),
  };
}

function FinanceQuoteView({ props, options }: { props: Props; options: ObExtensionOptions }) {
  const list = arr(props.cards);
  const cards = (list.length ? list.map(obj) : [props]).map(financeCardFromProps);
  return <FinanceDataCards cards={cards} onInsertPrompt={options.onInsertPrompt} onToast={options.onToast} />;
}

/** props → AppRecommendCard 的推荐数据。 */
export function recommendationFromProps(props: Props): Recommendation {
  const scene = obj(props.scene);
  return {
    appId: str(props.appId, str(props.id, "ob-app")),
    name: str(props.name, "应用"),
    ...(str(props.tagline) ? { tagline: str(props.tagline) } : {}),
    ...(str(props.packageSource) ? { packageSource: str(props.packageSource) } : {}),
    enabled: props.enabled !== false,
    matched: arr(props.matched).map((item) => str(item)).filter(Boolean),
    ...(str(scene.name) ? { scene: { name: str(scene.name), prompt: str(scene.prompt) } } : {}),
  };
}

function AppRecommendView({ props, options }: { props: Props; options: ObExtensionOptions }) {
  return <AppRecommendCard rec={recommendationFromProps(props)} onInsertPrompt={options.onInsertPrompt} onToast={options.onToast} />;
}

/** props → AppInstallConfirm 的预演数据；缺字段时补空数组，卡片不会崩。 */
export function previewFromProps(props: Props): ExtensionPackagePreview {
  const raw = props.preview && typeof props.preview === "object" ? obj(props.preview) : props;
  const rawApp = obj(raw.app);
  const policy = obj(rawApp.toolPolicy);
  const readonly = arr(policy.readonly).map((item) => str(item)).filter(Boolean);
  const deny = arr(policy.deny).map((item) => str(item)).filter(Boolean);
  const app = str(rawApp.name)
    ? {
        name: str(rawApp.name),
        ...(str(rawApp.version) ? { version: str(rawApp.version) } : {}),
        kind: str(rawApp.kind),
        ...(str(rawApp.tagline) ? { tagline: str(rawApp.tagline) } : {}),
        ...(str(rawApp.category) ? { category: str(rawApp.category) } : {}),
        ...(readonly.length || deny.length ? { toolPolicy: { ...(readonly.length ? { readonly } : {}), ...(deny.length ? { deny } : {}) } } : {}),
        scenes: num(rawApp.scenes, 0),
      }
    : undefined;
  return {
    source: str(raw.source, str(props.source, "ob:AppInstall")),
    extensions: arr(raw.extensions).map(obj).map((entry) => ({
      path: str(entry.path),
      tools: arr(entry.tools).map((item) => str(item)),
      commands: arr(entry.commands).map((item) => str(item)),
      shortcuts: arr(entry.shortcuts).map((item) => str(item)),
      error: str(entry.error) || null,
    })),
    skills: arr(raw.skills).map((item) => str(item)).filter(Boolean),
    prompts: arr(raw.prompts).map((item) => str(item)).filter(Boolean),
    failures: arr(raw.failures).map(obj).map((failure) => ({ source: str(failure.source), message: str(failure.message) })),
    ...(app ? { app } : {}),
  };
}

function AppInstallView({ props, options }: { props: Props; options: ObExtensionOptions }) {
  const preview = previewFromProps(props);
  return (
    <AppInstallConfirm
      preview={preview}
      busy={props.busy === true}
      onConfirm={() => options.onInstallConfirm?.(preview)}
      onCancel={() => options.onInstallCancel?.(preview)}
    />
  );
}

export interface FileRefItem {
  path: string;
  label: string;
}

/** props.files: string[] | { path, label? }[] → 统一列表。 */
export function fileRefItems(props: Props): FileRefItem[] {
  return arr(props.files)
    .map((item) => {
      if (typeof item === "string") return { path: item, label: item.split(/[\\/]/).pop() || item };
      const value = obj(item);
      const path = str(value.path);
      return { path, label: str(value.label) || path.split(/[\\/]/).pop() || path };
    })
    .filter((item) => item.path);
}

function initialPicked(props: Props): string[] {
  if (typeof props.selected === "string") return props.selected ? [props.selected] : [];
  return arr(props.selected).map((item) => str(item)).filter(Boolean);
}

/** ob:FileRef：工作区文件列表 + 单选/多选，选中后经 onFilePick 回传（数据由 surface props 提供）。 */
function FileRefView({ props, options }: { props: Props; options: ObExtensionOptions }) {
  const files = fileRefItems(props);
  const multiple = props.multiple === true;
  const [picked, setPicked] = useState<string[]>(() => initialPicked(props));
  if (!files.length) {
    return <div className="ob-file-ref ob-file-ref--empty" data-ob-file-ref="">没有可选文件</div>;
  }
  const toggle = (path: string) => {
    if (!multiple) {
      setPicked([path]);
      options.onFilePick?.([path]);
      return;
    }
    setPicked((current) => (current.includes(path) ? current.filter((item) => item !== path) : [...current, path]));
  };
  return (
    <div className="ob-file-ref" data-ob-file-ref="" role="group" aria-label={str(props.label, "选择文件")}>
      <ul className="ob-file-ref__list">
        {files.map((file) => (
          <li key={file.path} className={"ob-file-ref__item" + (picked.includes(file.path) ? " is-picked" : "")}>
            <label className="ob-file-ref__row">
              <input
                type={multiple ? "checkbox" : "radio"}
                name={multiple ? undefined : "ob-file-ref"}
                checked={picked.includes(file.path)}
                onChange={() => toggle(file.path)}
              />
              <span className="ob-file-ref__name" title={file.path}>{file.label}</span>
            </label>
          </li>
        ))}
      </ul>
      {multiple && (
        <button
          type="button"
          className="ob-file-ref__confirm"
          disabled={!picked.length || !options.onFilePick}
          onClick={() => options.onFilePick?.(picked)}
        >选择 {picked.length} 个文件</button>
      )}
    </div>
  );
}

export interface EmailDraftValue {
  to: string;
  subject: string;
  body: string;
}

/** ob:EmailDraft：可编辑的收件人 / 主题 / 正文；提供 onEmailSend 时才出现发送按钮。 */
function EmailDraftView({ props, options }: { props: Props; options: ObExtensionOptions }) {
  const [to, setTo] = useState(() => str(props.to));
  const [subject, setSubject] = useState(() => str(props.subject));
  const [body, setBody] = useState(() => str(props.body));
  return (
    <div className="ob-email-draft" data-ob-email-draft="" role="group" aria-label={str(props.label, "邮件草稿")}>
      <label className="ob-email-draft__field">
        <span>收件人</span>
        <input aria-label="收件人" value={to} onChange={(event) => setTo(event.target.value)} placeholder="name@example.com" />
      </label>
      <label className="ob-email-draft__field">
        <span>主题</span>
        <input aria-label="主题" value={subject} onChange={(event) => setSubject(event.target.value)} />
      </label>
      <label className="ob-email-draft__field">
        <span>正文</span>
        <textarea aria-label="正文" rows={num(props.rows, 5)} value={body} onChange={(event) => setBody(event.target.value)} />
      </label>
      {options.onEmailSend && (
        <div className="ob-email-draft__actions">
          <button
            type="button"
            className="ob-email-draft__send"
            disabled={!to.trim() || !subject.trim()}
            onClick={() => options.onEmailSend?.({ to: to.trim(), subject: subject.trim(), body })}
          >发送草稿</button>
        </div>
      )}
    </div>
  );
}

/** 注册表：直接传给 `Ai2uiSurfaceView` 的 `extensions`。 */
export function createObExtensions(options: ObExtensionOptions = {}): Record<string, (props: Props) => ReactNode> {
  return {
    "ob:FinanceQuote": (props) => <FinanceQuoteView props={props} options={options} />,
    "ob:AppRecommend": (props) => <AppRecommendView props={props} options={options} />,
    "ob:AppInstall": (props) => <AppInstallView props={props} options={options} />,
    "ob:FileRef": (props) => <FileRefView props={props} options={options} />,
    "ob:EmailDraft": (props) => <EmailDraftView props={props} options={options} />,
  };
}
