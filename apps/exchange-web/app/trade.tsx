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
import { Candles } from "./charts";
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
    <div className="terminal">
      <section className="card">
        <h2>
          <b dir="ltr">
            {symbol} / {quote}
          </b>
          <span dir="ltr">{fmt(market)}</span>
        </h2>
        <Candles price={Number(market) / 1e8} symbol={symbol} dark={dark} />
        <small>
          TradingView Lightweight Charts™ ·{" "}
          {t("داده‌های نمونه", "Sample data")}
        </small>
      </section>
      <section className="card depth">
        <h2>{t("دفتر سفارش‌ها", "Order book")}</h2>
        <div className="between small">
          {t("قیمت", "Price")}
          <span>{t("مقدار", "Size")}</span>
        </div>
        {Array.from({ length: 13 }, (_, i) => {
          const p = (market * BigInt(10000 + 6 - i)) / 10000n;
          return i === 6 ? (
            <h3 key={i}>{fmt(market)}</h3>
          ) : (
            <button
              key={i}
              className={"between " + (i < 6 ? "down" : "up")}
              onClick={() => {
                mode(true);
                price(raw(p));
              }}
            >
              <i style={{ width: 15 + ((i * 47) % 85) + "%" }} />
              {fmt(p)}
              <b>{((((i * 37) % 24) + 2) / 11).toFixed(3)}</b>
            </button>
          );
        })}
      </section>
      {form}
    </div>
  );
}
