import { useState, type ReactNode } from "react";
import { Ai2uiSurfaceView } from "./Ai2uiSurfaceView";
import { AI2UI_GALLERY_SAMPLES, ALL_GALLERY_TYPES } from "./gallery-samples";
import "./gallery.css";

/** ob: 命名组件的占位渲染（真实会话里由业务组件注入）。 */
const GALLERY_EXTENSIONS: Record<string, (props: Record<string, unknown>) => ReactNode> = {
  "ob:FinanceQuote": (props) => (
    <div className="ai2ui-gallery__ob-demo" data-testid="gallery-ob-finance-quote">
      <span className="ai2ui-gallery__ob-name">{String(props.name ?? "示例行情")}</span>
      <span className="ai2ui-gallery__ob-symbol">{String(props.symbol ?? "")}</span>
      <span className="ai2ui-gallery__ob-price">{String(props.price ?? "")}</span>
    </div>
  ),
};

type GalleryMode = "both" | "light" | "dark";

const MODE_LABEL: Record<GalleryMode, string> = { both: "并排", light: "浅色", dark: "深色" };

/**
 * §8 M2-8 AI2UI 开发者画廊：设置 → 开发者 → AI2UI 画廊。
 * 用 Ai2uiSurfaceView 渲染 gallery-samples.ts 里的示例 surface，支持明暗并排 / 单态切换；
 * 所有按钮只走 local 回调（noop），不会发送消息。
 */
export function Ai2uiGallery({ initialMode = "both" }: { initialMode?: GalleryMode }) {
  const [mode, setMode] = useState<GalleryMode>(initialMode);
  const themes = mode === "both" ? (["light", "dark"] as const) : ([mode] as const);

  return (
    <div className="ai2ui-gallery" data-testid="ai2ui-gallery">
      <header className="ai2ui-gallery__head">
        <div className="ai2ui-gallery__intro">
          <h2 className="ai2ui-gallery__title">AI2UI 画廊</h2>
          <p className="ai2ui-gallery__desc">预览白名单组件在不同主题下的渲染效果；按钮仅演示，不会发送消息。</p>
        </div>
        <div className="ai2ui-gallery__switch" role="group" aria-label="明暗预览">
          {(Object.keys(MODE_LABEL) as GalleryMode[]).map((id) => (
            <button
              key={id}
              type="button"
              className={"ai2ui-gallery__switch-btn" + (mode === id ? " is-active" : "")}
              aria-pressed={mode === id}
              onClick={() => setMode(id)}
            >
              {MODE_LABEL[id]}
            </button>
          ))}
        </div>
      </header>

      <p className="ai2ui-gallery__covered" data-testid="ai2ui-gallery-covered-types">
        已覆盖组件：{ALL_GALLERY_TYPES.join("、")}
      </p>

      {AI2UI_GALLERY_SAMPLES.map((sample) => (
        <article
          key={sample.id}
          className="ai2ui-gallery__sample"
          data-testid="ai2ui-gallery-sample"
          data-sample-id={sample.id}
          data-types={sample.types.join(",")}
        >
          <h3 className="ai2ui-gallery__sample-title">{sample.title}</h3>
          {sample.description ? <p className="ai2ui-gallery__sample-desc">{sample.description}</p> : null}
          <div className={"ai2ui-gallery__pair" + (themes.length === 1 ? " ai2ui-gallery__pair--single" : "")}>
            {themes.map((theme) => (
              <div
                key={theme}
                className={"ai2ui-gallery__preview ai2ui-gallery__preview--" + theme}
                data-testid="ai2ui-gallery-preview"
                data-theme={theme}
                aria-label={`${sample.title} · ${theme === "dark" ? "深色" : "浅色"}预览`}
              >
                <Ai2uiSurfaceView surface={sample.surface} extensions={GALLERY_EXTENSIONS} onSubmit={() => {}} onLocal={() => {}} />
              </div>
            ))}
          </div>
        </article>
      ))}
    </div>
  );
}
