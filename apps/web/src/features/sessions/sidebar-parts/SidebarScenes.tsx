import { HOME_MODES, type HomeModeId } from "@/shared/content/scenes";
import { useStatusStore } from "@/shared/state/status-store";

/**
 * WorkBuddy 侧栏四件套之一：场景标签页（20261206 §5.4 #6）。
 *
 * 与首页顶部的场景 tab 共享同一份 `useStatusStore.scene`：
 * 在侧栏切场景会同步到首页（并在首页渲染时选中），点击即回到首页开始对应场景的任务。
 * 置顶会话 / 工作空间分组 / 技能推荐栏已在侧栏与聊天内就绪，这里补齐最后一件。
 */
export function SidebarScenes({ onOpenHome }: { onOpenHome?: () => void }) {
  const scene = useStatusStore((s) => s.scene);
  const setScene = useStatusStore((s) => s.setScene);
  const pick = (id: HomeModeId) => {
    setScene(id);
    onOpenHome?.();
  };
  return (
    <div className="sidebar__scenes" role="tablist" aria-label="场景">
      {HOME_MODES.map((mode) => {
        const Icon = mode.icon;
        const active = scene === mode.id;
        return (
          <button
            key={mode.id}
            type="button"
            role="tab"
            aria-selected={active}
            className={"sidebar__scene" + (active ? " sidebar__scene--on" : "")}
            title={mode.subtitle}
            onClick={() => pick(mode.id)}
          >
            <Icon size={13} />
            <span>{mode.label}</span>
          </button>
        );
      })}
    </div>
  );
}
