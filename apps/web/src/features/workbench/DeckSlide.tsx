import type { CSSProperties, ReactNode } from "react";
import {
  BADGE_H, BADGE_W, badgeFill, BODY_W, CARD_PAD, CARD_TITLE_PT, COLOR, COVER_METRIC_TOP, COVER_METRIC_W, COVER_METRIC_X, DIVIDER_H, FOOTER_H, FOOTER_Y, GAP, KICKER_H, KICKER_Y, lineHeight, MARGIN, PAGE_NO_W,
  POINT_NUM_W, PT, SLIDE_H, SLIDE_W, splitMetricValue, titleLayout, type Palette,
} from "@openbuddy/services/office/layout";
import { NOTE_LABEL, type PageItem, type PlannedPage } from "@openbuddy/services/office/pages";
import type { ChainPlan, DiagramPlan } from "@openbuddy/services/office/diagram";
import type { CardItem } from "@openbuddy/services/office/refine";
import { DeckChart } from "./DeckChart";

/**
 * D-3: one physical page of the deck plan (pages.ts), drawn with the boxes, fonts and colours buildPptx
 * uses (index.ts drawCover / drawSection / drawHeader / drawItem / drawFooter). Positions are percentages of
 * the 16:9 slide, font sizes are points scaled by the slide width (`--deck-pt`), colours come from the palette.
 */

export interface SlideSource { name: string; asOf: string }

const pct = (value: number, of: number) => `${(value / of) * 100}%`;
const at = (x: number, y: number, w: number, h: number): CSSProperties => ({ left: pct(x, SLIDE_W), top: pct(y, SLIDE_H), width: pct(w, SLIDE_W), height: pct(h, SLIDE_H) });
const pt = (size: number) => `calc(var(--deck-pt) * ${size})`;
const hex = (color: unknown) => (typeof color === "string" && /^[0-9a-f]{6}$/i.test(color) ? `#${color}` : undefined);
/** Same em estimate as index.ts textEmWidth, so a KPI number and its unit share the line in the preview too. */
const emWidth = (value: string): number => {
  let em = 0;
  for (const glyph of value) {
    const code = glyph.codePointAt(0) ?? 0;
    if (/\s/u.test(glyph)) em += 0.3;
    else if (code >= 0x2e80) em += 1;
    else if (/\d/u.test(glyph)) em += 0.58;
    else if (/[.,%‰]/u.test(glyph)) em += 0.35;
    else em += 0.55;
  }
  return em;
};

type Anchor = "t" | "ctr" | "b";
interface TextStyle { size: number; color?: string; fill?: string; bold?: boolean; align?: "left" | "center" | "right"; anchor?: Anchor; className?: string }

/** A positioned text box (officegen textBox): default insets, top anchor, wrapped text. */
function TextBox({ x, y, w, h, style, children, role, level }: { x: number; y: number; w: number; h: number; style: TextStyle; children: ReactNode; role?: "heading"; level?: number }) {
  const css: CSSProperties = {
    ...at(x, y, w, h),
    fontSize: pt(style.size),
    color: hex(style.color),
    background: hex(style.fill),
    fontWeight: style.bold ? 700 : undefined,
    textAlign: style.align,
    justifyContent: style.anchor === "ctr" ? "center" : style.anchor === "b" ? "flex-end" : "flex-start",
  };
  const className = `deck-box${style.className ? ` ${style.className}` : ""}`;
  if (role === "heading") return <h2 className={className} style={css} aria-level={level}>{children}</h2>;
  return <div className={className} style={css}>{children}</div>;
}

const Rect = ({ x, y, w, h, fill, round }: { x: number; y: number; w: number; h: number; fill: string; round?: boolean }) => (
  <div className={`deck-rect${round ? " deck-rect--round" : ""}`} style={{ ...at(x, y, w, h), background: hex(fill) }} aria-hidden />
);

function Caption({ text, y }: { text: string; y: number }) {
  return <TextBox x={MARGIN} y={y + 27_432} w={BODY_W} h={246_888} style={{ size: 11, color: COLOR.muted, className: "deck-caption" }}>{text}</TextBox>;
}

const diagramCaption = (caption: string) => `${caption ? `${caption}；` : ""}图形在工作台预览中可交互`;

/** Lines and arrows of a native diagram, in EMU, over the full slide width of the block. */
function DiagramLines({ y, height, lines, arrows, arrowFill }: { y: number; height: number; lines?: DiagramPlan["lines"]; arrows?: readonly { x: number; y: number; w: number; h: number }[]; arrowFill?: string }) {
  const colors = [...new Set((lines ?? []).filter((line) => line.arrow).map((line) => line.color))];
  return (
    <svg className="deck-lines" style={at(0, y, SLIDE_W, height)} viewBox={`0 0 ${SLIDE_W} ${Math.max(1, height)}`} preserveAspectRatio="none" aria-hidden>
      <defs>
        {colors.map((color) => (
          <marker key={color} id={`deck-arrow-${color}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 Z" fill={hex(color)} />
          </marker>
        ))}
      </defs>
      {(lines ?? []).map((line, index) => (
        <line key={index} x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2} stroke={hex(line.color)} strokeWidth={line.size * PT} strokeOpacity={line.arrow === undefined && line.size > 1 ? 0.55 : 1} markerEnd={line.arrow ? `url(#deck-arrow-${line.color})` : undefined} />
      ))}
      {(arrows ?? []).map((box, index) => (
        <path key={`a${index}`} fill={hex(arrowFill)} d={`M${box.x},${box.y + box.h * 0.25} H${box.x + box.w * 0.6} V${box.y} L${box.x + box.w},${box.y + box.h / 2} L${box.x + box.w * 0.6},${box.y + box.h} V${box.y + box.h * 0.75} H${box.x} Z`} />
      ))}
    </svg>
  );
}

/** Step chain (index.ts drawSteps): bold accent text on soft rounded boxes, second-accent arrows, no caption. */
function Steps({ plan, y, palette }: { plan: ChainPlan; y: number; palette: Palette }) {
  return (
    <>
      <DiagramLines y={y} height={plan.height} arrows={plan.arrows} arrowFill={palette.accent2} />
      {plan.boxes.map((box, index) => (
        <TextBox key={index} x={box.x} y={y + box.y} w={box.w} h={box.h} style={{ size: 14, bold: true, color: palette.accent, fill: palette.soft, align: "center", anchor: "ctr", className: "deck-shape deck-shape--round" }}>
          <span style={{ borderColor: hex(palette.accent) }} className="deck-shape__edge" aria-hidden />
          {box.text}
        </TextBox>
      ))}
    </>
  );
}

/** Rating pill (index.ts drawBadge). */
function Badge({ card, x, y, w = BADGE_W, h = BADGE_H, size = 11, palette }: { card: CardItem; x: number; y: number; w?: number; h?: number; size?: number; palette: Palette }) {
  if (!card.badge) return null;
  return <TextBox x={x} y={y} w={w} h={h} style={{ size, bold: true, color: COLOR.headerText, fill: badgeFill(card.tone, palette), align: "center", anchor: "ctr", className: "deck-pill" }}>{card.badge}</TextBox>;
}

const Panel = ({ x, y, w, h, fill }: { x: number; y: number; w: number; h: number; fill: string }) => (
  <div className="deck-rect deck-rect--panel" style={{ ...at(x, y, w, h), background: hex(fill) }} aria-hidden />
);

/** Card grid (index.ts drawCard): soft panel, accent edge, title with its pill, then the body lines. */
function CardsItem({ item, palette }: { item: Extract<PageItem, { kind: "cards" }>; palette: Palette }) {
  const { plan } = item;
  return (
    <>
      {item.cards.map((card, index) => {
        const box = plan.boxes[index];
        if (!box) return null;
        const y = item.y + box.y;
        const inner = box.w - CARD_PAD * 2;
        // index.ts drawCard: title, edge, pill and body move down together by cardsLayout bodyOffsets.
        const titleY = y + CARD_PAD + (plan.bodyOffsets?.[index] ?? 0);
        const bodyY = titleY + plan.titleH + GAP / 2;
        return (
          <div key={index} className="deck-card">
            <Panel x={box.x} y={y} w={box.w} h={box.h} fill={palette.soft} />
            <Rect x={box.x} y={titleY} w={45_720} h={plan.titleH} fill={palette.accent} />
            <TextBox x={box.x + CARD_PAD} y={titleY} w={card.badge ? inner - BADGE_W - GAP : inner} h={plan.titleH} style={{ size: CARD_TITLE_PT, bold: true, color: palette.accent, anchor: "ctr" }}>{card.title}</TextBox>
            <Badge card={card} x={box.x + box.w - CARD_PAD - BADGE_W} y={titleY + Math.floor((plan.titleH - BADGE_H) / 2)} palette={palette} />
            {card.lines.length > 0 && <TextBox x={box.x + CARD_PAD} y={bodyY} w={inner} h={box.h - (bodyY - y) - CARD_PAD} style={{ size: plan.linePt, color: COLOR.ink }}>{card.lines.join("\n")}</TextBox>}
          </div>
        );
      })}
      {item.caption && <Caption text={item.caption} y={item.y + item.h} />}
    </>
  );
}

/** Two columns with a 「VS」 disc (index.ts case "compare"). */
function CompareItem({ item, palette }: { item: Extract<PageItem, { kind: "compare" }>; palette: Palette }) {
  const { plan, y } = item;
  return (
    <>
      {item.sides.map((side, index) => {
        const box = plan.sides[index]!;
        const fill = index === 0 ? palette.accent : palette.accent2;
        const bodyX = box.x + CARD_PAD;
        const bodyW = box.w - CARD_PAD * 2;
        const bodyTop = y + plan.headerH + CARD_PAD;
        const bodyH = box.h - plan.headerH - CARD_PAD * 2;
        const rowH = side.lines.length ? Math.floor(bodyH / side.lines.length) : 0;
        // Same rule as index.ts: with room to spare each 「字段：值」 line gets its own band (label above value).
        const fields = side.lines.map((line) => /^([^：:]{1,12})[：:]\s*(.+)$/u.exec(line));
        const banded = rowH >= lineHeight(plan.linePt) * 2.4 && fields.every(Boolean);
        return (
          <div key={index} className="deck-card">
            <Panel x={box.x} y={y} w={box.w} h={box.h} fill={palette.soft} />
            <TextBox x={box.x} y={y} w={box.w} h={plan.headerH} style={{ size: 18, bold: true, color: COLOR.headerText, fill, align: "center", anchor: "ctr", className: "deck-shape deck-shape--round" }}>{side.title}</TextBox>
            {banded
              ? fields.map((match, row) => {
                const rowY = bodyTop + row * rowH;
                return (
                  <div key={row}>
                    {row > 0 && <Rect x={bodyX} y={rowY - DIVIDER_H / 2} w={bodyW} h={DIVIDER_H} fill={palette.accent2} />}
                    <TextBox x={bodyX} y={rowY + DIVIDER_H} w={bodyW} h={rowH - DIVIDER_H * 2} style={{ size: plan.linePt + 2, bold: true, color: COLOR.ink, anchor: "ctr", className: "deck-field" }}>
                      <span style={{ fontSize: pt(Math.max(12, plan.linePt - 6)), color: hex(COLOR.muted) }}>{match![1]}</span>
                      <span>{match![2]}</span>
                    </TextBox>
                  </div>
                );
              })
              : <TextBox x={bodyX} y={bodyTop} w={bodyW} h={bodyH} style={{ size: plan.linePt, color: COLOR.ink }}>{side.lines.join("\n")}</TextBox>}
          </div>
        );
      })}
      <TextBox x={plan.vs.x} y={y + plan.vs.y} w={plan.vs.w} h={plan.vs.h} style={{ size: 18, bold: true, color: COLOR.headerText, fill: palette.accent2, align: "center", anchor: "ctr", className: "deck-disc" }}>VS</TextBox>
      {item.caption && <Caption text={item.caption} y={y + item.h} />}
    </>
  );
}

/** Conclusion cards (index.ts case "summary"): coloured header, large rating pill, the finding. */
function SummaryItem({ item, palette }: { item: Extract<PageItem, { kind: "summary" }>; palette: Palette }) {
  const { plan, y } = item;
  return (
    <>
      {item.cards.map((card, index) => {
        const box = plan.boxes[index];
        if (!box) return null;
        const pillW = Math.min(box.w - CARD_PAD * 2, 1_463_040);
        const offset = plan.bodyOffsets?.[index] ?? 0;
        const bodyY = y + plan.headerH + plan.badgeH + CARD_PAD + offset;
        return (
          <div key={index} className="deck-card">
            <Panel x={box.x} y={y} w={box.w} h={box.h} fill={palette.soft} />
            <TextBox x={box.x} y={y} w={box.w} h={plan.headerH} style={{ size: 20, bold: true, color: COLOR.headerText, fill: palette.accent, align: "center", anchor: "ctr", className: "deck-shape deck-shape--round" }}>{card.title}</TextBox>
            <Badge card={card} x={box.x + Math.floor((box.w - pillW) / 2)} y={y + plan.headerH + CARD_PAD + offset} w={pillW} h={plan.badgeH - CARD_PAD * 2} size={18} palette={palette} />
            <TextBox x={box.x + CARD_PAD} y={bodyY} w={box.w - CARD_PAD * 2} h={box.h - (bodyY - y) - CARD_PAD} style={{ size: plan.linePt, color: COLOR.ink }}>{card.lines.join("\n")}</TextBox>
          </div>
        );
      })}
    </>
  );
}

function TableItem({ item, palette }: { item: Extract<PageItem, { kind: "table" }>; palette: Palette }) {
  const rowPct = (h: number) => pct(h, item.h);
  const align = (column: number) => (item.numeric[column] ? "deck-num" : undefined);
  return (
    <>
      <div className="deck-abs" style={at(MARGIN, item.y, BODY_W, item.h)}>
        <table className="deck-table" style={{ fontSize: pt(item.fontPt), ["--deck-head" as string]: hex(palette.accent), ["--deck-alt" as string]: hex(palette.rowAlt) }}>
          <thead><tr style={{ height: rowPct(item.headerH) }}>{item.headers.map((cell, column) => <th key={column} className={align(column)}>{cell}</th>)}</tr></thead>
          <tbody>{item.rows.map((row, index) => <tr key={index} style={{ height: rowPct(item.rowHeights[index] ?? 0) }}>{row.map((cell, column) => <td key={column} className={align(column)}>{cell}</td>)}</tr>)}</tbody>
        </table>
      </div>
      {item.caption && <Caption text={item.caption} y={item.y + item.h} />}
    </>
  );
}

function KpiItem({ item, palette, styled }: { item: Extract<PageItem, { kind: "kpi" }>; palette: Palette; styled: boolean }) {
  const cardW = Math.floor((BODY_W - GAP * (item.items.length - 1)) / item.items.length);
  // Same sizes as index.ts drawKpi: 52pt on a KPI page of its own, 44pt normally, 30pt in a short row.
  const tall = item.h >= 2_286_000;
  const short = item.h < 1_097_280;
  const valuePt = tall ? 52 : short ? 30 : 44;
  return (
    <>
      {item.items.map(({ value, label, delta }, index) => {
        const x = MARGIN + index * (cardW + GAP);
        if (!styled) {
          return (
            <TextBox key={index} x={x} y={item.y} w={cardW} h={item.h} style={{ size: 18, bold: true, color: COLOR.accent, fill: COLOR.kpiFill, align: "center", className: "deck-kpi" }}>
              {[value, label, delta].filter(Boolean).map((line, at) => <span key={at}>{line}</span>)}
            </TextBox>
          );
        }
        const split = splitMetricValue(value);
        const inner = cardW - CARD_PAD * 2;
        // Same step-down as index.ts drawKpi on narrow cards; a non-numeric KPI (「成长期」) is capped at 28pt.
        const numeric = /^[-+]?\d/u.test(split.value);
        let size = numeric ? valuePt : Math.min(valuePt, 28);
        while (size > 20 && (emWidth(split.value) + emWidth(split.unit) * 0.5) * size * PT > inner * 0.92) size -= 2;
        const unitSize = Math.max(13, Math.round(size * 0.5));
        return (
          <div key={index}>
            {index > 0 && <Rect x={x - Math.floor(GAP / 2)} y={item.y + Math.floor(item.h * 0.18)} w={9_144} h={Math.floor(item.h * 0.64)} fill="E5E7EB" />}
            <TextBox x={x} y={item.y} w={cardW} h={item.h} style={{ size: 13, anchor: tall ? "ctr" : "t", className: "deck-kpi deck-kpi--sample" }}>
              {label && <span style={{ color: hex(COLOR.muted) }}>{label}</span>}
              <span className="deck-kpi__value" style={{ display: "inline-flex", alignItems: "baseline", gap: pt(3), marginTop: pt(2) }}>
                <span style={{ fontSize: pt(size), fontWeight: 700, lineHeight: 1.05, color: hex(palette.accent) }}>{split.value}</span>
                {split.unit && <span style={{ fontSize: pt(unitSize), fontWeight: 700, color: hex(palette.highlight) }}>{split.unit}</span>}
              </span>
              {delta && <span style={{ marginTop: pt(2), fontWeight: 700, color: hex(palette.highlight) }}>{delta}</span>}
            </TextBox>
          </div>
        );
      })}
    </>
  );
}

function Item({ item, palette, styled }: { item: PageItem; palette: Palette; styled: boolean }) {
  switch (item.kind) {
    case "bullets":
      // index.ts: numbered judgment cards (① + bold title + muted support line), no panel.
      if (item.points) {
        const { points } = item;
        return (
          <div className="deck-points">
            {points.rows.map((row, index) => (
              <div key={index}>
                <TextBox x={MARGIN} y={item.y + row.y} w={POINT_NUM_W - GAP} h={row.h} style={{ size: points.fontPt, bold: true, color: palette.highlight, align: "right", anchor: "ctr", className: "deck-point__number" }}>{row.number}</TextBox>
                <TextBox x={MARGIN + POINT_NUM_W} y={item.y + row.y} w={BODY_W - POINT_NUM_W} h={row.h} style={{ size: points.fontPt, anchor: "ctr", className: "deck-point" }}>
                  <span style={{ fontWeight: 700, color: hex(palette.accent) }}>{row.title}</span>
                  {row.body && <span style={{ fontSize: pt(points.bodyPt), color: hex(COLOR.muted) }}>{row.body}</span>}
                </TextBox>
              </div>
            ))}
          </div>
        );
      }
      return <TextBox x={MARGIN} y={item.y} w={BODY_W} h={item.h} style={{ size: 14, className: "deck-bullets" }}>{item.items.map((entry, index) => <span key={index}>{`• ${entry}`}</span>)}</TextBox>;
    case "paragraph":
      return <TextBox x={MARGIN} y={item.y} w={BODY_W} h={item.h} style={{ size: 14, className: "deck-paragraph" }}>{item.text}</TextBox>;
    case "note":
      return (
        <TextBox x={MARGIN} y={item.y} w={BODY_W} h={item.h} style={{ size: 12, color: COLOR.muted, fill: COLOR[item.tone], className: `deck-note deck-note--${item.tone}` }}>
          <span><b>{NOTE_LABEL[item.tone]}</b>｜{item.text}</span>
        </TextBox>
      );
    case "table":
      return <TableItem item={item} palette={palette} />;
    case "kpi":
      return <KpiItem item={item} palette={palette} styled={styled} />;
    case "chart":
      // D-9: 图注 / 「图 n-m」编号落在图表下方，样式与表格脚注一致（导出侧同位置）。
      return (
        <>
          <div className="deck-abs" style={at(MARGIN, item.y, BODY_W, item.h)}><DeckChart item={item} palette={palette} /></div>
          {item.block.caption && <Caption text={item.block.caption} y={item.y + item.h} />}
        </>
      );
    case "image":
      return (
        <TextBox x={MARGIN} y={item.y} w={Math.min(BODY_W, item.h * 1.6)} h={item.h} style={{ size: 12, color: COLOR.muted, align: "center", anchor: "ctr", className: "deck-image" }}>
          {`图片：${item.alt || item.path}（导出 PPTX 时嵌入）`}
        </TextBox>
      );
    case "chain": {
      const { plan, y } = item;
      return (
        <>
          <DiagramLines y={y} height={plan.height} arrows={plan.arrows} arrowFill={palette.accent} />
          {plan.boxes.map((box, index) => (
            <TextBox key={index} x={box.x} y={y + box.y} w={box.w} h={box.h} style={{ size: 14, fill: palette.soft, align: "center", anchor: "ctr", className: "deck-shape deck-shape--round" }}>
              <span style={{ borderColor: hex(palette.accent) }} className="deck-shape__edge" aria-hidden />
              {box.text}
            </TextBox>
          ))}
          <Caption text={diagramCaption(item.caption)} y={y + plan.captionY} />
        </>
      );
    }
    case "diagram":
      return (
        <>
          <DiagramLines y={item.y} height={item.plan.height} lines={item.plan.lines} />
          {item.plan.boxes.map((box, index) => {
            const style = box.style;
            return (
              <TextBox
                key={index} x={box.x} y={item.y + box.y} w={box.w} h={box.h}
                style={{ size: typeof style.font_size === "number" ? style.font_size : 12, color: typeof style.color === "string" ? style.color : undefined, fill: typeof style.fill === "string" ? style.fill : undefined, bold: style.bold === true, align: "center", anchor: "ctr", className: `deck-shape${style.shape === "roundRect" ? " deck-shape--round" : ""}` }}
              >
                {typeof style.line === "string" && <span style={{ borderColor: hex(style.line) }} className="deck-shape__edge" aria-hidden />}
                {box.text}
              </TextBox>
            );
          })}
          <Caption text={diagramCaption(item.caption)} y={item.y + item.plan.height} />
        </>
      );
    case "timeline": {
      const { plan, y } = item;
      return (
        <>
          <div className="deck-rect" style={{ ...at(plan.axis.x1, y + plan.axis.y - PT, plan.axis.x2 - plan.axis.x1, PT * 2), background: hex(COLOR.muted) }} aria-hidden />
          {plan.milestones.map(({ time, event, date, marker, label }, index) => (
            <div key={index} className="deck-milestone">
              {time && <TextBox x={date.x} y={y + date.y} w={date.w} h={date.h} style={{ size: 12, bold: true, color: palette.accent, align: "center" }}>{time}</TextBox>}
              <Rect x={marker.x} y={y + marker.y} w={marker.w} h={marker.h} fill={palette.accent} round />
              <TextBox x={label.x} y={y + label.y} w={label.w} h={label.h} style={{ size: 12, align: "center" }}>{event}</TextBox>
            </div>
          ))}
          <Caption text={diagramCaption(item.caption)} y={y + plan.captionY} />
        </>
      );
    }
    case "agenda": {
      // index.ts case "agenda": number tile, title (+ key topics), a divider between rows of a column.
      const { plan } = item;
      const columnW = Math.floor((BODY_W - GAP * (item.columns - 1)) / item.columns);
      const titlePt = plan.rowH >= 914_400 ? 20 : 18;
      const divider = palette.rowAlt === COLOR.rowAlt ? "D9DEE5" : palette.link;
      return (
        <>
          {item.titles.map((title, index) => {
            const x = MARGIN + Math.floor(index / item.perColumn) * (columnW + GAP);
            const top = item.y + (index % item.perColumn) * plan.rowH;
            const textX = x + plan.tile + GAP;
            const textW = columnW - plan.tile - GAP;
            const description = item.descriptions[index] ?? "";
            return (
              <div key={index} className="deck-agenda__row">
                <TextBox x={x} y={top} w={plan.tile} h={plan.tile} style={{ size: titlePt, bold: true, color: COLOR.headerText, fill: palette.accent, align: "center", anchor: "ctr" }}>{String(index + 1).padStart(2, "0")}</TextBox>
                <TextBox x={textX} y={top} w={textW} h={plan.tile} style={{ size: titlePt, anchor: "ctr", className: "deck-agenda__text" }}>
                  {description
                    ? <><b>{title}</b><span style={{ fontSize: pt(12), color: hex(COLOR.muted) }}>{description}</span></>
                    : title}
                </TextBox>
                {index % item.perColumn < item.perColumn - 1 && index < item.titles.length - 1 && <Rect x={textX} y={top + plan.rowH - Math.floor(GAP / 2)} w={textW} h={9_144} fill={divider} />}
              </div>
            );
          })}
        </>
      );
    }
    case "cards":
      return <CardsItem item={item} palette={palette} />;
    case "compare":
      return <CompareItem item={item} palette={palette} />;
    case "summary":
      return <SummaryItem item={item} palette={palette} />;
    case "steps":
      return <Steps plan={item.plan} y={item.y} palette={palette} />;
    default:
      return null;
  }
}

function Cover({ page, palette, styled, asOf }: { page: PlannedPage; palette: Palette; styled: boolean; asOf: string }) {
  if (!styled) {
    const lines = [...page.details, asOf].filter(Boolean);
    return (
      <>
        <TextBox x={MARGIN} y={2_011_680} w={BODY_W} h={1_097_280} role="heading" style={{ size: 40, bold: true, color: COLOR.accent, align: "center" }}>{page.title}</TextBox>
        {lines.length > 0 && <TextBox x={MARGIN} y={3_200_400} w={BODY_W} h={1_280_160} style={{ size: 18, color: COLOR.muted, align: "center" }}>{lines.join("\n")}</TextBox>}
      </>
    );
  }
  const left = MARGIN + 365_760;
  const metrics = page.coverMetrics ?? [];
  const leftW = metrics.length ? COVER_METRIC_X - GAP - left : BODY_W - 365_760;
  let metricY = COVER_METRIC_TOP;
  return (
    <>
      <Rect x={MARGIN} y={1_828_800} w={91_440} h={2_743_200} fill={palette.coverAccent} />
      <TextBox x={left} y={1_828_800} w={leftW} h={1_371_600} role="heading" style={{ size: 40, bold: true, color: palette.coverText, anchor: "b" }}>{page.title}</TextBox>
      {page.details.length > 0 && <TextBox x={left} y={3_291_840} w={leftW} h={1_280_160} style={{ size: 18, color: palette.coverMuted }}>{page.details.join("\n")}</TextBox>}
      {asOf && <TextBox x={left} y={SLIDE_H - 1_005_840} w={leftW} h={365_760} style={{ size: 14, color: palette.coverMuted }}>{asOf}</TextBox>}
      {metrics.map((metric, index) => {
        let valuePt = metric.hero ? 64 : 32;
        while (valuePt > 32 && emWidth(metric.value) * valuePt * PT > COVER_METRIC_W * 0.95) valuePt -= 2;
        const unitPt = metric.hero ? 24 : 16;
        const labelH = 274_320;
        const valueH = Math.round(valuePt * 12_700 * 1.05);
        // Hero unit on its own line; secondary metrics print 「54.14 GW」 on one line.
        const unitInline = !metric.hero && Boolean(metric.unit);
        const unitH = metric.unit && !unitInline ? Math.round(unitPt * 12_700 * 1.2) : 0;
        const y = metricY;
        metricY += labelH + valueH + unitH + (metric.delta ? 274_320 : 0) + 182_880;
        return (
          <div key={index}>
            <TextBox x={COVER_METRIC_X} y={y} w={COVER_METRIC_W} h={labelH} style={{ size: 13, bold: true, color: palette.coverMuted }}>{metric.label}</TextBox>
            <TextBox x={COVER_METRIC_X} y={y + labelH} w={COVER_METRIC_W} h={valueH} style={{ size: valuePt, bold: true, color: palette.coverText }}>
              {unitInline
                ? <span style={{ display: "inline-flex", alignItems: "baseline", gap: pt(4) }}><span>{metric.value}</span><span style={{ fontSize: pt(unitPt), color: hex(palette.coverAccent) }}>{metric.unit}</span></span>
                : metric.value}
            </TextBox>
            {metric.unit && !unitInline && <TextBox x={COVER_METRIC_X} y={y + labelH + valueH} w={COVER_METRIC_W} h={unitH} style={{ size: unitPt, bold: true, color: palette.coverAccent }}>{metric.unit}</TextBox>}
            {metric.delta && <TextBox x={COVER_METRIC_X} y={y + labelH + valueH + unitH} w={COVER_METRIC_W} h={274_320} style={{ size: 13, color: palette.coverMuted }}>{metric.delta}</TextBox>}
          </div>
        );
      })}
    </>
  );
}

function Section({ page, palette, styled }: { page: PlannedPage; palette: Palette; styled: boolean }) {
  const text = page.details.join("\n");
  const detail = page.section;
  if (detail) {
    // index.ts drawSection: chapter number, rule, kicker, title, text on the left; key points on the right; step chain below.
    const { layout } = detail;
    const ink = styled ? palette.sectionText : COLOR.ink;
    const muted = styled ? palette.sectionMuted : COLOR.muted;
    const accent = styled ? palette.accent2 : COLOR.accent;
    return (
      <>
        <TextBox x={layout.number.x} y={layout.number.y} w={layout.number.w} h={layout.number.h} style={{ size: layout.number.fontPt, bold: true, color: accent, anchor: "b", className: "deck-section__number" }}>{detail.number}</TextBox>
        <Rect x={layout.bar.x} y={layout.bar.y} w={layout.bar.w} h={layout.bar.h} fill={accent} />
        {page.kicker && <TextBox x={layout.kicker.x} y={layout.kicker.y} w={layout.kicker.w} h={layout.kicker.h} style={{ size: 14, bold: true, color: accent }}>{page.kicker}</TextBox>}
        <TextBox x={layout.title.x} y={layout.title.y} w={layout.title.w} h={layout.title.h} role="heading" style={{ size: layout.title.fontPt, bold: true, color: ink }}>{page.title}</TextBox>
        {text && layout.text.h > 0 && <TextBox x={layout.text.x} y={layout.text.y} w={layout.text.w} h={layout.text.h} style={{ size: 14, color: muted }}>{text}</TextBox>}
        {detail.points.length > 0 && (
          <>
            <TextBox x={layout.pointsLabel.x} y={layout.pointsLabel.y} w={layout.pointsLabel.w} h={layout.pointsLabel.h} style={{ size: 14, bold: true, color: accent }}>本章要点</TextBox>
            {detail.points.map((point, index) => {
              const row = layout.points[index];
              if (!row) return null;
              const tileY = row.y + Math.floor((row.h - layout.tile) / 2);
              return (
                <div key={index} className="deck-section__point">
                  <TextBox x={row.x} y={tileY} w={layout.tile} h={layout.tile} style={{ size: 14, bold: true, color: COLOR.headerText, fill: accent, align: "center", anchor: "ctr", className: "deck-disc" }}>{String(index + 1)}</TextBox>
                  <TextBox x={row.x + layout.tile + GAP} y={row.y} w={row.w - layout.tile - GAP} h={row.h} style={{ size: 16, color: ink, anchor: "ctr" }}>{point}</TextBox>
                </div>
              );
            })}
          </>
        )}
        {detail.chain && layout.stepsY !== null && <Steps plan={detail.chain} y={layout.stepsY} palette={palette} />}
      </>
    );
  }
  return (
    <>
      {styled && <Rect x={MARGIN} y={1_920_240} w={1_097_280} h={54_864} fill={palette.accent2} />}
      {page.kicker && <TextBox x={MARGIN} y={2_103_120} w={BODY_W} h={365_760} style={{ size: 14, bold: true, color: styled ? palette.accent2 : COLOR.accent }}>{page.kicker}</TextBox>}
      <TextBox x={MARGIN} y={2_514_600} w={BODY_W} h={914_400} role="heading" style={{ size: 34, bold: true, color: styled ? palette.sectionText : COLOR.ink }}>{page.title}</TextBox>
      {text && <TextBox x={MARGIN} y={3_520_440} w={BODY_W} h={1_005_840} style={{ size: 16, color: styled ? palette.sectionMuted : COLOR.muted }}>{text}</TextBox>}
    </>
  );
}

function Content({ page, palette, styled, sources }: { page: PlannedPage; palette: Palette; styled: boolean; sources: ReadonlyMap<string, SlideSource> }) {
  const layout = titleLayout(page.title, page.takeaway);
  const names = page.sourceIds.map((id) => sources.get(id)).filter((source): source is SlideSource => Boolean(source));
  return (
    <>
      {styled && <Rect x={0} y={0} w={SLIDE_W} h={73_152} fill={palette.accent} />}
      {styled && <Rect x={layout.rule.x} y={layout.rule.y} w={layout.rule.w} h={layout.rule.h} fill={palette.accent2} />}
      {page.kicker && <TextBox x={MARGIN} y={KICKER_Y} w={BODY_W} h={KICKER_H} style={{ size: 12, bold: true, color: palette.accent }}>{page.kicker}</TextBox>}
      <TextBox x={layout.title.x} y={layout.title.y} w={layout.title.w} h={layout.title.h} role="heading" style={{ size: layout.title.fontPt, bold: true, anchor: layout.takeaway ? "b" : "ctr", className: "deck-title" }}>{page.title}</TextBox>
      {layout.takeaway && <TextBox x={layout.takeaway.x} y={layout.takeaway.y} w={layout.takeaway.w} h={layout.takeaway.h} style={{ size: layout.takeaway.fontPt, color: palette.accent, className: "deck-takeaway" }}>{page.takeaway}</TextBox>}
      {page.items.map((item, index) => <Item key={index} item={item} palette={palette} styled={styled} />)}
      {names.length > 0 && (
        <TextBox x={MARGIN} y={FOOTER_Y} w={styled ? BODY_W - PAGE_NO_W - GAP : BODY_W} h={FOOTER_H} style={{ size: 10, color: COLOR.muted, className: "deck-footer" }}>
          {`来源：${names.map((source) => `${source.name}（${source.asOf}）`).join("；")}`}
        </TextBox>
      )}
      {styled && <TextBox x={SLIDE_W - MARGIN - PAGE_NO_W} y={FOOTER_Y} w={PAGE_NO_W} h={FOOTER_H} style={{ size: 10, color: COLOR.muted, align: "right", className: "deck-page-no" }}>{String(page.number)}</TextBox>}
    </>
  );
}

export function DeckSlide({ page, palette, styled, asOf, sources }: { page: PlannedPage; palette: Palette; styled: boolean; asOf: string; sources: ReadonlyMap<string, SlideSource> }) {
  const back = styled && page.kind === "cover" ? palette.coverBg : styled && page.kind === "section" ? palette.sectionBg : "FFFFFF";
  return (
    <div className="deck-frame">
      <article className={`deck-slide deck-slide--${page.kind}`} style={{ background: hex(back), color: hex(COLOR.ink) }} aria-label={`第 ${page.number} 页：${page.title}`}>
        {page.kind === "cover" ? <Cover page={page} palette={palette} styled={styled} asOf={asOf} />
          : page.kind === "section" ? <Section page={page} palette={palette} styled={styled} />
            : <Content page={page} palette={palette} styled={styled} sources={sources} />}
      </article>
    </div>
  );
}
