import { useState } from "react";
import { ArrowLeftRight } from "lucide-react";
import {
  assets,
  networks,
  amount,
  fmt,
  raw,
  unit,
  details,
  Book,
  Order,
} from "./model";
import { useFeed, units, Snapshot, Level } from "./feed";
import { TerminalChart } from "./chart-terminal";
export type Translate = (fa: string, en: string) => string;
export function Trade({
  t,
  symbol,
  choose,
  book,
  review,
  full,execution=true,
  dark,
  quote,
  setQuote,
  network,
  feed,
  trades,
  tradable,
}: {
  t: Translate;
  trades: {
    value?: (Level & { buy: boolean; time: string })[];
    failed?: boolean;
  };
  feed: { value?: Snapshot; failed?: boolean; at?: number };
  network: string;
  tradable: typeof assets;
  symbol: string;
  choose: (s: string) => void;
  book: Book;
  review: (o: Order) => void;
  execution?:boolean;full: boolean;
  dark: boolean;
  quote: string;
  setQuote: (s: string) => void;
}) {
  const [showDepth, toggleDepth] = useState(false);
  const [bookTab, setBookTab] = useState("book");
  const [bookSide, setBookSide] = useState("both");
  const activeAsset = assets.find((asset) => asset.id === symbol)!;
  const [buy, side] = useState(true),
    [limit, mode] = useState(false),
    [input, edit] = useState(""),
    [target, price] = useState("");

  const [chain, pick] = useState(
    network || (activeAsset.chains.length === 1 ? activeAsset.chains[0] : ""),
  );
  const pair = symbol + quote,
    stat = feed.value?.[pair];
  const depth = useFeed<{ asks: Level[]; bids: Level[] }>(
    full && (bookTab === "book" || showDepth) ? "depth&pair=" + pair : "",
  );

  const asks = depth.value?.asks.slice(0, 8).reverse() ?? [],
    bids = depth.value?.bids.slice(0, 8) ?? [];
  const sum = (rows: Level[]) => rows.reduce((v, r) => v + r.size, 0);
  const totalSize = sum(asks) + sum(bids);
  const ratio = totalSize ? Math.round((100 * sum(bids)) / totalSize) : 0;
  const market = units(stat?.last),
    px = limit ? amount(target) : market;
  const order: Order = {
    id: "",
    asset: symbol,
    network: chain,
    quote,
    buy,
    qty: amount(input),
    price: px,
    limit,
    status: limit && (buy ? px < market : px > market) ? "open" : "filled",
  };
  if (px > 0n && order.status === "filled") order.price = market;
  const d = details(order),
    balance = book.funds[d.from] ?? 0n;
  function reset() {
    edit("");
    price("");
  }
  const form = (
    <section className="card trade">
      {!execution&&<p className="small">نمایش بازار · سرویس اجرای سفارش هنوز متصل نیست</p>}
      <h2>
        {full
          ? t("ثبت سفارش", "Place order")
          : t("خرید و فروش سریع", "Quick trade")}
        <ArrowLeftRight size={19} />
      </h2>
      <label className="chain-select">
        {t("شبکهٔ دارایی", "Asset network")} · {symbol}
        <div className="field">
          {chain && (
            <img
              width="23"
              src={"/networks/" + chain + "-mainnet.png"}
              alt=""
            />
          )}
          <select
            aria-label="Order network"
            value={chain}
            required
            onChange={(e) => pick(e.target.value)}
          >
            <option disabled value="">
              {t("شبکه را انتخاب کنید", "Choose network")}
            </option>
            {activeAsset.chains.map((id) => (
              <option key={id} value={id}>
                {networks[id]}
              </option>
            ))}
          </select>
        </div>
      </label>
      <div className="between small">
        {t("قیمت بازار", "Market price")}
        <bdi>
          {stat ? fmt(market) : "—"} {quote}
        </bdi>
      </div>
      <div className="sides">
        {[true, false].map((v) => (
          <button
            key={String(v)}
            className={buy === v ? (v ? "buy" : "sell") : ""}
            onClick={() => {
              side(v);
              edit("");
            }}
          >
            {v ? t("خرید", "Buy") : t("فروش", "Sell")}
          </button>
        ))}
      </div>
      {full && (
        <div className="tabs">
          <button className={!limit ? "on" : ""} onClick={() => mode(false)}>
            {t("بازار", "Market")}
          </button>
          <button
            className={limit ? "on" : ""}
            onClick={() => {
              mode(true);
              price(raw(market));
            }}
          >
            {t("محدود", "Limit")}
          </button>
        </div>
      )}
      <div className="between small">
        {t("موجودی آزاد", "Available")}{" "}
        <b dir="ltr">
          {fmt(balance)} {d.from}
        </b>
      </div>
      {limit && (
        <label>
          {t("قیمت سفارش", "Limit price")}
          <input
            dir="ltr"
            inputMode="decimal"
            value={target}
            onChange={(e) => price(e.target.value)}
          />
        </label>
      )}
      <label>
        {t("مقدار ارز", "Quantity")}
        <div className="field" dir="ltr">
          <input
            aria-label="Quantity"
            placeholder="0.00"
            inputMode="decimal"
            value={input}
            onChange={(e) => edit(e.target.value)}
          />
          <img
            width="23"
            alt=""
            src={assets.find((a) => a.id === symbol)!.icon}
          />
          <select
            aria-label="Asset"
            value={symbol}
            onChange={(e) => {
              choose(e.target.value);
              reset();
            }}
          >
            {tradable
              .filter((a) => a.id !== quote)
              .map((a) => (
                <option key={a.id}>{a.id}</option>
              ))}
          </select>
        </div>
      </label>
      <div className="fractions" dir="ltr">
        {[25, 50, 75, 100].map((n) => (
          <button
            key={n}
            disabled={!px}
            onClick={() =>
              edit(
                raw(
                  ((buy ? (balance * unit * 1000n) / (px * 1001n) : balance) *
                    BigInt(n)) /
                    100n,
                ),
              )
            }
          >
            {n}%
          </button>
        ))}
      </div>
      <label>
        {buy
          ? t("پرداخت با کارمزد", "Pay incl. fee")
          : t("دریافت پس از کارمزد", "Receive after fee")}
        <div className="field" dir="ltr">
          <strong>{fmt(buy ? d.debit : d.credit)}</strong>
          <select
            aria-label="Quote"
            value={quote}
            onChange={(e) => {
              setQuote(e.target.value);
              reset();
            }}
          >
            <option value="TMN">{t("تومان", "TMN")}</option>
            {symbol !== "USDT" && <option>USDT</option>}
          </select>
        </div>
      </label>
      <div className="between small">
        {t("کارمزد نمونه", "Demo fee")} (0.1%){" "}
        <b dir="ltr">
          {fmt(d.fee)} {quote}
        </b>
      </div>
      <button
        className={"primary wide " + (!buy ? "negative" : "")}
        disabled={
          !execution || !market ||
          !activeAsset.chains.includes(chain) ||
          d.credit <= 0n ||
          d.total <= 0n ||
          d.debit > balance
        }
        onClick={() => review({ ...order, id: crypto.randomUUID() })}
      >
        {d.debit > balance
          ? t("موجودی کافی نیست", "Insufficient balance")
          : (buy
              ? t("بررسی خرید", "Review buy")
              : t("بررسی فروش", "Review sell")) +
            " " +
            symbol}
      </button>
    </section>
  );
  if (!full) return form;
  function levels(rows: Level[], ask: boolean) {
    return rows.map(({ price: p, size }, i) => (
      <button
        key={i}
        className={"book-columns " + (ask ? "down" : "up")}
        onClick={() => {
          mode(true);
          price(raw(units(p)));
        }}
        aria-label={"Use price " + p}
      >
        <i
          style={{
            width: (100 * size) / Math.max(...rows.map((r) => r.size)) + "%",
          }}
        />
        <span>{fmt(units(p))}</span>
        <b>{fmt(units(size), 5)}</b>
        <b>{fmt(units(p * size), 2)}</b>
      </button>
    ));
  }

  return (
    <div className="terminal professional-terminal">
      <section className="card market-overview">
        <div className="market-pair">
          <img src={activeAsset.icon} alt="" />
          <div>
            <strong dir="ltr">
              {symbol} / {quote}
            </strong>
            <small>{t(activeAsset.fa, activeAsset.en)}</small>
          </div>
        </div>
        <div className="market-last">
          <bdi>{stat ? fmt(market) : "—"}</bdi>
          <small>{quote}</small>
        </div>
        <div>
          <small>{t("تغییر ۲۴ ساعت", "24h change")}</small>
          <bdi className={(stat?.change ?? 0) < 0 ? "down" : "up"}>
            {stat ? (stat.change > 0 ? "+" : "") + stat.change + "%" : "—"}
          </bdi>
        </div>
        <div>
          <small>{t("بیشترین", "24h high")}</small>
          <bdi>{stat ? fmt(units(stat.high)) : "—"}</bdi>
        </div>
        <div>
          <small>{t("کمترین", "24h low")}</small>
          <bdi>{stat ? fmt(units(stat.low)) : "—"}</bdi>
        </div>
        <div>
          <small>{t("حجم ۲۴ ساعت", "24h volume")}</small>
          <bdi>
            {stat ? fmt(units(stat.volume), 2) : "—"} {symbol}
          </bdi>
        </div>
        <div
          className="feed-status"
          title={t("زمان آخرین معامله", "Last trade time")}
        >
          <bdi className={stat ? "up" : "down"}>
            {stat
              ? "● Wallex · " + new Date(feed.at!).toLocaleTimeString("en-GB")
              : feed.failed || feed.value
                ? t("قیمت در دسترس نیست", "Price unavailable")
                : t("اتصال…", "Connecting…")}
          </bdi>
          <small>{t("سفارش آزمایشی", "Simulated orders")}</small>
        </div>
      </section>
      <section className="card chart-panel">
        <div className="tabs chart-mode">
          <button
            className={!showDepth ? "on" : ""}
            onClick={() => toggleDepth(false)}
          >
            {t("نمودار قیمت", "Price")}
          </button>
          <button
            className={showDepth ? "on" : ""}
            onClick={() => toggleDepth(true)}
          >
            {t("عمق بازار", "Market depth")}
          </button>
          <small dir="ltr">Wallex · {pair.replace(/^TON/, "GRAM")}</small>
        </div>
        {showDepth &&
          (depth.value ? (
            <DepthPlot {...depth.value} t={t} symbol={symbol} quote={quote} />
          ) : (
            <p>{depth.failed ? t("داده در دسترس نیست", "Unavailable") : "…"}</p>
          ))}
        <div hidden={showDepth}>
          <TerminalChart
            key={pair}
            pair={pair}
            symbol={symbol}
            dark={dark}
            t={t}
          />
        </div>
      </section>
      <section className="card depth professional-depth">
        <div className="tabs depth-tabs">
          <button
            className={bookTab === "book" ? "on" : ""}
            onClick={() => setBookTab("book")}
          >
            {t("دفتر سفارش‌ها", "Order book")}
          </button>
          <button
            className={bookTab === "trades" ? "on" : ""}
            onClick={() => setBookTab("trades")}
          >
            {t("معاملات اخیر", "Recent trades")}
          </button>
        </div>
        {bookTab === "book" ? (
          <>
            <div className="book-filter" dir="ltr">
              {["both", "bids", "asks"].map((value) => (
                <button
                  key={value}
                  aria-pressed={bookSide === value}
                  onClick={() => setBookSide(value)}
                >
                  {value === "both"
                    ? t("همه", "Both")
                    : value === "bids"
                      ? t("خرید", "Bids")
                      : t("فروش", "Asks")}
                </button>
              ))}
            </div>
            <div className="book-columns small">
              <span>{t("قیمت", "Price")}</span>
              <span>{t("مقدار", "Size")}</span>
              <span>{t("جمع", "Total")}</span>
            </div>
            {depth.failed && t("دفتر سفارش در دسترس نیست", "Book unavailable")}
            {bookSide !== "bids" && levels(asks, true)}
            <div className="book-mid">
              <bdi>{stat ? fmt(market) : "—"}</bdi>
              <small>{quote}</small>
            </div>
            {bookSide !== "asks" && levels(bids, false)}
            {totalSize > 0 && (
              <div className="live-ratio" dir="ltr">
                <span className="up">{ratio}%</span>
                <i
                  style={{
                    background:
                      "linear-gradient(to right,var(--success) " +
                      ratio +
                      "%,var(--danger) " +
                      ratio +
                      "%)",
                  }}
                />
                <span className="down">{100 - ratio}%</span>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="book-columns small">
              <span>{t("قیمت", "Price")}</span>
              <span>{t("مقدار", "Size")}</span>
              <span>{t("زمان", "Time")}</span>
            </div>
            {trades.failed && t("داده در دسترس نیست", "Trades unavailable")}
            {trades.value?.map((row, i) => (
              <div key={i} className="book-columns recent-trade" dir="ltr">
                <span className={row.buy ? "up" : "down"}>
                  {fmt(units(row.price))}
                </span>
                <span>{fmt(units(row.size), 5)}</span>
                <small>{new Date(row.time).toLocaleTimeString("en-GB")}</small>
              </div>
            ))}
          </>
        )}
      </section>
      {form}
    </div>
  );
}

function DepthPlot({
  asks,
  bids,
  t,
  symbol,
  quote,
}: {
  asks: Level[];
  bids: Level[];
  t: Translate;
  symbol: string;
  quote: string;
}) {
  const [hover, setHover] = useState<number>();
  if (!asks.length || !bids.length)
    return <p>{t("سفارشی وجود ندارد", "Empty book")}</p>;
  function cumulative(rows: Level[]) {
    let total = 0;
    return rows.map(({ price, size }) => ({ price, total: (total += size) }));
  }
  const buy = cumulative(bids),
    sell = cumulative(asks);
  const max = Math.max(buy.at(-1)!.total, sell.at(-1)!.total);
  const mid = (asks[0].price + bids[0].price) / 2;
  const range = Math.max(
    mid - buy.at(-1)!.price,
    sell.at(-1)!.price - mid,
    1e-8,
  );
  const x = (p: number) => 300 + (295 * (p - mid)) / range;
  const nearest = [...buy, ...sell].reduce((a, b) =>
    Math.abs(x(a.price) - (hover ?? 300)) <
    Math.abs(x(b.price) - (hover ?? 300))
      ? a
      : b,
  );
  return (
    <div dir="ltr" className="depth-plot">
      <div className="between">
        <b>
          {fmt(units(nearest.price))} {quote}
        </b>
        <span>
          {t("حجم تجمعی", "Cumulative size")} · {fmt(units(nearest.total))}{" "}
          {symbol}
        </span>
      </div>
      <svg
        viewBox="0 0 600 360"
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          setHover(((e.clientX - box.left) * 600) / box.width);
        }}
        onPointerLeave={() => setHover(undefined)}
      >
        {[90, 180, 270, 360].map((y) => (
          <path
            key={y}
            d={"M0 " + y + " H600"}
            stroke="var(--line)"
            strokeDasharray="4 4"
          />
        ))}
        {[buy, sell].map((rows, i) => (
          <path
            key={i}
            d={
              "M300 360 " +
              rows
                .map(
                  (r) =>
                    "H" + x(r.price) + " V" + (360 - (345 * r.total) / max),
                )
                .join(" ") +
              " H" +
              (i ? 600 : 0) +
              " V360 Z"
            }
            fill={i ? "#ea526d" : "#16b68b"}
            fillOpacity=".18"
            stroke={i ? "#ea526d" : "#16b68b"}
            strokeWidth="2"
          />
        ))}
        <path
          d={"M" + x(nearest.price) + " 0 V360"}
          stroke="var(--ink)"
          strokeDasharray="3 4"
        />
      </svg>
      <div className="between">
        <span className="up">{fmt(units(buy.at(-1)!.price))}</span>
        <b>{fmt(units(mid))}</b>
        <span className="down">{fmt(units(sell.at(-1)!.price))}</span>
      </div>
    </div>
  );
}
