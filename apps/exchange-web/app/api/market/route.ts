import { assets } from "../../model";
import type { Snapshot, Bar, Level } from "../../feed";

const pairs = assets.flatMap(({ id }) =>
  id === "USDT" ? ["USDTTMN"] : [id + "TMN", id + "USDT"],
);
const providerPair = (pair: string) => pair.replace(/^TON/, "GRAM");
const cache = new Map<string, { until: number; data: Promise<unknown> }>();
function positive(value: unknown) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw Error();
  return n;
}
async function read(path: string) {
  const response = await fetch("https://api.wallex.ir/v1/" + path, {
    cache: "no-store",
    signal: AbortSignal.timeout(7000),
    redirect: "error",
  });
  if (!response.ok) throw Error();
  return response.json();
}
async function load(kind: string, pair: string, minutes: number) {
  if (kind === "prices") {
    const symbols = (await read("markets")).result.symbols;
    const prices: Snapshot = {};
    for (const key of pairs) {
      const s = symbols[providerPair(key)]?.stats;
      if (!s || !Number.isFinite(Number(s["24h_ch"]))) continue;
      try {
        prices[key] = {
          last: positive(s.lastPrice),
          change: Number(s["24h_ch"]),
          high: positive(s["24h_highPrice"]),
          low: positive(s["24h_lowPrice"]),
          volume: positive(s["24h_volume"]),
        };
      } catch {
        continue;
      }
    }
    if (!Object.keys(prices).length) throw Error();
    return prices;
  }
  pair = providerPair(pair);
  const level = (item: { price: string; quantity: string }): Level => ({
    price: positive(item.price),
    size: positive(item.quantity),
  });
  if (kind === "depth") {
    const { ask, bid } = (await read("depth?symbol=" + pair)).result;
    return {
      asks: ask.slice(0, 40).map(level),
      bids: bid.slice(0, 40).map(level),
    };
  }
  if (kind === "trades") {
    const list = (await read("trades?symbol=" + pair)).result.latestTrades;
    return list
      .slice(0, 16)
      .map(
        (item: {
          price: string;
          quantity: string;
          isBuyOrder: boolean;
          timestamp: string;
        }) => ({ ...level(item), buy: item.isBuyOrder, time: item.timestamp }),
      );
  }
  const now = Math.floor(Date.now() / 1000);
  const resolution = minutes >= 1440 ? "1D" : minutes >= 60 ? "60" : "1";
  const from =
    now - 60 * minutes * (minutes === 10080 ? 130 : minutes === 15 ? 138 : 400);
  const j = await read(
    "udf/history?symbol=" +
      pair +
      "&resolution=" +
      resolution +
      "&from=" +
      from +
      "&to=" +
      now,
  );
  if (j.s !== "ok" || !Array.isArray(j.t)) throw Error();
  const rows: Bar[] = [];
  const offset = minutes === 10080 ? 3 * 86400 : 0;
  let prev = 0;
  for (let i = 0; i < j.t.length; i++) {
    const ts = positive(j.t[i]);
    if (ts <= prev || ts > now) throw Error();
    prev = ts;
    const time =
      Math.floor((ts + offset) / (minutes * 60)) * minutes * 60 - offset;
    const open = positive(j.o[i]),
      close = positive(j.c[i]),
      high = positive(j.h[i]),
      low = positive(j.l[i]),
      volume = Number(j.v[i]);
    if (
      !Number.isFinite(volume) ||
      volume < 0 ||
      high < Math.max(open, close) ||
      low > Math.min(open, close)
    )
      throw Error();
    const last = rows.at(-1);
    if (last?.time === time) {
      last.high = Math.max(last.high, high);
      last.low = Math.min(last.low, low);
      last.close = close;
      last.volume += volume;
    } else rows.push({ time, open, high, low, close, volume });
  }
  if (!rows.length) throw Error();
  return rows.slice(-360);
}
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const kind = query.get("kind") || "",
    pair = kind === "prices" ? "" : query.get("pair") || "",
    minutes = kind === "bars" ? Number(query.get("minutes")) : 60;
  if (
    !["prices", "depth", "trades", "bars"].includes(kind) ||
    (kind !== "prices" && !pairs.includes(pair)) ||
    ![1, 5, 15, 60, 240, 1440, 10080].includes(minutes)
  )
    return new Response(null, { status: 400 });
  const key = kind + pair + minutes;
  let entry = cache.get(key);
  if (!entry || entry.until < Date.now()) {
    entry = {
      until: Date.now() + (kind === "bars" ? 14000 : 4500),
      data: load(kind, pair, minutes),
    };
    cache.set(key, entry);
  }
  try {
    return Response.json(await entry.data, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    if (cache.get(key) === entry) cache.delete(key);
    return Response.json({ error: "MARKET_UNAVAILABLE" }, { status: 503 });
  }
}
