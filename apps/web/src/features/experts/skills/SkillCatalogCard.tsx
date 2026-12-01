import type { SkillItem } from "@openbuddy/protocol/dto";
import { AddIcon, CheckIcon, SparklesIcon } from "@openbuddy/ui/icon/icons/index";
import { ConnectorIcon } from "../shared/ConnectorIcon";
import { LetterAvatar } from "@openbuddy/ui/LetterAvatar";

/** One skill card in the catalog grid. Connector skills show their
 *  connector icon; built-in skills fall back to a letter tile. Clicking the
 *  card body opens the detail view; the + button installs directly. */
export function SkillCatalogCard({
  skill, installed, onAdd, onOpen,
}: {
  skill: SkillItem;
  installed?: boolean;
  onAdd: (skill: SkillItem) => void;
  onOpen: (skill: SkillItem) => void;
}) {
  return (
    <article className={`sk-card${installed ? " sk-card--installed" : ""}`}
      onClick={() => onOpen(skill)} style={{ cursor: "pointer" }}>
      <div className="sk-card-top">
        {skill.iconLocal ? (
          <ConnectorIcon local={skill.iconLocal} name={skill.name} size={32} shape="square" />
        ) : (
          <LetterAvatar name={skill.name} size={32} shape="square" />
        )}
        <button type="button"
          className={`sk-add${installed ? " sk-add--done" : ""}`}
          title={installed ? "已安装" : "安装 / 导入"}
          onClick={(e) => { e.stopPropagation(); !installed && onAdd(skill); }}
          disabled={installed}>
          {installed ? <CheckIcon size="sm" /> : <AddIcon size="sm" />}
        </button>
      </div>
      <div className="sk-card-title">
        {skill.featured && <SparklesIcon size={12} className="sk-card-star" />}
        <span className="sk-card-name-text">{skill.name}</span>
      </div>
      <p className="sk-card-desc">{skill.desc || "（无描述）"}</p>
      {(skill.origin || skill.version) && (
        <div className="sk-card-meta">
          {skill.origin === "builtin" && <span className="sk-badge sk-badge--builtin">内置</span>}
          {skill.origin === "connector" && <span className="sk-badge sk-badge--connector">{skill.plugin || "连接器"}</span>}
          {skill.version && <span className="sk-badge">v{skill.version}</span>}
        </div>
      )}
    </article>
  );
}
