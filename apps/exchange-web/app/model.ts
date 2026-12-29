export const assets = [
  [
    "USDT",
    "تتر",
    "Tether",
    "1",
    "0.28",
    "bsc ethereum polygon solana tron ton",
    "tokens/bsc/0x55d398326f99059ff775485246999027b3197955",
  ],
  [
    "ETH",
    "اتریوم",
    "Ethereum",
    "3412.58",
    "3.64",
    "ethereum bsc",
    "ethereum-mainnet",
  ],
  ["BNB", "بایننس کوین", "BNB", "681.34", "2.18", "bsc", "bsc-mainnet"],
  ["SOL", "سولانا", "Solana", "184.62", "-1.42", "solana", "solana-mainnet"],
  ["TON", "تون‌کوین", "Toncoin", "5.46", "4.37", "ton", "ton-mainnet"],
  ["TRX", "ترون", "TRON", "0.2465", "-0.64", "tron", "tron-mainnet"],
  ["POL", "پالیگان", "Polygon", "0.4812", "1.85", "polygon", "polygon-mainnet"],
  [
    "USDC",
    "یو‌اس‌دی کوین",
    "USD Coin",
    "1",
    "0.02",
    "ethereum bsc",
    "tokens/ethereum/0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
  ],
  [
    "LINK",
    "چین‌لینک",
    "Chainlink",
    "21.34",
    "2.16",
    "ethereum",
    "tokens/ethereum/0x514910771af9ca656af840dff83e8264ecf986ca",
  ],
].map(([id, fa, en, price, change, chains, icon]) => ({
  id,
  fa,
  en,
  price,
  change: Number(change),
  chains: chains.split(" "),
  icon: "/networks/" + icon + ".png",
}));
export const networks: Record<string, string> = {
  bsc: "BNB Smart Chain",
  ethereum: "Ethereum",
  polygon: "Polygon",
  solana: "Solana",
  tron: "TRON",
  ton: "TON",
};
export const unit = 100000000n;
export function amount(value: string) {
  const s = value
    .trim()
    .replace(/[۰-۹٠-٩]/g, (c) => String(c.charCodeAt(0) % 16))
    .replace("٫", ".");
  if (!/^\d{1,12}(\.\d{0,8})?$/.test(s)) return 0n;
  const [whole, frac = ""] = s.split(".");
  return BigInt(whole) * unit + BigInt(frac.padEnd(8, "0"));
}
export const raw = (n: bigint) =>
  String(n / unit) +
  ("." + String(n % unit).padStart(8, "0")).replace(/\.?0+$/, "");
export function fmt(n: bigint, digits = 8) {
  const step = 10n ** BigInt(8 - digits);
  const [whole, fraction] = raw(((n + step / 2n) / step) * step).split(".");
  return (
    BigInt(whole).toLocaleString("en-US") + (fraction ? "." + fraction : "")
  );
}
export const base = (id: string) =>
  id === "TMN" ? unit : amount(assets.find((a) => a.id === id)!.price) * 85000n;
export const rate = (id: string, q: string) => (base(id) * unit) / base(q);
export type Order = {
  network?: string;
  id: string;
  asset: string;
  quote: string;
  buy: boolean;
  qty: bigint;
  price: bigint;
  limit: boolean;
  status: "open" | "filled" | "cancelled";
};
export type Book = { funds: Record<string, bigint>; orders: Order[] };
export const initial: Book = {
  funds: {
    TMN: amount("24700000"),
    USDT: amount("634.25"),
    ETH: amount("0.12"),
    BNB: amount("0.48"),
    SOL: amount("2.16"),
  },
  orders: [],
};
export function details(o: Order) {
  const quantum = o.quote === "TMN" ? unit / 10n : 1n;
  const total = ((o.price * o.qty) / (unit * quantum)) * quantum;
  const fee = ((total / quantum + 999n) / 1000n) * quantum;
  return {
    total,
    fee,
    from: o.buy ? o.quote : o.asset,
    to: o.buy ? o.asset : o.quote,
    debit: o.buy ? total + fee : o.qty,
    credit: o.buy ? o.qty : total - fee,
  };
}
export function submit(book: Book, o: Order): Book {
  const { from, to, debit, credit, total } = details(o);
  if (
    o.asset === o.quote ||
    o.qty <= 0n ||
    o.price <= 0n ||
    credit <= 0n ||
    total <= 0n ||
    debit > (book.funds[from] ?? 0n) ||
    book.orders.some((x) => x.id === o.id)
  )
    throw Error("Invalid demo order");
  const funds = { ...book.funds, [from]: book.funds[from] - debit };
  if (o.status === "filled") funds[to] = (funds[to] ?? 0n) + credit;
  return { funds, orders: [o, ...book.orders] };
}
export function cancel(book: Book, id: string): Book {
  const o = book.orders.find((x) => x.id === id && x.status === "open");
  if (!o) return book;
  const { from, debit } = details(o);
  return {
    funds: { ...book.funds, [from]: book.funds[from] + debit },
    orders: book.orders.map((x) =>
      x.id === id ? { ...x, status: "cancelled" } : x,
    ),
  };
}
export function reserved(book: Book, id: string) {
  return book.orders.reduce((n, o) => {
    const d = details(o);
    return o.status === "open" && d.from === id ? n + d.debit : n;
  }, 0n);
}
