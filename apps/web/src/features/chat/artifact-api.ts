import type { ArtifactInfo } from "@openbuddy/client/agent-client";

/** Actions an in-turn artifact card / inline preview can invoke (20261128-ui §10.1). */
export interface ArtifactsApi {
  all: ArtifactInfo[];
  open: (path: string) => void;
  openChanges: (path: string) => void;
  openList: () => void;
  /** WorkBuddy 产物块「添加到对话」：把文件路径作为引用写进输入框。 */
  addToChat?: (path: string) => void;
  /** WorkBuddy 产物块「下载」：导出到用户选择的位置。 */
  export?: (path: string) => void;
  revert: (toolCallIds: string[], files: ArtifactInfo[]) => void;
}
