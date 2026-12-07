import type {
  KnowledgeChunk,
  KnowledgeNote,
  KnowledgeNoteMeta,
  KnowledgeSearchHit,
  KnowledgeSearchOptions,
  KnowledgeSectionKind,
} from "@openbuddy/protocol/knowledge";
import { chunkNote } from "./chunking.js";
import { cosineSimilarity, normalizeVector, type KnowledgeEmbeddingProvider } from "./embedding.js";
import { termFrequencies, tokenize } from "./tokenize.js";

/**
 * 检索管线（KB-2）。
 *
 * ```
 * query
 *  ├─ BM25（倒排表，中文 CJK bigram）─┐
 *  └─ 向量 KNN（可选，无 provider 时不参与）─┴→ 加权 RRF（只看序位）→ 过滤 → 时间衰减 → MMR 去冗余 → 片段
 * ```
 *
 * §3.3 的四个要点都在这里：加权 RRF 只看序位、MMR 去冗余、双零时复位默认值、
 * 时间衰减与标的 / 多空方向过滤（§3.8）。全部纯函数 + 可序列化索引，无 IO。
 */

/** BM25 参数。 */
const K1 = 1.2;
const B = 0.75;
/** 默认时间衰减半衰期（天）。 */
export const DEFAULT_HALF_LIFE_DAYS = 180;
/** 默认 RRF 常数。 */
export const DEFAULT_RRF_K = 60;
/** 默认 MMR λ。 */
export const DEFAULT_MMR_LAMBDA = 0.7;
/** 默认 BM25 通道权重。 */
export const DEFAULT_TEXT_WEIGHT = 1;
/** 默认向量通道权重。 */
export const DEFAULT_VECTOR_WEIGHT = 0.7;

/** 落盘的检索索引（可重建缓存；真相源永远是 `.md`）。 */
export interface KnowledgeSearchIndexFile {
  version: 1;
  builtAt: string;
  chunks: KnowledgeChunk[];
  /** chunkId → token 数（BM25 长度归一用）。 */
  lengths: Record<string, number>;
  /** term → [chunkId, tf] 倒排表。 */
  postings: Record<string, Array<[string, number]>>;
  /** 块总数。 */
  chunkCount: number;
  /** 平均块长度。 */
  avgLen: number;
  /** noteId → 笔记内容哈希（增量重建凭据）。 */
  noteHashes: Record<string, string>;
  /** 向量（可选）：chunkId → 归一化向量。 */
  vectors?: Record<string, number[]>;
  /** 向量来源（provider id + 维度）；换 provider 即失效。 */
  embedding?: { providerId: string; dims: number };
}

/** 重建统计。 */
export interface KnowledgeIndexBuildStats {
  notes: number;
  chunks: number;
  /** 复用未变笔记的块数。 */
  reusedChunks: number;
  /** 重新切分的笔记数。 */
  rechunkedNotes: number;
  /** 丢弃的过期笔记数。 */
  droppedNotes: number;
  /** 新向量数量（0 = 未配置 provider）。 */
  embeddedChunks: number;
}

/** 索引起始形状。 */
export function emptySearchIndex(builtAt: string): KnowledgeSearchIndexFile {
  return {
    version: 1,
    builtAt,
    chunks: [],
    lengths: {},
    postings: {},
    chunkCount: 0,
    avgLen: 0,
    noteHashes: {},
  };
}

/**
 * 构建 / 增量更新检索索引。
 *
 * 增量策略：**笔记内容哈希没变就复用上一版的块**（不重新解析 Markdown、不重新嵌入）；
 * 变了的笔记重新切块；删掉的笔记连带丢弃。向量缺失的块才重新嵌入。
 */
export async function buildSearchIndex(
  notes: readonly KnowledgeNote[],
  options: { previous?: KnowledgeSearchIndexFile; now?: () => Date; embedding?: KnowledgeEmbeddingProvider } = {},
): Promise<{ index: KnowledgeSearchIndexFile; stats: KnowledgeIndexBuildStats }> {
  const previous = options.previous;
  const prevChunks = new Map((previous?.chunks ?? []).map((c) => [c.id, c]));
  const prevHashes = previous?.noteHashes ?? {};
  const embeddingUsable =
    !!options.embedding && !!previous?.embedding && previous.embedding.providerId === options.embedding.id && previous.embedding.dims === options.embedding.dims;

  const chunks: KnowledgeChunk[] = [];
  const noteHashes: Record<string, string> = {};
  const reusedChunkIds = new Set<string>();
  const toEmbed: KnowledgeChunk[] = [];
  let reusedChunks = 0;
  let rechunkedNotes = 0;

  for (const note of notes) {
    const hash = note.hash ?? "";
    noteHashes[note.id] = hash;
    const prevNoteChunks = (previous?.chunks ?? []).filter((c) => c.noteId === note.id);
    if (hash && prevHashes[note.id] === hash && prevNoteChunks.length > 0) {
      chunks.push(...prevNoteChunks);
      reusedChunks += prevNoteChunks.length;
      for (const c of prevNoteChunks) reusedChunkIds.add(c.id);
      continue;
    }
    rechunkedNotes += 1;
    const fresh = chunkNote(note);
    chunks.push(...fresh);
  }

  const droppedNotes = Object.keys(prevHashes).filter((id) => !(id in noteHashes)).length;

  // 倒排表（BM25）。
  // 检索文本 = 笔记标题 + 标题路径 + 标签 + 块正文：标题与标签也是检索面，
  // 但**不混进块正文**，命中片段因此始终是正文原句。
  const noteById = new Map(notes.map((n) => [n.id, n]));
  const lengths: Record<string, number> = {};
  const postings: Record<string, Array<[string, number]>> = {};
  const searchTexts: Record<string, string> = {};
  let totalLen = 0;
  for (const chunk of chunks) {
    const owner = noteById.get(chunk.noteId);
    const searchText = [
      owner?.title ?? "",
      chunk.headingPath,
      owner?.tags?.join(" ") ?? "",
      chunk.text,
    ]
      .filter(Boolean)
      .join(" ");
    searchTexts[chunk.id] = searchText;
    const tf = termFrequencies(searchText);
    lengths[chunk.id] = searchText.length;
    totalLen += searchText.length;
    for (const [term, count] of tf) {
      const list = postings[term] ?? (postings[term] = []);
      list.push([chunk.id, count]);
    }
  }

  const index: KnowledgeSearchIndexFile = {
    version: 1,
    builtAt: (options.now ?? (() => new Date()))().toISOString(),
    chunks,
    lengths,
    postings,
    chunkCount: chunks.length,
    avgLen: chunks.length ? totalLen / chunks.length : 0,
    noteHashes,
  };

  // 向量通道（可选）：只对缺失 / 失效的块嵌入。
  let embeddedChunks = 0;
  if (options.embedding) {
    const provider = options.embedding;
    const vectors: Record<string, number[]> = {};
    if (embeddingUsable && previous?.vectors) {
      for (const [id, vec] of Object.entries(previous.vectors)) {
        if (reusedChunkIds.has(id)) vectors[id] = vec;
      }
    }
    for (const chunk of chunks) {
      if (vectors[chunk.id]) continue;
      toEmbed.push(chunk);
    }
    if (toEmbed.length > 0) {
      const embedded = await provider.embed(toEmbed.map((c) => searchTexts[c.id] ?? c.text));
      toEmbed.forEach((chunk, i) => {
        const vec = embedded[i];
        if (Array.isArray(vec) && vec.length > 0) {
          vectors[chunk.id] = normalizeVector(vec);
          embeddedChunks += 1;
        }
      });
    }
    if (Object.keys(vectors).length > 0) {
      index.vectors = vectors;
      index.embedding = { providerId: provider.id, dims: provider.dims };
    }
  }

  const stats: KnowledgeIndexBuildStats = {
    notes: notes.length,
    chunks: chunks.length,
    reusedChunks,
    rechunkedNotes,
    droppedNotes,
    embeddedChunks,
  };
  return { index, stats };
}

/** BM25 打分，返回 chunkId → 分数（无命中项不出现）。 */
export function bm25Scores(index: KnowledgeSearchIndexFile, query: string): Map<string, number> {
  const scores = new Map<string, number>();
  const N = index.chunkCount;
  if (N === 0) return scores;
  const terms = [...new Set(tokenize(query))];
  if (terms.length === 0) return scores;
  const avgLen = index.avgLen || 1;
  for (const term of terms) {
    const posting = index.postings[term];
    if (!posting || posting.length === 0) continue;
    const df = posting.length;
    const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
    for (const [chunkId, tf] of posting) {
      const len = index.lengths[chunkId] ?? avgLen;
      const denom = tf + K1 * (1 - B + (B * len) / avgLen);
      const contribution = idf * ((tf * (K1 + 1)) / (denom || 1));
      scores.set(chunkId, (scores.get(chunkId) ?? 0) + contribution);
    }
  }
  return scores;
}

/** 向量 KNN：返回 chunkId → 余弦相似度（只保留正相似度）。 */
export function vectorScores(index: KnowledgeSearchIndexFile, queryVector: number[]): Map<string, number> {
  const scores = new Map<string, number>();
  if (!index.vectors) return scores;
  for (const [chunkId, vec] of Object.entries(index.vectors)) {
    const sim = cosineSimilarity(queryVector, vec);
    if (sim > 0) scores.set(chunkId, sim);
  }
  return scores;
}

/** RRF 融合：只看序位，不看原始分数量纲。 */
export function reciprocalRankFusion(
  rankings: Array<{ ids: string[]; weight: number }>,
  k: number = DEFAULT_RRF_K,
): Map<string, number> {
  const fused = new Map<string, number>();
  for (const ranking of rankings) {
    if (ranking.weight <= 0) continue;
    ranking.ids.forEach((id, i) => {
      const rank = i + 1;
      fused.set(id, (fused.get(id) ?? 0) + ranking.weight / (k + rank));
    });
  }
  return fused;
}

/** MMR 去冗余：在候选里挑出「相关又不重复」的一组。 */
export function selectByMmr(
  candidates: Array<{ id: string; score: number }>,
  opts: { lambda: number; similarity: (a: string, b: string) => number },
): Array<{ id: string; score: number }> {
  if (candidates.length === 0) return [];
  const max = candidates.reduce((m, c) => Math.max(m, c.score), 0) || 1;
  const pool = candidates.map((c) => ({ ...c, relevance: c.score / max }));
  const selected: Array<{ id: string; score: number; relevance: number }> = [];
  const remaining = [...pool];
  while (remaining.length > 0) {
    let bestIndex = 0;
    let bestValue = -Infinity;
    for (let i = 0; i < remaining.length; i += 1) {
      const cand = remaining[i];
      let maxSim = 0;
      for (const picked of selected) maxSim = Math.max(maxSim, opts.similarity(cand.id, picked.id));
      const value = opts.lambda * cand.relevance - (1 - opts.lambda) * maxSim;
      if (value > bestValue) {
        bestValue = value;
        bestIndex = i;
      }
    }
    const [picked] = remaining.splice(bestIndex, 1);
    selected.push(picked);
  }
  return selected.map((s) => ({ id: s.id, score: s.score }));
}

/** 时间衰减因子（半衰期 `halfLifeDays` 天；越旧越低）。 */
export function decayFactor(iso: string | undefined, halfLifeDays: number, now: number): number {
  if (!iso) return 1;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return 1;
  const ageDays = Math.max(0, (now - ts) / 86_400_000);
  if (halfLifeDays <= 0) return 1;
  return Math.pow(0.5, ageDays / halfLifeDays);
}

/** 命中片段：取首个命中词的上下文窗口。 */
export function makeChunkSnippet(text: string, query: string, maxLen = 140): string {
  const clean = (text ?? "").replace(/\r/g, "").trim();
  if (!clean) return "";
  const terms = [...new Set(tokenize(query))];
  const lower = clean.toLowerCase();
  let idx = -1;
  for (const term of terms) {
    const found = lower.indexOf(term.toLowerCase());
    if (found >= 0 && (idx < 0 || found < idx)) idx = found;
  }
  if (idx < 0) {
    const head = clean.slice(0, maxLen);
    return head.length < clean.length ? head + "…" : head;
  }
  const start = Math.max(0, idx - Math.floor(maxLen / 3));
  const snippet = clean.slice(start, start + maxLen);
  return (start > 0 ? "…" : "") + snippet + (start + maxLen < clean.length ? "…" : "");
}

/** 候选块过滤器需要的笔记元数据。 */
export type NoteMetaLookup = (noteId: string) => KnowledgeNoteMeta | undefined;

/** 检索主流程（纯函数；向量通道需要调用方提供查询向量）。 */
export function runSearch(
  index: KnowledgeSearchIndexFile,
  query: string,
  options: KnowledgeSearchOptions & { now?: number; noteMeta: NoteMetaLookup; queryVector?: number[] },
): { hits: KnowledgeSearchHit[]; candidates: number; mode: "fts" | "fts+vector" } {
  const limit = Math.max(1, Math.min(options.limit ?? 20, 200));
  const now = options.now ?? Date.now();
  const textWeight = options.textWeight ?? DEFAULT_TEXT_WEIGHT;
  const vectorWeight = options.vectorWeight ?? DEFAULT_VECTOR_WEIGHT;
  const rrfK = options.rrfK ?? DEFAULT_RRF_K;
  const mmrLambda = options.mmrLambda ?? DEFAULT_MMR_LAMBDA;
  const halfLife = options.halfLifeDays ?? DEFAULT_HALF_LIFE_DAYS;

  const byId = new Map(index.chunks.map((c) => [c.id, c]));
  const rankings: Array<{ ids: string[]; weight: number }> = [];
  const fts = bm25Scores(index, query);
  if (fts.size > 0) {
    rankings.push({ ids: [...fts.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id), weight: textWeight });
  }
  const hasVector = !!index.vectors && !!options.queryVector;
  if (hasVector && options.queryVector) {
    const vec = vectorScores(index, options.queryVector);
    if (vec.size > 0) {
      rankings.push({
        ids: [...vec.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id),
        weight: vectorWeight,
      });
    }
  }
  const mode: "fts" | "fts+vector" = hasVector ? "fts+vector" : "fts";
  if (rankings.length === 0) return { hits: [], candidates: 0, mode };

  const fused = reciprocalRankFusion(rankings, rrfK);

  // 过滤（标的 / 多空方向 / 实体类型 / 语义章节）。
  const filtered: Array<{ id: string; score: number }> = [];
  for (const [id, score] of fused) {
    const chunk = byId.get(id);
    if (!chunk) continue;
    const meta = options.noteMeta(chunk.noteId);
    if (!meta) continue;
    if (options.tickers?.length && (!meta.ticker || !options.tickers.includes(meta.ticker))) continue;
    if (options.stances?.length && (!meta.stance || !options.stances.includes(meta.stance))) continue;
    if (options.kinds?.length && !options.kinds.includes(meta.kind)) continue;
    if (options.sections?.length && !options.sections.includes(chunk.section)) continue;
    const decay = decayFactor(meta.asOf ?? meta.updatedAt, halfLife, now);
    filtered.push({ id, score: score * decay });
  }
  filtered.sort((a, b) => b.score - a.score);
  const pool = filtered.slice(0, Math.max(limit * 8, 40));

  // MMR 去冗余。
  const similarity = (a: string, b: string): number => {
    const ca = byId.get(a);
    const cb = byId.get(b);
    if (!ca || !cb) return 0;
    if (index.vectors && index.vectors[a] && index.vectors[b]) {
      return cosineSimilarity(index.vectors[a], index.vectors[b]);
    }
    const sa = new Set(tokenize(ca.text));
    const sb = new Set(tokenize(cb.text));
    if (sa.size === 0 || sb.size === 0) return 0;
    let inter = 0;
    for (const t of sa) if (sb.has(t)) inter += 1;
    return inter / (sa.size + sb.size - inter);
  };
  const selected = selectByMmr(pool, { lambda: mmrLambda, similarity });

  const maxScore = selected.length > 0 ? selected[0].score || 1 : 1;
  const hits: KnowledgeSearchHit[] = [];
  for (const item of selected.slice(0, limit)) {
    const chunk = byId.get(item.id);
    if (!chunk) continue;
    const meta = options.noteMeta(chunk.noteId);
    if (!meta) continue;
    hits.push({
      chunkId: chunk.id,
      noteId: chunk.noteId,
      noteTitle: meta.title,
      noteKind: meta.kind,
      ticker: meta.ticker,
      stance: meta.stance,
      headingPath: chunk.headingPath,
      section: chunk.section,
      snippet: makeChunkSnippet(chunk.text, query),
      score: item.score,
      relevance: item.score / maxScore,
      startLine: chunk.startLine,
      endLine: chunk.endLine,
      page: chunk.page,
      table: chunk.table,
      sourceTitle: meta.source?.title,
      asOf: meta.asOf,
      updatedAt: meta.updatedAt,
      noteHash: meta.hash,
    });
  }
  return { hits, candidates: filtered.length, mode };
}

/** 章节过滤类型（供命令层透传）。 */
export type { KnowledgeSectionKind };
