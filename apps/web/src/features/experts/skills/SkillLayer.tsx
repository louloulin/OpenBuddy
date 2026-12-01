import type { SkillInfo, SkillTier } from "@openbuddy/protocol/dto";
import "../connectors/mcp-import.css";
import { t } from "@/shared/i18n";

const TIER_KEY: Record<SkillTier, string> = {
  project: "skillTier.project",
  user: "skillTier.user",
  market: "skillTier.market",
  builtin: "skillTier.builtin",
};

/**
 * 技能层级 (B1-10): which tier this copy comes from (项目 > 用户 > 市场 > 内置), whether another
 * copy of the same name wins, and a 改用这一份 button that pins this copy via `skills_set_preferred`.
 */
export function SkillLayer({ skill, busy, onPrefer }: {
  skill: SkillInfo;
  busy?: boolean;
  onPrefer: (skill: SkillInfo) => void;
}) {
  const overridden = skill.active === false;
  return (
    <span className="sk-layer">
      {skill.tier && <span className="sk-inst-ver" data-tier={skill.tier}>{t(TIER_KEY[skill.tier])}</span>}
      {skill.userEdited && <span className="sk-inst-ver">{t("skillTier.edited")}</span>}
      {overridden && (
        <span className="sk-inst-ver sk-layer__shadowed" title={skill.shadowedBy ? t("skillTier.shadowedBy", { path: skill.shadowedBy }) : undefined}>
          {t("skillTier.shadowed")}
        </span>
      )}
      {overridden && skill.path && (
        <button type="button" className="sk-layer__prefer" disabled={busy} onClick={() => onPrefer(skill)}>
          {t("skillTier.useThis")}
        </button>
      )}
    </span>
  );
}
