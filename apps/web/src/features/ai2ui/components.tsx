import { useState, type ReactNode } from "react";
import { Markdown } from "@openbuddy/markdown";
import type { Ai2uiComponent } from "@openbuddy/protocol/ai2ui";
import { getDataModelPath, isBinding, resolveProps } from "@openbuddy/chat-core/ai2ui/model";
import { Chart, chartValuesOf } from "./chart/Chart";

/**
 * AI2UI 组件注册表（20261128-ui §8.5 M2-3）。每个白名单组件都是无状态渲染，
 * 输入控件通过 `ctx.setValue` 写回 dataModel；按钮通过 `ctx.action` 回传动作。
 * `ob:` 组件由调用方通过 `ctx.extensions` 注入（FinanceQuote / AppRecommend …）。
 */
export interface Ai2uiActionInput {
  component: Ai2uiComponent;
  name: string;
  kind: "submit" | "tool" | "local";
  payload?: unknown;
}

export interface Ai2uiRenderContext {
  model: Record<string, unknown>;
  readonly: boolean;
  setValue: (pointer: string, value: unknown) => void;
  action: (input: Ai2uiActionInput) => void;
  extensions?: Record<string, (props: Record<string, unknown>) => ReactNode>;
}

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : fallback;

const num = (value: unknown, fallback = 0): number => {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const obj = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

function bindingPointer(value: unknown): string | null {
  return isBinding(value) ? value.$bind : null;
}

function formatCell(value: unknown, format: unknown): string {
  if (value === null || value === undefined) return "";
  if (format === "number" && typeof value === "number") return value.toLocaleString("zh-CN");
  if (format === "currency" && typeof value === "number") return value.toLocaleString("zh-CN", { style: "currency", currency: "CNY" });
  if (format === "percent" && typeof value === "number") return `${(value * 100).toFixed(1)}%`;
  if (format === "date") {
    const date = new Date(str(value));
    if (!Number.isNaN(date.getTime())) return date.toLocaleDateString("zh-CN");
  }
  return str(value);
}

function InputShell({ label, hint, children }: { label?: string; hint?: string; children: ReactNode }) {
  return (
    <label className="a2ui-field">
      {label ? <span className="a2ui-field__label">{label}</span> : null}
      {children}
      {hint ? <span className="a2ui-field__hint">{hint}</span> : null}
    </label>
  );
}

/** 受控输入：有绑定写回 dataModel，无绑定或只读时仅展示。 */
function useBoundValue(
  raw: unknown,
  ctx: Ai2uiRenderContext,
): { value: unknown; set: (next: unknown) => void; locked: boolean } {
  const pointer = bindingPointer(raw);
  const value = pointer ? getDataModelPath(ctx.model, pointer) : raw;
  return {
    value,
    set: (next) => {
      if (pointer && !ctx.readonly) ctx.setValue(pointer, next);
    },
    locked: !pointer || ctx.readonly,
  };
}

function TextInput({ component, ctx, multiline }: { component: Ai2uiComponent; ctx: Ai2uiRenderContext; multiline?: boolean }) {
  const props = resolveProps(component.props, ctx.model);
  const bound = useBoundValue(component.props?.value, ctx);
  const common = {
    className: "a2ui-input",
    value: str(bound.value),
    placeholder: str(props.placeholder),
    disabled: bound.locked,
    onChange: (event: { target: { value: string } }) => bound.set(event.target.value),
  };
  return (
    <InputShell label={str(props.label)} hint={str(props.hint)}>
      {multiline ? <textarea {...common} rows={num(props.rows, 3)} /> : <input {...common} type="text" />}
    </InputShell>
  );
}

function SelectInput({ component, ctx }: { component: Ai2uiComponent; ctx: Ai2uiRenderContext }) {
  const props = resolveProps(component.props, ctx.model);
  const bound = useBoundValue(component.props?.value, ctx);
  const options = arr(props.options).map((item) => obj(item));
  return (
    <InputShell label={str(props.label)} hint={str(props.hint)}>
      <select
        className="a2ui-input"
        value={str(bound.value)}
        disabled={bound.locked}
        onChange={(event) => bound.set(event.target.value)}
      >
        <option value="">{str(props.placeholder, "请选择")}</option>
        {options.map((option, index) => (
          <option key={index} value={str(option.value)}>
            {str(option.label, str(option.value))}
          </option>
        ))}
      </select>
    </InputShell>
  );
}

function ChoiceInput({ component, ctx, multiple }: { component: Ai2uiComponent; ctx: Ai2uiRenderContext; multiple?: boolean }) {
  const props = resolveProps(component.props, ctx.model);
  const bound = useBoundValue(component.props?.value, ctx);
  const options = arr(props.options).map((item) => obj(item));
  if (multiple) {
    const current = new Set(arr(bound.value).map((item) => str(item)));
    return (
      <fieldset className="a2ui-field a2ui-choice">
        {props.label ? <legend className="a2ui-field__label">{str(props.label)}</legend> : null}
        {options.map((option, index) => {
          const value = str(option.value);
          return (
            <label key={index} className="a2ui-choice__option">
              <input
                type="checkbox"
                checked={current.has(value)}
                disabled={bound.locked}
                onChange={(event) => {
                  const next = new Set(current);
                  if (event.target.checked) next.add(value);
                  else next.delete(value);
                  bound.set([...next]);
                }}
              />
              {str(option.label, value)}
            </label>
          );
        })}
      </fieldset>
    );
  }
  return (
    <fieldset className="a2ui-field a2ui-choice">
      {props.label ? <legend className="a2ui-field__label">{str(props.label)}</legend> : null}
      {options.map((option, index) => {
        const value = str(option.value);
        return (
          <label key={index} className="a2ui-choice__option">
            <input
              type="radio"
              name={component.id}
              checked={str(bound.value) === value}
              disabled={bound.locked}
              onChange={() => bound.set(value)}
            />
            {str(option.label, value)}
          </label>
        );
      })}
    </fieldset>
  );
}

function SliderInput({ component, ctx }: { component: Ai2uiComponent; ctx: Ai2uiRenderContext }) {
  const props = resolveProps(component.props, ctx.model);
  const bound = useBoundValue(component.props?.value, ctx);
  return (
    <InputShell label={str(props.label)} hint={str(props.hint, str(bound.value))}>
      <input
        className="a2ui-slider"
        type="range"
        min={num(props.min, 0)}
        max={num(props.max, 100)}
        step={num(props.step, 1)}
        value={num(bound.value, num(props.min, 0))}
        disabled={bound.locked}
        onChange={(event) => bound.set(Number(event.target.value))}
      />
    </InputShell>
  );
}

function DateInput({ component, ctx }: { component: Ai2uiComponent; ctx: Ai2uiRenderContext }) {
  const props = resolveProps(component.props, ctx.model);
  const bound = useBoundValue(component.props?.value, ctx);
  return (
    <InputShell label={str(props.label)} hint={str(props.hint)}>
      <input
        className="a2ui-input"
        type="date"
        value={str(bound.value)}
        disabled={bound.locked}
        onChange={(event) => bound.set(event.target.value)}
      />
    </InputShell>
  );
}

function ButtonView({ component, ctx }: { component: Ai2uiComponent; ctx: Ai2uiRenderContext }) {
  const props = resolveProps(component.props, ctx.model);
  const action = obj(component.props?.action);
  const kind = action.kind === "tool" || action.kind === "local" ? action.kind : "submit";
  const name = str(action.name, str(props.label, component.id));
  const variant = str(props.variant, "primary");
  return (
    <button
      type="button"
      className={`a2ui-btn a2ui-btn--${variant}`}
      disabled={ctx.readonly || props.disabled === true}
      onClick={() => ctx.action({ component, name, kind, payload: action.payload })}
    >
      {str(props.label, "确定")}
    </button>
  );
}

function TabsView({ component, children }: { component: Ai2uiComponent; children: ReactNode[] }) {
  const tabs = arr(component.props?.tabs).map((item) => obj(item));
  const [active, setActive] = useState(0);
  if (!tabs.length) return <div className="a2ui-col">{children}</div>;
  return (
    <div className="a2ui-tabs">
      <div className="a2ui-tabs__bar" role="tablist">
        {tabs.map((tab, index) => (
          <button
            key={index}
            type="button"
            role="tab"
            aria-selected={index === active}
            className={"a2ui-tabs__tab" + (index === active ? " is-active" : "")}
            onClick={() => setActive(index)}
          >
            {str(tab.label)}
          </button>
        ))}
      </div>
      <div className="a2ui-tabs__panel" role="tabpanel">
        {str(tabs[active]?.content)}
      </div>
    </div>
  );
}

function TableView({ component, ctx }: { component: Ai2uiComponent; ctx: Ai2uiRenderContext }) {
  const props = resolveProps(component.props, ctx.model);
  const columns = arr(props.columns).map((item) => obj(item));
  const rows = arr(props.rows).map((item) => obj(item));
  return (
    <div className="a2ui-table-wrap">
      <table className="a2ui-table">
        <thead>
          <tr>
            {columns.map((column, index) => (
              <th key={index} scope="col">
                {str(column.label, str(column.key))}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {columns.map((column, columnIndex) => (
                <td key={columnIndex}>{formatCell(row[str(column.key)], column.format)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function StatView({ props }: { props: Record<string, unknown> }) {
  const delta = props.delta === undefined ? null : num(props.delta);
  const tone = delta === null ? "" : delta >= 0 ? " is-up" : " is-down";
  return (
    <div className="a2ui-stat">
      <span className="a2ui-stat__label">{str(props.label)}</span>
      <span className="a2ui-stat__value">{formatCell(props.value, props.format)}</span>
      {delta !== null ? (
        <span className={`a2ui-stat__delta${tone}`} aria-label={delta >= 0 ? "上升" : "下降"}>
          {delta >= 0 ? "▲" : "▼"} {Math.abs(delta)}%
        </span>
      ) : null}
    </div>
  );
}

function StepsView({ props }: { props: Record<string, unknown> }) {
  const items = arr(props.items).map((item) => obj(item));
  return (
    <ol className="a2ui-steps">
      {items.map((item, index) => {
        const status = str(item.status, "pending");
        return (
          <li key={index} className={`a2ui-steps__item is-${status}`}>
            <span className="a2ui-steps__dot" aria-hidden />
            <span>{str(item.label)}</span>
          </li>
        );
      })}
    </ol>
  );
}

function ImageView({ props }: { props: Record<string, unknown> }) {
  const src = str(props.src);
  if (!src) return null;
  return (
    <img
      className="a2ui-image"
      src={src}
      alt={str(props.alt, "图片")}
      loading="lazy"
      referrerPolicy="no-referrer"
      style={{ maxWidth: "100%", borderRadius: 12 }}
    />
  );
}

/** 单个组件 → React 节点。未知类型返回 null（校验阶段已丢弃）。 */
export function renderAi2uiComponent(
  component: Ai2uiComponent,
  children: ReactNode[],
  ctx: Ai2uiRenderContext,
): ReactNode {
  const props = resolveProps(component.props, ctx.model);
  switch (component.type) {
    case "Column":
      return <div className="a2ui-col">{children}</div>;
    case "Row":
      return <div className="a2ui-row">{children}</div>;
    case "Card":
      return (
        <section className="a2ui-card">
          {props.title ? <header className="a2ui-card__title">{str(props.title)}</header> : null}
          <div className="a2ui-card__body">{children}</div>
        </section>
      );
    case "Divider":
      return <hr className="a2ui-divider" />;
    case "Tabs":
      return <TabsView component={component} children={children} />;
    case "List":
      return (
        <ul className="a2ui-list">
          {children.map((child, index) => (
            <li key={index}>{child}</li>
          ))}
        </ul>
      );
    case "Text":
      return <p className="a2ui-text">{str(props.text)}</p>;
    case "Heading": {
      const level = Math.min(Math.max(num(props.level, 3), 1), 6);
      const Tag = `h${level}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
      return <Tag className="a2ui-heading">{str(props.text)}</Tag>;
    }
    case "Markdown":
      return (
        <div className="a2ui-markdown">
          <Markdown>{str(props.markdown ?? props.text)}</Markdown>
        </div>
      );
    case "Badge":
      return <span className={`a2ui-badge a2ui-badge--${str(props.tone, "neutral")}`}>{str(props.text)}</span>;
    case "Icon":
      return (
        <span className="a2ui-icon" role="img" aria-label={str(props.name)}>
          {str(props.glyph, "•")}
        </span>
      );
    case "Image":
      return <ImageView props={props} />;
    case "KeyValue": {
      const items = arr(props.items).map((item) => obj(item));
      return (
        <dl className="a2ui-kv">
          {items.map((item, index) => (
            <div key={index} className="a2ui-kv__row">
              <dt>{str(item.label, str(item.key))}</dt>
              <dd>{formatCell(item.value, item.format)}</dd>
            </div>
          ))}
        </dl>
      );
    }
    case "Stat":
      return <StatView props={props} />;
    case "Progress":
      return (
        <div className="a2ui-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={num(props.value)}>
          <div className="a2ui-progress__bar" style={{ width: `${Math.min(Math.max(num(props.value), 0), 100)}%` }} />
        </div>
      );
    case "Steps":
      return <StepsView props={props} />;
    case "Alert":
      return (
        <div className={`a2ui-alert a2ui-alert--${str(props.tone, "info")}`} role="note">
          {str(props.text)}
        </div>
      );
    case "Table":
      return <TableView component={component} ctx={ctx} />;
    case "Chart": {
      const values = chartValuesOf(props);
      return <Chart kind={str(props.kind, "line")} values={values} height={num(props.height, 180)} ariaLabel={str(props.title, "图表")} />;
    }
    case "TextField":
      return <TextInput component={component} ctx={ctx} />;
    case "TextArea":
      return <TextInput component={component} ctx={ctx} multiline />;
    case "Select":
      return <SelectInput component={component} ctx={ctx} />;
    case "Checkbox":
      return <ChoiceInput component={component} ctx={ctx} multiple />;
    case "RadioGroup":
      return <ChoiceInput component={component} ctx={ctx} />;
    case "Slider":
      return <SliderInput component={component} ctx={ctx} />;
    case "DateField":
      return <DateInput component={component} ctx={ctx} />;
    case "Button":
      return <ButtonView component={component} ctx={ctx} />;
    default: {
      const extension = ctx.extensions?.[component.type];
      if (extension) return <>{extension(props)}</>;
      return null;
    }
  }
}
