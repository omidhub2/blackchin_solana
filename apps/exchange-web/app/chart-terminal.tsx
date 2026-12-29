import { useEffect, useRef, useState } from "react";
import {
  CandlestickChart,
  ChartLine,
  Maximize2,
  Minimize2,
  RotateCcw,
} from "lucide-react";
import {
  createChart,
  CandlestickSeries,
  LineSeries,
  HistogramSeries,
  ColorType,
  type IChartApi,
  type UTCTimestamp,
} from "lightweight-charts";
import type { Translate } from "./trade";

export function TerminalChart({
  price,
  symbol,
  dark,
  t,
}: {
  price: number;
  symbol: string;
  dark: boolean;
  t: Translate;
}) {
  const host = useRef<HTMLDivElement>(null),
    chartRef = useRef<IChartApi | null>(null);
  const [period, setPeriod] = useState(60),
    [line, setLine] = useState(false),
    [average, setAverage] = useState(true),
    [volume, setVolume] = useState(true),
    [expanded, expand] = useState(false);
  const [ohlc, setOhlc] = useState({
    open: price,
    high: price,
    low: price,
    close: price,
  });
  useEffect(() => {
    if (!expanded) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") expand(false);
    }
    window.addEventListener("keydown", escape);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", escape);
    };
  }, [expanded]);
  useEffect(() => {
    const chart = createChart(host.current!, {
      height: expanded ? Math.max(300, window.innerHeight - 180) : 540,
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: dark ? "#a9b5c5" : "#526174",
        fontFamily: "Arial",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: dark ? "#454a5538" : "#d5dde64d" },
        horzLines: { color: dark ? "#454a5538" : "#d5dde64d" },
      },
      timeScale: {
        timeVisible: true,
        borderColor: dark ? "#454a55" : "#d5dde6",
        rightOffset: 5,
      },
      rightPriceScale: { borderColor: dark ? "#454a55" : "#d5dde6" },
      crosshair: {
        vertLine: { color: "#67dcef80" },
        horzLine: { color: "#67dcef80" },
      },
    });
    chartRef.current = chart;
    const priceFormat = {
      type: "price" as const,
      precision: price < 1 ? 5 : 2,
      minMove: price < 1 ? 0.00001 : 0.01,
    };
    const main = line
      ? chart.addSeries(LineSeries, {
          color: "#67dcef",
          lineWidth: 2,
          priceFormat,
        })
      : chart.addSeries(CandlestickSeries, {
          upColor: "#30ba98",
          downColor: "#ec7389",
          wickUpColor: "#30ba98",
          wickDownColor: "#ec7389",
          borderVisible: false,
          priceFormat,
        });
    let seed = symbol
      .split("")
      .reduce((sum, c) => sum + c.charCodeAt(0), period);
    let previous = price * 0.97;
    const rows = Array.from({ length: 160 }, (_, i) => {
      seed = (seed * 16807) % 2147483647;
      const close =
        price *
        (0.97 +
          i * 0.00018 +
          Math.sin(i * 0.17) * 0.008 +
          (seed / 2147483647 - 0.5) * 0.004);
      const open = previous;
      previous = close;
      return {
        time: ((Math.floor(Date.now() / 60000 / period) - 159 + i) *
          period *
          60) as UTCTimestamp,
        open,
        close,
        high: Math.max(open, close) * 1.002,
        low: Math.min(open, close) * 0.998,
      };
    });
    const offset = price - rows.at(-1)!.close;
    for (const row of rows) {
      row.open += offset;
      row.high += offset;
      row.low += offset;
      row.close += offset;
    }
    main.setData(
      line ? rows.map((r) => ({ time: r.time, value: r.close })) : rows,
    );
    main.priceScale().applyOptions({
      scaleMargins: { top: 0.08, bottom: volume ? 0.22 : 0.08 },
    });
    if (average) {
      const sma = chart.addSeries(LineSeries, {
        color: "#d5a120",
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        priceFormat,
      });
      sma.setData(
        rows.slice(19).map((r, i) => ({
          time: r.time,
          value:
            rows.slice(i, i + 20).reduce((sum, row) => sum + row.close, 0) / 20,
        })),
      );
    }
    if (volume) {
      const bars = chart.addSeries(HistogramSeries, {
        priceScaleId: "volume",
        priceFormat: { type: "volume" },
        priceLineVisible: false,
        lastValueVisible: false,
      });
      bars
        .priceScale()
        .applyOptions({ scaleMargins: { top: 0.86, bottom: 0 } });
      bars.setData(
        rows.map((r) => ({
          time: r.time,
          value: Math.abs(r.close - r.open) * 1000,
          color: r.close >= r.open ? "#30ba9855" : "#ec738955",
        })),
      );
    }
    setOhlc(rows.at(-1)!);
    chart.subscribeCrosshairMove((event) => {
      const row = rows.find((row) => row.time === event.time) ?? rows.at(-1)!;
      setOhlc(row);
    });
    chart.timeScale().fitContent();
    return () => {
      chartRef.current = null;
      chart.remove();
    };
  }, [price, symbol, dark, period, line, average, volume, expanded]);
  return (
    <section
      className={"terminal-chart " + (expanded ? "chart-expanded" : "")}
      aria-label={t("نمودار قیمت", "Price chart")}
    >
      <div className="chart-toolbar">
        <div className="tabs" dir="ltr">
          {[5, 15, 60, 240, 1440].map((p, i) => (
            <button
              key={p}
              aria-pressed={period === p}
              className={period === p ? "on" : ""}
              onClick={() => setPeriod(p)}
            >
              {["5m", "15m", "1h", "4h", "1D"][i]}
            </button>
          ))}
        </div>
        <div className="chart-tools">
          <button
            aria-label="Candles"
            aria-pressed={!line}
            onClick={() => setLine(false)}
          >
            <CandlestickChart size={18} />
          </button>
          <button
            aria-label="Line chart"
            aria-pressed={line}
            onClick={() => setLine(true)}
          >
            <ChartLine size={18} />
          </button>
          <button aria-pressed={average} onClick={() => setAverage(!average)}>
            MA 20
          </button>
          <button aria-pressed={volume} onClick={() => setVolume(!volume)}>
            {t("حجم", "Vol")}
          </button>
          <button
            aria-label="Reset chart"
            onClick={() => chartRef.current?.timeScale().fitContent()}
          >
            <RotateCcw size={17} />
          </button>
          <button
            aria-label={expanded ? "Exit expanded chart" : "Expand chart"}
            onClick={() => expand(!expanded)}
          >
            {expanded ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
          </button>
        </div>
      </div>
      <div className="chart-ohlc" dir="ltr">
        <strong>{symbol}</strong>
        {(["open", "high", "low", "close"] as const).map((key, i) => (
          <span key={key}>
            {["O", "H", "L", "C"][i]}{" "}
            <b className={ohlc.close >= ohlc.open ? "up" : "down"}>
              {ohlc[key].toLocaleString("en-US", {
                maximumFractionDigits: price < 1 ? 5 : 2,
              })}
            </b>
          </span>
        ))}
      </div>
      <div ref={host} className="chart-canvas" dir="ltr" />
      <small className="chart-credit">
        Lightweight Charts™ © 2026 TradingView, Inc. ·{" "}
        {t("داده‌های نمونه", "Sample data")}
      </small>
    </section>
  );
}
