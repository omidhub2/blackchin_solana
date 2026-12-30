import { Check, Layers3 } from "lucide-react";
import { assets, networks } from "./model";
import type { Translate } from "./trade";

export type NetworkFilter = string;

export function NetworkPicker({
  selected,
  onSelect,
  t,
  availability,
  assetCounts,
}: {
  selected: NetworkFilter;
  onSelect: (network: NetworkFilter) => void;
  t: Translate;
  availability?: Record<string,boolean>;
  assetCounts?: Record<string,number>;
}) {
  const options = [
    ["", t("همه شبکه‌ها", "All networks")],
    ...Object.entries(networks),
  ];
  return (
    <section
      className="network-picker"
      aria-label={t("انتخاب شبکه", "Choose network")}
    >
      {options.map(([id, name]) => (
        <button
          key={id}
          type="button"
          className="network-tile"
          data-chain={id}
          aria-pressed={selected === id}
          onClick={() => onSelect(id)}
        >
          {id ? (
            <img src={"/networks/" + id + "-mainnet.png"} alt="" />
          ) : (
            <span className="network-all">
              <Layers3 size={24} />
            </span>
          )}
          <span className="network-title">{name}</span>
          <small>{id&&assetCounts?.[id]!==undefined?assetCounts[id]+' '+t('دارایی','assets'):id&&availability?.[id]!==undefined?availability[id]?t('HD متصل','HD connected'):t('نیاز به تنظیم HD','HD setup required'):(id?assets.filter(asset=>asset.chains.includes(id)).length:assets.length)+' '+t('دارایی','assets')}</small>
          {selected === id && (
            <span className="network-check" aria-hidden="true">
              <Check size={14} />
            </span>
          )}
        </button>
      ))}
    </section>
  );
}
