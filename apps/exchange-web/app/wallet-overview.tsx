import {useState} from 'react';
import {ArrowDownLeft,ArrowUpRight,Plus,Eye,EyeOff,Copy,Wallet} from 'lucide-react';
import {assets as catalog,networks} from './model';
type Account={id:string;rootId:string;label:string;address:string;index:number};
type Asset={id:string;symbol:string;name:string;amount:string|null;amountAtomic:string|null;transferSupported:boolean;contract?:string|null;error?:string};
const standards:Record<string,string>={bsc:'BEP20',ethereum:'ERC20',polygon:'ERC20',solana:'SPL',tron:'TRC20',ton:'Jetton'};
const funded=(a:Asset)=>!!a.amountAtomic&&/^\d+$/.test(a.amountAtomic)&&BigInt(a.amountAtomic)>0n;
function Coin({asset,network}:{asset?:Asset;network:string}){
 const source=catalog.find(a=>a.id===asset?.symbol)?.icon;
 return <span className="overview-coin">{source?<img src={source} alt=""/>:<Wallet size={24}/>}<img className="overview-chain-icon" src={'/networks/'+network+'-mainnet.png'} alt={networks[network]}/></span>;
}
export function WalletOverview({network,accounts,account,assets,loading,hasRoot,busy,onAccount,receive,send,child,refresh}:{network:string;accounts:Account[];account?:Account;assets:Asset[];loading:boolean;hasRoot:boolean;busy:boolean;onAccount:(id:string)=>void;receive:()=>void;send:(id:string)=>void;child:()=>void;refresh:()=>void}){
 const [selected,setSelected]=useState(''),[hidden,hide]=useState(false),[copied,setCopied]=useState(false),[query,setQuery]=useState(''),[zero,setZero]=useState(true);
 const current=assets.find(a=>a.id===selected)??assets.find(funded)??assets[0];
 const list=assets.filter(a=>(!zero||funded(a))&&(a.symbol+' '+a.name).toLowerCase().includes(query.toLowerCase()));
 async function copy(){if(!account)return;try{await navigator.clipboard.writeText(account.address);setCopied(true);setTimeout(()=>setCopied(false),2000)}catch{setCopied(false)}}
 return <div className="wallet-overview">
 <div className="overview-heading"><div><span className="eyebrow">نمای کلی کیف پول</span><h2>دارایی‌ها، با شبکهٔ مشخص</h2><p>موجودی هر ارز متعلق به شبکه و Child انتخاب‌شده است.</p></div><button onClick={refresh} disabled={busy}>به‌روزرسانی</button></div>
 <div className="overview-layout"><section className="overview-hero">
 <div className="between"><span>موجودی شما</span><button aria-label={hidden?'نمایش موجودی':'پنهان کردن موجودی'} aria-pressed={hidden} onClick={()=>hide(!hidden)}>{hidden?<EyeOff size={19}/>:<Eye size={19}/>}</button></div>
 <label className="overview-account">حساب<select aria-label="Child account" value={account?.id??''} disabled={!accounts.length} onChange={e=>onAccount(e.target.value)}>{!accounts.length&&<option value="">هنوز حسابی ایجاد نشده</option>}{accounts.map(a=><option key={a.id} value={a.id}>{a.label} · Child {a.index}</option>)}</select></label>
 <div className="overview-amount"><Coin asset={current} network={network}/><bdi>{hidden?'••••••':loading?'…':current?.amount??'—'}</bdi><span>{current?.symbol??''}</span></div>
 <div className="overview-network"><img src={'/networks/'+network+'-mainnet.png'} alt=""/>{networks[network]} <span>· Mainnet</span>{account&&<bdi>· Child {account.index}</bdi>}</div>
 {current&&<select className="overview-asset-select" aria-label="Balance asset" value={current.id} onChange={e=>setSelected(e.target.value)}>{assets.map(a=><option key={a.id} value={a.id}>{a.symbol} · {networks[network]}</option>)}</select>}
 <div className="overview-actions"><button disabled={!account} onClick={receive}><ArrowDownLeft size={19}/>واریز</button><button disabled={!account||!current?.transferSupported||loading} onClick={()=>current&&send(current.id)}><ArrowUpRight size={19}/>برداشت</button><button disabled={!hasRoot||busy} onClick={child}><Plus size={19}/>Child جدید</button></div>
 </section><section className="card overview-context"><span className="eyebrow">هویت این موجودی</span><h3>{current?.symbol??'دارایی'} روی {networks[network]}</h3><dl><div><dt>شبکه</dt><dd>{networks[network]}</dd></div><div><dt>حساب</dt><dd>{account?'Child '+account.index:'—'}</dd></div><div><dt>ولت HD</dt><dd>{account?.label??'—'}</dd></div>{current&&<div><dt>نوع دارایی</dt><dd>{current.id.endsWith(':native')?'کوین اصلی شبکه':standards[network]}</dd></div>}</dl>
 {account&&<><div className="between"><small>آدرس همین حساب</small><button onClick={copy} aria-label="Copy account address"><Copy size={14}/>{copied?'کپی شد':'کپی'}</button></div><code dir="ltr">{account.address}</code></>}
 {current?.contract&&<details><summary>قرارداد توکن</summary><code dir="ltr">{current.contract}</code></details>}
 <p className="overview-note">USDT در شبکه‌های مختلف موجودی مستقل دارد. هنگام واریز، شبکهٔ مبدأ باید با شبکهٔ این آدرس یکسان باشد.</p>
 </section></div>
 <section className="card overview-assets"><div className="between"><h2>دارایی‌های این حساب</h2><span className="overview-network-label">{networks[network]}{account&&' · Child '+account.index}</span></div><div className="between filters"><label className="row"><input type="checkbox" checked={zero} onChange={e=>setZero(e.target.checked)}/>فقط موجودی‌دارها</label><input aria-label="Search asset" placeholder="جستجوی ارز" value={query} onChange={e=>setQuery(e.target.value)}/></div>
 <div className="overview-asset-list">{list.map(a=><div className="overview-asset-row" key={a.id} data-selected={current?.id===a.id}><button className="overview-asset-identity" onClick={()=>setSelected(a.id)}><Coin asset={a} network={network}/><span><strong>{a.symbol}</strong><small>{networks[network]} · {account?'Child '+account.index:'—'}</small></span></button><div className="overview-row-amount"><bdi>{hidden?'••••':a.amount??'در دسترس نیست'}</bdi><small>{a.symbol}</small></div><button className="overview-deposit" disabled={!account} onClick={()=>{setSelected(a.id);receive()}}>واریز</button></div>)}</div>
 {!list.length&&<p className="balance-empty">{loading?'در حال خواندن موجودی همین حساب…':!account?'پس از اتصال HD و ایجاد Child، دارایی‌های این حساب نمایش داده می‌شوند.':assets.some(a=>a.error)?'خواندن بعضی موجودی‌ها ممکن نشد. دوباره بررسی کنید.':'دارایی‌ای با این فیلتر پیدا نشد.'}</p>}
 </section></div>;
}
