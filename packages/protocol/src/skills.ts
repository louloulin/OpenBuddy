// ---------- skills (x.ai/skills) ----------
// Split out of dto.ts (B1c) so the shared DTO file stays inside its boundary size budget.

export interface SkillInfo {
  name: string;
  displayName?: string;
  description?: string;
  /** Where the skill was discovered: "local" | "repo" | "user" | "server" | "bundled" | "plugin". */
  scope?: string;
  enabled: boolean;
  userInvocable?: boolean;
  /** Filesystem path to the skill directory (when available). */
  path?: string;
  /** Frontmatter version (B1c: the installed view shows it). */
  version?: string;
  /** Copied into `<pi>/skills` by 技能市场 (B1c): batch switches and removal own these files. */
  market?: boolean;
  /** B1-10: precedence tier of this copy (项目 > 用户创建 > 市场 > 内置). */
  tier?: SkillTier;
  /** B1-10: false when another copy with the same name wins. */
  active?: boolean;
  /** B1-10: path of the winning copy when this one is overridden. */
  shadowedBy?: string;
  /** B1-10: paths of the other copies with the same name (switch with `skills_set_preferred`). */
  alternatives?: string[];
  /** B1-10: registry plugin that owns this skill. */
  pluginId?: string;
  /** B1-10: files changed since the plugin recorded its hashes. */
  userEdited?: boolean;
  /** B1-10: front matter `agent_created: true`. */
  agentCreated?: boolean;
}

/** B1-10: skill precedence tiers, highest first. */
export type SkillTier = 'project' | 'user' | 'market' | 'builtin';

/** `skills_import_claude` (B1-10): Claude Code skill dirs registered in place. */
export interface ClaudeSkillImportResult {
  imported: Array<{ id: string; name: string; path: string; scope: 'user' | 'project'; already: boolean }>;
  skipped: Array<{ path: string; reason: string }>;
}

/** `skills_install_from_catalog` (B1c): one copied skill or one directory that failed. */
export interface SkillInstallation {
  name: string;
  path: string;
  /** True when the skill was already installed and nothing was copied. */
  already: boolean;
  version?: string;
}

export interface SkillInstallResult {
  installed: SkillInstallation[];
  failed: Array<{ dir: string; error: string }>;
}

/** `skills_export_zip` (B1c): the archive written to the user's chosen target. */
export interface SkillExportResult {
  path: string;
  bytes: number;
  files: string[];
}
