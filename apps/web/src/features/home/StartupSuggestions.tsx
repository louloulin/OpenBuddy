import type { LucideIcon } from "@/shared/icons/lucide";
import "./startup-suggestions.css";

/** §9.2 首页/空会话的启动建议卡数据。 */
export interface StartupSuggestion {
  /** 稳定 key（通常是能力分类 id）。 */
  id: string;
  /** 能力分类名，如「文档处理」。 */
  label: string;
  /** 建议短标题，如「财报分析全流程」。 */
  title: string;
  /** 点击后填入输入框的完整 prompt。 */
  prompt: string;
  /** 分类图标（可选）。 */
  icon?: LucideIcon;
}

/** 首屏最多展示的启动建议数（§9.2）。 */
export const STARTUP_SUGGESTION_LIMIT = 4;

/**
 * 首页/空会话的启动建议：最多 4 张卡，点击把 prompt 填入输入框（不直接发送，用户可改）。
 * 无数据时给出优雅空态，不留空白。与 T6 输入卡共用同一 Composer 组件。
 */
export function StartupSuggestions({
  suggestions,
  onPick,
  emptyHint = "直接输入你的任务开始，或点 + 添加能力与文件。",
}: {
  suggestions: StartupSuggestion[];
  onPick: (prompt: string) => void;
  emptyHint?: string;
}) {
  const items = suggestions.slice(0, STARTUP_SUGGESTION_LIMIT);

  if (items.length === 0) {
    return (
      <div
        className="startup-suggestions startup-suggestions--empty"
        data-testid="startup-suggestions-empty"
        role="status"
      >
        {emptyHint}
      </div>
    );
  }

  return (
    <div className="startup-suggestions" data-testid="startup-suggestions" aria-label="启动建议">
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <button
            key={item.id}
            type="button"
            className="startup-suggestion"
            data-testid="startup-suggestion"
            title={item.prompt}
            onClick={() => onPick(item.prompt)}
          >
            {Icon && (
              <span className="startup-suggestion__icon" aria-hidden="true">
                <Icon size={16} />
              </span>
            )}
            <span className="startup-suggestion__text">
              <span className="startup-suggestion__title">{item.title}</span>
              <span className="startup-suggestion__label">{item.label}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
