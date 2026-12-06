/**
 * 向量通道（KB-2，可选）。
 *
 * §3.4：知识库有**独立的 embedding 配置**，与记忆物理隔离但共用 provider 库；
 * 未配置时**只降级为 FTS**，绝不回退到记忆。§3.8：BYOK 本地优先，默认离线。
 *
 * 这里只定义接口与纯函数——具体 provider 由宿主在有配置时注入，检索管线按
 * 「有向量就融合、没有就纯 FTS」运行。
 */

/** 可插拔的 embedding provider。 */
export interface KnowledgeEmbeddingProvider {
  /** provider 标识（写入索引，换 provider 即失效缓存）。 */
  id: string;
  /** 向量维度。 */
  dims: number;
  /** 批量编码（顺序必须与输入一致）。 */
  embed(texts: string[]): Promise<number[][]>;
}

/** 向量归一化（就地返回新数组）；零向量原样返回。 */
export function normalizeVector(vec: number[]): number[] {
  let norm = 0;
  for (const v of vec) norm += v * v;
  if (norm === 0) return vec.slice();
  const len = Math.sqrt(norm);
  return vec.map((v) => v / len);
}

/** 余弦相似度（输入需已归一化；长度不同按较短者截断）。 */
export function cosineSimilarity(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  for (let i = 0; i < n; i += 1) dot += a[i] * b[i];
  return dot;
}
