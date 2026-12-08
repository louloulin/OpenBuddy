import { CircleHelp, Clock3, FileSearch, Lightbulb, PlayCircle } from "@/shared/icons/lucide";
import { Markdown } from "@openbuddy/markdown";
import { useTheme } from "@openbuddy/ui/ThemeProvider";
import type { DeliverableKey, DeliverableReport } from "./deliverable";

const ICON: Record<DeliverableKey, typeof FileSearch> = {
  facts: FileSearch,
  assumptions: Lightbulb,
  executed: PlayCircle,
  pending: Clock3,
  open: CircleHelp,
};

/**
 * 交付物五段式视图（20261206 §5.4 #3）。
 *
 * 事实 / 假设 / 已执行 / 待批准 / 未解决 逐段成卡；缺失段明确标「未提供」，
 * 让读者一眼看出这份交付物还缺哪一块，而不是淹没在整篇散文里。
 */
export function DeliverableView({ report }: { report: DeliverableReport }) {
  const { theme } = useTheme();
  return (
    <div className="bench-deliverable" role="region" aria-label={`交付物分段 ${report.found}/${report.total}`}>
      {report.sections.map((section) => {
        const Icon = ICON[section.key];
        const missing = !section.body;
        return (
          <section
            key={section.key}
            className={"bench-deliverable__part" + (missing ? " is-missing" : "")}
            aria-label={section.title}
          >
            <header className="bench-deliverable__head">
              <span className="bench-deliverable__icon"><Icon size={14} /></span>
              <span className="bench-deliverable__title">{section.title}</span>
              <span className={"bench-deliverable__state" + (missing ? " is-missing" : "")}>
                {missing ? "未提供" : "已提供"}
              </span>
            </header>
            {missing ? (
              <p className="bench-deliverable__empty">这一节没有内容。</p>
            ) : (
              <div className="bench-deliverable__body">
                <Markdown complete markdownTheme="loose" theme={theme}>{section.body}</Markdown>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
