import type { UTCTimestamp } from "lightweight-charts";

export function sampleCandles(price: number, symbol: string, period: number) {
  let seed = symbol.split("").reduce((sum, c) => sum + c.charCodeAt(0), period);
  let previous = price * 0.97;
  const rows = Array.from({ length: 240 }, (_, index) => {
    seed = (seed * 16807) % 2147483647;
    const close =
      price *
      (0.97 +
        index * 0.00012 +
        Math.sin(index * 0.17) * 0.008 +
        (seed / 2147483647 - 0.5) * 0.004);
    const open = previous;
    previous = close;
    return {
      time: ((Math.floor(Date.now() / 60000 / period) - 239 + index) *
        period *
        60) as UTCTimestamp,
      open,
      close,
      high: Math.max(open, close) * 1.002,
      low: Math.min(open, close) * 0.998,
    };
  });
  const offset = price - rows.at(-1)!.close;
  return rows.map((row) => ({
    ...row,
    open: row.open + offset,
    close: row.close + offset,
    high: row.high + offset,
    low: row.low + offset,
  }));
}
export type Candle = ReturnType<typeof sampleCandles>[number];
export function exponential(values: number[], period: number) {
  const result: number[] = [];
  if (values.length < period) return result;
  let previous =
    values.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  result[period - 1] = previous;
  for (let i = period; i < values.length; i++) {
    previous =
      (values[i] * 2) / (period + 1) + previous * (1 - 2 / (period + 1));
    result[i] = previous;
  }
  return result;
}
export function rsi(values: number[], period = 14) {
  const result: number[] = [];
  if (values.length <= period) return result;
  let gain = 0,
    loss = 0;
  for (let i = 1; i <= period; i++) {
    const change = values[i] - values[i - 1];
    gain += Math.max(change, 0) / period;
    loss += Math.max(-change, 0) / period;
  }
  const value = () =>
    gain === 0 && loss === 0
      ? 50
      : loss === 0
        ? 100
        : 100 - 100 / (1 + gain / loss);
  result[period] = value();
  for (let i = period + 1; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    gain = (gain * (period - 1) + Math.max(change, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-change, 0)) / period;
    result[i] = value();
  }
  return result;
}
export function macd(values: number[]) {
  const fast = exponential(values, 12),
    slow = exponential(values, 26);
  const line = values.slice(25).map((_, i) => fast[i + 25] - slow[i + 25]);
  const signal = exponential(line, 9);
  return { line, signal };
}
export function bollinger(rows: Candle[], period = 20) {
  return rows.slice(period - 1).map((row, i) => {
    const values = rows.slice(i, i + period).map((r) => r.close);
    const mean = values.reduce((sum, value) => sum + value, 0) / period;
    const deviation = Math.sqrt(
      values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / period,
    );
    return {
      time: row.time,
      mean,
      upper: mean + 2 * deviation,
      lower: mean - 2 * deviation,
    };
  });
}
