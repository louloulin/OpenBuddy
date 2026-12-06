/**
 * 渲染层客户端的公开入口（20261206 ARCH-3）。
 *
 * 之前渲染层直接从 `@openbuddy/client/ipc` 取裸桥封装，等于绕过客户端封装自行触碰 preload 桥，
 * 边界门禁（`bridge` 类别）会持续报违规。现在把桥能力收口到包入口：渲染层只从这里取
 * `invoke` / `listen` / 对话框 / 窗口控件 / 文件路径，按命令封装的 API 仍从各自子模块取。
 *
 * 包装函数一律是惰性的（调用时才取 `open` / `save` / `ask`），这样测试里对
 * `@openbuddy/client/ipc` 的部分 mock 不会在模块加载期就炸掉。
 */
import { ask, open, save } from "./ipc.js";
import type { AskDialogOptions, OpenDialogOptions, SaveDialogOptions } from "./ipc.js";

export {
  getPathForFile,
  hasPreloadBridge,
  invoke,
  listen,
  setBridgeFallback,
  win,
} from "./ipc.js";
export { dialog } from "./ipc.js";
export type {
  AskDialogOptions,
  BridgeFallback,
  DialogFilter,
  OpenDialogOptions,
  OpenBuddyBridge,
  SaveDialogOptions,
  UnlistenFn,
  WindowControls,
} from "./ipc.js";

/** 打开文件 / 目录选择框。 */
export const openDialog = (options?: OpenDialogOptions) => open(options);
/** 保存对话框。 */
export const saveDialog = (options?: SaveDialogOptions) => save(options);
/** 三态确认框。 */
export const askDialog = (message: string, options?: AskDialogOptions) => ask(message, options);
