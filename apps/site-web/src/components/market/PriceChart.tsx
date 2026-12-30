"use client";
import { useMemo, useRef, useState } from "react";
import { ema, formatPrice, type Candle, type Period } from "@/lib/market/model";

const icons = {
  candles: "M6 3v18m-3-6h6V7H3v8Zm15-9v18m-3-6h6V8h-6v7Z",
  line: "m3 17 5-6 4 3 8-10M3 21h18",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  reset: "M4 9a8 8 0 1 1 0 7m0-12v5h5",
  full: "M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5",
};
function Tool({
  icon,
  label,
  active,
  onClick,
}: {
  icon: keyof typeof icons;
  label: string;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={"tv-tool " + (active ? "is-on" : "")}
      onClick={onClick}
      aria-label={label}
      title={label}
      aria-pressed={active}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        aria-hidden="true"
      >
        <path d={icons[icon]} />
      </svg>
    </button>
  );
}
export function PriceChart({
  candles,
  symbol,
  period,
}: {
  candles: Candle[];
  symbol: string;
  period: Period;
}) {
  const [type, setType] = useState("candles"),
    [sma, setSma] = useState(false),
    [exponential, setExponential] = useState(false),
    [volume, setVolume] = useState(true);
  const [count, setCount] = useState(54),
    [offset, setOffset] = useState(0),
    [hover, setHover] = useState<number | null>(null);
  const container = useRef<HTMLDivElement>(null),
    drag = useRef<{ x: number; offset: number } | null>(null);
  const end =
    candles.length -
    Math.min(
      offset,
      Math.max(0, candles.length - Math.min(count, candles.length)),
    );
  const start = Math.max(0, end - count),
    bars = candles.slice(start, end);
  const min = Math.min(...bars.map((bar) => bar.l)),
    max = Math.max(...bars.map((bar) => bar.h)),
    padding = (max - min) * 0.14 || max * 0.001;
  const low = min - padding,
    high = max + padding,
    bottom = volume ? 242 : 304;
  const step = ((706 - 12) * 0.9) / bars.length,
    x = (i: number) => 12 + (i + 0.5) * step;
  const y = (value: number) =>
    18 + ((high - value) / (high - low)) * (bottom - 18);
  const last = bars.at(-1)!,
    selected = bars[hover ?? bars.length - 1] ?? last;
  const maxVolume = Math.max(...bars.map((bar) => bar.v)) || 1;
  const averages = useMemo(() => ema(candles), [candles]);
  const movingPath = (exponential: boolean) =>
    bars
      .flatMap((_bar, i) => {
        const full = start + i;
        const value = exponential
          ? averages[full]
          : full >= 19
            ? candles
                .slice(full - 19, full + 1)
                .reduce((sum, bar) => sum + bar.c, 0) / 20
            : null;
        return value !== null && value >= low && value <= high
          ? [[x(i), y(value)]]
          : [];
      })
      .map((point, i) => (i ? "L" : "M") + point.join(","))
      .join(" ");
  const zoom = (delta: number) => {
    setCount((value) => Math.min(candles.length, Math.max(20, value + delta)));
    setHover(null);
  };
  return (
    <div
      ref={container}
      className="tv-widget"
      data-asset={symbol}
      data-interval={period}
    >
      <div className="tv-toolbar">
        <div className="tv-toolbar-group">
          <Tool
            icon="candles"
            label="نمودار کندلی"
            active={type === "candles"}
            onClick={() => setType("candles")}
          />
          <Tool
            icon="line"
            label="نمودار خطی"
            active={type === "line"}
            onClick={() => setType("line")}
          />
          <span className="tv-divider" />
          <button
            className={"tv-label-tool " + (sma ? "is-on" : "")}
            aria-pressed={sma}
            onClick={() => setSma(!sma)}
          >
            SMA 20
          </button>
          <button
            className={"tv-label-tool " + (exponential ? "is-on" : "")}
            aria-pressed={exponential}
            onClick={() => setExponential(!exponential)}
          >
            EMA 20
          </button>
          <button
            className={"tv-label-tool " + (volume ? "is-on" : "")}
            aria-pressed={volume}
            onClick={() => setVolume(!volume)}
          >
            حجم
          </button>
        </div>
        <div className="tv-toolbar-group">
          <Tool
            icon="plus"
            label="بزرگ‌نمایی نمودار"
            onClick={() => zoom(-10)}
          />
          <Tool
            icon="minus"
            label="کوچک‌نمایی نمودار"
            onClick={() => zoom(10)}
          />
          <Tool
            icon="reset"
            label="بازنشانی نمودار"
            onClick={() => {
              setCount(54);
              setOffset(0);
              setHover(null);
            }}
          />
          <Tool
            icon="full"
            label="نمایش تمام‌صفحه"
            onClick={() => {
              if (document.fullscreenElement)
                document.exitFullscreen().catch(() => {});
              else container.current?.requestFullscreen?.().catch(() => {});
            }}
          />
        </div>
      </div>
      <div className="tv-legend">
        <span className="tv-pair">{symbol} / USDT</span>
        <div className="tv-ohlc">
          {(["o", "h", "l", "c"] as const).map((key) => (
            <span key={key}>
              {key.toUpperCase()}{" "}
              <b
                style={{
                  color: selected.c >= selected.o ? "#82ccb2" : "#cc858f",
                }}
              >
                {formatPrice(selected[key])}
              </b>
            </span>
          ))}
        </div>
      </div>
      <div className="tv-canvas">
        <svg
          viewBox="0 0 810 358"
          preserveAspectRatio="none"
          className="tv-svg"
          role="img"
          aria-label={`نمودار قیمت ${symbol}، بازه ${period}`}
          tabIndex={0}
          onKeyDown={(event) => {
            if (event.key === "+" || event.key === "=") zoom(-10);
            if (event.key === "-") zoom(10);
            if (event.key === "ArrowLeft")
              setOffset((value) =>
                Math.min(Math.max(0, candles.length - count), value + 5),
              );
            if (event.key === "ArrowRight")
              setOffset((value) => Math.max(0, value - 5));
          }}
          onPointerDown={(event) => {
            drag.current = { x: event.clientX, offset };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerUp={() => {
            drag.current = null;
          }}
          onPointerCancel={() => {
            drag.current = null;
          }}
          onPointerLeave={() => {
            setHover(null);
          }}
          onPointerMove={(event) => {
            const bounds = event.currentTarget.getBoundingClientRect();
            if (drag.current)
              setOffset(
                Math.max(
                  0,
                  Math.min(
                    candles.length - Math.min(count, candles.length),
                    drag.current.offset +
                      Math.round(
                        ((event.clientX - drag.current.x) / bounds.width) *
                          bars.length,
                      ),
                  ),
                ),
              );
            else
              setHover(
                Math.max(
                  0,
                  Math.min(
                    bars.length - 1,
                    Math.round(
                      (((event.clientX - bounds.left) / bounds.width) * 804 -
                        12) /
                        step -
                        0.5,
                    ),
                  ),
                ),
              );
          }}
        >
          {Array.from({ length: 6 }, (_, i) => {
            const yy = 18 + ((bottom - 18) * i) / 5;
            return (
              <g key={"h" + i}>
                <line x1="12" y1={yy} x2="706" y2={yy} className="tv-grid" />
                <text x="716" y={yy + 3} className="tv-axis">
                  {formatPrice(high - ((high - low) * i) / 5)}
                </text>
              </g>
            );
          })}
          {Array.from({ length: 6 }, (_, i) => {
            const index = Math.round((i * (bars.length - 1)) / 5),
              bar = bars[index];
            return (
              <g key={"v" + i}>
                <line
                  x1={x(index)}
                  y1="18"
                  x2={x(index)}
                  y2="327"
                  className="tv-grid"
                />
                <text
                  x={x(index)}
                  y="347"
                  textAnchor="middle"
                  className="tv-axis"
                >
                  {period === "1D"
                    ? new Date(bar.t).toISOString().slice(5, 10)
                    : new Date(bar.t).toISOString().slice(11, 16)}
                </text>
              </g>
            );
          })}
          {volume && (
            <g>
              {bars.map((bar, i) => (
                <rect
                  key={bar.t}
                  x={x(i) - step * 0.32}
                  y={324 - (bar.v / maxVolume) * 51}
                  width={Math.max(1, step * 0.64)}
                  height={(bar.v / maxVolume) * 51}
                  fill={bar.c >= bar.o ? "#48bc9033" : "#b16c7833"}
                />
              ))}
              <line x1="12" y1="263" x2="706" y2="263" className="tv-grid" />
              <text x="20" y="277" className="tv-axis">
                VOLUME
              </text>
            </g>
          )}
          {type === "candles" ? (
            bars.map((bar, i) => (
              <g
                key={bar.t}
                stroke={bar.c >= bar.o ? "#63c8a0" : "#bd7482"}
                fill={bar.c >= bar.o ? "#63c8a0" : "#bd7482"}
              >
                <line
                  x1={x(i)}
                  y1={y(bar.h)}
                  x2={x(i)}
                  y2={y(bar.l)}
                  strokeWidth="1"
                />
                <rect
                  x={x(i) - step * 0.3}
                  y={Math.min(y(bar.o), y(bar.c))}
                  width={Math.max(1, step * 0.6)}
                  height={Math.max(1, Math.abs(y(bar.o) - y(bar.c)))}
                  rx=".4"
                />
              </g>
            ))
          ) : (
            <path
              d={bars
                .map((bar, i) => (i ? "L" : "M") + x(i) + "," + y(bar.c))
                .join(" ")}
              stroke="#82ccb2"
              strokeWidth="1.8"
              fill="none"
            />
          )}
          {sma && (
            <path
              d={movingPath(false)}
              stroke="#b2bfa0"
              strokeWidth="1.3"
              fill="none"
            />
          )}
          {exponential && (
            <path
              d={movingPath(true)}
              stroke="#82b7a5"
              strokeWidth="1.5"
              fill="none"
            />
          )}
          <line
            x1="12"
            y1={y(last.c)}
            x2="706"
            y2={y(last.c)}
            stroke={last.c >= last.o ? "#48bc90" : "#bd7482"}
            strokeDasharray="4 4"
            opacity=".6"
          />
          <rect
            x="710"
            y={y(last.c) - 9}
            width="88"
            height="19"
            rx="3"
            fill={last.c >= last.o ? "#235641" : "#633842"}
          />
          <text
            x="754"
            y={y(last.c) + 4}
            textAnchor="middle"
            fill="#e6f3eb"
            fontSize="13"
          >
            {formatPrice(last.c)}
          </text>
          <text x="20" y={bottom - 13} className="tv-watermark">
            {symbol} / USDT
          </text>
          {hover !== null && (
            <g className="tv-crosshair">
              <line
                x1={x(hover)}
                x2={x(hover)}
                y1="18"
                y2="327"
                stroke="#b3dfd360"
                strokeDasharray="3 4"
              />
              <line
                x1="12"
                x2="706"
                y1={y(selected.c)}
                y2={y(selected.c)}
                stroke="#b3dfd360"
                strokeDasharray="3 4"
              />
            </g>
          )}
        </svg>
      </div>
      <div className="tv-status">
        <span>Binance · {period}</span>
        <span>کشیدن: جابه‌جایی · + / −: بزرگ‌نمایی</span>
        <span>UTC</span>
      </div>
    </div>
  );
}
