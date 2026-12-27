'use client';
import {useI18n} from './i18n';
import {useCallback,useEffect,useId,useRef,useState,type ReactNode} from 'react';
import {ArrowUpRight,ArrowDownLeft,ArrowRight,Plus,Copy,Check,ChevronDown,ChevronRight,ShieldCheck,Wallet,LayoutGrid,Activity,LogOut,ScanLine,X,RefreshCw,Eye,EyeOff,Globe,Lock,LoaderCircle,ExternalLink,CheckCircle2,AlertCircle,Search,SlidersHorizontal,Coins,Layers,Bell} from 'lucide-react';
import {QRCodeSVG} from 'qrcode.react';
import {walletNetworks,transactionLink} from '../shared/networks.mjs';
import {friendlyTonAddress} from '../../../src/core/networks/ton-address.js';
import {ThemePicker} from './theme';
import {assetIconSource} from './token-icons';

type Network={id:string;name:string;symbol:string;family:string;decimals:number;runtimeAvailable:boolean;withdrawalsEnabled?:boolean};
type Account={id:string;rootId:string;label:string;networkId:string;network:string;chain:string;address:string;index:number;kind:string;balanceAtomic:string|null;error?:string|null};
type Root={id:string;label:string;state:string};
type Asset={id:string;symbol:string;name:string;kind:string;decimals:number;contract:string|null;visible:boolean;transferSupported:boolean;amount:string|null;amountAtomic:string|null;error?:string|null;activated?:boolean};
type Overview={roots:Root[];accounts:Account[];executionEnabled:boolean};
type Event={direction:string;networkId:string;symbol:string;amount:string|null;hash?:string;explorerUrl?:string;counterparty?:string;status:string;createdAt?:string};
type RequestItem={id:string;kind:string;state:string;network_id:string;result?:Record<string,string>;created_at?:string};
type Estimate={networkId?:string;from:string;to:string;amount?:string;amountSol?:string;symbol?:string;feeAmount?:string;feeSponsored?:boolean;feePayer?:string;estimatedFeeSol?:string;nativeSymbol?:string;contract?:string;energyRequired?:string;bandwidthBytes?:string;recipientActivated?:boolean};
type Transfer={id:string;state:string;kind?:string;networkId?:string;status?:string;hash?:string;signature?:string;code?:string;estimate?:Estimate};
type Request=(path:string,body?:unknown)=>Promise<any>;
const short=(s:string)=>s.length>17?s.slice(0,7)+'…'+s.slice(-6):s;
const caption=(symbol:string)=>({USDT:'Tether USD',USDT0:'Tether USD',USDC:'USD Coin',WETH:'Wrapped Ether',WBTC:'Wrapped Bitcoin',WPOL:'Wrapped POL',WBNB:'Wrapped BNB'}[symbol]??symbol);
const display=(s:string|null|undefined)=>{if(s==null)return 'Unavailable';const [whole,fraction='']=s.split('.');return whole.replace(/\B(?=(\d{3})+(?!\d))/g,',')+(fraction?'.'+fraction.slice(0,8)+(fraction.length>8?'…':''):'');};
const formatAtomic=(s:string|null|undefined,decimals:number)=>{if(s==null)return null;const p=s.padStart(decimals+1,'0');return decimals?p.slice(0,-decimals)+(p.slice(-decimals).replace(/0+$/,'')?'.'+p.slice(-decimals).replace(/0+$/,''):''):s;};
const inProgress=(s:string)=>['executing','under_review'].includes(s);
function NetworkIcon({id,size=''}:{id:string;size?:string}) {
 const {t}=useI18n();

  const network = walletNetworks.find(network => network.id === id);
  return <span className={'mw-network-icon ' + size} data-network={id} aria-hidden="true">
    {network && <img src={'/networks/' + network.id + '.png'} alt="" width={32} height={32}/>}
  </span>;
}
function NetworkCards({networks, selectedId, busy, onSelect, inDialog = false}: {
  networks: Network[];
  selectedId: string;
  busy: boolean;
  onSelect: (id: string) => void;
  inDialog?: boolean;
}) {
 const {t}=useI18n();

  return (
    <div className={'mw-network-grid' + (inDialog ? ' mw-network-grid-dialog' : '')} role="group" aria-label={t("Supported networks")}>
      {networks.map(network => (
        <button
          key={network.id}
          type="button"
          className="mw-network-card"
          data-network={network.id}
          aria-label={network.name}
          aria-pressed={selectedId === network.id}
          aria-describedby={inDialog ? 'network-status-' + network.id : undefined}
          disabled={busy}
          onClick={() => onSelect(network.id)}
        >
          <NetworkIcon id={network.id} />
          <span className="mw-network-card-name">{network.name}</span>
          <span className="mw-network-card-status" id={inDialog ? 'network-status-' + network.id : undefined}>
            {network.symbol} {t("&middot;")}{" "}{network.runtimeAvailable ? t('Mainnet') : t('Unavailable')}
          </span>
          {selectedId === network.id && <span className="mw-network-card-check" aria-hidden="true"><Check size={13} strokeWidth={3} /></span>}
        </button>
      ))}
    </div>
  );
}
function AssetIcon({asset,networkId}:{asset:Asset;networkId:string}){
 const source = assetIconSource(networkId, asset);
 const [failedSource, setFailedSource] = useState<string | null>(null);
 return <span className="mw-asset-icon" aria-hidden="true">
   <span className="mw-token-mark" data-symbol={asset.symbol}>
     {source && failedSource !== source
       ? <img src={source} alt="" width={44} height={44} onError={() => setFailedSource(source)}/>
       : asset.kind === 'native' ? <Coins size={23}/> : asset.symbol.startsWith('USD') ? '$' : asset.symbol.slice(0,2)}
   </span>
   {asset.kind !== 'native' && <NetworkIcon id={networkId} size="tiny"/>}
 </span>;
}
function Brand(){
 const {t}=useI18n();
return <span className="brand"><span className="brand-symbol"><img src="/brand/symbol.png" alt=""/></span><span className="brand-wordmark"><img src="/brand/wordmark.png" alt="Walwel"/></span></span>;}
function Dialog({title,children,onClose}:{title:string;children:ReactNode;onClose:()=>void}){
 const {t}=useI18n();

 const ref=useRef<HTMLDialogElement>(null),id=useId();useEffect(()=>{const previous=document.activeElement as HTMLElement;ref.current?.showModal();return()=>{ref.current?.close();previous?.focus();};},[]);
 return <dialog ref={ref} className="dialog mw-dialog" aria-labelledby={id} onCancel={e=>{e.preventDefault();onClose();}} onClick={e=>{if(e.target===ref.current)onClose();}}><div className="dialog-head"><h2 id={id}>{t(title)}</h2><button className="icon-button" aria-label={t("Close dialog")} onClick={onClose}><X size={20}/></button></div>{children}</dialog>;
}
function CodeField({value,onChange}:{value:string;onChange:(s:string)=>void}){
 const {t}=useI18n();
return <label className="field"><span>{t("Authenticator code")}</span><input value={value} onChange={e=>onChange(e.target.value.replace(/\D/g,''))} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required placeholder={t("000000")}/></label>;}
function Empty({title,children}:{title:string;children:ReactNode}){
 const {t}=useI18n();
return <div className="mw-empty"><span><Layers size={26}/></span><h3>{t(title)}</h3><p>{children}</p></div>;}

export function WalletWorkspace({user,request,onLogout}:{user:{id:string;name:string;email:string};request:Request;onLogout:()=>void}){
 const {t}=useI18n();

 const [networks,setNetworks]=useState<Network[]>([]),[networkId,setNetworkId]=useState('solana-mainnet'),[page,setPage]=useState('Overview');
 const [data,setData]=useState<Overview|null>(null),[accountId,setAccountId]=useState(''),[assets,setAssets]=useState<Asset[]>([]),[assetId,setAssetId]=useState('');
 const [events,setEvents]=useState<Event[]>([]),[actions,setActions]=useState<RequestItem[]>([]),[loading,setLoading]=useState(true),[balanceLoading,setBalanceLoading]=useState(false);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[hidden,setHidden]=useState(false),[search,setSearch]=useState('');
 const [modal,setModal]=useState<'networks'|'tokens'|'create'|'child'|'send'|'receive'|'request'|null>(null),[rootId,setRootId]=useState('');
 const [walletName,setWalletName]=useState('My wallet'),[kind,setKind]=useState('hd_child'),[code,setCode]=useState(''),[to,setTo]=useState(''),[amount,setAmount]=useState(''),[transfer,setTransfer]=useState<Transfer|null>(null);
 const [balanceScope,setBalanceScope]=useState('account');
 const [zeroPreferences,setZeroPreferences]=useState<Record<string,boolean>>({});
 const hideZero=zeroPreferences[networkId]===true;
 useEffect(()=>{
  try{
   const stored=JSON.parse(localStorage.getItem('walwel:hide-zero:'+user.id)??'{}');
   const safe=Object.fromEntries(walletNetworks.map(n=>[n.id,stored?.[n.id]===true]));
   setZeroPreferences(safe);
  }catch{setZeroPreferences({});}
 },[user.id]);
 const toggleZero=()=>{
  const next={...zeroPreferences,[networkId]:!hideZero};
  setZeroPreferences(next);
  try{localStorage.setItem('walwel:hide-zero:'+user.id,JSON.stringify(next));}catch{}
 };

 const accountCache=useRef(new Map<string,{items:Asset[];time:number}>());
 const networkCache=useRef(new Map<string,{overview:Overview;catalog:Asset[];actions:RequestItem[]}>());
 const activityCache=useRef(new Map<string,Event[]>());
 const dirtyAccounts=useRef(new Set<string>());
 const assetRequests=useRef(new Map<string,Promise<Asset[]>>());
 const [notifications,setNotifications]=useState<{id:string;message:string}[]>([]);
 const [notificationOpen,setNotificationOpen]=useState(false);
 const [browserNotifications,setBrowserNotifications]=useState(false);
 const currentSelection=useRef({networkId,accountId});
 currentSelection.current={networkId,accountId};
 const cacheKey=(network:string,account:string)=>network+':'+account;
 const loadAccountAssets=useCallback(async(network:string,id:string,force=false)=>{
  const key=network+':'+id,cached=accountCache.current.get(key);
  if(!force&&cached&&Date.now()-cached.time<300000)return cached.items;
  let pending=assetRequests.current.get(key);
  if(force&&pending){await pending.catch(()=>{});pending=assetRequests.current.get(key);}
  if(!pending){
   pending=request('/accounts/'+id+'/assets?networkId='+network).then(result=>{
    if(result.networkId!==network||result.accountId!==id||!Array.isArray(result.items))throw Error('Balance identity mismatch.');
    accountCache.current.set(key,{items:result.items,time:Date.now()});
    const native=result.items.find((a:Asset)=>a.kind==='native');
    const saved=networkCache.current.get(network);
    if(saved&&native)saved.overview={...saved.overview,accounts:saved.overview.accounts.map(a=>a.id===id?{...a,balanceAtomic:native.amountAtomic}:a)};
    return result.items as Asset[];
   }).finally(()=>assetRequests.current.delete(key));
   assetRequests.current.set(key,pending);
  }
  return pending;
 },[request]);
 const enableNotifications=async()=>{
  if(!('Notification' in window)){notify(t('Browser notifications are unavailable.'));return;}
  const permission=await Notification.requestPermission();
  setBrowserNotifications(permission==='granted');
  try{localStorage.setItem('walwel:notifications:'+user.id,String(permission==='granted'));}catch{}
  notify(t(permission==='granted'?'Browser notifications enabled.':'Allow notifications in browser site settings.'));
 };
 useEffect(()=>{
  try{setBrowserNotifications('Notification' in window&&Notification.permission==='granted'&&localStorage.getItem('walwel:notifications:'+user.id)==='true');}catch{}
 },[user.id]);
 useEffect(()=>{
  let alive=true;
  const preload=async()=>{
   for(const network of networks){
    if(!alive)return;
    if(network.id===networkId||!network.runtimeAvailable||networkCache.current.has(network.id))continue;
    try{
     const [overview,catalog,pending]=await Promise.all([request('/wallets?networkId='+network.id),request('/assets?networkId='+network.id),request('/actions?networkId='+network.id)]);
     if(alive&&overview.networkId===network.id&&catalog.networkId===network.id&&!networkCache.current.has(network.id))networkCache.current.set(network.id,{overview,catalog:catalog.items,actions:pending.items});
    }catch{}
   }
  };
  preload();return()=>{alive=false;};
 },[networks,networkId,request]);
 const [refreshVersion,setRefreshVersion]=useState(0);const scope=useRef(0),notification=useRef<ReturnType<typeof setTimeout>|null>(null);
 const receiveAddress=(value:string)=>{try{return networkId==='ton-mainnet'?friendlyTonAddress(value):value;}catch{return value;}};
 const network=networks.find(n=>n.id===networkId)??{...walletNetworks[0],runtimeAvailable:false};
 const account=data?.accounts.find(a=>a.id===accountId),nativeId=networkId+':native',selectedAsset=assets.find(a=>a.id===assetId)??assets.find(a=>a.id===nativeId);
 const sweepOnly=Boolean(account&&account.kind!=='hot'&&Number(account.index)>0);
 const childZero=data?.accounts.find(a=>a.rootId===account?.rootId&&Number(a.index)===0&&a.kind!=='hot');
 const transferTo=sweepOnly?(childZero?.address??''):to;
 const available=network.runtimeAvailable&&data?.executionEnabled===true;
 const hdRoot=data?.roots.find(root=>root.id===account?.rootId&&!data.accounts.some(a=>a.rootId===root.id&&a.kind==='hot'))??data?.roots.find(root=>!data.accounts.some(a=>a.rootId===root.id&&a.kind==='hot'));
 const balanceAccounts=data?.accounts.filter(a=>balanceScope==='all'||balanceScope==='root:'+a.rootId||balanceScope==='account'&&a.id===accountId)??[];
 const aggregate=balanceAccounts.every(a=>a.balanceAtomic!==null)?formatAtomic(balanceAccounts.reduce((sum,a)=>sum+BigInt(a.balanceAtomic??'0'),0n).toString(),network.decimals):null;
 const heroAmount=balanceScope==='account'?selectedAsset?.amount??(account?null:'0'):aggregate;
 const notify=(message:string)=>{setNotice(message);if(notification.current)clearTimeout(notification.current);notification.current=setTimeout(()=>setNotice(''),2200);};
 useEffect(()=>()=>{if(notification.current)clearTimeout(notification.current);},[]);
 useEffect(()=>{let alive=true;const load=()=>request('/networks').then(r=>{if(alive)setNetworks(r.items.filter((n:Network)=>walletNetworks.some(item=>item.id===n.id)));}).catch(e=>{if(alive)setError(e.message);});load();const timer=setInterval(load,30000);return()=>{alive=false;clearInterval(timer);};},[request]);
 const refresh=useCallback(async(force=true)=>{
  const generation=++scope.current;setLoading(true);
  try{
   let saved=force?undefined:networkCache.current.get(networkId);
   if(!saved){
    const [overview,catalog,pending]=await Promise.all([request('/wallets?networkId='+networkId),request('/assets?networkId='+networkId),request('/actions?networkId='+networkId)]);
    if(generation!==scope.current)return;
    if(overview.networkId!==networkId||catalog.networkId!==networkId)throw Error('Network response mismatch. Refresh before continuing.');
    saved={overview,catalog:catalog.items,actions:pending.items};
    networkCache.current.set(networkId,saved);
    if(force)for(const key of accountCache.current.keys())if(key.startsWith(networkId+':'))accountCache.current.delete(key);
   }
   if(generation!==scope.current)return;
   setData(saved.overview);
   const selected=saved.overview.accounts.find(a=>a.id===currentSelection.current.accountId)??saved.overview.accounts[0];
   const cached=selected?accountCache.current.get(cacheKey(networkId,selected.id)):undefined;
   setAssets(current=>force?current:cached?.items??[]);
   setActions(saved.actions);setAccountId(current=>saved.overview.accounts.some((a:Account)=>a.id===current)?current:saved.overview.accounts[0]?.id??'');
   setAssetId(current=>saved.catalog.some((a:Asset)=>a.id===current&&a.visible)?current:networkId+':native');setRefreshVersion(v=>v+1);
  }catch(e){if(generation===scope.current)setError(e instanceof Error?e.message:'Wallet unavailable.');}finally{if(generation===scope.current)setLoading(false);}
 },[networkId,request]);
 useEffect(()=>{setData(null);setAccountId('');setAssets([]);setEvents([]);setActions([]);setAssetId(networkId+':native');setBalanceScope('account');setModal(null);setTransfer(null);setCode('');setTo('');setAmount('');setError('');refresh(false);return()=>{scope.current++;};},[refresh,networkId]);
 useEffect(()=>{
  if(!accountId)return;let alive=true;
  const cached=accountCache.current.get(cacheKey(networkId,accountId));
  setAssets(cached?.items??[]);
  setBalanceLoading(!cached);
  setEvents(activityCache.current.get(cacheKey(networkId,accountId))??[]);
  if(!activityCache.current.has(cacheKey(networkId,accountId)))request('/accounts/'+accountId+'/activity?networkId='+networkId).then(result=>{
   if(!alive||!Array.isArray(result.items))return;
   activityCache.current.set(cacheKey(networkId,accountId),result.items);setEvents(result.items);
  }).catch(()=>{});

  loadAccountAssets(networkId,accountId).then(items=>{if(alive){setAssets(items);const saved=networkCache.current.get(networkId);if(saved)setData({...saved.overview});}}).catch(e=>{if(alive)setError(e.message);}).finally(()=>{if(alive)setBalanceLoading(false);});
  return()=>{alive=false;};
 },[accountId,networkId,loadAccountAssets,refreshVersion]);
 useEffect(()=>{
  let alive=true,running=false;
  const eventKey=(event:Event)=>JSON.stringify([event.hash??event.createdAt,event.direction,event.symbol]);
  const poll=async()=>{
   if(running)return;running=true;
   try{
    for(const [network,saved] of networkCache.current){
     for(const account of saved.overview.accounts){
      if(!alive)return;
      const key=cacheKey(network,account.id);
      try{
       const result=await request('/accounts/'+account.id+'/activity?networkId='+network);
       if(!alive||!Array.isArray(result.items))continue;
       const before=activityCache.current.get(key),items=result.items as Event[];
       activityCache.current.set(key,items);
       const changes=before?items.filter(event=>!before.some(old=>eventKey(old)===eventKey(event)&&old.status===event.status)):[];
       if(changes.length){
        for(const event of changes){
         const message=t(event.direction==='deposit'?'Received':'Sent')+' '+(event.amount??'')+' '+event.symbol+' ? '+account.label+' / '+t('Child')+' '+account.index+' ? '+network+' ? '+t(event.status.replaceAll('_',' '));
         setNotifications(list=>{const id=key+':'+eventKey(event)+':'+event.status;return [{id,message},...list.filter(item=>item.id!==id)].slice(0,30);});
         notify(message);
         if(browserNotifications&&'Notification' in window&&Notification.permission==='granted'){
          try{new Notification('Walwel',{body:message,icon:'/brand/symbol.png',tag:key+':'+eventKey(event)});}catch{}
         }
        }
        dirtyAccounts.current.add(key);
       }
       if(dirtyAccounts.current.has(key)){
        accountCache.current.delete(key);
        const updated=await loadAccountAssets(network,account.id,true);
        dirtyAccounts.current.delete(key);
        if(!alive)return;
        if(currentSelection.current.networkId===network&&currentSelection.current.accountId===account.id)setAssets(updated);
        if(currentSelection.current.networkId===network)setData({...saved.overview});
       }
       if(currentSelection.current.networkId===network&&currentSelection.current.accountId===account.id)setEvents(items);
      }catch{}
     }
    }
   }finally{running=false;}
  };
  poll();const timer=setInterval(poll,10000);
  const focused=()=>{poll();const selected=currentSelection.current;const cached=accountCache.current.get(cacheKey(selected.networkId,selected.accountId));if(cached&&Date.now()-cached.time>=300000)loadAccountAssets(selected.networkId,selected.accountId,true).then(items=>{if(alive&&currentSelection.current.accountId===selected.accountId&&currentSelection.current.networkId===selected.networkId)setAssets(items);}).catch(()=>{});};
  window.addEventListener('focus',focused);
  return()=>{alive=false;clearInterval(timer);window.removeEventListener('focus',focused);};
 },[request,loadAccountAssets,browserNotifications,t]);
 useEffect(()=>{if(!actions.some(a=>inProgress(a.state)))return;let alive=true;const timer=setInterval(()=>request('/actions?networkId='+networkId).then(r=>{if(!alive)return;setActions(r.items);if(actions.some(a=>inProgress(a.state)&&r.items.some((b:RequestItem)=>b.id===a.id&&b.state==='completed')))refresh();}).catch(()=>{}),5000);return()=>{alive=false;clearInterval(timer);};},[actions,networkId,request,refresh]);
 useEffect(()=>{
  if(!transfer||!inProgress(transfer.state))return;let alive=true;
  const timer=setInterval(()=>request('/actions/'+transfer.id+'?networkId='+networkId).then(r=>{if(!alive)return;setTransfer(t=>t?{...t,state:r.state,...r.result}:null);if(r.state==='completed')refresh();}).catch(()=>{}),4000);
  return()=>{alive=false;clearInterval(timer);};
 },[transfer?.id,transfer?.state,networkId,request,refresh]);
 const run=async(fn:()=>Promise<void>)=>{if(busy)return;setBusy(true);setError('');try{await fn();}catch(e){setError(e instanceof Error?e.message:'Request failed.');}finally{setBusy(false);}};
 const open=(name:typeof modal)=>{if(busy)return;
  if(name==='create'&&hdRoot){
   if(hdRoot.state!=='active'){setError(t('Wait for wallet setup to complete.'));return;}
   setRootId(hdRoot.id);name='child';
  }
setError('');setCode('');setTransfer(null);setModal(name);if(name==='tokens')setSearch('');};
 const chooseNetwork=(id:string)=>{if(busy)return;if(id===networkId){setModal(null);return;}scope.current++;setData(null);setAssets([]);setAccountId('');setEvents([]);setNetworkId(id);setPage('Overview');setModal(null);setNotice('');};
 const chooseAccount=(id:string)=>{
  if(busy)return;
  setBalanceScope('account');
  if(id===accountId)return;
  const cached=accountCache.current.get(cacheKey(networkId,id));
  setAccountId(id);setAssets(cached?.items??[]);setBalanceLoading(!cached);
  setEvents(activityCache.current.get(cacheKey(networkId,id))??[]);
 };
 const chooseBalance=(value:string)=>{if(value.startsWith('account:'))chooseAccount(value.slice(8));else{setBalanceScope(value);setAssetId(nativeId);}};
 const copy=async(value:string)=>{try{await navigator.clipboard.writeText(value);notify('Address copied.');}catch{setError('Copy failed. Select and copy the address manually.');}};
 const toggle=async(a:Asset)=>run(async()=>{for(const key of accountCache.current.keys())if(key.startsWith(networkId+':'))accountCache.current.delete(key);const saved=networkCache.current.get(networkId);if(saved)saved.catalog=saved.catalog.map(item=>item.id===a.id?{...item,visible:!a.visible}:item);setAssets(list=>list.map(r=>r.id===a.id?{...r,visible:!a.visible}:r));try{await request('/assets/visibility',{networkId,assetId:a.id,visible:!a.visible});if(a.id===assetId&&a.visible)setAssetId(nativeId);setRefreshVersion(v=>v+1);}catch(e){setAssets(list=>list.map(r=>r.id===a.id?{...r,visible:a.visible}:r));throw e;}});
 const nav=[{name:'Overview',icon:LayoutGrid},{name:'My wallets',icon:Wallet},{name:'Activity',icon:Activity},{name:'Security',icon:ShieldCheck}];
 const visible=assets.filter(a=>a.visible),found=assets.filter(a=>(a.symbol+' '+caption(a.symbol)+' '+(a.contract??'')).toLowerCase().includes(search.toLowerCase()));
 const displayedAssets=visible.filter(a=>!hideZero||a.error||a.amountAtomic==null||!/^0+$/.test(a.amountAtomic));
 const hash=transfer?.hash??transfer?.signature,explorer=transactionLink(networkId,hash??'');
 const friendly=(state:string)=>({under_review:'Processing',executing:'Processing',completed:'Completed',failed:'Failed',prepared:'Ready to confirm'}[state]??state.replaceAll('_',' '));
 const recordList=(items:Event[])=>items.length?<div className="mw-activity-list">{items.map((e,i)=><div className="mw-activity-row" key={(e.hash??'pending')+i}><span className={'mw-direction '+(e.direction==='deposit'?'incoming':'')} >{e.direction==='deposit'?<ArrowDownLeft size={20}/>:<ArrowUpRight size={20}/>}</span><span className="mw-row-main"><strong>{e.direction==='deposit'?t('Received'):t('Sent')} {e.symbol}</strong><small>{e.counterparty?short(e.counterparty):network.name} · {e.createdAt?new Date(e.createdAt).toLocaleDateString():t('Pending')}</small></span><span className="mw-row-value"><strong>{e.direction==='deposit'?'+':'−'}{display(e.amount)}</strong><small>{e.status.replaceAll('_',' ')}</small></span>{e.explorerUrl?<a className="icon-button" aria-label={t("View transaction on explorer")} href={e.explorerUrl} target="_blank" rel="noopener noreferrer"><ExternalLink size={16}/></a>:<span className="mw-pending-dot"/>}</div>)}</div>:<Empty title={t("Your next move starts here.")}>{t("Your deposits and transfers on")}{" "}{network.name} {t("will appear here.")}</Empty>;
 return <div className="app-shell wallet-workspace"><a className="skip-link" href="#wallet-content">{t("Skip to wallet content")}</a>
  <aside className="sidebar"><Brand/><div className="mw-personal"><span className="avatar tiny">{user.name.slice(0,1).toUpperCase()}</span><div><strong>{t("Personal wallet")}</strong><small>{user.name}</small></div><ShieldCheck size={16}/></div><nav aria-label={t("Main navigation")}>{nav.map(n=><button key={n.name} className={'nav-item '+(page===n.name?'active':'')} aria-current={page===n.name?'page':undefined} onClick={()=>setPage(n.name)}><n.icon size={20}/>{t(n.name)}{n.name==='Activity'&&actions.some(a=>inProgress(a.state))&&<span className="mw-count">{actions.filter(a=>inProgress(a.state)).length}</span>}</button>)}</nav><div className="sidebar-bottom"><div className="mw-sidebar-note"><Layers size={21}/><strong>{t("One space. More possibilities.")}</strong><p>{t("Your networks and assets, clearly connected.")}</p><span><span className="mw-live-dot"/>{networks.filter(n=>n.runtimeAvailable).length} {t("networks available")}</span></div><button className="nav-item" onClick={onLogout} disabled={busy}><LogOut size={18}/>{t("Sign out")}</button></div></aside>
  <div className="main-shell"><header className="topbar"><div className="breadcrumb">{t("Personal space")}{" "}<ChevronRight size={14}/><strong>{t(page)}</strong></div><div className="topbar-right"><ThemePicker/><div className="mw-notifications"><button type="button" className="icon-button" aria-label={t("Notifications")} aria-expanded={notificationOpen} onClick={()=>setNotificationOpen(v=>!v)}><Bell size={20}/>{notifications.length>0&&<span className="mw-count">{notifications.length}</span>}</button>{notificationOpen&&<section className="mw-notification-panel" aria-label={t("Notifications")}><div><strong>{t("Notifications")}</strong><button className="mw-text-link" onClick={()=>setNotifications([])}>{t("Clear")}</button></div><button className="secondary" onClick={enableNotifications}>{t(browserNotifications?'Browser notifications enabled.':'Enable browser notifications')}</button>{notifications.length?notifications.map(item=><p key={item.id}>{item.message}</p>):<p>{t("No new notifications.")}</p>}</section>}</div><button className="mw-network-switch" onClick={()=>open('networks')} disabled={busy} aria-label={t("Choose wallet network")}><NetworkIcon id={networkId}/><span>{network.name}</span><ChevronDown size={16}/></button><button className="avatar" onClick={()=>setPage('Security')} aria-label={t("Account settings")}>{user.name.slice(0,1).toUpperCase()}</button></div></header>
   <main className="content mw-content" id="wallet-content"><div className="page-heading"><div><span className="eyebrow">{t("YOUR EVERYDAY WALLET")}</span><h1>{page==='Overview'?t(`Welcome back, ${user.name.split(' ')[0]}.`):page==='My wallets'?t('A home for every wallet.'):page==='Activity'?t('Every move, in view.'):t('A little peace of mind.')}</h1><p className="muted">{page==='Overview'?t('Your assets. Your networks. All in one clear view.'):page==='My wallets'?t('HD wallets and their Child accounts, organised by network.'):page==='Activity'?t('Follow deposits, transfers and pending requests.'):t('Keep your account and your way back protected.')}</p></div><button className="icon-button" aria-label={t("Refresh wallet balances")} onClick={()=>run(refresh)} disabled={busy||loading}><RefreshCw size={19} className={loading?'spin':''}/></button></div>
    {error&&<div className="alert" role="alert"><AlertCircle size={18}/><span>{t(error)}</span><button className="icon-button" aria-label={t("Dismiss error")} onClick={()=>setError('')}><X size={16}/></button></div>}
    {!network.runtimeAvailable&&networks.length>0&&<div className="notice" role="status"><AlertCircle size={18}/> {network.name} {t("is temporarily unavailable. Balances may be delayed; check again before sending.")}</div>}
    <NetworkCards networks={networks} selectedId={networkId} busy={busy} onSelect={chooseNetwork} />
    {page==='Overview'&&<>
     <div className="mw-overview-grid"><section className="mw-balance-card"><div className="mw-balance-top"><span className="eyebrow">{t("YOUR BALANCE")}</span><button className="icon-button" aria-label={hidden?t('Show balances'):t('Hide balances')} aria-pressed={hidden} onClick={()=>setHidden(v=>!v)}>{hidden?<EyeOff size={19}/>:<Eye size={19}/>}</button></div><label className="mw-account-picker"><Wallet size={16}/><select aria-label={t("Wallet and Child account")} value={balanceScope==='account'?'account:'+accountId:balanceScope} onChange={e=>chooseBalance(e.target.value)} disabled={busy||!data?.accounts.length}>{!data?.accounts.length&&<option value="account:">{t("No wallet selected")}</option>}<option value="all">{t("All")}{" "}{network.name} {t("wallets")}</option>{data?.roots.map(root=><optgroup key={root.id} label={root.label}><option value={'root:'+root.id}>{root.label} {t("/ All children")}</option>{data.accounts.filter(a=>a.rootId===root.id).map(a=><option key={a.id} value={'account:'+a.id}>{a.label} {t("/ Child")}{" "}{a.index}{a.kind==='hot'?t(' / Hot wallet'):''}</option>)}</optgroup>)}</select></label><div className="mw-main-amount" title={heroAmount??''}>{balanceScope==='account'&&selectedAsset?<AssetIcon key={networkId+selectedAsset.id} asset={selectedAsset} networkId={networkId}/>:<NetworkIcon id={networkId}/>}<span className="mw-main-amount-value">{hidden?'••••••':(balanceScope==='account'?balanceLoading:loading)?<span className="mw-balance-skeleton"/>:display(heroAmount)}</span><span>{balanceScope==='account'?selectedAsset?.symbol??network.symbol:network.symbol}</span></div><div className="mw-balance-caption"><NetworkIcon id={networkId} size="tiny"/>{network.name}<span>·</span><span>{balanceScope==='all'?t('All wallets'):balanceScope.startsWith('root:')?t('All children'):account?t('Child')+' '+account.index:t('Mainnet')}</span></div><div className="mw-primary-actions"><button onClick={()=>open('send')} disabled={balanceScope!=='account'||!account||!available||!selectedAsset?.transferSupported||network.withdrawalsEnabled===false}><ArrowUpRight size={20}/>{t("Send")}</button><button onClick={()=>open('receive')} disabled={balanceScope!=='account'||!account||!network.runtimeAvailable}><ArrowDownLeft size={20}/>{t("Receive")}</button><button onClick={()=>open('create')} disabled={!available}><Plus size={20}/>{hdRoot?t("Add Child"):t("New wallet")}</button></div></section>
      <section className="mw-address-card"><div className="mw-card-heading"><span className="mw-soft-icon"><ScanLine size={23}/></span><span className="mw-mainnet"><span className="mw-live-dot"/>{t("Mainnet")}</span></div><span className="eyebrow">{t("YOUR RECEIVING ADDRESS")}</span><h2>{account?account.label:t('Make room for your next move.')}</h2>{account?<><p className="mw-address" title={receiveAddress(account.address)}>{short(account.address)}<button className="icon-button" aria-label={t("Copy receiving address")} onClick={()=>copy(receiveAddress(account.address))}><Copy size={17}/></button></p><p className="muted">{t("Child")}{" "}{account.index} · {network.name}<br/>{t("Use this address for supported assets on this network.")}</p><button className="mw-text-link" onClick={()=>open('receive')}>{t("Show address &amp; QR")}{" "}<ArrowRight size={16}/></button></>:<><p className="muted">{t("Create a wallet on")}{" "}{network.name} {t("to receive its native currency and supported tokens.")}</p><button className="secondary" disabled={!available} onClick={()=>open('create')}>{t("Create wallet")}<ArrowRight size={16}/></button></>}</section></div>
     <div className="mw-detail-grid"><section className="mw-panel"><div className="mw-panel-title"><h2>{t("Your assets")}{" "}<span>{displayedAssets.length}</span>{account&&<small className="mw-assets-account">{t("Child")}{" "}{account.index}</small>}</h2><button className="mw-text-link" onClick={()=>open('tokens')}><SlidersHorizontal size={17}/>{t("Manage tokens")}</button></div><label className="mw-zero-filter"><input type="checkbox" role="switch" checked={hideZero} onChange={toggleZero} aria-label={t("Hide zero balances")}/><span>{t("Hide zero balances")}</span></label><div className="mw-assets-list">{(loading||balanceLoading)&&!assets.length?<Empty title={t("Loading your assets…")}><LoaderCircle className="spin" size={20}/></Empty>:displayedAssets.length===0&&hideZero?<Empty title={t("No non-zero balances")}>{t("Turn off the filter to show zero balances.")}</Empty>:displayedAssets.map(a=><button key={a.id} className={'mw-asset-row '+(assetId===a.id?'active':'')} onClick={()=>{setBalanceScope('account');setAssetId(a.id);}} aria-pressed={assetId===a.id}><AssetIcon asset={a} networkId={networkId}/><span className="mw-row-main"><strong>{a.symbol}<span className="mw-network-tag">{network.name}</span></strong><small>{a.kind==='native'?network.name:caption(a.symbol)}{!a.transferSupported?t(' · Receive only'):''}</small></span><span className="mw-row-value"><strong title={a.amount??''}>{hidden?'••••':balanceLoading?'…':display(a.amount??(account?null:'0'))}</strong><small>{a.error??a.symbol}</small></span><ChevronRight size={16}/></button>)}</div><button className="mw-add-token" onClick={()=>open('tokens')}><Plus size={17}/>{t("Add a token")}</button></section>
      <section className="mw-panel"><div className="mw-panel-title"><h2>{t("Recent activity")}</h2><button className="mw-text-link" onClick={()=>setPage('Activity')}>{t("View all")}<ArrowRight size={16}/></button></div>{recordList(events.slice(0,4))}<div className="mw-secure-line"><ShieldCheck size={17}/>{t("Protected with two-step verification")}</div></section></div>
    </>}
    {page==='My wallets'&&<><div className="mw-panel-title"><h2>{network.name} {t("wallets")}{" "}<span>{data?.roots.length??0}</span></h2><button className="primary" disabled={!available} onClick={()=>open('create')}><Plus size={18}/>{hdRoot?t("Add Child"):t("New wallet")}</button></div>{!data?.roots.length?<section className="mw-panel"><Empty title={t("Your first wallet awaits.")}>{t("Create an HD wallet on")}{" "}{network.name}{t(", then add Child accounts as you need them.")}</Empty><button className="primary mw-empty-action" disabled={!available} onClick={()=>open('create')}>{t("Create wallet")}<ArrowRight size={17}/></button></section>:data.roots.map(r=><section className="mw-panel mw-wallet-group" key={r.id}><div className="mw-wallet-heading"><span className="mw-soft-icon"><Wallet size={24}/></span><div><h2>{r.label}</h2><p>{network.name} · {r.state==='active'?t('Ready'):t('Setting up your wallet')}</p></div><button className="secondary" disabled={!available||r.state!=='active'||data.accounts.some(a=>a.rootId===r.id&&a.kind==='hot')} onClick={()=>{setRootId(r.id);open('child');}}><Plus size={16}/>{t("Add Child")}</button></div>{data.accounts.filter(a=>a.rootId===r.id).sort((a,b)=>a.index-b.index).map(a=><div className="mw-wallet-account" key={a.id}><NetworkIcon id={networkId}/><span className="mw-row-main"><strong>{t("Child")}{" "}{a.index}{a.kind==='hot'?t(' · Hot wallet'):''}</strong><small><code>{short(receiveAddress(a.address))}</code><button className="icon-button" aria-label={'Copy Child '+a.index+' address'} onClick={()=>copy(receiveAddress(a.address))}><Copy size={15}/></button></small></span><span className="mw-row-value"><strong>{hidden?'••••':display(formatAtomic(a.balanceAtomic,network.decimals))} {network.symbol}</strong><small>{a.error??network.name}</small></span><button className="icon-button" aria-label={'Open Child '+a.index} onClick={()=>{chooseAccount(a.id);setPage('Overview');}}><Eye size={18}/></button><button className="icon-button" aria-label={'Receive to Child '+a.index} onClick={()=>{chooseAccount(a.id);open('receive');}}><ScanLine size={18}/></button></div>)}</section>)}</>}
    {page==='Activity'&&<><section className="mw-panel"><div className="mw-panel-title"><h2>{t("On-chain activity")}</h2><select aria-label={t("Activity account")} value={accountId} onChange={e=>chooseAccount(e.target.value)}>{data?.accounts.map(a=><option key={a.id} value={a.id}>{a.label} {t("· Child")}{" "}{a.index}</option>)}</select></div>{recordList(events)}</section><section className="mw-panel mw-request-panel"><div className="mw-panel-title"><h2>{t("Your requests")}{" "}<span>{actions.length}</span></h2><span className="mw-network-tag">{network.name}</span></div>{actions.length?actions.map(a=><button className="mw-request-row" key={a.id} onClick={()=>run(async()=>{const r=await request('/actions/'+a.id+'?networkId='+networkId);setTransfer({id:a.id,kind:a.kind,state:r.state,...r.result});setModal('request');})}><span className="mw-soft-icon">{a.kind==='send'?<ArrowUpRight size={19}/>:<Wallet size={19}/>}</span><span className="mw-row-main"><strong>{a.kind==='send'?t('Transfer'):a.kind==='create_wallet'?t('Create wallet'):t('Add Child account')}</strong><small>{a.created_at?new Date(a.created_at).toLocaleString():short(a.id)}</small></span><span className={'mw-status '+a.state}>{a.result?.status==='awaiting_authority'?t('Authorizing transfer'):friendly(a.state)}</span><ChevronRight size={15}/></button>):<Empty title={t("Everything starts with a first move.")}>{t("Wallet setup and transfer requests will appear here.")}</Empty>}</section></>}
    {page==='Security'&&<section className="mw-security-grid"><article className="mw-panel"><span className="mw-security-icon"><ShieldCheck size={28}/></span><span className="eyebrow">{t("ACCOUNT PROTECTION")}</span><h2>{t("Two steps. More peace of mind.")}</h2><p className="muted">{t("Your password and Authenticator protect sign-in. A fresh code confirms wallet creation and transfers.")}</p><span className="mw-status completed"><Check size={14}/>{t("Enabled")}</span></article><article className="mw-panel"><span className="mw-security-icon"><Lock size={28}/></span><span className="eyebrow">{t("YOUR RECOVERY KIT")}</span><h2>{t("Keep your way back safe.")}</h2><p className="muted">{t("Your 12 recovery words restore your Walwel account. Keep them private and offline. They are separate from your blockchain keys, held in protected server custody.")}</p></article><article className="mw-panel mw-profile-card"><div className="avatar">{user.name.slice(0,1).toUpperCase()}</div><div><h2>{user.name}</h2><p className="muted">{user.email}</p></div><button className="secondary" onClick={onLogout}><LogOut size={17}/>{t("Sign out")}</button></article></section>}
    <footer className="mw-footer"><Brand/><span>{t("Make your next move, clearly.")}</span><span><Lock size={13}/>{t("Server-custodied wallet")}</span></footer>
   </main>
  </div>
  <nav className="mobile-nav" aria-label={t("Mobile navigation")}>{nav.map(n=><button key={n.name} className={page===n.name?'active':''} aria-current={page===n.name?'page':undefined} onClick={()=>setPage(n.name)}><n.icon size={21}/><span>{n.name==='My wallets'?t('Wallets'):t(n.name)}</span></button>)}</nav>
  {notice&&<div className="mw-toast" role="status"><CheckCircle2 size={18}/>{notice}</div>}
  {modal&&<Dialog title={modal==='networks'?t('Choose your network'):modal==='tokens'?t('Manage your tokens'):modal==='create'?t('Create a wallet'):modal==='child'?t('Add a Child account'):modal==='receive'?t('Receive')+' '+(selectedAsset?.symbol??network.symbol):modal==='request'?t('Request details'):t('Send')+' '+(selectedAsset?.symbol??network.symbol)} onClose={()=>{if(!busy){setModal(null);setCode('');setTransfer(null);setError('');}}}>
   {error&&<div className="alert" role="alert"><AlertCircle size={18}/>{t(error)}</div>}
   {modal==='networks'&&<NetworkCards networks={networks} selectedId={networkId} busy={busy} onSelect={chooseNetwork} inDialog />}
   {modal==='tokens'&&<><div className="mw-dialog-network"><NetworkIcon id={networkId} size="small"/>{network.name}<span>{t("Mainnet")}</span></div><label className="mw-search"><Search size={18}/><input aria-label={t("Search tokens")} value={search} onChange={e=>setSearch(e.target.value)} placeholder={t("Search token or contract address")}/></label><div className="mw-token-options">{found.map(a=><label key={a.id} className="mw-token-option"><AssetIcon asset={a} networkId={networkId}/><span className="mw-row-main"><strong>{a.symbol}</strong><small>{caption(a.symbol)} · {network.name}</small>{a.contract&&<code title={a.contract}>{short(a.contract)}</code>}</span><input type="checkbox" role="switch" aria-label={'Show '+a.symbol+' on '+network.name} checked={a.visible} disabled={busy||a.kind==='native'} onChange={()=>toggle(a)}/></label>)}</div>{!found.length&&<Empty title={t("No matching token.")}>{t("Search a symbol or a contract registered on")}{" "}{network.name}.</Empty>}<p className="small-note">{t("This changes your asset list. Token contracts and decimals are verified by the wallet engine.")}</p></>}
   {modal==='receive'&&account&&<div className="receive"><div className="mw-dialog-network"><NetworkIcon id={networkId} size="small"/>{network.name}<span>{t("Mainnet")}</span></div><p className="muted">{account.label} {t("· Child")}{" "}{account.index}</p><div className="qr-box"><QRCodeSVG value={receiveAddress(account.address)} size={210} level="M"/></div><p className="receive-address">{receiveAddress(account.address)}</p><button className="secondary wide" onClick={()=>copy(receiveAddress(account.address))}><Copy size={17}/>{t("Copy address")}</button><div className="mw-receive-note"><AlertCircle size={19}/><p>{t("Send")}{" "}<strong>{selectedAsset?.symbol??network.symbol}</strong> {t("using")}{" "}<strong>{network.name}</strong>{t(". Check the network at the sending wallet or exchange.")}</p></div>{selectedAsset?.contract&&<p className="small-note">{t("Token contract")}{" "}<code className="mw-contract">{selectedAsset.contract}</code></p>}</div>}
   {(modal==='create'||modal==='child')&&!transfer&&<form onSubmit={e=>{e.preventDefault();run(async()=>{const r=modal==='create'?await request('/wallets',{networkId,label:walletName,kind,totp:code}):await request('/wallets/'+rootId+'/accounts',{networkId,totp:code});setCode('');if(r.id&&inProgress(r.state))setTransfer({id:r.id,state:r.state,kind:modal==='create'?'create_wallet':'create_account'});else{setModal(null);notify(modal==='create'?'Wallet created.':'Child account added.');}await refresh();});}}><div className="mw-dialog-network"><NetworkIcon id={networkId} size="small"/>{network.name}<span>{t("Mainnet")}</span></div><p className="muted">{modal==='create'?t('One HD wallet per network. Add Child accounts to this wallet.'):t('A new Child gets its own address under this HD wallet.')}</p>{modal==='create'&&<><label className="field"><span>{t("Wallet name")}</span><input value={walletName} onChange={e=>setWalletName(e.target.value)} maxLength={40} required/></label></>}<CodeField value={code} onChange={setCode}/><p className="small-note">{t("Use a fresh code if you just signed in.")}</p><button className="primary wide" disabled={busy||!available}>{busy?<LoaderCircle className="spin" size={18}/>:<Plus size={18}/>} {modal==='create'?t('Create wallet'):t('Add Child')}</button></form>}
   {modal==='send'&&!transfer&&<form onSubmit={e=>{e.preventDefault();run(async()=>{const r=await request('/transfers/prepare',{networkId,accountId,assetId:selectedAsset?.id,to:transferTo.trim(),amount});setTransfer({id:r.id,state:'prepared',estimate:r.estimate,networkId});});}}><div className="mw-dialog-network"><NetworkIcon id={networkId} size="small"/>{network.name}<span>{t("Mainnet")}</span></div><label className="field"><span>{t("From Child account")}</span><select value={accountId} onChange={e=>chooseAccount(e.target.value)} required>{data?.accounts.map(a=><option key={a.id} value={a.id}>{a.label} {t("· Child")}{" "}{a.index} · {short(receiveAddress(a.address))}</option>)}</select></label><label className="field"><span>{t("Asset")}</span><select value={selectedAsset?.id??''} onChange={e=>{setAssetId(e.target.value);setAmount('');}}>{visible.filter(a=>a.transferSupported).map(a=><option value={a.id} key={a.id}>{a.symbol} · {network.name}</option>)}</select></label><label className="field"><span>{t("Recipient address")}</span><textarea aria-label={t("Recipient address")} rows={2} value={sweepOnly?receiveAddress(transferTo):to} readOnly={sweepOnly} onChange={e=>setTo(e.target.value)} placeholder={'Address on '+network.name} spellCheck={false} autoComplete="off" required/>{sweepOnly&&<small>{t('Child accounts can only send to Child 0 of the same HD wallet.')}</small>}</label><label className="field"><span>{t("Amount")}</span><div className="amount-input"><input aria-label={'Amount in '+(selectedAsset?.symbol??network.symbol)} inputMode="decimal" value={amount} onChange={e=>setAmount(e.target.value)} placeholder={t("0.00")} required/><span>{selectedAsset?.symbol}</span></div></label><p className="small-note">{t("Available:")}{" "}{display(selectedAsset?.amount)} {selectedAsset?.symbol}{networkId!=="bsc-mainnet"&&<>{t(". Network fees are paid in")}{" "}{network.symbol} {t("from this same Child account.")}</>}</p><button className="primary wide" disabled={busy||!available||!account||sweepOnly&&!childZero}>{busy?<LoaderCircle className="spin" size={18}/>:null}{t("Review transfer")}<ArrowRight size={18}/></button></form>}
   {modal==='send'&&transfer?.state==='prepared'&&transfer.estimate&&<form onSubmit={e=>{e.preventDefault();run(async()=>{const r=await request('/transfers/'+transfer.id+'/confirm',{networkId,totp:code});setTransfer(t=>({...t,...r}));setCode('');refresh();});}}><div className="mw-review-amount">{transfer.estimate.amount??transfer.estimate.amountSol}<span>{transfer.estimate.symbol??network.symbol}</span></div><div className="review-lines"><div><span>{t("Network")}</span><strong>{network.name}</strong></div><div><span>{t("From")}</span><code>{transfer.estimate.from}</code></div><div><span>{t("Recipient")}</span><code>{transfer.estimate.to}</code></div><div><span>{t("Estimated network fee")}</span><strong>{transfer.estimate.feeAmount??transfer.estimate.estimatedFeeSol} {network.symbol}</strong></div>{transfer.estimate.feeSponsored&&<div><span>{t("Fee paid by Child 0")}</span><code>{transfer.estimate.feePayer}</code></div>}{transfer.estimate.contract&&<div><span>{t("Token contract")}</span><code>{transfer.estimate.contract}</code></div>}</div><CodeField value={code} onChange={setCode}/><p className="small-note">{t("Review the full recipient address and network. Final network fees may change. Approval follows this network&apos;s transfer policy.")}</p><button className="primary wide" disabled={busy}>{busy?<LoaderCircle className="spin" size={18}/>:<ArrowUpRight size={18}/>}{t("Confirm transfer")}</button></form>}
   {transfer&&transfer.state!=='prepared'&&<div className="mw-result"><span className={'result-icon '+transfer.state}>{transfer.state==='completed'?<CheckCircle2 size={36}/>:transfer.state==='failed'?<AlertCircle size={36}/>:<LoaderCircle className="spin" size={36}/>}</span><h3>{transfer.state==='completed'?(transfer.kind&&transfer.kind!=='send'?t('Your wallet is ready.'):networkId==='solana-mainnet'?t('Submitted to the network.'):t('Transfer confirmed.')):transfer.state==='failed'?t('This request did not complete.'):transfer.status==='awaiting_authority'?t('Authorizing your transfer.'):transfer.kind&&transfer.kind!=='send'?t('Setting up your wallet…'):t('Your transfer is processing.')}</h3><p className="muted">{inProgress(transfer.state)?t('This request continues on the server. You can close this window and follow it in Activity.'):transfer.state==='failed'?t('Check this request before starting a replacement.'):t('Your request has been saved in Activity.')}</p><code className="request-id">{transfer.id}</code>{transfer.code&&<p className="small-note">{transfer.code}</p>}{explorer&&<a href={explorer} className="secondary wide" target="_blank" rel="noopener noreferrer">{t("View transaction")}<ExternalLink size={16}/></a>}<button className="primary wide" onClick={()=>{setModal(null);setPage(transfer.kind&&transfer.kind!=='send'?'My wallets':'Activity');refresh();}}>{t("View")}{" "}{transfer.kind&&transfer.kind!=='send'?t('wallets'):t('activity')}<ArrowRight size={17}/></button></div>}
  </Dialog>}
 </div>;
}
