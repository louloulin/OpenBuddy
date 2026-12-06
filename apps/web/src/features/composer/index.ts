/**
 * 输入区 feature 对外出口（§5.2 feature boundary）。跨 feature 引用请走这里，
 * 不要深链到 Composer.tsx、skill-chip-store.ts 等内部文件。
 */
export { Composer } from "./Composer";
export { QueuePanel } from "./QueuePanel";
export { useSkillChipStore } from "./skill-chip-store";
export type { SkillChip, SkillChipRequest } from "./skill-chip-store";
export { usePiQueueStore } from "./state/pi-queue-store";
export { getSendKey, setSendKey } from "./send-key";
export type { SendKey } from "./send-key";
export { getActiveTts } from "./voice-contract";
