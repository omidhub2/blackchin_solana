import { useEffect, useRef, useState } from "react";
import {
  CandlestickChart,
  ChartLine,
  Download,
  Maximize2,
  Minimize2,
  Minus,
  MousePointer2,
  Plus,
  RotateCcw,
  Slash,
  Trash2,
  Undo2,
} from "lucide-react";
import {
  AreaSeries,
  BarSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  PriceScaleMode,
  createChart,
  type IChartApi,
  type LogicalRange,
  type MouseEventParams,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { Bar, useFeed } from "./feed";
import { bollinger, exponential, macd, rsi } from "./chart-data";
import type { Translate } from "./trade";

type Point = { time: UTCTimestamp; price: number };
type Drawing = { id: string; points: Point[] };
type Tool = "cursor" | "horizontal" | "trend";
export function TerminalChart({
  pair,
  symbol,
  dark,
  t,
}: {
  pair: string;
  symbol: string;
  dark: boolean;
  t: Translate;
}) {
  const host = useRef<HTMLDivElement>(null),
    chartRef = useRef<IChartApi | null>(null);
  const view = useRef<{ key: string; range: LogicalRange | null }>({
    key: "",
    range: null,
  });
  const toolRef = useRef<Tool>("cursor"),
    start = useRef<Point | null>(null);
  const [period, setPeriod] = useState(60),
    [kind, setKind] = useState("candles"),
    [average, setAverage] = useState(true),
    [volume, setVolume] = useState(true),
    [expanded, expand] = useState(false);
  const [ema, setEma] = useState(false),
    [bands, setBands] = useState(false),
    [oscillator, setOscillator] = useState("none");
  const [grid, setGrid] = useState(true),
    [log, setLog] = useState(false),
    [crosshair, setCrosshair] = useState(true);
  const [tool, setTool] = useState<Tool>("cursor"),
    [drawings, setDrawings] = useState<Drawing[]>([]);
  const [vwap, showVwap] = useState(false);
  const history = useFeed<Bar[]>(
    "bars&pair=" + pair + "&minutes=" + period,
    16000,
  );
  const price = history.value?.at(-1)?.close ?? 0;
  const [status, setStatus] = useState(""),
    [ohlc, setOhlc] = useState({
      volume: 0,
      open: price,
      high: price,
      low: price,
      close: price,
    });
  function selectTool(next: Tool) {
    toolRef.current = next;
    setTool(next);
    start.current = null;
    setStatus("");
  }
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
    if (!history.value?.length) return;
    const rootStyle = getComputedStyle(host.current!);
    const surface = dark ? "#27292e" : "#ffffff",
      ink = dark ? "#e2e8f0" : "#172333",
      muted = dark ? "#a9b5c5" : "#526174";
    const chart = createChart(host.current!, {
      height: expanded ? Math.max(350, window.innerHeight - 230) : 600,
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: surface },
        textColor: ink,
        fontFamily: rootStyle.fontFamily,
        fontSize: 13,
      },
      grid: {
        vertLines: { visible: grid, color: dark ? "#454a5570" : "#d5dde680" },
        horzLines: { visible: grid, color: dark ? "#454a5570" : "#d5dde680" },
      },
      timeScale: {
        timeVisible: true,
        borderColor: dark ? "#454a55" : "#d5dde6",
        rightOffset: 5,
      },
      rightPriceScale: {
        mode: log ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal,
        borderColor: dark ? "#454a55" : "#d5dde6",
      },
      crosshair: {
        mode: crosshair ? CrosshairMode.Normal : CrosshairMode.Hidden,
        vertLine: { color: muted },
        horzLine: { color: muted },
      },
    });
    chartRef.current = chart;
    const priceFormat = {
      type: "price" as const,
      precision: price >= 10000 ? 0 : price < 10 ? 6 : 2,
      minMove: price >= 10000 ? 1 : price < 10 ? 0.000001 : 0.01,
    };
    const common = { priceFormat, upColor: "#30ba98", downColor: "#ec7389" };
    const main =
      kind === "line"
        ? chart.addSeries(LineSeries, {
            ...common,
            color: dark ? "#67dcef" : "#036f87",
            lineWidth: 2,
          })
        : kind === "area"
          ? chart.addSeries(AreaSeries, {
              ...common,
              lineColor: dark ? "#67dcef" : "#036f87",
              topColor: "#22d3ee33",
              bottomColor: "#22d3ee00",
            })
          : kind === "bars"
            ? chart.addSeries(BarSeries, common)
            : chart.addSeries(CandlestickSeries, {
                ...common,
                wickUpColor: "#30ba98",
                wickDownColor: "#ec7389",
                borderVisible: false,
              });
    const rows = history.value.map((r) => ({
        ...r,
        time: r.time as UTCTimestamp,
      })),
      values = rows.map((row) => row.close);
    main.setData(
      kind === "line" || kind === "area"
        ? rows.map((row) => ({ time: row.time, value: row.close }))
        : rows,
    );
    main.priceScale().applyOptions({
      scaleMargins: { top: 0.08, bottom: volume ? 0.22 : 0.08 },
    });
    function line(
      data: { time: UTCTimestamp; value: number }[],
      color: string,
      pane = 0,
    ) {
      const series = chart.addSeries(
        LineSeries,
        {
          color,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
          priceFormat,
        },
        pane,
      );
      series.setData(data);
      return series;
    }
    const bandData = bollinger(rows);
    if (average)
      line(
        bandData.map((row) => ({ time: row.time, value: row.mean })),
        "#d5a120",
      );
    if (bands) {
      line(
        bandData.map((row) => ({ time: row.time, value: row.upper })),
        "#8b83df",
      );
      line(
        bandData.map((row) => ({ time: row.time, value: row.lower })),
        "#8b83df",
      );
    }
    if (ema) {
      const data = exponential(values, 50);
      line(
        rows
          .slice(49)
          .map((row, i) => ({ time: row.time, value: data[i + 49] })),
        "#ee9657",
      );
    }
    if (vwap) {
      let weighted = 0,
        size = 0,
        day = -1;
      line(
        rows.flatMap((r) => {
          const date = Math.floor(r.time / 86400);
          if (period < 1440 && date !== day) {
            weighted = 0;
            size = 0;
            day = date;
          }
          weighted += ((r.high + r.low + r.close) / 3) * r.volume;
          size += r.volume;
          return size ? [{ time: r.time, value: weighted / size }] : [];
        }),
        "#2cabc8",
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
        rows.map((row) => ({
          time: row.time,
          value: row.volume,
          color: row.close >= row.open ? "#30ba9866" : "#ec738966",
        })),
      );
    }
    if (oscillator === "rsi") {
      const data = rsi(values);
      const indicator = line(
        rows
          .slice(14)
          .map((row, i) => ({ time: row.time, value: data[i + 14] })),
        "#ad91f0",
        1,
      );
      indicator.applyOptions({
        priceFormat: { type: "price", precision: 1, minMove: 0.1 },
      });
      for (const level of [30, 70])
        indicator.createPriceLine({
          price: level,
          color: muted,
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
        });
    }
    if (oscillator === "macd") {
      const data = macd(values);
      line(
        rows
          .slice(25)
          .map((row, i) => ({ time: row.time, value: data.line[i] })),
        "#45bddd",
        1,
      );
      line(
        rows
          .slice(33)
          .map((row, i) => ({ time: row.time, value: data.signal[i + 8] })),
        "#ee9657",
        1,
      );
      const histogram = chart.addSeries(
        HistogramSeries,
        { priceLineVisible: false, lastValueVisible: false },
        1,
      );
      histogram.setData(
        rows.slice(33).map((row, i) => ({
          time: row.time,
          value: data.line[i + 8] - data.signal[i + 8],
          color: data.line[i + 8] >= data.signal[i + 8] ? "#30ba98" : "#ec7389",
        })),
      );
    }
    chart.panes()[1]?.setHeight(135);
    for (const drawing of drawings) {
      if (drawing.points.length === 1)
        main.createPriceLine({
          price: drawing.points[0].price,
          color: "#d5a120",
          lineWidth: 2,
          axisLabelVisible: true,
          title: "Level",
        });
      else
        line(
          drawing.points.map((point) => ({
            time: point.time,
            value: point.price,
          })),
          "#67dcef",
        );
    }
    function draw(event: MouseEventParams<Time>) {
      const selectedTool = toolRef.current;
      if (
        selectedTool === "cursor" ||
        !event.point ||
        !event.time ||
        event.paneIndex !== 0
      )
        return;
      const clickedPrice = main.coordinateToPrice(event.point.y);
      if (clickedPrice === null) return;
      const point = {
        time: event.time as UTCTimestamp,
        price: Number(clickedPrice),
      };
      if (selectedTool === "horizontal") {
        setDrawings((items) => [
          ...items,
          { id: crypto.randomUUID(), points: [point] },
        ]);
      } else if (start.current) {
        if (start.current.time === point.time) {
          setStatus(
            t(
              "نقطهٔ دوم را در زمان دیگری انتخاب کنید.",
              "Choose a second point at another time.",
            ),
          );
          return;
        }
        const points = [start.current, point].sort((a, b) => a.time - b.time);
        start.current = null;
        setDrawings((items) => [...items, { id: crypto.randomUUID(), points }]);
        setStatus("");
      } else {
        start.current = point;
        setStatus(
          t("نقطهٔ دوم خط را انتخاب کنید.", "Choose the second point."),
        );
      }
    }
    chart.subscribeClick(draw);
    chart.subscribeDblClick((event) => {
      if (toolRef.current === "trend" && start.current) draw(event);
    });
    setOhlc(rows.at(-1)!);
    chart.subscribeCrosshairMove((event) =>
      setOhlc(rows.find((row) => row.time === event.time) ?? rows.at(-1)!),
    );
    const key = symbol + "-" + period;
    if (view.current.key === key && view.current.range)
      chart.timeScale().setVisibleLogicalRange(view.current.range);
    else
      chart.timeScale().setVisibleLogicalRange({
        from: Math.max(-1, rows.length - 95),
        to: rows.length + 4,
      });
    return () => {
      view.current = { key, range: chart.timeScale().getVisibleLogicalRange() };
      chartRef.current = null;
      chart.remove();
    };
  }, [
    price,
    symbol,
    dark,
    period,
    kind,
    average,
    volume,
    expanded,
    ema,
    bands,
    oscillator,
    grid,
    log,
    crosshair,
    drawings,
    history.value,
    vwap,
    t,
  ]);
  function zoom(factor: number) {
    const scale = chartRef.current?.timeScale(),
      range = scale?.getVisibleLogicalRange();
    if (!scale || !range) return;
    const center = (range.from + range.to) / 2,
      half = ((range.to - range.from) * factor) / 2;
    scale.setVisibleLogicalRange({ from: center - half, to: center + half });
  }
  function screenshot() {
    const canvas = chartRef.current?.takeScreenshot();
    canvas?.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = symbol + "-chart.png";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }
  return (
    <section
      className={"terminal-chart " + (expanded ? "chart-expanded" : "")}
      aria-label={t("نمودار قیمت", "Price chart")}
    >
      <div className="chart-toolbar">
        <div className="tabs" dir="ltr">
          {[1, 5, 15, 60, 240, 1440, 10080].map((p, i) => (
            <button
              key={p}
              aria-pressed={period === p}
              className={period === p ? "on" : ""}
              onClick={() => {
                start.current = null;
                selectTool("cursor");
                setPeriod(p);
              }}
            >
              {["1m", "5m", "15m", "1h", "4h", "1D", "1W"][i]}
            </button>
          ))}
        </div>
        <div className="chart-tools">
          <button
            aria-label="Candles"
            title={t("نمودار شمعی", "Candles")}
            aria-pressed={kind === "candles"}
            onClick={() => setKind("candles")}
          >
            <CandlestickChart size={18} />
          </button>
          <button
            aria-label="Line chart"
            title={t("نمودار خطی", "Line chart")}
            aria-pressed={kind === "line"}
            onClick={() => setKind("line")}
          >
            <ChartLine size={18} />
          </button>
          <button
            aria-pressed={kind === "bars"}
            onClick={() => setKind("bars")}
          >
            {t("میله‌ای", "Bars")}
          </button>
          <button
            aria-pressed={kind === "area"}
            onClick={() => setKind("area")}
          >
            {t("ناحیه‌ای", "Area")}
          </button>
          <button
            aria-label="Save chart image"
            title={t("ذخیره تصویر", "Save image")}
            onClick={screenshot}
          >
            <Download size={18} />
          </button>
          <button
            aria-label={expanded ? "Exit expanded chart" : "Expand chart"}
            onClick={() => expand(!expanded)}
          >
            {expanded ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
          </button>
        </div>
      </div>
      <div className="chart-indicators">
        <button aria-pressed={average} onClick={() => setAverage(!average)}>
          MA 20
        </button>
        <button aria-pressed={ema} onClick={() => setEma(!ema)}>
          EMA 50
        </button>
        <button aria-pressed={bands} onClick={() => setBands(!bands)}>
          BB 20
        </button>
        <button
          aria-pressed={oscillator === "rsi"}
          onClick={() => setOscillator(oscillator === "rsi" ? "none" : "rsi")}
        >
          RSI 14
        </button>
        <button
          aria-pressed={oscillator === "macd"}
          onClick={() => setOscillator(oscillator === "macd" ? "none" : "macd")}
        >
          MACD
        </button>
        <button
          title={period < 1440 ? "Session VWAP · UTC" : "VWAP · loaded range"}
          aria-pressed={vwap}
          onClick={() => showVwap(!vwap)}
        >
          VWAP
        </button>
        <button aria-pressed={volume} onClick={() => setVolume(!volume)}>
          {t("حجم", "Vol")}
        </button>
      </div>
      <div className="chart-ohlc" dir="ltr">
        <strong>{pair.replace(/^TON/, "GRAM")}</strong>
        {!history.value ? (
          <span>
            {history.failed
              ? t("دادهٔ نمودار در دسترس نیست", "Chart unavailable")
              : t("دریافت کندل‌ها…", "Loading candles…")}
          </span>
        ) : (
          <>
            {(["open", "high", "low", "close"] as const).map((key, i) => (
              <span key={key}>
                {["O", "H", "L", "C"][i]}{" "}
                <b className={ohlc.close >= ohlc.open ? "up" : "down"}>
                  {ohlc[key].toLocaleString("en-US", {
                    maximumFractionDigits: price < 10 ? 6 : 2,
                  })}
                </b>
              </span>
            ))}
            <span>
              Vol{" "}
              <b>
                {ohlc.volume.toLocaleString("en-US", {
                  maximumFractionDigits: 4,
                })}
              </b>
            </span>
          </>
        )}
      </div>
      <div className="chart-stage">
        <div
          className="drawing-tools"
          role="group"
          aria-label={t("ابزار رسم", "Drawing tools")}
        >
          <button
            aria-label="Chart cursor"
            title={t("نشانگر", "Cursor")}
            aria-pressed={tool === "cursor"}
            onClick={() => selectTool("cursor")}
          >
            <MousePointer2 size={18} />
          </button>
          <button
            aria-label="Horizontal line"
            title={t("خط افقی", "Horizontal line")}
            aria-pressed={tool === "horizontal"}
            onClick={() => selectTool("horizontal")}
          >
            <Minus size={18} />
          </button>
          <button
            aria-label="Trend line"
            title={t(
              "خط روند؛ دو نقطه انتخاب کنید",
              "Trend line; choose two points",
            )}
            aria-pressed={tool === "trend"}
            onClick={() => selectTool("trend")}
          >
            <Slash size={18} />
          </button>
          <button
            aria-label="Undo drawing"
            title={t("برگشت رسم", "Undo drawing")}
            disabled={!drawings.length}
            onClick={() => {
              start.current = null;
              setDrawings((items) => items.slice(0, -1));
            }}
          >
            <Undo2 size={18} />
          </button>
          <button
            aria-label="Clear drawings"
            title={t("پاک کردن خطوط", "Clear drawings")}
            disabled={!drawings.length}
            onClick={() => {
              start.current = null;
              setDrawings([]);
            }}
          >
            <Trash2 size={18} />
          </button>
          <button aria-label="Zoom in" onClick={() => zoom(0.75)}>
            <Plus size={18} />
          </button>
          <button aria-label="Zoom out" onClick={() => zoom(1.25)}>
            <Minus size={18} />
          </button>
          <button
            aria-label="Reset chart"
            title={t("نمایش تمام نمودار", "Fit chart")}
            onClick={() => chartRef.current?.timeScale().fitContent()}
          >
            <RotateCcw size={18} />
          </button>
        </div>
        <div ref={host} className="chart-canvas" dir="ltr" />
      </div>
      {status && (
        <p role="status" className="drawing-status">
          {status}
        </p>
      )}
      <div className="chart-settings">
        <button aria-pressed={grid} onClick={() => setGrid(!grid)}>
          {t("شبکه‌بندی", "Grid")}
        </button>
        <button
          aria-pressed={crosshair}
          onClick={() => setCrosshair(!crosshair)}
        >
          {t("نشانگر متقاطع", "Crosshair")}
        </button>
        <button aria-pressed={log} onClick={() => setLog(!log)}>
          Log
        </button>
        <span>
          {drawings.length} {t("خط", "drawings")}
        </span>
      </div>
      <small className="chart-credit">
        Lightweight Charts™ © 2026 TradingView, Inc. ·{" "}
        {t("داده‌های نمونه", "Sample data")}
      </small>
    </section>
  );
}
