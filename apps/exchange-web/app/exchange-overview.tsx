"use client";

import {useEffect,useState,type ReactNode} from 'react';
import {Activity,ArrowDownLeft,ArrowUpRight,ArrowLeft,ArrowLeftRight,ChartNoAxesCombined,Check,ChevronLeft,Clock3,Coins,Copy,Eye,EyeOff,Gift,Info,LayoutDashboard,LockKeyhole,RefreshCw,ShieldCheck,Wallet,type LucideIcon} from 'lucide-react';
import {assets as catalog,networks} from './model';
import type {Snapshot} from './feed';
import type {CustomerAccount,CustomerAsset,CustomerUser} from './customer-pages';

const number=(n:number)=>n.toLocaleString('fa-IR',{maximumFractionDigits:2});
const funded=(a:CustomerAsset)=>!!a.amountAtomic&&/^\d+$/.test(a.amountAtomic)&&BigInt(a.amountAtomic)>0n;
const colors=['var(--accent)','#818cf8','#34d399','#fbbf24','#fb7185','#c084fc'];

function Metric({label,value,hint,icon:Icon,tone='cyan',hidden=false,compact=false}:{label:string;value:ReactNode;hint:string;icon:LucideIcon;tone?:string;hidden?:boolean;compact?:boolean}){
 return <section className={'card eo-metric eo-'+tone+(compact?' eo-metric-compact':'')}><div><span>{label}</span><strong>{hidden?'••••••':value}</strong><small>{hidden?'مقدار دارایی در این نما پنهان است':hint}</small></div><span className="eo-metric-icon"><Icon size={20}/></span></section>;
}
function Coin({symbol}:{symbol:string}){
 const image=catalog.find(a=>a.id===symbol)?.icon;
 return image?<img src={image} alt="" className="eo-coin"/>:<span className="eo-coin eo-coin-fallback">{symbol.slice(0,2)}</span>;
}
function Service({icon:Icon,label,detail,status,tone}:{icon:LucideIcon;label:string;detail:string;status:string;tone:'good'|'waiting'|'neutral'}){
 return <div className="eo-service"><span className="eo-service-icon"><Icon size={17}/></span><div><strong>{label}</strong><small>{detail}</small></div><span className={'eo-status '+tone}><i/>{status}</span></div>;
}

export function ExchangeOverview({user,network,account,assets,loading,busy,balanceAt,balanceFailed,prices,priceAt,priceFailed,operation,refresh,chooseMarket}:{user:CustomerUser;network:string;account?:CustomerAccount;assets:CustomerAsset[];loading:boolean;busy:boolean;balanceAt?:number;balanceFailed:boolean;prices?:Snapshot;priceAt?:number;priceFailed?:boolean;operation?:{id:string;state:string;code?:string};refresh:()=>void;chooseMarket:(id:string)=>void}){
 const [hidden,setHidden]=useState(false),[copied,setCopied]=useState(false),[copyFailed,setCopyFailed]=useState(false),[now,setNow]=useState(Date.now());
 useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer)},[]);
 const priceFresh=!!priceAt&&now-priceAt<15000&&!priceFailed;
 const balanceFresh=!!balanceAt&&now-balanceAt<45000&&!balanceFailed;
 const positive=assets.filter(funded),unknown=assets.filter(a=>a.amount===null||a.amountAtomic===null);
 const holdings=positive.map(a=>{
  const price=priceFresh?prices?.[a.symbol+'TMN']?.last:undefined;
  const amount=Number(a.amount),value=price&&price>0&&Number.isFinite(price)&&Number.isFinite(amount)&&amount>0?amount*price:undefined;
  return {...a,value:value!==undefined&&Number.isFinite(value)?value:undefined};
 }).sort((a,b)=>(b.value??-1)-(a.value??-1));
 const priced=holdings.filter(a=>a.value!==undefined),total=priced.reduce((sum,a)=>sum+(a.value??0),0);
 const partial=unknown.length>0||priced.length<holdings.length;
 const allZero=!!account&&assets.length>0&&positive.length===0&&unknown.length===0;
 const hasValuation=balanceFresh&&(priced.length>0&&Number.isFinite(total)||allZero);
 const value=loading?'…':hasValuation?number(allZero?0:total):'—';
 const valueHint=!account?'پس از تخصیص آدرس واریز':!balanceFresh?'منتظر دریافت موجودی تازه':partial?'فقط بخش دارای قیمت؛ برآورد ناقص است':allZero?'موجودی ثبت‌شدهٔ آدرس صفر است':'برآورد با نرخ بازار؛ قیمت قطعی معامله نیست';
 const steps=[{label:'حساب کاربری',done:true,href:'#profile'},{label:'Authenticator',done:user.mfaEnabled,href:'#security'},{label:'آدرس واریز',done:!!account,href:'#deposit'}];
 const completed=steps.filter(s=>s.done).length;
 const marketCoins=catalog.filter(a=>a.chains.includes(network)).slice(0,5);
 const stamps=balanceAt?new Date(balanceAt).toLocaleTimeString('fa-IR',{hour:'2-digit',minute:'2-digit',second:'2-digit'}):'—';
 let ringOffset=0;
 async function copy(){if(!account)return;try{await navigator.clipboard.writeText(account.address);setCopied(true);setCopyFailed(false);setTimeout(()=>setCopied(false),2000)}catch{setCopyFailed(true)}}
 const stateNames:Record<string,string>={completed:'تکمیل درخواست',processing:'در حال پردازش',executing:'در حال اجرا',pending:'در انتظار',awaiting_authority:'در انتظار بررسی',uncertain:'نیازمند بررسی',failed:'ناموفق',prepared:'آمادهٔ بررسی'};

 return <div className="exchange-overview" data-network={network}>
  <div className="eo-heading"><div><span className="eo-eyebrow"><LayoutDashboard size={14}/> حساب شخصی شما</span><h2>{user.name}، به وال‌ول خوش آمدید</h2><p>دارایی، وضعیت حساب و مسیرهای اصلی؛ همه در یک نگاه.</p></div><div className="eo-heading-actions"><span className="eo-network"><img src={'/networks/'+network+'-mainnet.png'} alt=""/>{networks[network]}</span><button aria-label="به‌روزرسانی نمای کلی" onClick={refresh} disabled={busy||!user.mfaEnabled}><RefreshCw size={17} className={busy?'eo-spinning':''}/><span>به‌روزرسانی</span></button></div></div>

  <div className="eo-section-caption"><span>خلاصهٔ شبکهٔ انتخاب‌شده</span><button className="eo-privacy" aria-label={hidden?'نمایش موجودی نمای کلی':'پنهان کردن موجودی نمای کلی'} aria-pressed={hidden} onClick={()=>setHidden(!hidden)}>{hidden?<EyeOff size={16}/>:<Eye size={16}/>}<span>{hidden?'نمایش موجودی':'پنهان کردن موجودی'}</span></button></div>
  <div className="eo-metrics">
   <Metric label="ارزش تقریبی دارایی" value={<>{value}<em>تومان</em></>} hint={valueHint} icon={Wallet} hidden={hidden}/>
   <Metric label="ارزهای موجودی‌دار" value={loading?'…':account?number(positive.length):'—'} hint={unknown.length?`${number(unknown.length)} موجودی نیازمند بررسی`:'فقط دارایی‌های همین شبکه'} icon={Coins} tone="violet" hidden={hidden}/>
   <Metric label="آدرس اختصاصی واریز" value={account?'تخصیص‌یافته':'تخصیص نیافته'} hint={account?'استفادهٔ مجدد از همان آدرس':'از بخش واریز آماده کنید'} icon={ArrowDownLeft} tone="blue" compact/>
   <Metric label="امنیت دومرحله‌ای" value={user.mfaEnabled?'فعال':'فعال نشده'} hint={user.mfaEnabled?'محافظت با Authenticator حساب':'برای عملیات مالی فعال کنید'} icon={ShieldCheck} tone={user.mfaEnabled?'emerald':'amber'} compact/>
  </div>

  <div className="eo-shortcuts" aria-label="عملیات سریع">
   {([{href:'#deposit',label:'واریز',hint:'دریافت آدرس اختصاصی',Icon:ArrowDownLeft,tone:'cyan'},{href:'#withdraw',label:'برداشت',hint:'انتخاب مقصد و شبکه',Icon:ArrowUpRight,tone:'blue'},{href:'#convert',label:'خرید و فروش سریع',hint:'برآورد تبدیل دارایی',Icon:ArrowLeftRight,tone:'violet'},{href:'#trade',label:'معامله آنلاین',hint:'چارت و سفارش‌های بازار',Icon:ChartNoAxesCombined,tone:'emerald'}]).map(({href,label,hint,Icon,tone})=><a href={href} key={href} className={'eo-shortcut eo-'+tone}><span className="eo-metric-icon"><Icon size={20}/></span><div><strong>{label}</strong><small>{hint}</small></div><ChevronLeft size={17}/></a>)}
  </div>

  <div className="eo-primary-grid">
   <section className="card eo-portfolio" aria-labelledby="eo-portfolio-title"><div className="eo-panel-heading"><div><h3 id="eo-portfolio-title">ترکیب دارایی‌های شما</h3><p>{networks[network]} · موجودی آدرس اختصاصی این حساب</p></div><a href="#wallet">همهٔ دارایی‌ها <ChevronLeft size={15}/></a></div>
    <div className="eo-portfolio-body"><div className="eo-ring-wrap"><svg viewBox="0 0 160 160" className="eo-ring" role="img" aria-label={hidden?'نمودار ترکیب دارایی پنهان است':!hasValuation||total===0?'اطلاعات کافی برای نمودار ترکیب دارایی وجود ندارد':partial?'توزیع بخش قیمت‌گذاری‌شده؛ شامل همهٔ دارایی‌ها نیست':'توزیع ارزش دارایی‌های شبکهٔ انتخاب‌شده'}><circle cx="80" cy="80" r="64" fill="none" stroke="var(--line)" strokeWidth="12"/>{!hidden&&hasValuation&&total>0&&priced.map((a,i)=>{const share=(a.value??0)/total*100,offset=ringOffset;ringOffset+=share;return <circle key={a.id} cx="80" cy="80" r="64" pathLength="100" fill="none" stroke={colors[i%colors.length]} strokeWidth="12" strokeDasharray={`${share} ${100-share}`} strokeDashoffset={-offset} transform="rotate(-90 80 80)"/>})}</svg><div className="eo-ring-center"><Wallet size={23}/><bdi>{hidden?'••••':value}</bdi><small>{hasValuation?'تومان · برآورد بازار':'منتظر دادهٔ دارایی'}</small></div></div>
    <div className="eo-holdings">{holdings.length?holdings.slice(0,4).map((a,i)=><div className="eo-holding" key={a.id}><span className="eo-dot" style={{background:colors[i%colors.length]}}/><Coin symbol={a.symbol}/><div><strong>{a.symbol}</strong><small>{a.name}</small></div><div><bdi>{hidden?'••••':a.amount??'—'}</bdi><small>{hidden?'••••':balanceFresh&&a.value!==undefined?number(a.value)+' تومان':'ارزش تومانی در دسترس نیست'}</small></div></div>):<div className="eo-empty"><Coins size={27}/><strong>{loading?'در حال خواندن دارایی‌ها…':!account?'اولین واریز شما از اینجا شروع می‌شود':unknown.length?'موجودی‌ها هنوز قابل خواندن نیستند':'در این شبکه موجودی مثبتی گزارش نشده'}</strong><p>{!account?'با انتخاب واریز، آدرس اختصاصی حساب خود را دریافت کنید.':'پس از دریافت دادهٔ معتبر، ترکیب دارایی‌ها نمایش داده می‌شود.'}</p><a href={unknown.length?'#wallet':'#deposit'}>{unknown.length?'بررسی موجودی‌ها':'رفتن به واریز'}<ArrowLeft size={16}/></a></div>}</div></div>
    <div className="eo-panel-foot"><Info size={14}/><p>{partial&&hasValuation?'این نمودار فقط سهم دارایی‌های دارای نرخ معتبر را نشان می‌دهد.':'ارزش تومانی از موجودی آدرس و نرخ بازار محاسبه می‌شود؛ موجودی دفترکل معاملات نیست.'}</p><span className={balanceFresh?'eo-fresh':'eo-muted'}>{balanceFresh?'آخرین دریافت: '+stamps:balanceAt?'دادهٔ موجودی نیازمند تازه‌سازی است':'هنوز موجودی دریافت نشده'}</span></div>
   </section>

   <section className="card eo-account-status"><div className="eo-panel-heading"><div><h3>وضعیت حساب و داده‌ها</h3><p>اطلاعات قابل تأیید همین حساب</p></div><Activity size={19}/></div><div className="eo-services">
    <Service icon={LockKeyhole} label="ورود به حساب" detail="نشست حساب اکسچنج" status="وارد شده‌اید" tone="good"/>
    <Service icon={ShieldCheck} label="Authenticator" detail="امنیت عملیات مالی" status={user.mfaEnabled?'فعال':'فعال نشده'} tone={user.mfaEnabled?'good':'waiting'}/>
    <Service icon={Wallet} label="دادهٔ موجودی" detail={loading?'در حال خواندن از سرویس':balanceAt?'آخرین دریافت: '+stamps:'برای همین شبکه'} status={loading?'در حال دریافت':balanceFresh?unknown.length?'ناقص':'تازه':account?'نیازمند بررسی':'بدون آدرس'} tone={balanceFresh&&!unknown.length?'good':'neutral'}/>
    <Service icon={ChartNoAxesCombined} label="نرخ‌های بازار" detail="منبع نرخ: والکس" status={priceFresh?'به‌روز':'در دسترس نیست'} tone={priceFresh?'good':'waiting'}/>
   </div><div className="eo-setup"><div className="eo-setup-heading"><strong>گام‌های راه‌اندازی</strong><span>{number(completed)} از ۳</span></div><div className="eo-setup-track" role="progressbar" aria-label="گام‌های راه‌اندازی" aria-valuemin={0} aria-valuemax={3} aria-valuenow={completed}><span style={{width:completed/3*100+'%'}}/></div><div>{steps.map(step=><a key={step.href} href={step.href}><span className={step.done?'done':''}>{step.done?<Check size={12}/>:<Clock3 size={12}/>}</span>{step.label}<ChevronLeft size={13}/></a>)}</div></div>
   </section>
  </div>

  <div className="eo-secondary-grid">
   <section className="card eo-markets"><div className="eo-panel-heading"><div><h3>بازارهای شبکهٔ شما</h3><p>قیمت‌ها برحسب تومان؛ انتخاب ارز برای مشاهدهٔ بازار</p></div><a href="#markets">همهٔ بازارها <ChevronLeft size={15}/></a></div><div className="eo-market-head" aria-hidden="true"><span>دارایی</span><span>آخرین قیمت بازار</span><span>تغییر ۲۴ ساعت</span><span/></div>{marketCoins.map(a=>{const stat=priceFresh?prices?.[a.id+'TMN']:undefined;const valid=stat&&Number.isFinite(stat.last)&&stat.last>0;return <button className="eo-market-row" key={a.id} onClick={()=>chooseMarket(a.id)} aria-label={'مشاهدهٔ بازار '+a.id}><span className="eo-market-identity"><Coin symbol={a.id}/><span><strong>{a.id}</strong><small>{a.fa}</small></span></span><bdi>{valid?number(stat.last):'—'}<small>تومان</small></bdi><bdi className={'eo-change '+(valid&&Number.isFinite(stat.change)?stat.change<0?'negative':'positive':'')}>{valid&&Number.isFinite(stat.change)?(stat.change>0?'+':'')+number(stat.change)+'٪':'—'}</bdi><ChevronLeft size={16}/></button>})}<div className="eo-panel-foot"><span className={'eo-feed-dot '+(priceFresh?'fresh':'')}/><p>{priceFresh?'نرخ‌ها به‌صورت خودکار تازه می‌شوند.':'نرخ زنده در دسترس نیست؛ قیمت قبلی به‌عنوان قیمت جاری نمایش داده نمی‌شود.'}</p></div></section>

   <div className="eo-side-stack"><section className="card eo-activity"><div className="eo-panel-heading"><div><h3>پیگیری عملیات</h3><p>آخرین درخواست همین نشست</p></div><Clock3 size={19}/></div>{operation?<div className="eo-current-operation" role="status"><span className={'eo-status '+(operation.state==='completed'?'good':'waiting')}>{stateNames[operation.state]??'نیازمند بررسی'}</span><code dir="ltr">{operation.id}</code>{operation.code&&<code>{operation.code}</code>}<p>وضعیت درخواست، به‌تنهایی تأیید تراکنش روی شبکه نیست. قبل از تکرار، همین درخواست را بررسی کنید.</p></div>:<div className="eo-empty eo-empty-compact"><Activity size={24}/><strong>درخواست جاری‌ای در این نشست ندارید</strong><p>تاریخچهٔ واریز، برداشت و معاملات هنوز به این نمای کلی متصل نشده است.</p></div>}<a className="eo-footer-link" href="#orders">مشاهدهٔ بخش سفارش‌ها <ChevronLeft size={15}/></a></section>
   <section className="card eo-receive"><span className="eo-service-icon"><ArrowDownLeft size={19}/></span><div><h3>{account?'آدرس واریز همین شبکه':'آمادهٔ اولین واریز هستید؟'}</h3><p>{account?'شبکهٔ مبدأ باید '+networks[network]+' باشد.':'آدرس اختصاصی را از صفحهٔ واریز دریافت کنید.'}</p></div>{account?<><code dir="ltr">{hidden?'••••••••••••':account.address}</code><div className="eo-receive-actions"><button onClick={copy} disabled={hidden}>{copied?<Check size={15}/>:<Copy size={15}/>} {copied?'کپی شد':'کپی آدرس'}</button><a href="#deposit">واریز <ChevronLeft size={15}/></a></div>{copyFailed&&<p role="status">کپی انجام نشد؛ آدرس را از صفحهٔ واریز انتخاب کنید.</p>}</>:<a className="eo-footer-link" href={user.mfaEnabled?'#deposit':'#security'}>{user.mfaEnabled?'دریافت آدرس واریز':'فعال‌سازی Authenticator'} <ArrowLeft size={15}/></a>}</section></div>
  </div>
  <a className="eo-referral-banner" href="#invite"><span className="eo-service-icon"><Gift size={22}/></span><div><strong>وال‌ول، در کنار دوستانتان</strong><p>بخش دعوت دوستان و شرایط طرح را ببینید.</p></div><span>مشاهدهٔ دعوت دوستان <ArrowLeft size={17}/></span></a>
 </div>;
}
