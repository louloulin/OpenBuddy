/**
 * 审批 feature 对外出口（§5.2 feature boundary）。跨 feature 引用请走这里，
 * 不要深链到 PermissionDialog.tsx / state/*。
 */
export { PermissionCard } from "./PermissionDialog";
export { PermissionPicker } from "./PermissionPicker";
export { usePermissionStore } from "./state/permission-store";
export { useQuestionStore, selectQuestionForSession } from "./state/question-store";
export { useExtensionUiStore } from "./state/extension-ui-store";
export type { QuestionRequest } from "./state/question-store";
