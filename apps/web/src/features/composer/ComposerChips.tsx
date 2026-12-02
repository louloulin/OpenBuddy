import { X, type LucideIcon } from "@/shared/icons/lucide";
import { useAnnotationStore, type Annotation } from "@/shared/state/annotations-store";
import type { SkillChip } from "./skill-chip-store";

/**
 * 输入卡上方的 chip / 托盘行（从 Composer.tsx 拆出，控制单文件行数，20261130-buddy B0-5）。
 * 纯展示 + 删除回调；附件与批注不在第二个预览行里重复（20261115-ui U4.1）。
 */

/** 已附加文件的 chip 行，× 移除单个附件。 */
export function ComposerAttachmentChips({
  attachments,
  onRemove,
}: {
  attachments: string[];
  onRemove: (path: string) => void;
}) {
  if (attachments.length === 0) return null;
  return (
    <div className="composer-attachments">
      {attachments.map((path) => (
        <span key={path} className="composer-attachments__chip" title={path}>
          <span className="composer-attachments__chip-name">{path.replace(/\\/g, "/").split("/").pop()}</span>
          <button
            type="button"
            className="composer-attachments__chip-remove"
            onClick={(e) => {
              e.stopPropagation();
              onRemove(path);
            }}
            aria-label="移除附件"
          >
            <X size={12} strokeWidth={2} />
          </button>
        </span>
      ))}
    </div>
  );
}

/** 批注托盘 (pii W1.9)：来自产物阅读器的引用随下一条 prompt 发出。 */
export function ComposerAnnotationChips({
  annotations,
  sessionId,
}: {
  annotations: Annotation[];
  sessionId?: string;
}) {
  if (annotations.length === 0) return null;
  return (
    <div className="composer-annotations" role="group" aria-label={`批注 ${annotations.length}`}>
      <span className="composer-annotations__title">批注（{annotations.length}）</span>
      {annotations.map((item) => (
        <span key={item.id} className="composer-annotations__chip" title={item.text}>
          <span className="composer-annotations__chip-name">{item.path.split("/").pop()}</span>
          <button
            type="button"
            className="composer-annotations__chip-remove"
            aria-label={`移除批注 ${item.path}`}
            onClick={(e) => {
              e.stopPropagation();
              if (sessionId) useAnnotationStore.getState().remove(sessionId, item.id);
            }}
          >
            ×
          </button>
        </span>
      ))}
      <button
        type="button"
        className="composer-annotations__clear"
        onClick={() => {
          if (sessionId) useAnnotationStore.getState().clear(sessionId);
        }}
      >
        清空
      </button>
    </div>
  );
}

/** 「操作类型」场景标签 + 技能胶囊（B2-3 用对话创建插件/技能/专家时插入）。 */
export function ComposerSceneChips({
  sceneTag,
  onClearSceneTag,
  skillChip,
  onClearSkillChip,
}: {
  sceneTag?: { label: string; icon: LucideIcon } | null;
  onClearSceneTag?: () => void;
  skillChip?: SkillChip | null;
  onClearSkillChip?: () => void;
}) {
  return (
    <>
      {sceneTag && (
        <div className="wb-composer__scene-tag" role="group" aria-label={`操作类型 ${sceneTag.label}`}>
          <span className="wb-composer__scene-tag-icon" aria-hidden="true">
            <sceneTag.icon size={14} />
          </span>
          <span className="wb-composer__scene-tag-text">{sceneTag.label}</span>
          <button
            type="button"
            className="wb-composer__scene-tag-remove"
            aria-label={`移除 ${sceneTag.label}`}
            onClick={(e) => {
              e.stopPropagation();
              onClearSceneTag?.();
            }}
          >
            <X size={12} strokeWidth={2} />
          </button>
        </div>
      )}
      {skillChip && (
        <div className="wb-composer__scene-tag wb-composer__skill-chip" role="group" aria-label={`技能 ${skillChip.label}`} data-skill={skillChip.skill}>
          <span className="wb-composer__scene-tag-text">{skillChip.label}</span>
          <button
            type="button"
            className="wb-composer__scene-tag-remove"
            aria-label={`移除技能 ${skillChip.label}`}
            onClick={(e) => {
              e.stopPropagation();
              onClearSkillChip?.();
            }}
          >
            <X size={12} strokeWidth={2} />
          </button>
        </div>
      )}
    </>
  );
}
