/**
 * §11 命令面板的命令表：集中定义「新建任务 / 打开设置 / 快捷键 / 侧栏 / 主题 / 回到顶部…」，
 * 由 Ctrl/Cmd+K 命令面板消费，快捷键展示复用 shared/lib/shortcuts 的注册表。
 * 命令只做 UI 动作，不直接改文件或执行工具。
 */

export interface PaletteCommand {
  /** 稳定 id。 */
  id: string;
  /** 面板中显示的中文名称。 */
  label: string;
  /** 额外搜索关键词（英文 / 拼音 / 别名）。 */
  keywords?: string[];
  /** 展示用快捷键 token（"Mod" 在 mac 上渲染为 ⌘），与快捷键注册表保持一致。 */
  keys?: string[];
  /** 执行动作；面板会在执行前关闭。 */
  run: () => void;
}

export interface CommandContext {
  newTask: () => void;
  openSettings: () => void;
  showShortcuts: () => void;
  toggleSidebar: () => void;
  toggleTheme: () => void;
  goHome: () => void;
  /** 回到当前对话顶部；没有可滚动对话时应为无操作。 */
  scrollToTop: () => void;
}

/** 构造命令面板可用的命令集合。 */
export function buildCommands(ctx: CommandContext): PaletteCommand[] {
  return [
    { id: "new-task", label: "新建任务", keys: ["Mod", "N"], keywords: ["new", "task", "xinjian"], run: ctx.newTask },
    { id: "open-settings", label: "打开设置", keys: ["Mod", ","], keywords: ["settings", "preferences", "shezhi"], run: ctx.openSettings },
    { id: "show-shortcuts", label: "快捷键一览", keys: ["Mod", "/"], keywords: ["shortcuts", "keys", "kuaijiejian"], run: ctx.showShortcuts },
    { id: "toggle-sidebar", label: "展开 / 收起侧边栏", keys: ["Mod", "B"], keywords: ["sidebar", "cebian"], run: ctx.toggleSidebar },
    { id: "toggle-theme", label: "切换主题（浅色 / 深色）", keywords: ["theme", "dark", "light", "主题", "深色", "浅色"], run: ctx.toggleTheme },
    { id: "go-home", label: "返回首页", keywords: ["home", "shouye"], run: ctx.goHome },
    { id: "scroll-top", label: "回到对话顶部", keywords: ["top", "scroll", "回到顶部", "dingbu"], run: ctx.scrollToTop },
  ];
}

/** 按查询过滤命令：空查询返回全部，非空匹配 label 或 keywords（不区分大小写）。 */
export function filterCommands(commands: PaletteCommand[], query: string): PaletteCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return commands;
  return commands.filter((c) =>
    c.label.toLowerCase().includes(q) || (c.keywords ?? []).some((k) => k.toLowerCase().includes(q)),
  );
}
