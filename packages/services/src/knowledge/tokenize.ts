/**
 * 检索分词（KB-2）。
 *
 * §3.8 的硬要求：SQLite `unicode61` 对中文召回极差，投研场景必须用 **CJK bigram**
 * （相邻两字成词）或词典。这里不引第三方分词器：bigram + 拉丁词切分已经足够，
 * 且完全确定性、可离线、可单测。
 *
 * 纯函数，无 IO。
 */

/** CJK 判定（含中日韩常用区 + 假名 + 谚文）。 */
const CJK_RE = /[㐀-䶿一-鿿぀-ゟ゠-ヿ가-힯]/;

/** 极简英文停用词：投研文本里这些词几乎没有区分度。 */
const STOPWORDS = new Set([
  "the", "a", "an", "of", "to", "in", "is", "are", "and", "or", "for", "on", "with",
  "by", "at", "as", "it", "this", "that", "be", "we", "our", "from", "has", "have",
]);

/** 是否是拉丁 / 数字词字符（含大写，后面统一小写化）。 */
const isWordChar = (ch: string): boolean => /[A-Za-z0-9]/.test(ch);

/**
 * 把文本切成检索词。
 *
 * - 拉丁 / 数字连续段 → 一个词（小写化，去停用词）。
 * - CJK 连续段 → 相邻两字的 bigram（长度 1 时退化为单字）。
 * - 其他字符（标点、空白）→ 分隔符。
 */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  const chars = Array.from(text ?? "");
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    if (isWordChar(ch)) {
      let j = i;
      while (j < chars.length && isWordChar(chars[j])) j += 1;
      const word = chars.slice(i, j).join("").toLowerCase();
      if (word && !STOPWORDS.has(word)) out.push(word);
      i = j;
      continue;
    }
    if (CJK_RE.test(ch)) {
      let j = i;
      while (j < chars.length && CJK_RE.test(chars[j])) j += 1;
      const run = chars.slice(i, j);
      if (run.length === 1) {
        out.push(run[0]);
      } else {
        for (let k = 0; k + 1 < run.length; k += 1) out.push(run[k] + run[k + 1]);
      }
      i = j;
      continue;
    }
    i += 1;
  }
  return out;
}

/** 词频表（term → 次数）。 */
export function termFrequencies(text: string): Map<string, number> {
  const tf = new Map<string, number>();
  for (const term of tokenize(text)) tf.set(term, (tf.get(term) ?? 0) + 1);
  return tf;
}

/** 词集合（去重）。 */
export function termSet(text: string): Set<string> {
  return new Set(tokenize(text));
}
