import { useState } from "react";
import { ArrowLeftRight } from "lucide-react";
import {
  assets,
  networks,
  amount,
  fmt,
  rate,
  raw,
  unit,
  details,
  Book,
  Order,
} from "./model";
import { TerminalChart } from "./chart-terminal";
export type Translate = (fa: string, en: string) => string;
export function Trade({
  t,
  symbol,
  choose,
  book,
  review,
  full,
  dark,
  quote,
  setQuote,
  network,
  tradable,
}: {
  t: Translate;
  network: string;
  tradable: typeof assets;
  symbol: string;
  choose: (s: string) => void;
  book: Book;
  review: (o: Order) => void;
  full: boolean;
  dark: boolean;
  quote: string;
  setQuote: (s: string) => void;
}) {
  const [bookTab, setBookTab] = useState("book");
  const [bookSide, setBookSide] = useState("both");
  const activeAsset = assets.find((asset) => asset.id === symbol)!;
  const [buy, side] = useState(true),
    [limit, mode] = useState(false),
    [input, edit] = useState(""),
    [target, price] = useState("");
  const market = rate(symbol, quote),
    px = limit ? amount(target) : market;
  const order: Order = {
    id: "",
    asset: symbol,
    network,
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
      <h2>
        {full
          ? t("ثبت سفارش", "Place order")
          : t("خرید و فروش سریع", "Quick trade")}
        <ArrowLeftRight size={19} />
      </h2>
      {network && (
        <div className="trade-network">
          <img src={"/networks/" + network + "-mainnet.png"} alt="" />
          {networks[network]}
        </div>
      )}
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
        disabled={d.credit <= 0n || d.total <= 0n || d.debit > balance}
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
          <bdi>{fmt(market)}</bdi>
          <small>{quote}</small>
        </div>
        <div>
          <small>{t("تغییر ۲۴ ساعت", "24h change")}</small>
          <bdi className={activeAsset.change < 0 ? "down" : "up"}>
            {activeAsset.change > 0 ? "+" : ""}
            {activeAsset.change}%
          </bdi>
        </div>
        <div>
          <small>{t("بیشترین", "24h high")}</small>
          <bdi>{fmt((market * 104n) / 100n)}</bdi>
        </div>
        <div>
          <small>{t("کمترین", "24h low")}</small>
          <bdi>{fmt((market * 96n) / 100n)}</bdi>
        </div>
        <span className="demo">{t("بازار آزمایشی", "Demo market")}</span>
      </section>
      <section className="card chart-panel">
        <TerminalChart
          price={Number(market) / 1e8}
          symbol={symbol}
          dark={dark}
          t={t}
        />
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
            {Array.from({ length: 17 }, (_, i) => {
              if (i === 8)
                return (
                  <div key={i} className="book-mid">
                    <bdi>{fmt(market)}</bdi>
                    <small>{quote}</small>
                  </div>
                );
              const ask = i < 8;
              if ((bookSide === "bids" && ask) || (bookSide === "asks" && !ask))
                return null;
              const p = (market * BigInt(10000 + 8 - i)) / 10000n;
              const size = (BigInt(((i * 37) % 24) + 2) * unit) / 11n;
              return (
                <button
                  key={i}
                  className={"book-columns " + (ask ? "down" : "up")}
                  onClick={() => {
                    mode(true);
                    price(raw(p));
                  }}
                  aria-label={"Use price " + raw(p)}
                >
                  <i style={{ width: 20 + ((i * 47) % 80) + "%" }} />
                  <span>{fmt(p, 2)}</span>
                  <b>{fmt(size, 3)}</b>
                  <b>{fmt((p * size) / unit, 2)}</b>
                </button>
              );
            })}
            <div className="book-ratio">
              <span>Buy 54%</span>
              <span>46% Sell</span>
            </div>
          </>
        ) : (
          <>
            <div className="book-columns small">
              <span>{t("قیمت", "Price")}</span>
              <span>{t("مقدار", "Size")}</span>
              <span>{t("ردیف", "Row")}</span>
            </div>
            {Array.from({ length: 16 }, (_, i) => (
              <div key={i} className="book-columns recent-trade" dir="ltr">
                <span className={i % 3 ? "up" : "down"}>
                  {fmt((market * BigInt(10000 - (i % 5))) / 10000n, 2)}
                </span>
                <span>{((i + 2) / 17).toFixed(3)}</span>
                <small>#{16 - i}</small>
              </div>
            ))}
          </>
        )}
      </section>
      {form}
      <section className="card market-watch">
        <h2>{t("دیده‌بان بازار", "Market watch")}</h2>
        <div>
          {tradable.map((asset) => (
            <button
              key={asset.id}
              aria-pressed={asset.id === symbol}
              onClick={() => choose(asset.id)}
            >
              <img src={asset.icon} alt="" />
              <strong>{asset.id}</strong>
              <bdi>
                {fmt(rate(asset.id, quote === asset.id ? "TMN" : quote), 2)}
              </bdi>
              <span className={asset.change < 0 ? "down" : "up"}>
                {asset.change > 0 ? "+" : ""}
                {asset.change}%
              </span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
