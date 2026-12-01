// Static and local-dir market catalogs (connector / skill / unified / expert). Split out of dto.ts
// (B0-5) to keep it within the size budget. Re-exported by dto.ts, so the public surface is unchanged.
// ---------- connector marketplace (read live from a local data dir) ----------

/** One connector category chip (mirrors the Rust `ConnectorCategory`). */
export interface ConnectorCategory {
  id: string;
  zh: string;
}

/** One connector card (mirrors the Rust `ConnectorItem`, camelCase). */
export interface ConnectorItem {
  id: string;
  name: string;
  nameEn?: string;
  desc: string;
  descEn?: string;
  /** Directory key — locates `icons/<source>.*` and `connectors/<source>/mcp.json`. */
  source: string;
  /** "mcp" | "cli" | "skill-only" | "unknown". */
  kind: string;
  /** "token" | "server-side" | "oneid-token" | undefined. */
  authMode?: string;
  /** Example prompts (zh). */
  examplesZh: string[];
  /** Derived category id. */
  cat: string;
  /** Absolute local icon path — feed to `connectorsIcon`. */
  iconLocal?: string;
  /** Token-authorization form schema (token-mode connectors only). */
  tokenSchema?: TokenSchema;
}

/** One field in a token-schema form (mirrors Rust `TokenField`). */
export interface TokenField {
  /** Env-var name the value is injected as (e.g. `WENDAO_API_KEY`). */
  key: string;
  label?: string;
  /** "password" → masked input; otherwise plain text. */
  type?: string;
  required?: boolean;
  placeholder?: string;
  description?: string;
}

/** The `token-schema.json` payload (mirrors Rust `TokenSchema`). */
export interface TokenSchema {
  title?: string;
  description?: string;
  docUrl?: string;
  docLabel?: string;
  fields: TokenField[];
}

/** Catalog payload returned by `connectors_load`. */
export interface ConnectorCatalog {
  root: string;
  categories: ConnectorCategory[];
  connectors: ConnectorItem[];
}

// ---------- skill catalog (runtime scan of agents + builtin dirs) ----------

/** One skill category chip (mirrors the Rust `SkillCategory`). */
export interface SkillCategory {
  id: string;
  zh: string;
}

/** One skill card (mirrors the Rust `SkillItem`, camelCase). */
export interface SkillItem {
  /** Skill name from frontmatter (falls back to the directory name). */
  id: string;
  name: string;
  desc: string;
  descEn?: string;
  version?: string;
  whenToUse?: string;
  /** Absolute directory containing the SKILL.md. */
  sourceDir: string;
  /** "connector" (from a connector package) | "builtin". */
  origin: "connector" | "builtin";
  /** Owning connector source name (connector origin only). */
  plugin?: string;
  /** Absolute local icon path (connector skills) — feed to `connectorsIcon`. */
  iconLocal?: string;
  /** Derived category id. */
  cat: string;
  /** Built-in skills are featured (精选). */
  featured?: boolean;
}

/** Catalog payload returned by `skills_catalog_load`. */
export interface SkillCatalog {
  root: string;
  builtinRoot: string;
  categories: SkillCategory[];
  skills: SkillItem[];
}

// ---------- unified market catalogs (built-in static data) ----------

/** A browsable skill in the static 技能 marketplace (截图 3). The actual install
 *  path for openbuddy is local (import a SKILL.md / folder); these entries just
 *  reproduce the WorkBuddy catalog UI. */
export interface SkillCatalogItem {
  id: string;
  name: string;
  desc: string;
  /** Segment the card belongs to: 推荐 / SkillHub / 套件. */
  seg: "recommend" | "skillhub" | "plugin";
  /** Category id within the segment's filter row ("" = uncategorized). */
  cat: string;
  /** Shows in the 精选技能 row at the top. */
  featured?: boolean;
  /** Optional recommendation label on a featured card. */
  reason?: string;
  /** Brand color hint for the letter-avatar icon (e.g. "#1d6f42"). */
  color?: string;
}

/** A skill category chip label (截图 3 filter row). */
export interface SkillCategory {
  id: string;
  zh: string;
}

/** A browsable connector in the static 连接器 list (截图 4). These are MCP-type
 *  connectors; "+" opens the MCP 服务管理 modal rather than one-click install. */
export interface ConnectorCatalogItem {
  id: string;
  name: string;
  desc: string;
  /** Brand color hint for the letter-avatar icon. */
  color?: string;
}

/** Raw mcp.json file content returned by the `mcp_config_read` command. */
export interface McpConfigFile {
  filePath: string;
  content: string;
}

// ---------- expert marketplace (read live from a local data dir) ----------

/** One expert category (mirrors the Rust `ExpertCategory`). */
export interface ExpertCategory {
  id: string;
  zh: string;
  en: string;
}

/** One expert / team card (mirrors the Rust `ExpertItem`, camelCase). */
export interface ExpertItem {
  id: string;
  cat: string;
  name: string;
  nameEn?: string;
  /** Profession / 职称 — the bold card title. */
  title: string;
  titleEn?: string;
  desc: string;
  tags: string[];
  /** "agent" | "team". */
  type: "agent" | "team" | string;
  author?: string;
  /** operationalTag text — the 特邀专家 ribbon; absent when not set. */
  ribbon?: string;
  /** Default starter prompt (zh) — used to seed the summon persona. */
  init?: string;
  opc?: boolean;
  /** Pinned sort slot (displayPosition). */
  pos?: number;
  updated?: string;
  /** Absolute local avatar path — feed to `expertsThumbnail`. */
  avatarLocal?: string;
  /** COS fallback URL (used if the local file is missing). */
  avatarUrl?: string;
  /** Plugin directory name — used to locate `agents/<agentName>.md`. */
  plugin?: string;
  /** Agent markdown filename stem (lead agent for teams). */
  agentName?: string;
  /** Quick prompts ("试试这样问我") from the manifest. */
  quickPrompts?: string[];
}

/** Catalog payload returned by `experts_load`. */
export interface ExpertCatalog {
  root: string;
  categories: ExpertCategory[];
  experts: ExpertItem[];
  /** 精选场景 parsed from `<root>/_meta/featuredScenes.json` (may be empty). */
  featuredScenes: CatalogFeaturedScene[];
}

/** A 精选场景 as returned by the backend (local banner resolved when present). */
export interface CatalogFeaturedScene {
  id: string;
  zh: string;
  expertIds: string[];
  /** Absolute local banner path — feed to `expertsImageBytes`. */
  imageLocal?: string;
  /** COS fallback URL. */
  imageUrl?: string;
}

/** A featured-scene banner as rendered (catalog scene or the gradient fallback
 *  authored in `featured-scenes.ts`). */
export interface FeaturedScene {
  id: string;
  zh: string;
  expertIds: string[];
  /** Absolute local banner path — feed to `expertsImageBytes`. */
  imageLocal?: string;
  /** Remote banner image (COS); when absent, the local gradient is used. */
  image?: string;
  /** Gradient endpoints for the offline fallback banner. */
  from?: string;
  to?: string;
}
