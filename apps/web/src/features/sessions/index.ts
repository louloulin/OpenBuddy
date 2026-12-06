/**
 * 会话 feature 对外出口（§5.2 feature boundary）。跨 feature 引用请走这里，
 * 不要深链到 state/sessions-store.ts、ensure-session.ts 等内部文件。
 */
export { ASSISTANT_DRAFT_KEY, HOME_DRAFT_KEY, useSessionsStore } from "./state/sessions-store";
export { ensureSession } from "./ensure-session";
