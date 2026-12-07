/**
 * Obsidian 式知识库数据模型（20261206 KB-6）。
 *
 * 与 KB-1 的关键差别：**真相源是用户自己选的文件夹**（vault），不是应用数据目录里的
 * 隐藏笔记库。笔记身份 = 相对 vault 根的路径；正文里的 `[[wikilink]]` 才是链接；
 * front matter 可选。
 *
 * 本文件只放纯类型；解析在 `packages/services/src/knowledge/markdown.ts`，
 * 容器在 `packages/services/src/knowledge/library.ts`。
 */

/** 库状态：是否已选择库根目录、库里有什么。 */
export interface KnowledgeLibraryStatus {
  /** 库根目录（绝对路径）；未选择为 undefined。 */
  root?: string;
  /** 根目录是否存在且可读。 */
  exists: boolean;
  /** 库名（根目录名）。 */
  name?: string;
  /** 笔记数（`.md` 文件）。 */
  notes: number;
  /** 目录数。 */
  dirs: number;
  /** 索引 / 状态最后更新的时间戳（ms）。 */
  updatedAt?: number;
  /** 未解析的 wikilink（歧义或指向不存在的笔记）。 */
  unresolvedLinks: number;
}

/** 树节点：目录或笔记。 */
export interface KnowledgeTreeNode {
  type: "dir" | "note";
  /** 节点名（目录名或文件名含扩展名）。 */
  name: string;
  /** 相对库根的路径（笔记不含 `.md` 后缀）。 */
  path: string;
  /** 子节点（仅目录）。 */
  children?: KnowledgeTreeNode[];
  /** 笔记标题（笔记节点）。 */
  title?: string;
  /** 笔记标签。 */
  tags?: string[];
  /** 笔记字节数。 */
  bytes?: number;
  /** 笔记最后修改时间（ISO）。 */
  updatedAt?: string;
}

/** 一条 `[[wikilink]]`。 */
export interface KnowledgeWikiLink {
  /** 链接目标原文（`[[` 与 `]]` 之间、去掉别名与锚点）。 */
  target: string;
  /** `[[目标|别名]]` 里的别名。 */
  alias?: string;
  /** `[[目标#小节]]` 里的锚点。 */
  heading?: string;
  /** 是否是嵌入（`![[...]]`）。 */
  embed: boolean;
  /** 出现位置（正文行号，1 基）。 */
  line: number;
}

/** 文档大纲（标题层级）。 */
export interface KnowledgeHeading {
  level: number;
  text: string;
  /** 正文行号（1 基）。 */
  line: number;
}

/** 一篇文档（相对路径即身份）。 */
export interface KnowledgeDocument {
  /** 相对库根的路径（不含 `.md`）。 */
  path: string;
  /** 文件名（含 `.md`）。 */
  fileName: string;
  /** 标题：正文首个 H1 → front matter `title` → 文件名。 */
  title: string;
  /** 完整文件内容（front matter + 正文）。 */
  content: string;
  /** 正文（不含 front matter）。 */
  body: string;
  /** front matter 原始行（未识别的键原样保留）。 */
  frontMatter: string;
  /** front matter 解析结果（最小 YAML 子集）。 */
  meta: Record<string, unknown>;
  /** 标签：front matter `tags` + 正文 `#tag`。 */
  tags: string[];
  /** 正文里的 wikilink。 */
  links: KnowledgeWikiLink[];
  /** 大纲。 */
  headings: KnowledgeHeading[];
  /** 别名（front matter `aliases`）。 */
  aliases: string[];
  /** 内容哈希（sha256 前 16 位）。 */
  hash: string;
  /** 字节数。 */
  bytes: number;
  /** 最后修改时间（ISO）。 */
  updatedAt: string;
}

/** 反向链接：谁引用了这篇笔记。 */
export interface KnowledgeBacklink {
  /** 来源笔记路径。 */
  from: string;
  /** 来源标题。 */
  title: string;
  /** 引用所在的行号。 */
  line: number;
  /** 引用所在行文本（截断）。 */
  context: string;
}

/** 写入结果（含冲突信息）。 */
export interface KnowledgeWriteResult {
  path: string;
  hash: string;
  /** 写入时间（ISO）。 */
  updatedAt: string;
  /** 冲突：磁盘内容与预期哈希不一致，未写入。 */
  conflict?: KnowledgeConflict;
}

/** 写入冲突。 */
export interface KnowledgeConflict {
  path: string;
  /** 客户端编辑时读到的哈希。 */
  expectedHash: string;
  /** 磁盘当前的哈希。 */
  actualHash: string;
  /** 磁盘当前内容（供用户对比）。 */
  currentContent: string;
}

/** 旧隐藏库导入结果。 */
export interface KnowledgeImportLegacyResult {
  /** 已导入的路径。 */
  imported: string[];
  /** 已存在而跳过的路径。 */
  skipped: string[];
  /** 导入目录（相对库根）。 */
  folder: string;
}

/** 库内搜索命中（复用 KB-2 命中结构）。 */
export interface KnowledgeLibrarySearchHit {
  path: string;
  title: string;
  /** 命中片段。 */
  snippet: string;
  /** 得分。 */
  score: number;
  /** 命中的章节标题。 */
  headingPath?: string;
  /** 命中的标签。 */
  tags?: string[];
}
