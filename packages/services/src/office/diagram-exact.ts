/**
 * Exact fixed-point arithmetic for sankey sums (no float rounding). Split out of diagram.ts to keep
 * that module within the line budget; pure and browser-safe.
 */
export type Fixed = { digits: bigint; scale: number };

/** Exact fixed-point form of a plain number string (exponent applied), for sums without float rounding. */
const exactDecimal = (text: string): Fixed => {
  const match = text.replace(/^\+/, "").match(/^(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/)!;
  const fraction = match[2] ?? "";
  let digits = BigInt(`${match[1] ?? ""}${fraction}` || "0");
  let scale = fraction.length - Number(match[3] ?? 0);
  if (scale < 0) {
    digits *= 10n ** BigInt(-scale);
    scale = 0;
  }
  return { digits, scale };
};

export const exactSum = (texts: readonly string[]): Fixed => {
  const parts = texts.map(exactDecimal);
  const scale = Math.max(0, ...parts.map((part) => part.scale));
  return { digits: parts.reduce((sum, part) => sum + part.digits * 10n ** BigInt(scale - part.scale), 0n), scale };
};

export const exactCompare = (a: Fixed, b: Fixed): number => {
  const scale = Math.max(a.scale, b.scale);
  const left = a.digits * 10n ** BigInt(scale - a.scale);
  const right = b.digits * 10n ** BigInt(scale - b.scale);
  return left === right ? 0 : left > right ? 1 : -1;
};
