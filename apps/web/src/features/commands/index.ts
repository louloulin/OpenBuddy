/**
 * 命令面板与导航对外出口（§5.2 feature boundary）。跨 feature 引用请走这里，
 * 不要深链到 chat-navigation.ts / commands.ts。
 */
export { scrollChatToTop, scrollChatToMessage } from "./chat-navigation";
export { buildCommands, filterCommands } from "./commands";
export type { PaletteCommand, CommandContext } from "./commands";
