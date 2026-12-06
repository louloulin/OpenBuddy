/**
 * 项目 feature 对外出口（§5.2 feature boundary）。跨 feature 引用请走这里，
 * 不要深链到 state/projects-store.ts 等内部文件。
 */
export { useProjectsStore } from "./state/projects-store";
export type { ProjectMeta } from "./state/projects-store";
