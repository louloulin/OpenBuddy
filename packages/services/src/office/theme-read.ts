/**
 * P3-2 PPTX 模板读取：从模板 `.pptx` 的 `ppt/theme/theme1.xml` 读出配色（clrScheme）
 * 与字体（fontScheme），映射到最接近的内置 `PptxTheme`。
 *
 * 边界（对齐计划 P3-2「不做 zip 级合并」）：
 * - 只读取主题定义，不改写、不合并模板的版式 / 母版；
 * - 输出是「用哪个内置主题最接近」的建议 + 原始配色，供调用方决定是否替换 theme；
 * - 认不出的配色 / 字体如实返回空值，不猜。
 */

import { PPTX_THEMES, THEMES, type PptxTheme } from "@openbuddy/office-preview/layout";

export interface PptxThemeScheme {
  /** 6 位大写十六进制（不含 #），缺失为 null。 */
  readonly dk1: string | null;
  readonly lt1: string | null;
  readonly accent1: string | null;
  readonly accent2: string | null;
  readonly accent3: string | null;
  readonly accent4: string | null;
  readonly accent5: string | null;
  readonly accent6: string | null;
}

export interface PptxThemeFonts {
  readonly major: string | null;
  readonly minor: string | null;
}

export interface PptxThemeReadResult {
  readonly ok: boolean;
  readonly scheme: PptxThemeScheme;
  readonly fonts: PptxThemeFonts;
  /** 与模板 accent 最接近的内置主题（可直接作为 `ob_pptx` 的 theme 参数）。 */
  readonly nearest: PptxTheme;
  /** 颜色均方差（越小越接近），用于判断匹配可信度。 */
  readonly distance: number;
  readonly issues: readonly string[];
}

const emptyScheme: PptxThemeScheme = { dk1: null, lt1: null, accent1: null, accent2: null, accent3: null, accent4: null, accent5: null, accent6: null };

/** `srgbClr val="1F4E79"` 或 `sysClr lastClr="FFFFFF"`；只取 RGB，系统色无法确定时返回 null。 */
function colorFrom(block: string | undefined): string | null {
  if (!block) return null;
  const srgb = /<a:srgbClr\s+val="([0-9A-Fa-f]{6})"/.exec(block);
  if (srgb) return srgb[1]!.toUpperCase();
  const sys = /<a:sysClr\s+[^>]*lastClr="([0-9A-Fa-f]{6})"/.exec(block);
  if (sys) return sys[1]!.toUpperCase();
  return null;
}

/** 从 `clrScheme` 里按顺序取出 `a:dk1` / `a:lt1` / `a:accent1..6` 的子块。 */
function schemeOf(xml: string): PptxThemeScheme {
  const pick = (tag: string): string | null => {
    const re = new RegExp(`<a:${tag}>([\\s\\S]*?)</a:${tag}>`);
    return colorFrom(re.exec(xml)?.[1]);
  };
  return {
    dk1: pick("dk1"),
    lt1: pick("lt1"),
    accent1: pick("accent1"),
    accent2: pick("accent2"),
    accent3: pick("accent3"),
    accent4: pick("accent4"),
    accent5: pick("accent5"),
    accent6: pick("accent6"),
  };
}

/** majorFont / minorFont 的 latin typeface。 */
function fontsOf(xml: string): PptxThemeFonts {
  const faceOf = (tag: "majorFont" | "minorFont"): string | null => {
    const block = new RegExp(`<a:${tag}>([\\s\\S]*?)</a:${tag}>`).exec(xml)?.[1];
    if (!block) return null;
    const latin = /<a:latin\s+typeface="([^"]*)"/.exec(block)?.[1]?.trim();
    return latin || null;
  };
  return { major: faceOf("majorFont"), minor: faceOf("minorFont") };
}

function rgb(hex: string): [number, number, number] {
  return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
}

/** 两色的平方欧氏距离。 */
function colorDistance(a: string, b: string): number {
  const [r1, g1, b1] = rgb(a);
  const [r2, g2, b2] = rgb(b);
  return (r1 - r2) ** 2 + (g1 - g2) ** 2 + (b1 - b2) ** 2;
}

/** 用模板 accent1/accent2 对每个内置主题的 accent/accent2 求均方差，取最小。 */
function nearestTheme(scheme: PptxThemeScheme): { nearest: PptxTheme; distance: number } {
  const samples: string[] = [scheme.accent1, scheme.accent2].filter((value): value is string => value !== null);
  let best: { nearest: PptxTheme; distance: number } = { nearest: "business", distance: Number.POSITIVE_INFINITY };
  for (const theme of PPTX_THEMES) {
    const palette = THEMES[theme];
    const targets = [palette.accent, palette.accent2];
    let sum = 0;
    samples.forEach((sample, index) => {
      const target = targets[index] ?? targets[0]!;
      sum += colorDistance(sample, target);
    });
    const distance = samples.length > 0 ? sum / samples.length : Number.POSITIVE_INFINITY;
    if (distance < best.distance) best = { nearest: theme, distance };
  }
  return best;
}

/**
 * 从 zip 解出的 `theme1.xml` 文本读取主题。传空或非主题 XML 时 `ok=false`，全部字段为 null，
 * `nearest` 回落到 business（调用方应据 `ok` 决定是否采用）。
 */
export function readPptxTheme(themeXml: string | null | undefined): PptxThemeReadResult {
  const issues: string[] = [];
  if (!themeXml || !themeXml.trim()) {
    return { ok: false, scheme: emptyScheme, fonts: { major: null, minor: null }, nearest: "business", distance: Number.POSITIVE_INFINITY, issues: ["theme1.xml 为空"] };
  }
  if (!/<a:clrScheme[\s>]/.test(themeXml)) {
    return { ok: false, scheme: emptyScheme, fonts: { major: null, minor: null }, nearest: "business", distance: Number.POSITIVE_INFINITY, issues: ["未找到 clrScheme，可能不是主题文件"] };
  }
  const scheme = schemeOf(themeXml);
  if (!scheme.accent1 && !scheme.accent2) issues.push("未读到 accent1/accent2 配色，无法匹配主题");
  const fonts = fontsOf(themeXml);
  if (!fonts.major && !fonts.minor) issues.push("未读到 major/minor 字体（模板可能未声明）");
  const { nearest, distance } = nearestTheme(scheme);
  return { ok: Boolean(scheme.accent1 || scheme.accent2), scheme, fonts, nearest, distance, issues };
}
