import { useState } from "react";
import { Pause, Play } from "lucide-react";
import { assets, fmt, rate } from "./model";
import type { Translate } from "./trade";

export function PriceTicker({
  items,
  quote,
  t,
  choose,
}: {
  items: typeof assets;
  quote: string;
  t: Translate;
  choose: (symbol: string) => void;
}) {
  const [paused, setPaused] = useState(false);
  const labels = items.map((asset) => {
    const currency = asset.id === quote ? "TMN" : quote;
    return { asset, currency, price: fmt(rate(asset.id, currency), 2) };
  });
  return (
    <div
      className={"price-ticker " + (paused ? "ticker-paused" : "")}
      role="region"
      aria-label={t("نوار قیمت‌های آزمایشی", "Demo market ticker")}
    >
      <button
        className="ticker-control"
        aria-label={
          paused
            ? t("حرکت قیمت‌ها", "Play ticker")
            : t("توقف قیمت‌ها", "Pause ticker")
        }
        aria-pressed={paused}
        onClick={() => setPaused(!paused)}
      >
        {paused ? <Play size={16} /> : <Pause size={16} />}
      </button>
      <div className="ticker-window" dir="ltr">
        <div className="ticker-track">
          <div className="ticker-group">
            {labels.map(({ asset, currency, price }) => (
              <button key={asset.id} onClick={() => choose(asset.id)}>
                <img src={asset.icon} alt="" />
                <strong>
                  {asset.id}/{currency}
                </strong>
                <b>{price}</b>
                <span className={asset.change < 0 ? "down" : "up"}>
                  {asset.change > 0 ? "+" : ""}
                  {asset.change}%
                </span>
              </button>
            ))}
          </div>
          <div className="ticker-group" aria-hidden="true">
            {labels.map(({ asset, currency, price }) => (
              <span className="ticker-copy" key={asset.id}>
                <img src={asset.icon} alt="" />
                <strong>
                  {asset.id}/{currency}
                </strong>
                <b>{price}</b>
                <span className={asset.change < 0 ? "down" : "up"}>
                  {asset.change > 0 ? "+" : ""}
                  {asset.change}%
                </span>
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
