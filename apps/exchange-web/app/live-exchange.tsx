"use client";
import {useCallback,useEffect,useRef,useState, type FormEvent} from 'react';
import {QRCodeSVG} from 'qrcode.react';
import {Wallet,LogOut,ArrowDownLeft,ArrowUpRight,RefreshCw,Sun,Moon} from 'lucide-react';
import {ExchangePanel,sections} from './exchange-panels';
import {LayoutDashboard,ChartNoAxesCombined,ChartCandlestick,ArrowLeftRight,ClipboardList,UserRound,ShieldCheck,Gift,Headphones,Menu} from 'lucide-react';
import {AccountPage,FundingPage,QuickTrade} from './customer-pages';
import {ExchangeOverview} from './exchange-overview';
import {WalletOverview} from './wallet-overview';
import {Trade} from './trade';
import {useFeed,Snapshot,Level} from './feed';
import {assets as catalog,amount as parseAmount,Book} from './model';
import {SplashScreen} from './splash';
import {NetworkPicker} from './network-picker';
import {networks} from './model';
type User={id:string;name:string;email:string;status:string;mfaEnabled:boolean};
type Account={networkId?:string;id:string;rootId:string;label:string;address:string;index:number;kind:string};
type Root={id:string;state:string;label:string};
type Asset={contract?:string|null;id:string;symbol:string;name:string;amount:string|null;amountAtomic:string|null;visible:boolean;transferSupported:boolean;error?:string};
type Overview={roots:Root[];accounts:Account[]};
type Operation={id:string;state:string;code?:string;hash?:string;signature?:string};
const translate=(fa:string,_en:string)=>fa;
const positive=(value:string|null)=>!!value&&/^\d+$/.test(value)&&BigInt(value)>0n;
export default function LiveExchange(){
 const [mode,setMode]=useState('login'),[recovery,setRecovery]=useState<{recoveryPhrase?:string[];activationCode?:string}>(),[backed,setBacked]=useState(false),[enrollment,setEnrollment]=useState<{uri:string;secret:string}>();
 useEffect(()=>{setMode(new URLSearchParams(location.search).get('mode')==='register'?'register':'login')},[]);
 const [user,setUser]=useState<User|null>(null),[csrf,setCsrf]=useState(''),[ready,setReady]=useState(false),[splash,setSplash]=useState(true),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const [drawer,setDrawer]=useState(false);
 const [view,setView]=useState('home'),[symbol,setSymbol]=useState('ETH'),[quote,setQuote]=useState('TMN');
 const networkIndependent=['profile','security','help','orders','invite'].includes(view);
 const feed=useFeed<Snapshot>(user&&!networkIndependent?'prices':'');const trades=useFeed<(Level&{buy:boolean,time:string})[]>(user&&['trade','convert'].includes(view)?'trades&pair='+symbol+quote:'');
 const [dark,setDark]=useState(true),[network,setNetwork]=useState('bsc'),[overview,setOverview]=useState<Overview>(),[account,setAccount]=useState(''),[assets,setAssets]=useState<Asset[]>([]),[zero,setZero]=useState(true),[query,setQuery]=useState('');
 const [networkAvailability,setNetworkAvailability]=useState<Record<string,boolean>>({}),[networkAssetCounts,setNetworkAssetCounts]=useState<Record<string,number>>({});
 const [assetsScope,setAssetsScope]=useState(''),[balanceLoading,setBalanceLoading]=useState(false),[balanceAt,setBalanceAt]=useState<number>(),[balanceFailed,setBalanceFailed]=useState(false),[balanceReload,setBalanceReload]=useState(0);
 useEffect(()=>{const route=()=>{const id=location.hash.slice(1);setView(sections.some(s=>s[0]===id)?id:'home');setDrawer(false);setError('');document.querySelector('main')?.scrollTo(0,0)};route();window.addEventListener('hashchange',route);return()=>window.removeEventListener('hashchange',route)},[]);
 const [fundingSymbol,setFundingSymbol]=useState('USDT');
 const [depositAccount,setDepositAccount]=useState<Account>();const receiveScope=useRef(network+'-mainnet');receiveScope.current=network+'-mainnet';
 const [dialog,setDialog]=useState<'receive'|'send'|null>(null),[totp,setTotp]=useState(''),[operation,setOperation]=useState<Operation>(),[asset,setAsset]=useState(''),[to,setTo]=useState(''),[amount,setAmount]=useState(''),[estimate,setEstimate]=useState<Record<string,string>>();
 const csrfRef=useRef(''),generation=useRef(0);const networkId=network+'-mainnet';
 const request=useCallback(async(path:string,body?:unknown)=>{
 const response=await fetch('/api/exchange'+path,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json',...(body===undefined?{}:{'Content-Type':'application/json','X-CSRF-Token':csrfRef.current})},body:body===undefined?undefined:JSON.stringify(body)});
 let data;try{data=await response.json()}catch{throw Error('اتصال به سرویس ولت برقرار نیست.')}
 if(!response.ok){if(response.status===401)setUser(null);const messages:Record<string,string>={SUPPORT_CONFLICT:'این درخواست قبلاً ثبت شده یا وضعیت آن تغییر کرده است. فهرست و گفتگوی اصلی را بررسی کنید.',SUPPORT_TICKET_CLOSED:'برای ارسال پیام، ابتدا تیکت را بازگشایی کنید.',SUPPORT_INVALID_INPUT:'موضوع، متن و اطلاعات فرم تیکت را بررسی کنید.',CORE_ROOT_NOT_CONFIGURED:'واریز در این شبکه هنوز برای اکسچنج آماده نشده است.',WEAK_PASSWORD:'رمز عبور باید بین ۱۲ و ۲۵۶ کاراکتر باشد.',MFA_REQUIRED:'Authenticator این حساب فعال است؛ کد آن را وارد کنید.',INVALID_LOGIN:'ایمیل یا رمز عبور صحیح نیست.',INVALID_MFA:'کد Authenticator معتبر نیست.'};throw Error(messages[data.error]||data.message||'درخواست انجام نشد. پیش از تکرار، وضعیت آن را بررسی کنید.')}
 return data;
 },[]);
 function applySession(data:{user:User|null;csrf?:string}){setUser(data.user);csrfRef.current=data.csrf??'';setCsrf(csrfRef.current)}
 const session=useCallback(async()=>{try{applySession(await request('/auth/session'));setError('')}catch(e){setError((e as Error).message)}finally{setReady(true)}},[request]);
 useEffect(()=>{session();const timer=setTimeout(()=>setSplash(false),3000);setDark(localStorage.exchangeTheme!=='light');return()=>clearTimeout(timer)},[session]);
 useEffect(()=>{document.documentElement.dataset.exchangeTheme=dark?'dark':'light';localStorage.exchangeTheme=dark?'dark':'light'},[dark]);
 const run=async(fn:()=>Promise<void>)=>{if(busy)return;setBusy(true);setError('');try{await fn()}catch(e){setError((e as Error).message)}finally{setBusy(false)}};
 const refresh=useCallback(async()=>{
 const version=++generation.current;
 const result:Overview=await request('/wallets?networkId='+networkId);
 if(version!==generation.current)return;
 setOverview(result);setAccount(previous=>result.accounts.some(a=>a.id===previous)?previous:result.accounts[0]?.id??'');
 },[networkId,request]);
 useEffect(()=>{if(networkIndependent)return;generation.current++;setOverview(undefined);setAccount('');setAssets([]);setDialog(null);setOperation(undefined);if(!user||user.status!=='active'||!user.mfaEnabled){setOverview({roots:[],accounts:[]});return;}refresh().catch(e=>setError(e.message));const timer=setInterval(()=>refresh().catch(()=>{}),20000);return()=>{generation.current++;clearInterval(timer)}},[user?.id,user?.mfaEnabled,user?.status,networkId,refresh,networkIndependent]);
 useEffect(()=>{
  if(networkIndependent)return;
  setAssets([]);setAssetsScope('');setBalanceAt(undefined);setBalanceFailed(false);setBalanceLoading(false);
  if(!overview||!user||user.status!=='active'||!user.mfaEnabled)return;
  let active=true;setBalanceLoading(true);
  const path=account?'/accounts/'+encodeURIComponent(account)+'/assets?networkId='+networkId:'/assets?networkId='+networkId;
  const load=()=>request(path).then(data=>{if(active){if(data.networkId&&data.networkId!==networkId)throw Error('هویت شبکهٔ دارایی معتبر نیست.');setAssets((data.assets??data.items??[]).filter((a:Asset)=>typeof a.id==='string'&&a.id.startsWith(networkId+':')).map((a:Asset)=>({...a,amount:account?(a.amount??null):null,amountAtomic:account?(a.amountAtomic??null):null})));setNetworkAssetCounts(old=>({...old,[network]:(data.assets??data.items??[]).length}));setAssetsScope(networkId+'/'+account);setBalanceAt(account?Date.now():undefined);setBalanceFailed(false);setBalanceLoading(false)}}).catch(e=>{if(active){setError(e.message);setBalanceFailed(true);setBalanceLoading(false)}});
  load();const timer=account?setInterval(load,15000):undefined;
  return()=>{active=false;if(timer)clearInterval(timer)};
 },[account,networkId,user?.id,user?.mfaEnabled,user?.status,!!overview,request,balanceReload,networkIndependent]);
 useEffect(()=>{if(!operation||!['executing','processing','pending','awaiting_authority'].includes(operation.state))return;let active=true;const timer=setInterval(()=>request('/actions/'+encodeURIComponent(operation.id)+'?networkId='+networkId).then(data=>{if(active){setOperation(data);refresh().catch(()=>{})}}).catch(e=>{if(active)setError(e.message)}),3000);return()=>{active=false;clearInterval(timer)}},[operation?.id,operation?.state,networkId,request,refresh]);
 useEffect(()=>{if(networkIndependent||!user?.mfaEnabled||user.status!=='active')return;let active=true;request('/networks').then(data=>{if(active)setNetworkAvailability(Object.fromEntries((data.items??[]).filter((n:{id:string})=>n.id.endsWith('-mainnet')).map((n:{id:string;rootConfigured:boolean})=>[n.id.replace(/-mainnet$/,''),n.rootConfigured===true])))}).catch(()=>{});return()=>{active=false}},[user?.id,user?.mfaEnabled,user?.status,networkIndependent,request]);
 const scopedAssets=assetsScope===networkId+'/'+account?assets:[];
 const marketBook:Book={funds:Object.fromEntries(assets.filter(a=>catalog.some(c=>c.id===a.symbol)).map(a=>[a.symbol,parseAmount(a.amount??'0')])),orders:[]};
 const selected=overview?.accounts.find(a=>a.id===account);
 const root=overview?.roots.find(r=>r.id===selected?.rootId)??overview?.roots.find(r=>r.state==='active');
 async function login(event:FormEvent<HTMLFormElement>){event.preventDefault();const form=Object.fromEntries(new FormData(event.currentTarget));await run(async()=>{const result=await request('/auth/'+mode,form);applySession(result);if(result.recoveryPhrase){setRecovery(result);location.hash='security'}else location.hash='home'})}
 function open(mode:typeof dialog,showModal=true){
 if(busy)return;
 if(mode==='receive'&&!user?.mfaEnabled){setDialog(null);location.hash='security';setError('برای دریافت آدرس واریز، ابتدا Authenticator حساب را فعال کنید.');return}
 setDialog(showModal?mode:null);setTotp('');setOperation(undefined);setEstimate(undefined);setTo('');setAmount('');setError('');setAsset(assets.find(a=>a.transferSupported&&positive(a.amountAtomic))?.id??'');
 if(mode==='receive'){
  setDepositAccount(selected?{...selected,networkId}:undefined);
  if(!selected)run(async()=>{
   const result=await request('/deposits/address',{networkId});
   if(receiveScope.current!==networkId)return;
   if(result.networkId!==networkId)throw Error('هویت شبکهٔ آدرس واریز معتبر نیست.');
   setOperation(result);
   if(result.account){if(result.account.networkId!==networkId)throw Error('شبکهٔ آدرس واریز ناهماهنگ است.');setDepositAccount(result.account)}
   await refresh();
  });
 }
 }
 const depositTarget=depositAccount?.networkId===networkId?depositAccount:selected;

 return <div className={'shell live-exchange '+(dark?'dark':'light')} dir="rtl">
 {(splash||!ready)&&<SplashScreen t={translate}/>}
 <div className="exchange-workspace" inert={splash||!ready}>
 {drawer&&<button className="scrim" aria-label="Close menu" onClick={()=>setDrawer(false)}/>}
 <aside className={drawer?"show":""}><a className="brand" href="#home" dir="rtl"><span className="brand-symbol"><img src="/brand/symbol.png" alt=""/></span><span className="exchange-logo" dir="ltr"><span className="brand-wordmark"><img src="/brand/wordmark.png" alt="WALWEL"/></span><span>EXCHANGE</span></span></a>
 <p>{user?.name}</p><nav aria-label="منوهای اکسچنج">{sections.map(([id,title],i)=>{const Icon=[LayoutDashboard,ChartNoAxesCombined,ChartCandlestick,ArrowLeftRight,Wallet,ArrowDownLeft,ArrowUpRight,ClipboardList,UserRound,ShieldCheck,Gift,Headphones][i];return <a key={id} href={'#'+id} className={view===id?'active':''}><Icon size={19}/>{title}</a>})}</nav>
 {user&&<button className="sign-out" disabled={busy} onClick={()=>run(async()=>{await request('/auth/logout',{});applySession({user:null});setAssets([]);setOverview(undefined)})}><LogOut size={18}/>خروج</button>}</aside>
 <main><header className="between"><button className="mobile" aria-label="Open menu" onClick={()=>setDrawer(!drawer)}><Menu/></button><h1>{sections.find(s=>s[0]===view)?.[1]??"وال‌ول اکسچنج"}</h1><button aria-label="Theme" onClick={()=>setDark(!dark)}>{dark?<Sun/>:<Moon/>}</button></header><article>
 {error&&<div className="alert" role="alert">{error}<button disabled={busy} onClick={()=>user?run(refresh):session()}>بررسی دوباره</button></div>}
 {!user?<section className="card live-login"><h2>{mode==="register"?"ثبت‌نام در وال‌ول اکسچنج":"ورود به وال‌ول اکسچنج"}</h2><p>{mode==="register"?"حساب جدید خود را بسازید.":"با ایمیل، رمز عبور و Authenticator حساب اکسچنج وارد شوید."}</p><form onSubmit={login}>{mode==="register"&&<label>نام<input name="name" autoComplete="name" required/></label>}<label>ایمیل<input name="email" type="email" autoComplete="username" required/></label><label>رمز عبور<input name="password" type="password" autoComplete={mode==="register"?"new-password":"current-password"} minLength={mode==="register"?12:1} maxLength={256} required/></label>{mode==="login"&&<label>کد Authenticator (اگر فعال کرده‌اید)<input name="totp" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6}/></label>}<button className="primary wide" disabled={busy||!ready}>{mode==="register"?"ثبت‌نام":"ورود"}</button></form><button onClick={()=>{setMode(mode==="register"?"login":"register");setError("")}}>{mode==="register"?"حساب دارید؟ ورود":"ساخت حساب جدید"}</button></section>:
 view==='security'&&(user.status!=='active'||!user.mfaEnabled)?<AccountPage user={user} initial="security" logout={()=>run(async()=>{await request('/auth/logout',{});applySession({user:null})})} security={<section className="cp-enrollment"><h3>فعال‌سازی Authenticator</h3>
 {user.status==='pending_backup'?recovery?.recoveryPhrase?<><p>عبارت بازیابی را در محل امن ذخیره کنید. این عبارت فقط یک‌بار نمایش داده می‌شود.</p><p dir="ltr">{recovery.recoveryPhrase.join(' ')}</p><label className="row"><input type="checkbox" checked={backed} onChange={e=>setBacked(e.target.checked)}/>عبارت بازیابی را ذخیره کردم</label><button className="primary" disabled={busy||!backed} onClick={()=>run(async()=>{await request('/auth/activate',{activationCode:recovery.activationCode,backupConfirmed:true});setRecovery(undefined);await session();location.hash='home'})}>ادامه</button></>:<p>برای ادامهٔ فعال‌سازی از عبارت بازیابی ذخیره‌شدهٔ حساب استفاده کنید.</p>:!enrollment?<button className="primary" disabled={busy} onClick={()=>run(async()=>setEnrollment(await request('/auth/mfa/setup',{})))}>راه‌اندازی Authenticator</button>:<><QRCodeSVG value={enrollment.uri} size={180}/><details><summary>کلید راه‌اندازی دستی</summary><code>{enrollment.secret}</code></details><form onSubmit={e=>{e.preventDefault();run(async()=>{applySession(await request('/auth/mfa/verify',{totp}));setEnrollment(undefined);setTotp('')})}}><label>کد Authenticator<input required pattern="[0-9]{6}" maxLength={6} inputMode="numeric" value={totp} onChange={e=>setTotp(e.target.value)}/></label><button className="primary" disabled={busy}>فعال‌سازی حساب</button></form></>}
 </section>}/>:<>
 {!user.mfaEnabled&&view!=='home'&&<div className="card activation-notice" role="status"><strong>وارد حساب اکسچنج شده‌اید.</strong><p>برای دریافت آدرس واریز و عملیات مالی، Authenticator را از بخش امنیت فعال کنید.</p><a className="primary" href="#security">فعال‌سازی دومرحله‌ای</a></div>}
 {!networkIndependent&&<NetworkPicker selected={network} availability={networkAvailability} assetCounts={networkAssetCounts} onSelect={id=>{if(!id||busy||id===network)return;setDepositAccount(undefined);setOperation(undefined);setDialog(null);setOverview(undefined);setAccount('');setAssets([]);setNetwork(id);const next=catalog.find(a=>a.id===symbol&&a.chains.includes(id))??catalog.find(a=>a.chains.includes(id));if(next){setSymbol(next.id);if(next.id==="USDT")setQuote("TMN")}}} t={translate}/>}
 {view==='home'?<ExchangeOverview key={networkId} user={user} network={network} account={selected} assets={scopedAssets} loading={balanceLoading||(!overview&&!error)} busy={busy} balanceAt={assetsScope===networkId+'/'+account?balanceAt:undefined} balanceFailed={balanceFailed} prices={feed.value} priceAt={feed.at} priceFailed={feed.failed} operation={operation} refresh={()=>run(async()=>{await refresh();setBalanceReload(v=>v+1)})} chooseMarket={id=>{setSymbol(id);if(id==='USDT')setQuote('TMN');location.hash='trade'}}/>:["markets","profile","security","orders","invite","help"].includes(view)?<ExchangePanel request={request} view={view} user={user} prices={feed.value} network={network} logout={()=>run(async()=>{await request('/auth/logout',{});applySession({user:null});setAssets([]);setOverview(undefined)})} choose={id=>{setSymbol(id);if(id==="USDT")setQuote("TMN");location.hash="trade"}}/>:view==='deposit'||view==='withdraw'?<FundingPage key={view+networkId} kind={view} initialSymbol={fundingSymbol} network={network} user={user} account={depositTarget} assets={scopedAssets} busy={busy} operation={operation} error={error} requestAddress={()=>open('receive',false)} withdraw={(id,destination,value)=>{open('send');setAsset(id);setTo(destination);setAmount(value)}}/>:view==='convert'?<QuickTrade key={networkId} network={network} user={user} assets={scopedAssets} prices={feed.value} at={feed.at} failed={feed.failed}/>:view==='trade'?<Trade key={symbol+network} network={network} feed={feed} trades={trades} tradable={catalog.filter(a=>a.chains.includes(network))} symbol={catalog.find(a=>a.id===symbol)?.chains.includes(network)?symbol:catalog.find(a=>a.chains.includes(network))!.id} choose={s=>{setSymbol(s);if(s==="USDT")setQuote("TMN")}} book={marketBook} review={()=>{}} full={view==="trade"} dark={dark} quote={quote} setQuote={setQuote} t={translate} execution={false}/>:<WalletOverview configurationKnown={!!overview&&user.mfaEnabled} key={networkId+'/'+account} network={network} accounts={overview?.accounts??[]} account={selected} assets={scopedAssets} loading={balanceLoading||(!overview&&!error)} hasRoot={!!root&&root.state==='active'} busy={busy} onAccount={setAccount} receive={()=>{setDialog(null);location.hash='deposit'}} send={id=>{setFundingSymbol(assets.find(a=>a.id===id)?.symbol??'USDT');setDialog(null);location.hash='withdraw'}} refresh={()=>run(async()=>{await refresh();setBalanceReload(v=>v+1)})}/>}</>}
 {dialog&&<section role="dialog" aria-modal="true" className="live-dialog card"><div className="between"><h2>{dialog==='receive'?'واریز':'برداشت'}</h2><button disabled={busy} onClick={()=>setDialog(null)}>بستن</button></div>
 {dialog==='receive'&&depositTarget&&<><p>{networks[network]} · آدرس اختصاصی شما</p><QRCodeSVG value={depositTarget.address} size={180}/><code className="live-address" dir="ltr">{depositTarget.address}</code><p>فقط دارایی‌های همین شبکه را به این آدرس بفرستید.</p></>}
 {dialog==='receive'&&!depositTarget&&<div role="status">{error?<p role="alert">{error}</p>:operation?.state==='uncertain'?<><p>وضعیت آماده‌سازی آدرس نیاز به بررسی دارد.</p><code>{operation.id}</code></>:<p>در حال آماده‌سازی آدرس اختصاصی {networks[network]}…</p>}</div>}
 {operation&&dialog!=='receive'&&<div role="status"><p>{operation.state}</p><code>{operation.id}</code><p>{operation.code}</p>{(operation.hash||operation.signature)&&<code>{operation.hash||operation.signature}</code>}<p>قبل از ایجاد درخواست جایگزین، وضعیت همین درخواست را بررسی کنید.</p></div>}
 {dialog==='send'&&!operation&&<form onSubmit={e=>{e.preventDefault();run(async()=>{const result=await request('/transfers/prepare',{networkId,accountId:account,assetId:asset,to:to.trim(),amount});setOperation(result);setEstimate(result.estimate)})}}><label>دارایی<select value={asset} onChange={e=>setAsset(e.target.value)}>{assets.filter(a=>a.transferSupported).map(a=><option key={a.id} value={a.id}>{a.symbol}</option>)}</select></label><label>آدرس مقصد<input required value={to} onChange={e=>setTo(e.target.value)}/></label><label>مبلغ<input required inputMode="decimal" value={amount} onChange={e=>setAmount(e.target.value)}/></label><button className="primary" disabled={busy}>بررسی برداشت</button></form>}
 {dialog==='send'&&operation?.state==='prepared'&&estimate&&<form onSubmit={e=>{e.preventDefault();run(async()=>{setOperation(await request('/transfers/'+encodeURIComponent(operation.id)+'/confirm',{networkId,totp}));setTotp('');await refresh()})}}><p>از <code>{estimate.from}</code> به <code>{estimate.to}</code></p><p>{estimate.amount??estimate.amountSol} {estimate.symbol}</p><p>کارمزد برآوردی {estimate.feeAmount??estimate.estimatedFeeSol} {estimate.nativeSymbol}</p><label>کد Authenticator<input required pattern="[0-9]{6}" maxLength={6} inputMode="numeric" value={totp} onChange={e=>setTotp(e.target.value)}/></label><button className="primary" disabled={busy}>تأیید برداشت</button></form>}
 </section>}
 </article></main></div></div>
}

