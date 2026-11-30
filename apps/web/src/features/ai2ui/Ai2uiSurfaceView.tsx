import { Component, useEffect, useMemo, useRef, useState, type ErrorInfo, type ReactNode } from "react";
import { Markdown } from "@openbuddy/markdown";
import type { Ai2uiAction, Ai2uiComponent, Ai2uiSurface } from "@openbuddy/protocol/ai2ui";
import { ai2uiToMarkdown } from "@openbuddy/chat-core/ai2ui/markdown";
import { collectFormData, mergeDataModel, setDataModelPath } from "@openbuddy/chat-core/ai2ui/model";
import { validateAi2uiSurface } from "@openbuddy/chat-core/ai2ui/validate";
import { renderAi2uiComponent, type Ai2uiActionInput, type Ai2uiRenderContext } from "./components";
import "./ai2ui.css";

const MAX_RENDER_DEPTH = 12;

/**
 * AI2UI surface 渲染器（20261128-ui §8.5 M2-3）。
 *
 * - 输入任意 AI2UI（扁平或 A2UI 消息），先校验再渲染，渲染器只消费裁剪后的 surface。
 * - 数据模型按 surfaceId 存活在本组件；提交后变只读，同一 surface 只能提交一次（§8.3）。
 * - 渲染异常 / 校验致命错误时退化为 Markdown，不出现空白（§8.6）。
 * - `ob:` 组件通过 `extensions` 注入；未注入时忽略。
 */
export interface Ai2uiSurfaceViewProps {
  surface: unknown;
  /** 已校验的 surface 或原始输入；同一 surfaceId 的增量更新传入新对象。 */
  onSubmit?: (action: Ai2uiAction) => void;
  onLocal?: (action: Ai2uiAction) => void;
  /** 外部强制只读（例如会话重载后的历史卡片）。 */
  readonly?: boolean;
  allowRemoteImages?: boolean;
  extensions?: Record<string, (props: Record<string, unknown>) => ReactNode>;
  className?: string;
}

interface BoundaryProps {
  surface: Ai2uiSurface;
  children: ReactNode;
}

class Ai2uiBoundary extends Component<BoundaryProps, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.warn("[ai2ui] surface render failed", error, info.componentStack);
  }
  render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="a2ui a2ui--fallback" data-ai2ui-fallback="error">
        <div className="a2ui-fallback__note">该卡片无法显示，已简化</div>
        <Markdown>{ai2uiToMarkdown(this.props.surface)}</Markdown>
      </div>
    );
  }
}

function SurfaceBody({ surface, ctx }: { surface: Ai2uiSurface; ctx: Ai2uiRenderContext }) {
  const byId = useMemo(() => new Map(surface.components.map((component) => [component.id, component])), [surface]);
  const render = (id: string, depth: number, seen: Set<string>): ReactNode => {
    if (depth > MAX_RENDER_DEPTH || seen.has(id)) return null;
    const component = byId.get(id);
    if (!component) return null;
    const nextSeen = new Set(seen).add(id);
    const children = (component.children ?? []).map((child) => render(child, depth + 1, nextSeen));
    return <RenderSlot key={component.id} component={component} ctx={ctx} children={children} />;
  };
  return <>{render(surface.root, 0, new Set())}</>;
}

function RenderSlot({ component, children, ctx }: { component: Ai2uiComponent; children: ReactNode[]; ctx: Ai2uiRenderContext }) {
  return <>{renderAi2uiComponent(component, children, ctx)}</>;
}

/** 提交后的只读提示。 */
function SubmittedNote({ action }: { action: Ai2uiAction }) {
  const entries = Object.entries(action.data ?? {});
  return (
    <div className="a2ui-submitted" role="status">
      已提交{action.name ? `「${action.name}」` : ""}
      {entries.length ? `：${entries.map(([key, value]) => `${key.replace(/^\//, "")}=${String(value)}`).join("，")}` : ""}
    </div>
  );
}

export function Ai2uiSurfaceView({
  surface,
  onSubmit,
  onLocal,
  readonly,
  allowRemoteImages,
  extensions,
  className,
}: Ai2uiSurfaceViewProps) {
  const validation = useMemo(() => validateAi2uiSurface(surface, { allowRemoteImages }), [surface, allowRemoteImages]);
  const validated = validation.surface;
  const [model, setModel] = useState<Record<string, unknown>>(() => ({ ...(validated.dataModel ?? {}) }));
  const [submitted, setSubmitted] = useState<Ai2uiAction | null>(null);
  const surfaceId = validated.surfaceId;
  const previousId = useRef(surfaceId);
  const incomingKey = useMemo(() => JSON.stringify(validated.dataModel ?? {}), [validated.dataModel]);

  // 增量更新：模型显式写出的字段覆盖，用户输入保留（§8.6）。切换 surface 时重置。
  useEffect(() => {
    if (previousId.current !== surfaceId) {
      previousId.current = surfaceId;
      setModel({ ...(validated.dataModel ?? {}) });
      setSubmitted(null);
      return;
    }
    setModel((previous) => mergeDataModel(previous, validated.dataModel));
  }, [incomingKey, surfaceId, validated.dataModel]);

  const ctx: Ai2uiRenderContext = {
    model,
    readonly: Boolean(readonly) || submitted !== null,
    setValue: (pointer, value) => setModel((previous) => setDataModelPath(previous, pointer, value)),
    action: (input: Ai2uiActionInput) => {
      if (readonly || submitted) return;
      const data = collectFormData(validated, model);
      const action: Ai2uiAction = {
        surfaceId,
        name: input.name,
        kind: input.kind,
        payload: input.payload,
        data,
      };
      if (input.kind === "local") {
        onLocal?.(action);
        return;
      }
      setSubmitted(action);
      onSubmit?.(action);
    },
    extensions,
  };

  if (validation.fatal) {
    return (
      <div className={"a2ui a2ui--fallback" + (className ? ` ${className}` : "")} data-ai2ui-fallback="fatal">
        <div className="a2ui-fallback__note">该卡片无法显示，已简化</div>
        <Markdown>{ai2uiToMarkdown(validated)}</Markdown>
      </div>
    );
  }

  return (
    <Ai2uiBoundary surface={validated}>
      <div
        className={"a2ui" + (className ? ` ${className}` : "")}
        data-ai2ui-surface={surfaceId}
        data-ai2ui-truncated={validation.truncated ? "1" : undefined}
        aria-label={validated.title ?? "交互卡片"}
      >
        {validated.title ? <div className="a2ui__title">{validated.title}</div> : null}
        <SurfaceBody surface={validated} ctx={ctx} />
        {submitted ? <SubmittedNote action={submitted} /> : null}
        {validation.truncated ? <div className="a2ui__truncated">内容过多，已截断</div> : null}
      </div>
    </Ai2uiBoundary>
  );
}
