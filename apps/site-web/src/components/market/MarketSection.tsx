"use client";
import { useEffect, useRef, useState } from "react";
import { marketAssets, type Symbol } from "@/lib/market/assets";
import {
  formatPrice,
  intervals,
  validCandle,
  type Candle,
  type Period,
} from "@/lib/market/model";
import { PriceChart } from "./PriceChart";
type Quote = { symbol: string; price: number; change: number };
function CoinIcon({ image }: { image: string }) {
  return (
    <span className="coin-icon" aria-hidden="true">
      <img src={image} alt="" width="32" height="32" decoding="async" />
    </span>
  );
}
function Spark({
  candles,
  negative,
}: {
  candles: Candle[];
  negative: boolean;
}) {
  if (!candles.length) return <span className="spark" aria-hidden="true" />;
  const values = candles.filter((_, i) => i % 5 === 0).map((bar) => bar.c),
    min = Math.min(...values),
    span = Math.max(...values) - min || 1;
  return (
    <svg className="spark" viewBox="0 0 64 24" fill="none" aria-hidden="true">
      <path
        d={values
          .map(
            (value, i) =>
              (i ? "L" : "M") +
              (1 + (i * 62) / Math.max(1, values.length - 1)) +
              "," +
              (22 - ((value - min) / span) * 20),
          )
          .join(" ")}
        stroke={negative ? "#bf8589" : "#82ccb2"}
        strokeWidth="1.2"
      />
    </svg>
  );
}
export function MarketSection() {
  const [symbol, setSymbol] = useState<Symbol>("BTC"),
    [period, setPeriod] = useState<Period>("1m"),
    [search, setSearch] = useState("");
  const [quotes, setQuotes] = useState<Quote[]>([]),
    [candles, setCandles] = useState<Candle[]>([]),
    [lastAt, setLastAt] = useState(0),
    [error, setError] = useState(false),
    [retry, setRetry] = useState(0),
    [favorites, setFavorites] = useState<string[]>([]);
  const [toman, setToman] = useState<Record<string, number | null>>(
      Object.fromEntries(
        marketAssets.map((asset) => [asset.symbol, asset.referenceToman]),
      ),
    ),
    [tomanLive, setTomanLive] = useState(false);
  const column = useRef<HTMLDivElement>(null),
    detail = useRef<HTMLElement>(null),
    cache = useRef<Record<string, Candle[]>>({});
  const selected = marketAssets.find((asset) => asset.symbol === symbol)!,
    quote = quotes.find((row) => row.symbol === symbol);
  useEffect(() => {
    try {
      const saved = JSON.parse(
        localStorage.getItem("walwel-market-favorites") || "[]",
      );
      if (Array.isArray(saved))
        setFavorites(saved.filter((item) => typeof item === "string"));
    } catch {}
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let busy = false;
    const load = async () => {
      if (document.hidden || busy) return;
      busy = true;
      try {
        const [response, local] = await Promise.all([
          fetch("/api/market?kind=tickers", { signal: controller.signal }),
          fetch("/api/market/toman", { signal: controller.signal }),
        ]);
        if (response.ok) {
          const result = await response.json();
          if (!controller.signal.aborted) setQuotes(result.items);
        }
        if (local.ok) {
          const result = await local.json();
          if (!controller.signal.aborted) {
            setToman(result.prices);
            setTomanLive(result.source === "live");
          }
        }
      } catch {
      } finally {
        busy = false;
      }
    };
    load();
    const timer = setInterval(load, 30000);
    document.addEventListener("visibilitychange", load);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController(),
      key = symbol + ":" + period;
    let busy = false;
    setCandles(cache.current[key] || []);
    setLastAt(0);
    setError(false);
    const load = async () => {
      if (document.hidden || busy) return;
      busy = true;
      try {
        const response = await fetch(
          `/api/market?kind=candles&symbol=${symbol}&period=${period}`,
          { signal: controller.signal },
        );
        if (!response.ok) throw Error();
        const result = await response.json();
        if (!Array.isArray(result.items) || !result.items.every(validCandle))
          throw Error();
        if (!controller.signal.aborted) {
          cache.current[key] = result.items;
          setCandles(result.items);
          setLastAt(result.fetchedAt);
          setError(false);
        }
      } catch {
        if (!controller.signal.aborted) setError(true);
      } finally {
        busy = false;
      }
    };
    load();
    const timer = setInterval(load, 10000);
    document.addEventListener("visibilitychange", load);
    window.addEventListener("online", load);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
      window.removeEventListener("online", load);
    };
  }, [symbol, period, retry]);
  useEffect(() => {
    if (!detail.current || !column.current) return;
    const observer = new ResizeObserver(() =>
      column.current?.style.setProperty(
        "--coin-column-height",
        detail.current!.getBoundingClientRect().height + "px",
      ),
    );
    observer.observe(detail.current);
    return () => observer.disconnect();
  }, []);
  const toggleFavorite = () => {
    const next = favorites.includes(symbol)
      ? favorites.filter((item) => item !== symbol)
      : [...favorites, symbol];
    setFavorites(next);
    try {
      localStorage.setItem("walwel-market-favorites", JSON.stringify(next));
    } catch {}
  };
  const change = (value: number | undefined) =>
    value === undefined
      ? "—"
      : (value >= 0 ? "+" : "") + value.toFixed(2) + "%";
  const currentPrice = candles.at(-1)?.c ?? quote?.price;
  return (
    <section
      id="market"
      className="home-market market-design layout-1 market-integrated"
      role="region"
      aria-labelledby="marketHeading"
    >
      <header className="section-heading">
        <div>
          <div className="eyebrow">بازار وال‌ول</div>
          <h2 id="marketHeading">قیمت ارزهای دیجیتال</h2>
          <p>بازار را ببین، رمزارز موردنظرت را انتخاب کن.</p>
        </div>
      </header>
      <div className="market-toolbar">
        <button
          className="show-all-coins"
          type="button"
          onClick={() => setSearch("")}
        >
          نمایش همه ارزها <span aria-hidden="true">↗</span>
        </button>
        <label className="search">
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            aria-hidden="true"
          >
            <circle cx="10" cy="10" r="6" />
            <path d="m15 15 5 5" />
          </svg>
          <input
            id="search"
            type="search"
            placeholder="نام ارز یا نماد"
            aria-label="جست‌وجوی ارز"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
      </div>
      <div className="market-layout">
        <div className="coins" aria-label="انتخاب ارز" ref={column}>
          {marketAssets
            .filter((asset) =>
              (asset.name + asset.englishName + asset.symbol)
                .toLowerCase()
                .includes(search.trim().toLowerCase()),
            )
            .map((asset) => {
              const q = quotes.find((row) => row.symbol === asset.symbol);
              return (
                <button
                  key={asset.symbol}
                  className={
                    "coin-row " + (symbol === asset.symbol ? "selected" : "")
                  }
                  onClick={() => setSymbol(asset.symbol)}
                  aria-pressed={symbol === asset.symbol}
                  aria-label={"نمایش " + asset.name}
                >
                  <span className="coin-identity">
                    <CoinIcon image={asset.image} />
                    <span className="coin-name">
                      <strong>{asset.name}</strong>
                      <small lang="en" dir="ltr">
                        {asset.symbol} · {asset.englishName}
                      </small>
                    </span>
                  </span>
                  <Spark
                    candles={cache.current[asset.symbol + ":1m"] || []}
                    negative={(q?.change ?? 0) < 0}
                  />
                  <span className="coin-price">
                    <b
                      className="toman-price"
                      dir="rtl"
                      title={
                        tomanLive
                          ? "قیمت تومانی دریافتی از سرویس بازار"
                          : "قیمت تومانی مرجع ارسالی؛ نرخ زندهٔ تومانی متصل نیست"
                      }
                    >
                      {toman[asset.symbol] != null ? (
                        <>
                          {new Intl.NumberFormat("fa-IR").format(
                            toman[asset.symbol]!,
                          )}{" "}
                          <em>ت</em>
                        </>
                      ) : (
                        "—"
                      )}
                    </b>
                    <span className="usd-price" dir="ltr">
                      {q ? formatPrice(q.price) + " USDT" : "در حال دریافت…"}
                    </span>
                    <small className={(q?.change ?? 0) < 0 ? "down" : ""}>
                      {change(q?.change)}
                    </small>
                  </span>
                  <span className="selection-mark" aria-hidden="true">
                    {symbol === asset.symbol ? "✓" : "+"}
                  </span>
                </button>
              );
            })}
          {!marketAssets.some((asset) =>
            (asset.name + asset.englishName + asset.symbol)
              .toLowerCase()
              .includes(search.trim().toLowerCase()),
          ) && <div className="empty">ارزی پیدا نشد.</div>}
        </div>
        <article className="detail" aria-label="قیمت و نمودار ارز" ref={detail}>
          <div className="detail-top">
            <div className="detail-identity">
              <CoinIcon image={selected.image} />
              <div>
                <h3>{selected.name}</h3>
                <small>{symbol} / USDT</small>
              </div>
            </div>
            <button
              className="favorite"
              aria-pressed={favorites.includes(symbol)}
              aria-label={"نشان‌کردن " + selected.name}
              onClick={toggleFavorite}
            >
              {favorites.includes(symbol) ? "★" : "☆"}
            </button>
          </div>
          <div className="detail-price">
            <div>
              <span className="price-caption">قیمت جهانی · تتر</span>
              <div className="big-price" dir="ltr">
                {currentPrice ? (
                  <>
                    {formatPrice(currentPrice)} <small>USDT</small>
                  </>
                ) : (
                  "—"
                )}
              </div>
            </div>
            <span
              className={"change " + ((quote?.change ?? 0) < 0 ? "down" : "")}
              dir="ltr"
            >
              {change(quote?.change)}
            </span>
          </div>
          <div className="period-toolbar">
            <span>نمودار قیمت</span>
            <div className="periods" role="group" aria-label="بازهٔ کندل">
              {(Object.keys(intervals) as Period[]).map((item) => (
                <button
                  key={item}
                  className={"period " + (item === period ? "active" : "")}
                  onClick={() => setPeriod(item)}
                  aria-pressed={item === period}
                >
                  {item}
                </button>
              ))}
            </div>
          </div>
          {candles.length ? (
            <PriceChart
              candles={candles}
              symbol={symbol}
              period={period}
              key={symbol + period}
            />
          ) : (
            <div className="live-chart-message" role="status">
              <span className="connection-ring" aria-hidden="true" />
              <strong>
                {error
                  ? "دریافت نمودار ممکن نشد"
                  : "در حال دریافت نمودار بازار…"}
              </strong>
              <p>
                {error
                  ? "اتصال اینترنت یا دسترسی به منبع قیمت را بررسی کنید."
                  : "داده‌ها مستقیماً از بازار دریافت می‌شوند."}
              </p>
              {error && (
                <button
                  type="button"
                  onClick={() => setRetry((value) => value + 1)}
                >
                  تلاش دوباره
                </button>
              )}
            </div>
          )}
          <div className="chart-stats">
            <span>
              کمترین قیمت بازه
              <b>
                {candles.length
                  ? formatPrice(Math.min(...candles.map((bar) => bar.l)))
                  : "—"}
              </b>
            </span>
            <span>
              بیشترین قیمت بازه
              <b>
                {candles.length
                  ? formatPrice(Math.max(...candles.map((bar) => bar.h)))
                  : "—"}
              </b>
            </span>
            <span>
              واحد نمایش<b>USDT</b>
            </span>
          </div>
          <div className="detail-footer">
            <div className="live-feed-note">
              <small data-live-status="" className={error ? "is-error" : ""}>
                {error
                  ? lastAt
                    ? "اتصال قطع است · آخرین دادهٔ دریافتی"
                    : "دریافت داده ممکن نشد"
                  : lastAt
                    ? "آخرین به‌روزرسانی " +
                      new Intl.DateTimeFormat("fa-IR", {
                        hour: "2-digit",
                        minute: "2-digit",
                        second: "2-digit",
                        timeZone: "Asia/Tehran",
                      }).format(lastAt)
                    : "در حال اتصال به بازار"}
              </small>
              <span>
                جهانی: Binance · تومان:{" "}
                {tomanLive ? "سرویس بازار" : "مرجع ارسالی"}
              </span>
            </div>
            <a
              className="trade"
              href={
                process.env.NEXT_PUBLIC_WALWEL_APP_URL ||
                "https://app.walwel.net/"
              }
            >
              خرید و فروش {selected.name}
            </a>
          </div>
        </article>
      </div>
      <p className="design-caption">1 / چیدمان اصلی</p>
    </section>
  );
}
