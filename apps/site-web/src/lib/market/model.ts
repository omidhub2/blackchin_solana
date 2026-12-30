export interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}
export const intervals = {
  "1m": "1m",
  "15m": "15m",
  "1H": "1h",
  "4H": "4h",
  "1D": "1d",
} as const;
export type Period = keyof typeof intervals;
export function validCandle(bar: Candle): boolean {
  return (
    [bar.t, bar.o, bar.h, bar.l, bar.c, bar.v].every(Number.isFinite) &&
    bar.t > 0 &&
    bar.l > 0 &&
    bar.h >= Math.max(bar.o, bar.c) &&
    bar.l <= Math.min(bar.o, bar.c) &&
    bar.v >= 0
  );
}
export function parseCandles(rows: unknown): Candle[] {
  if (!Array.isArray(rows)) throw new Error("Invalid candle response");
  const candles = rows
    .filter(Array.isArray)
    .map((row) => ({
      t: Number(row[0]),
      o: Number(row[1]),
      h: Number(row[2]),
      l: Number(row[3]),
      c: Number(row[4]),
      v: Number(row[5]),
    }))
    .filter(validCandle)
    .sort((a, b) => a.t - b.t);
  const unique = [
    ...new Map(candles.map((bar) => [bar.t, bar])).values(),
  ].slice(-120);
  if (unique.length < 20) throw new Error("Insufficient candle history");
  return unique;
}
export function ema(candles: Candle[], length = 20): (number | null)[] {
  const result: (number | null)[] = new Array(candles.length).fill(null);
  if (candles.length < length) return result;
  let last =
    candles.slice(0, length).reduce((sum, bar) => sum + bar.c, 0) / length;
  result[length - 1] = last;
  for (let i = length; i < candles.length; i++) {
    last = (candles[i].c - last) * (2 / (length + 1)) + last;
    result[i] = last;
  }
  return result;
}
export const formatPrice = (value: number) =>
  new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: value < 1 ? 4 : 2,
  }).format(value);
