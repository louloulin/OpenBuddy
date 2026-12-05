/**
 * PPTX 内置结构预览（20261206 OF-4）—— 离线、只读。
 *
 * 数据来自 `office_preview_pptx`：宿主把 PPTX 解析成「标题 + 正文层级 + 备注 +
 * 主题色」。这里按结构渲染，不追求像素级还原；图片 / 图表只计数并如实说明。
 */
import { useEffect, useState } from "react";
import { officePreviewPptx } from "@openbuddy/client/api/artifacts";
import { copyText } from "@openbuddy/platform/clipboard";
import { friendlyError } from "@openbuddy/chat-core/error-format";
import type { PptxPreview as PptxPreviewModel, PptxSlide } from "@openbuddy/protocol/office-preview";
import "./pptx-preview.css";

const hex = (value: string | null, fallback: string) => (value ? `#${value}` : fallback);

export function PptxPreview({ path, version = 0, onToast }: {
  path: string;
  /** Bumped when the file changes; forces a reload. */
  version?: number;
  onToast?: (message: string) => void;
}) {
  const [doc, setDoc] = useState<PptxPreviewModel | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setDoc(null);
    setError(null);
    officePreviewPptx(path).then(
      (value) => { if (alive) setDoc(value); },
      (e) => { if (alive) setError(friendlyError(e)); },
    );
    return () => { alive = false; };
  }, [path, version]);

  const copy = async () => {
    if (!doc) return;
    try {
      await copyText(doc.text);
      onToast?.("已复制全文");
    } catch (e) {
      onToast?.(`复制失败：${friendlyError(e)}`);
    }
  };

  if (error) {
    return (
      <div className="bench-preview bench-preview--empty">
        <div className="bench-empty">
          <div className="bench-empty__title">无法预览这个 PPT</div>
          <div className="bench-empty__hint">{error}</div>
        </div>
      </div>
    );
  }
  if (!doc) {
    return (
      <div className="bench-preview bench-preview--doc">
        <div className="bench-skeleton" aria-label="正在解析演示文稿"><span /><span /><span /></div>
      </div>
    );
  }

  const images = doc.slides.reduce((sum, slide) => sum + slide.images, 0);
  const charts = doc.slides.reduce((sum, slide) => sum + slide.charts, 0);
  const tables = doc.slides.reduce((sum, slide) => sum + slide.tables, 0);

  return (
    <div className="bench-preview bench-preview--ppt">
      <div className="bench-preview__toolbar">
        <div className="pptx-preview__meta">
          <span>{doc.meta.slideCount} 页</span>
          {images > 0 && <span>{images} 张图片</span>}
          {charts > 0 && <span>{charts} 个图表</span>}
          {tables > 0 && <span>{tables} 张表格</span>}
          <span className="pptx-preview__mode">结构预览</span>
        </div>
        <div className="pptx-preview__actions">
          <button type="button" className="bench-btn bench-btn--ghost" onClick={() => void copy()}>复制全文</button>
        </div>
      </div>
      {doc.meta.warnings.length > 0 && (
        <div className="pptx-preview__warnings" role="status">
          {doc.meta.warnings.map((warning) => <span key={warning}>{warning}</span>)}
        </div>
      )}
      {doc.slides.length === 0 ? (
        <div className="bench-empty">
          <div className="bench-empty__title">这份演示文稿没有幻灯片</div>
          <div className="bench-empty__hint">可以用默认应用打开查看完整文件。</div>
        </div>
      ) : (
        <div className="pptx-preview__slides">
          {doc.slides.map((slide) => (
            <SlideCard key={slide.index} slide={slide} model={doc} />
          ))}
        </div>
      )}
    </div>
  );
}

function SlideCard({ slide, model }: { slide: PptxSlide; model: PptxPreviewModel }) {
  const theme = model.theme;
  const accent = hex(theme.accent1, "#2f6fed");
  return (
    <section
      className="pptx-preview__slide"
      aria-label={`第 ${slide.index} 页：${slide.title}`}
      style={{
        background: hex(theme.background, "#ffffff"),
        color: hex(theme.text, "#1c1c1e"),
        fontFamily: theme.minorFont ?? undefined,
      }}
    >
      <span className="pptx-preview__accent" style={{ background: accent }} />
      <span className="pptx-preview__number">{slide.index}</span>
      <h3 className="pptx-preview__title" style={{ fontFamily: theme.majorFont ?? undefined, color: hex(theme.text, "#1c1c1e") }}>
        {slide.title}
      </h3>
      <div className="pptx-preview__body">
        {slide.paragraphs.map((paragraph, index) => (
          <p
            key={index}
            className={"pptx-preview__p" + (paragraph.bullet ? " pptx-preview__p--bullet" : "")}
            style={{ paddingLeft: paragraph.level * 18 }}
          >
            {paragraph.bullet && <span className="pptx-preview__dot" style={{ background: accent }} />}
            <span className="pptx-preview__text">{paragraph.text}</span>
          </p>
        ))}
      </div>
      {(slide.images > 0 || slide.charts > 0 || slide.tables > 0) && (
        <div className="pptx-preview__media">
          {slide.images > 0 && <span>图片 ×{slide.images}</span>}
          {slide.charts > 0 && <span>图表 ×{slide.charts}</span>}
          {slide.tables > 0 && <span>表格 ×{slide.tables}</span>}
        </div>
      )}
      {slide.notes && (
        <details className="pptx-preview__notes">
          <summary>演讲者备注</summary>
          <p>{slide.notes}</p>
        </details>
      )}
    </section>
  );
}
