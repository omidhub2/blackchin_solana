import { ArrowDownLeft, ArrowLeftRight } from "lucide-react";
import { assets, fmt, networks, reserved, unit } from "./model";
import type { Book } from "./model";
import { Snapshot, units } from "./feed";
import type { Translate } from "./trade";

export function AssetCards({list,book,hidden,fiat,t,trade,deposit,prices}:{
 list:typeof assets;book:Book;hidden:boolean;fiat:boolean;t:Translate;
 trade:(asset:string)=>void;deposit:(asset:string)=>void;prices?:Snapshot;
}){
 const currency=fiat?t("تومان","TMN"):"USDT";
 const show=(value:bigint,decimals?:number)=>hidden?"••••":fmt(value,decimals);
 return <div className="asset-grid balance-list">
 {list.map(asset=>{
 const available=book.funds[asset.id]??0n,held=reserved(book,asset.id);
 const px=!fiat&&asset.id==="USDT"?unit:units(prices?.[asset.id+(fiat?"TMN":"USDT")]?.last);
 const value=(available+held)*px/unit;
 return <section className="asset-tile balance-row" key={asset.id}>
 <div className="row balance-identity"><img src={asset.icon} width={40} height={40} alt=""/>
 <div><strong>{t(asset.fa,asset.en)}</strong><small>{asset.id}</small></div></div>
 <div className="balance-total"><bdi>{show(available)} <span>{asset.id}</span></bdi>
 <small>{hidden?"••••":px?fmt(value,fiat?0:2):"—"} {currency}</small></div>
 <details className="balance-networks"><summary>
 <span className="network-icon-stack">{asset.chains.slice(0,3).map(chain=><img key={chain} src={"/networks/"+chain+"-mainnet.png"} alt=""/>)}</span>
 {asset.chains.length} {t("شبکه","networks")}
 </summary><div>{asset.chains.map(chain=><span key={chain}><img src={"/networks/"+chain+"-mainnet.png"} alt=""/>{networks[chain]}</span>)}</div></details>
 <div className="asset-actions"><button onClick={()=>deposit(asset.id)}><ArrowDownLeft size={16}/>{t("واریز","Deposit")}</button><button onClick={()=>trade(asset.id)}><ArrowLeftRight size={16}/>{t("معامله","Trade")}</button></div>
 {held>0n&&<small className="balance-held">{t("رزرو سفارش","Reserved")} · <bdi>{show(held)} {asset.id}</bdi></small>}
 </section>
 })}
 {!list.length&&<p className="balance-empty">{t("دارایی‌ای با این فیلتر پیدا نشد.","No assets match your filters.")}</p>}
 </div>
}
