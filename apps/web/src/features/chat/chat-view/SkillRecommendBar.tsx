import { useEffect, useMemo, useState } from "react";
import { skillsList } from "@openbuddy/client/api/skills";
import type { SkillInfo } from "@openbuddy/protocol/skills";

const DISMISS_KEY = "openbuddy.skillSuggestDismissed";

function readDismissed(): boolean {
  try { return localStorage.getItem(DISMISS_KEY) === "1"; } catch { return false; }
}

/**
 * 聊天内技能推荐 (20261202-buddy C5-6 / WorkBuddy skill-recommend-bar 对齐)。
 * 只按最近一条用户消息做轻量关键词匹配；命中才显示，可一键插入 `/skill:<name>`。
 * 样式复用现有 `.pd-composer__chip`，不新增全局 CSS。
 */
export function SkillRecommendBar({
  lastUserText,
  cwd,
  onPick,
  disabled,
}: {
  lastUserText?: string;
  cwd?: string;
  onPick: (text: string) => void;
  disabled?: boolean;
}) {
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [dismissed, setDismissed] = useState(readDismissed);

  useEffect(() => {
    let alive = true;
    skillsList(cwd).then((list) => { if (alive) setSkills(list.filter((skill) => skill.enabled)); }).catch(() => { if (alive) setSkills([]); });
    return () => { alive = false; };
  }, [cwd]);

  const matches = useMemo(() => {
    if (dismissed || disabled || !lastUserText?.trim() || skills.length === 0) return [];
    const text = lastUserText.toLowerCase();
    const used = new Set([...text.matchAll(/\/skill:([a-z0-9_-]+)/g)].map((match) => match[1]));
    const tokens = new Set(text.split(/[\s，。？！、,:;.()（）\[\]【】/]+/).filter((token) => token.length >= 2));
    // Chinese has no spaces: add 2–4 character shingles so「周报」can match「写周报」.
    for (const run of text.match(/[\u4e00-\u9fa5]+/g) ?? []) {
      for (let size = 2; size <= 4; size += 1) {
        for (let i = 0; i + size <= run.length; i += 1) tokens.add(run.slice(i, i + size));
      }
    }
    if (tokens.size === 0) return [];
    return skills
      .filter((skill) => !used.has(skill.name))
      .map((skill) => {
        const haystack = `${skill.name} ${skill.displayName ?? ""} ${skill.description ?? ""}`.toLowerCase();
        const score = [...tokens].reduce((total, token) => total + (haystack.includes(token) ? 1 : 0), 0);
        return { skill, score };
      })
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map((entry) => entry.skill);
  }, [dismissed, disabled, lastUserText, skills]);

  if (matches.length === 0) return null;

  const dismiss = () => {
    setDismissed(true);
    try { localStorage.setItem(DISMISS_KEY, "1"); } catch { /* ignore */ }
  };

  return (
    <div
      aria-label="推荐技能"
      style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8, flexWrap: "wrap", padding: "2px 16px 6px" }}
    >
      <span style={{ fontSize: 12, color: "var(--wb-text-tertiary)" }}>可能用得上</span>
      {matches.map((skill) => (
        <button
          key={skill.name}
          type="button"
          className="pd-composer__chip"
          title={skill.description || skill.displayName || skill.name}
          onClick={() => onPick(`/skill:${skill.name} `)}
        >
          {skill.displayName || skill.name}
        </button>
      ))}
      <button
        type="button"
        aria-label="不再推荐技能"
        title="不再推荐"
        style={{ border: 0, background: "none", padding: 0, cursor: "pointer", fontSize: 13, color: "var(--wb-text-tertiary)" }}
        onClick={dismiss}
      >
        ×
      </button>
    </div>
  );
}
