import { NextRequest, NextResponse } from "next/server";
import { marketAssets } from "@/lib/market/assets";
import { intervals, parseCandles, type Period } from "@/lib/market/model";
export async function GET(request: NextRequest) {
  const kind = request.nextUrl.searchParams.get("kind") ?? "tickers";
  const symbol = request.nextUrl.searchParams.get("symbol") ?? "BTC";
  const period = request.nextUrl.searchParams.get("period") ?? "1m";
  if (
    !["tickers", "candles"].includes(kind) ||
    !marketAssets.some((asset) => asset.symbol === symbol) ||
    !Object.hasOwn(intervals, period)
  )
    return NextResponse.json(
      { error: "INVALID_MARKET_REQUEST" },
      { status: 400 },
    );
  const url = new URL(
    kind === "candles" ? "klines" : "ticker/24hr",
    "https://data-api.binance.vision/api/v3/",
  );
  if (kind === "candles") {
    url.searchParams.set("symbol", symbol + "USDT");
    url.searchParams.set("interval", intervals[period as Period]);
    url.searchParams.set("limit", "120");
  } else
    url.searchParams.set(
      "symbols",
      JSON.stringify(marketAssets.map((asset) => asset.symbol + "USDT")),
    );
  try {
    const response = await fetch(url, {
      next: { revalidate: kind === "candles" ? 8 : 20 },
      signal: AbortSignal.timeout(10000),
      redirect: "error",
    });
    if (!response.ok) throw new Error("Market provider unavailable");
    const data = await response.json();
    if (kind === "candles")
      return NextResponse.json({
        items: parseCandles(data),
        fetchedAt: Date.now(),
      });
    if (!Array.isArray(data)) throw new Error("Invalid market data");
    const items = data
      .filter((row) =>
        marketAssets.some((asset) => asset.symbol + "USDT" === row.symbol),
      )
      .map((row) => ({
        symbol: String(row.symbol).replace(/USDT$/, ""),
        price: Number(row.lastPrice),
        change: Number(row.priceChangePercent),
      }))
      .filter(
        (row) =>
          Number.isFinite(row.price) &&
          row.price > 0 &&
          Number.isFinite(row.change),
      );
    return NextResponse.json({ items, fetchedAt: Date.now() });
  } catch {
    return NextResponse.json(
      {
        error: "MARKET_UNAVAILABLE",
        message: "دریافت اطلاعات بازار ممکن نشد.",
      },
      { status: 503, headers: { "Retry-After": "15" } },
    );
  }
}
