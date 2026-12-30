import {useState} from 'react';
import {QRCodeSVG} from 'qrcode.react';
import {ArrowDownLeft,ArrowUpRight,Eye,EyeOff,Copy,Wallet} from 'lucide-react';
import {assets as catalog,networks} from './model';
type Account={id:string;rootId:string;label:string;address:string;index:number};
type Asset={id:string;symbol:string;name:string;amount:string|null;amountAtomic:string|null;transferSupported:boolean;contract?:string|null;error?:string};
const standards:Record<string,string>={bsc:'BEP20',ethereum:'ERC20',polygon:'ERC20',solana:'SPL',tron:'TRC20',ton:'Jetton'};
const funded=(a:Asset)=>!!a.amountAtomic&&/^\d+$/.test(a.amountAtomic)&&BigInt(a.amountAtomic)>0n;
function Coin({asset,network}:{asset?:Asset;network:string}){
 const source=catalog.find(a=>a.id===asset?.symbol)?.icon;
 return <span className="overview-coin">{source?<img src={source} alt=""/>:<Wallet size={24}/>}<img className="overview-chain-icon" src={'/networks/'+network+'-mainnet.png'} alt={networks[network]}/></span>;
}
export function WalletOverview({network,accounts,account,assets,loading,hasRoot,busy,configurationKnown=true,onAccount,receive,send,refresh}:{network:string;accounts:Account[];account?:Account;assets:Asset[];loading:boolean;hasRoot:boolean;busy:boolean;configurationKnown?:boolean;onAccount:(id:string)=>void;receive:()=>void;send:(id:string)=>void;refresh:()=>void}){
 const [selected,setSelected]=useState(''),[hidden,hide]=useState(false),[copied,setCopied]=useState(false),[query,setQuery]=useState(''),[zero,setZero]=useState(true);
 const current=assets.find(a=>a.id===selected)??assets.find(funded)??assets[0];
 const list=assets.filter(a=>(!account||!zero||funded(a))&&(a.symbol+' '+a.name).toLowerCase().includes(query.toLowerCase()));
 async function copy(){if(!account)return;try{await navigator.clipboard.writeText(account.address);setCopied(true);setTimeout(()=>setCopied(false),2000)}catch{setCopied(false)}}
 return <div className="wallet-overview">
 <div className="overview-heading"><div><span className="eyebrow">نمای کلی کیف پول</span><h2>دارایی‌ها، با شبکهٔ مشخص</h2><p>موجودی هر ارز متعلق به شبکه و Child انتخاب‌شده است.</p></div><button onClick={refresh} disabled={busy}>به‌روزرسانی</button></div>
 <div className="overview-connection" role="status"><span className={hasRoot?'ready':''}/>{loading?'در حال خواندن دارایی‌های این شبکه…':!configurationKnown?'وضعیت اتصال این شبکه هنوز مشخص نشده است؛ پس از فعال‌سازی حساب دوباره بررسی کنید.':hasRoot?account?'آدرس اختصاصی شما در '+networks[network]+' متصل است.':'HD این شبکه متصل است؛ برای تخصیص آدرس اختصاصی، واریز را انتخاب کنید.':'کاتالوگ دارایی‌ها قابل مشاهده است؛ HD این شبکه هنوز برای اکسچنج تنظیم نشده است.'}</div>
 <div className="overview-layout"><section className="overview-hero">
 <div className="between"><span>موجودی شما</span><button aria-label={hidden?'نمایش موجودی':'پنهان کردن موجودی'} aria-pressed={hidden} onClick={()=>hide(!hidden)}>{hidden?<EyeOff size={19}/>:<Eye size={19}/>}</button></div>
 <label className="overview-account">حساب<select aria-label="Child account" value={account?.id??''} disabled={!accounts.length} onChange={e=>onAccount(e.target.value)}>{!accounts.length&&<option value="">آدرس واریز هنوز تخصیص نیافته</option>}{accounts.map(a=><option key={a.id} value={a.id}>{a.label} · Child {a.index}</option>)}</select></label>
 <div className="overview-amount"><Coin asset={current} network={network}/><bdi>{hidden?'••••••':loading?'…':current?.amount??'—'}</bdi><span>{current?.symbol??''}</span></div>
 <div className="overview-network"><img src={'/networks/'+network+'-mainnet.png'} alt=""/>{networks[network]} <span>· Mainnet</span>{account&&<bdi>· Child {account.index}</bdi>}</div>
 {current&&<select className="overview-asset-select" aria-label="Balance asset" value={current.id} onChange={e=>setSelected(e.target.value)}>{assets.map(a=><option key={a.id} value={a.id}>{a.symbol} · {networks[network]}</option>)}</select>}
 <div className="overview-actions"><button disabled={busy} onClick={receive}><ArrowDownLeft size={19}/>واریز</button><button disabled={!account||!current?.transferSupported||loading} onClick={()=>current&&send(current.id)}><ArrowUpRight size={19}/>برداشت</button></div>
 </section><section className="card overview-context"><span className="eyebrow">هویت این موجودی</span><h3>{current?.symbol??'دارایی'} روی {networks[network]}</h3><dl><div><dt>شبکه</dt><dd>{networks[network]}</dd></div><div><dt>حساب</dt><dd>{account?'Child '+account.index:'—'}</dd></div><div><dt>ولت HD</dt><dd>{account?.label??'—'}</dd></div>{current&&<div><dt>نوع دارایی</dt><dd>{current.id.endsWith(':native')?'کوین اصلی شبکه':standards[network]}</dd></div>}</dl>
 {account&&<div className="overview-address-card"><div className="overview-address-qr"><QRCodeSVG value={account.address} size={128} marginSize={4} level="M" bgColor="#ffffff" fgColor="#000000" role="img" aria-label={'QR آدرس حساب در '+networks[network]} title={account.address}/></div><div className="overview-address-copy"><div className="between"><small>آدرس همین حساب</small><button onClick={copy} aria-label="Copy account address"><Copy size={14}/>{copied?'کپی شد':'کپی'}</button></div><code dir="ltr">{account.address}</code><small className="overview-address-network">{networks[network]} · Mainnet</small></div></div>}
 {current?.contract&&<details><summary>قرارداد توکن</summary><code dir="ltr">{current.contract}</code></details>}
 <p className="overview-note">USDT در شبکه‌های مختلف موجودی مستقل دارد. هنگام واریز، شبکهٔ مبدأ باید با شبکهٔ این آدرس یکسان باشد.</p>
 </section></div>
 <section className="card overview-assets"><div className="between"><h2>دارایی‌های این حساب</h2><span className="overview-network-label">{networks[network]}{account&&' · Child '+account.index}</span></div><div className="between filters"><label className="row"><input type="checkbox" checked={!!account&&zero} disabled={!account} onChange={e=>setZero(e.target.checked)}/>فقط موجودی‌دارها</label><input aria-label="Search asset" placeholder="جستجوی ارز" value={query} onChange={e=>setQuery(e.target.value)}/></div>
 <div className="overview-asset-list">{list.map(a=><div className="overview-asset-row" key={a.id} data-selected={current?.id===a.id}><button className="overview-asset-identity" onClick={()=>setSelected(a.id)}><Coin asset={a} network={network}/><span><strong>{a.symbol}</strong><small>{networks[network]} · {account?'Child '+account.index:'—'}</small></span></button><div className="overview-row-amount"><bdi>{hidden?'••••':a.amount??(!account?'هنوز آدرس ندارید':'در دسترس نیست')}</bdi><small>{a.symbol}</small></div><button className="overview-deposit" disabled={busy||(!account&&!hasRoot)} onClick={()=>{setSelected(a.id);receive()}}>{account?'واریز':'دریافت آدرس'}</button></div>)}</div>
 {!list.length&&<p className="balance-empty">{loading?'در حال خواندن موجودی همین حساب…':!account?'برای دریافت آدرس اختصاصی این شبکه، واریز را بزنید.':assets.some(a=>a.error)?'خواندن بعضی موجودی‌ها ممکن نشد. دوباره بررسی کنید.':'دارایی‌ای با این فیلتر پیدا نشد.'}</p>}
 </section></div>;
}
