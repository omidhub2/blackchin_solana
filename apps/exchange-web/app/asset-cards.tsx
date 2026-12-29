import { ArrowDownLeft, ArrowLeftRight } from "lucide-react";
import { assets, base, fmt, networks, reserved, unit } from "./model";
import type { Book } from "./model";
import type { Translate } from "./trade";

export function AssetCards({
  list,
  book,
  hidden,
  fiat,
  t,
  trade,
  deposit,
}: {
  list: typeof assets;
  book: Book;
  hidden: boolean;
  fiat: boolean;
  t: Translate;
  trade: (asset: string) => void;
  deposit: (asset: string) => void;
}) {
  const currency = fiat ? t("تومان", "TMN") : "USDT";
  const show = (amount: bigint, decimals?: number) =>
    hidden ? "••••" : fmt(amount, decimals);
  return (
    <div className="asset-grid">
      {list.map((asset) => {
        const available = book.funds[asset.id] ?? 0n;
        const held = reserved(book, asset.id);
        const value =
          ((available + held) * base(asset.id)) / unit / (fiat ? 1n : 85000n);
        return (
          <section className="asset-tile" key={asset.id}>
            <div className="row">
              <img src={asset.icon} width={43} height={43} alt="" />
              <div>
                <strong>{t(asset.fa, asset.en)}</strong>
                <small>{asset.id}</small>
              </div>
            </div>
            <div className="asset-amount">
              <bdi>
                {show(available)} {asset.id}
              </bdi>
              <small>
                <bdi>{show(value, 2)}</bdi> {currency}
              </small>
            </div>
            <div className="between small">
              {t("رزرو سفارش", "Reserved")}{" "}
              <bdi>
                {show(held)} {asset.id}
              </bdi>
            </div>
            <div className="asset-networks">
              {asset.chains.map((chain) => (
                <span key={chain}>
                  <img src={"/networks/" + chain + "-mainnet.png"} alt="" />
                  {networks[chain]}
                </span>
              ))}
            </div>
            <div className="asset-actions">
              <button onClick={() => deposit(asset.id)}>
                <ArrowDownLeft size={16} />
                {t("واریز", "Deposit")}
              </button>
              <button onClick={() => trade(asset.id)}>
                <ArrowLeftRight size={16} />
                {t("معامله", "Trade")}
              </button>
            </div>
          </section>
        );
      })}
    </div>
  );
}
