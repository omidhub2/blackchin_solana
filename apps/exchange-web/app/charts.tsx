import { useEffect, useRef, useState } from "react";
import {
  createChart,
  CandlestickSeries,
  HistogramSeries,
  ColorType,
  UTCTimestamp,
} from "lightweight-charts";

function series(seed: number, count: number) {
  let x = (seed + 17) * 9151;
  return Array.from({ length: count }, (_, i) => {
    x = (x * 16807) % 2147483647;
    return (
      (i / count) * 40 +
      8 * Math.sin(i * 0.18 + seed * 3.1) +
      5 * Math.cos(i * 0.51 + seed) +
      Math.sin(i * 0.86) * 2 +
      (x / 2147483647) * 8
    );
  });
}
export function Line({
  seed,
  down = false,
  large = false,
}: {
  seed: number;
  down?: boolean;
  large?: boolean;
}) {
  const [hover, set] = useState(-1);
  const data = series(seed, large ? 150 : 46);
  const pts = data.map((v, i) => [
    (i * 600) / (data.length - 1),
    down ? 30 + v * 1.65 : 112 - v * 1.65,
  ]);
  const path = "M" + pts.map((p) => p.join(",")).join(" L");
  const id = "fill" + seed + (large ? "big" : "small");
  const [x, y] = pts[hover] ?? pts.at(-1)!;
  return (
    <svg
      className={large ? "graph" : "mini"}
      viewBox="0 0 600 140"
      preserveAspectRatio="none"
      style={{
        color: large ? "var(--cyan)" : down ? "var(--red)" : "var(--green)",
      }}
      onPointerMove={(e) => {
        if (large) {
          const box = e.currentTarget.getBoundingClientRect();
          set(
            Math.round(((e.clientX - box.left) / box.width) * (pts.length - 1)),
          );
        }
      }}
      onPointerLeave={() => set(-1)}
      aria-hidden
    >
      <defs>
        <linearGradient id={id} x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".26" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      {large &&
        [25, 65, 105].map((v) => (
          <path
            key={v}
            d={"M0 " + v + "H600"}
            stroke="var(--line)"
            strokeDasharray="4 5"
          />
        ))}
      <path d={path + " V140 H0Z"} fill={"url(#" + id + ")"} />
      <path
        d={path}
        fill="none"
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth={large ? 2.4 : 1.6}
        vectorEffect="non-scaling-stroke"
      />
      {large && (
        <>
          <path d={"M" + x + " 0V140"} stroke="currentColor" opacity=".35" />
          <circle
            cx={x}
            cy={y}
            r="5"
            fill="currentColor"
            stroke="var(--card)"
            strokeWidth="2"
          />
        </>
      )}
    </svg>
  );
}
export function Candles({
  price,
  dark,
  symbol,
}: {
  price: number;
  dark: boolean;
  symbol: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [period, choose] = useState(60);
  useEffect(() => {
    const chart = createChart(ref.current!, {
      height: 330,
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: dark ? "#aab8cb" : "#495970",
      },
      grid: {
        vertLines: { color: "#8697ab18" },
        horzLines: { color: "#8697ab18" },
      },
      timeScale: { timeVisible: true },
    });
    const candles = chart.addSeries(CandlestickSeries, {
      priceFormat: {
        type: "price",
        precision: price < 1 ? 5 : 2,
        minMove: price < 1 ? 0.00001 : 0.01,
      },
    });
    const volume = chart.addSeries(HistogramSeries, {
      priceScaleId: "volume",
      priceFormat: { type: "volume" },
    });
    volume
      .priceScale()
      .applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
    candles
      .priceScale()
      .applyOptions({ scaleMargins: { top: 0.08, bottom: 0.22 } });
    const values = series(period + symbol.length, 100);
    let prev = price * 0.96;
    const rows = values.map((v, i) => {
      const open = prev,
        close = price * (1 + (v - values[99]) / 1000);
      prev = close;
      return {
        time: ((Math.floor(Date.now() / 60000 / period) - 99 + i) *
          period *
          60) as UTCTimestamp,
        open,
        close,
        high: Math.max(open, close) * 1.002,
        low: Math.min(open, close) * 0.998,
      };
    });
    candles.setData(rows);
    volume.setData(
      rows.map((r) => ({
        time: r.time,
        value: Math.abs(r.close - r.open) * 1000,
        color: r.close >= r.open ? "#26a69a88" : "#ef535088",
      })),
    );
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [period, dark, price, symbol]);
  return (
    <div dir="ltr">
      <div className="tabs">
        {[15, 60, 240, 1440].map((p, i) => (
          <button
            key={p}
            className={period === p ? "on" : ""}
            onClick={() => choose(p)}
          >
            {["15m", "1h", "4h", "1D"][i]}
          </button>
        ))}
      </div>
      <div ref={ref} />
    </div>
  );
}
