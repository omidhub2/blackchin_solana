import { NextResponse } from "next/server";
import { marketAssets } from "@/lib/market/assets";
export async function GET() {
  if (!process.env.TOMAN_QUOTES_URL)
    return NextResponse.json({
      source: "reference",
      prices: Object.fromEntries(
        marketAssets.map((asset) => [asset.symbol, asset.referenceToman]),
      ),
    });
  try {
    const url = new URL(process.env.TOMAN_QUOTES_URL);
    if (url.protocol !== "https:" || url.username || url.password)
      throw new Error("Invalid Toman endpoint");
    const response = await fetch(url, {
      next: { revalidate: 20 },
      signal: AbortSignal.timeout(8000),
      redirect: "error",
    });
    if (!response.ok) throw new Error("Toman quotes unavailable");
    const payload = await response.json();
    const prices = Object.fromEntries(
      marketAssets.map((asset) => {
        const value = payload.prices?.[asset.symbol];
        return [
          asset.symbol,
          typeof value === "number" && Number.isFinite(value) && value > 0
            ? value
            : null,
        ];
      }),
    );
    return NextResponse.json({ source: "live", prices });
  } catch {
    return NextResponse.json(
      { error: "TOMAN_QUOTES_UNAVAILABLE" },
      { status: 503 },
    );
  }
}
