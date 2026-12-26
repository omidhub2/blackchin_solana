'use client';
import {isTon,isTron,nativeDecimals} from './network-protocol';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Activity, ArrowDownToLine, ArrowUpFromLine, Bell, Boxes, Cpu, Flame, GitBranch, KeyRound, Layers, LayoutDashboard, LogOut, MapPin, Menu, Network, Radio, Settings, ShieldCheck, Wallet, X } from 'lucide-react';
import { DataTable, type Column } from './data-table';
import { StatusBadge } from './status-badge';
import { CopyButton } from './copy-button';
import { formatDateTime, humanize, shortAddress } from '@/lib/format';

export type EvmRow = Record<string, unknown>;
export type EvmRoot = {id:string;tenant_id:string;label:string;kind:string;status:string;next_index:string};
export type EvmAccount = {id:string;tenant_id:string;root_id:string;account_index:string;address:string;status:string;is_hot:boolean};
export type EvmAsset = {id:string;symbol:string;decimals:number;kind:string;contract_address:string|null;enabled:boolean};

export const evmNavigation = [
  {group:'Operations',items:[['/','Overview',LayoutDashboard],['/wallets','Wallets',Wallet],['/hd-wallets','HD wallets',Layers],['/child-wallets','Child wallets',GitBranch],['/hot-wallets','Hot wallets',Flame],['/addresses','Addresses',MapPin]]},
  {group:'Chain',items:[['/deposits','Deposits',ArrowDownToLine],['/withdrawals','Withdrawals',ArrowUpFromLine],['/independent-approvals','Independent approvals',ShieldCheck],['/transactions','Transactions',Activity],['/activity','Activity logs',Radio]]},
  {group:'Platform',items:[['/webhooks','Webhooks',Boxes],['/api-credentials','API credentials',KeyRound],['/network','Network',Network],['/security','Security',ShieldCheck],['/settings','Settings',Settings]]}
] as const;

export function EvmShell({path,networkName,symbol,networkPicker,pending,connected,displayName,onLogout,children}:{path:string;networkName:string;symbol:string;networkPicker:ReactNode;pending:number;connected:boolean;displayName:string;onLogout:()=>void;children:ReactNode}) {
  const [mobileOpen,setMobileOpen]=useState(false);
  const sidebar = <div className="flex h-full flex-col">
    <div className="flex items-center gap-3 px-2 py-5"><span className="grid h-10 w-10 place-items-center rounded-xl bg-gradient-to-br from-cyan-400 via-electric-500 to-violet-500 shadow-glow"><Boxes size={20} className="text-ink-950"/></span><div><p className="text-sm font-semibold tracking-[0.18em] text-white">BLACKCHIN</p><p className="text-[10px] uppercase tracking-[0.16em] text-slate-500">Infrastructure control plane</p></div></div>
    <nav aria-label="Network navigation" className="flex-1 space-y-6 overflow-y-auto pb-6">{evmNavigation.map(group=><div key={group.group}><p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-slate-500">{group.group}</p><div className="space-y-1">{group.items.map(([href,label,Icon])=>{const active=path===href;return <Link key={href} href={href} aria-current={active?'page':undefined} onClick={()=>setMobileOpen(false)} className={`group flex min-h-11 items-center gap-3 rounded-xl border px-3 py-2.5 text-sm transition ${active?'border-cyan-400/20 bg-gradient-to-r from-cyan-400/10 to-transparent text-cyan-100':'border-transparent text-slate-400 hover:bg-white/[0.04] hover:text-slate-100'}`}><Icon size={16} className={active?'text-cyan-300':'text-slate-500'}/><span>{label}</span>{href==='/independent-approvals'&&pending>0?<span className="chip ms-auto border-amber-400/20 bg-amber-400/10 text-amber-300">{pending}</span>:active?<span className="ms-auto h-1.5 w-1.5 rounded-full bg-cyan-300"/>:null}</Link>;})}</div></div>)}</nav>
    <div className="panel-muted m-2 p-3 text-xs text-slate-400"><div className="flex items-center gap-2 text-slate-200"><Cpu size={14} className="text-cyan-300"/>{networkName}</div><p className="mt-1.5 leading-relaxed">{symbol} and enabled tokens. Wallets and balances are scoped to this network.</p></div>
  </div>;
  return <div className="min-h-screen"><aside className="fixed inset-y-0 start-0 z-40 hidden w-[264px] border-e border-white/[0.06] bg-[#1f2125] px-3 lg:block">{sidebar}</aside>
    {mobileOpen&&<div className="fixed inset-0 z-50 lg:hidden"><button className="absolute inset-0 bg-ink-950/80 backdrop-blur-sm" aria-label="Close navigation" onClick={()=>setMobileOpen(false)}/><aside aria-label="Mobile navigation" className="absolute inset-y-0 start-0 w-[280px] overflow-y-auto border-e border-white/[0.06] bg-[#1f2125] px-3"><button className="btn-ghost float-end !p-3" aria-label="Close menu" onClick={()=>setMobileOpen(false)}><X size={18}/></button>{sidebar}</aside></div>}
    <div className="lg:ps-[264px]"><header className="sticky top-0 z-30 border-b border-white/[0.06] bg-[#1f2125]"><div className="flex min-h-16 flex-wrap items-center justify-between gap-3 px-4 py-2 md:px-6"><div className="flex min-w-0 self-start items-center gap-3"><button className="btn-ghost !h-11 !w-11 shrink-0 !p-3 lg:hidden" aria-label="Menu" onClick={()=>setMobileOpen(true)}><Menu size={18}/></button>{networkPicker}<span className={`hidden h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-full border border-white/10 px-3 py-1.5 text-xs sm:flex ${connected?'text-emerald-300':'text-amber-300'}`}><span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current"/>{connected?'Connected':'Unavailable'}</span></div><div className="flex items-center gap-2"><Link href="/independent-approvals" aria-label={`${pending} pending approvals`} className="btn-ghost relative !p-3"><Bell size={18}/>{pending>0&&<span className="absolute end-0 top-0 rounded-full bg-amber-400 px-1.5 text-[10px] font-semibold text-ink-950">{pending}</span>}</Link><span className="hidden rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-sm text-slate-300 sm:block">{displayName}</span><button className="btn-ghost !p-3" aria-label="Sign out" onClick={onLogout}><LogOut size={17}/></button></div></div></header>
      <main className="mx-auto w-full max-w-[1500px] space-y-6 px-4 py-6 md:px-6 md:py-8">{children}</main><footer className="mx-auto max-w-[1500px] px-4 pb-8 text-[11px] text-slate-500 md:px-6">BLACKCHIN &middot; {networkName} infrastructure operations</footer>
    </div></div>;
}

export function atomicDisplay(value:unknown,decimals:number):string {
  if(typeof value!=='string'||!/^\d+$/.test(value)||!Number.isInteger(decimals)||decimals<0||decimals>36)return '--';
  const padded=value.padStart(decimals+1,'0');
  if(decimals===0)return BigInt(value).toString();
  const whole=BigInt(padded.slice(0,-decimals)).toString(),fraction=padded.slice(-decimals).replace(/0+$/,'');
  return whole+(fraction?'.'+fraction:'');
}

export function AddressCell({value}:{value:unknown}) {
  const address=typeof value==='string'?value:'';
  return address?<span className="inline-flex max-w-full items-center gap-1"><code className="mono whitespace-nowrap text-xs text-slate-300" title={address}>{shortAddress(address)}</code><CopyButton value={address}/></span>:<span className="text-slate-500">--</span>;
}

export function EvmRecords({rows,resource='activity',roots=[],accounts=[],assets=[],loading=false,error=null}:{rows:EvmRow[];resource?:string;roots?:EvmRoot[];accounts?:EvmAccount[];assets?:EvmAsset[];loading?:boolean;error?:string|null}) {
  const text=(value:unknown)=>typeof value==='string'||typeof value==='number'?String(value):'--';
  const owned=(row:EvmRow)=>accounts.find(item=>item.id===(row.account_id??row.accountId));
  const wallet=(row:EvmRow)=>{const a=owned(row);const root=roots.find(item=>item.id===a?.root_id);return a?`${root?.label??'HD wallet'} / Child ${a.account_index}`:'--';};
  const amount=(row:EvmRow,key='amount_atomic')=>{const asset=assets.find(item=>item.id===(row.asset_id??row.assetId));return asset?`${atomicDisplay(row[key]??(key==='amount_atomic'?row.amountAtomic:undefined),asset.decimals)} ${asset.symbol}`:'--';};
  let columns:Column<EvmRow>[];
  if(resource==='workers')columns=[
    {key:'name',header:'Service',render:row=>humanize(text(row.name))},
    {key:'status',header:'Status',render:row=>row.status==='disabled'?<span className="chip border-white/10 text-slate-400">Disabled</span>:<StatusBadge status={text(row.status)}/>},
    {key:'success',header:'Last successful run',render:row=>formatDateTime(text(row.last_success))},
    {key:'error',header:'Last error',render:row=>row.last_error?humanize(text(row.last_error)):'None'}
  ];
  else if(['deposits','withdrawals','transactions'].includes(resource))columns=[
    {key:'wallet',header:'Wallet',render:wallet},
    {key:'direction',header:'Direction',render:row=>humanize(text(row.direction??(resource==='withdrawals'?'withdrawal':'deposit')))},
    {key:'counterparty',header:resource==='withdrawals'?'Recipient':'Counterparty',render:row=><AddressCell value={row.counterparty??row.to??row.destination}/>},
    {key:'amount',header:'Amount',render:row=><span className="whitespace-nowrap font-medium tabular-nums text-slate-100">{amount(row)}</span>},
    {key:'status',header:'Status',render:row=><StatusBadge status={text(row.status)}/>},
    {key:'hash',header:'Transaction',render:row=><AddressCell value={row.tx_hash??row.hash}/>},
    {key:'created',header:'Created',render:row=>formatDateTime(text(row.created_at??row.createdAt))}
  ];
  else if(resource==='assets')columns=[
    {key:'symbol',header:'Asset',render:row=>text(row.symbol)},
    {key:'kind',header:'Type',render:row=>row.kind==='native'?'Native currency':'Token'},
    {key:'contract',header:'Contract',render:row=>row.kind==='native'?'Native':<AddressCell value={row.contract_address}/>},
    {key:'decimals',header:'Decimals',render:row=>text(row.decimals)},
    {key:'enabled',header:'Status',render:row=><StatusBadge status={row.enabled?'active':'disabled'}/>}
  ];
  else if(resource==='policies')columns=[
    {key:'asset',header:'Asset',render:row=>assets.find(item=>item.id===row.asset_id)?.symbol??'--'},
    {key:'enabled',header:'Status',render:row=><StatusBadge status={!row.enabled?'disabled':row.frozen?'frozen':'active'}/>},
    {key:'limit',header:'Per withdrawal',render:row=>amount(row,'max_amount')},
    {key:'daily',header:'Daily limit',render:row=>amount(row,'daily_limit')},
    {key:'version',header:'Version',render:row=>'v'+text(row.version)}
  ];
  else if(resource==='webhooks')columns=[
    {key:'url',header:'HTTPS endpoint',render:row=><span className="break-all text-slate-200">{text(row.url)}</span>},
    {key:'enabled',header:'Status',render:row=><StatusBadge status={row.enabled?'active':'disabled'}/>},
    {key:'created',header:'Created',render:row=>formatDateTime(text(row.created_at))}
  ];
  else if(resource==='destinations')columns=[
    {key:'label',header:'Label',render:row=>text(row.label)},
    {key:'address',header:'Address',render:row=><AddressCell value={row.address}/>},
    {key:'status',header:'Status',render:row=><StatusBadge status={text(row.status)}/>},
    {key:'reviewer',header:'Approved by',render:row=>text(row.approved_by)}
  ];
  else columns=[
    {key:'event',header:'Event',render:row=>humanize(text(row.event??row.kind))},
    {key:'actor',header:'Actor',render:row=>text(row.actor)},
    {key:'tenant',header:'Tenant',render:row=>row.tenant_id?'#'+text(row.tenant_id):'--'},
    {key:'created',header:'Created',render:row=>formatDateTime(text(row.created_at))}
  ];
  return <DataTable columns={columns} rows={rows} loading={loading} error={error} emptyTitle={`No ${resource==='workers'?'service data':resource} in this network scope`} searchable={false}/>;
}

export function ReviewSummary({row,roots,assets,symbol}:{row:EvmRow;roots:EvmRoot[];assets:EvmAsset[];symbol:string}) {
  const context=(row.context&&typeof row.context==='object'?row.context:{}) as EvmRow;
  const root=roots.find(item=>item.id===context.rootId);
  const asset=assets.find(item=>item.id===context.assetId)||((context.asset&&typeof context.asset==='object')?context.asset as unknown as EvmAsset:undefined);
  const amount=typeof context.amountAtomic==='string'&&asset?`${atomicDisplay(context.amountAtomic,asset.decimals)} ${asset.symbol??symbol}`:null;
  const operation=context.operation==='sign'?'Withdrawal':context.operation==='create'?'Create HD wallet':context.operation==='derive'?'Create child account':'Wallet operation';
  return <><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-base font-semibold text-slate-100">{operation}</h2><StatusBadge status={String(row.status)}/></div><dl className="my-5 grid gap-4 text-sm sm:grid-cols-2"><div><dt className="text-xs text-slate-500">Wallet</dt><dd className="mt-1 text-slate-200">{root?.label??'New HD wallet'}{context.accountIndex!=null?` / Child ${context.accountIndex}`:''}</dd></div><div><dt className="text-xs text-slate-500">Tenant</dt><dd className="mt-1 text-slate-200">#{String(row.tenant_id)}</dd></div>{amount&&<div><dt className="text-xs text-slate-500">Amount</dt><dd className="mt-1 font-medium text-slate-100">{amount}</dd></div>}{context.to!=null&&<div><dt className="text-xs text-slate-500">Recipient</dt><dd className="mt-1"><AddressCell value={context.to}/></dd></div>}<div><dt className="text-xs text-slate-500">Expires</dt><dd className="mt-1 text-slate-300">{formatDateTime(String(row.expires_at))}</dd></div><div><dt className="text-xs text-slate-500">Reference</dt><dd className="mt-1"><AddressCell value={row.id}/></dd></div></dl></>;
}

export function OperationResult({value}:{value:unknown}) {
  const row=(value&&typeof value==='object'?value:{}) as EvmRow;
  return <div className="space-y-4 rounded-xl border border-emerald-400/20 bg-emerald-400/5 p-4"><p role="status" className="text-sm font-medium text-emerald-300">Request accepted</p><dl className="space-y-3 text-sm">{['status','rootId','operationId','hash','url','expiresAt'].filter(key=>row[key]!=null).map(key=><div key={key}><dt className="text-xs text-slate-500">{({rootId:'HD wallet',operationId:'Operation reference',hash:'Transaction',url:'Endpoint',expiresAt:'Expires',status:'Status'} as Record<string,string>)[key]}</dt><dd className="mt-1 break-all text-slate-200">{key==='status'?<StatusBadge status={String(row[key])}/>:['rootId','operationId','hash'].includes(key)?<AddressCell value={row[key]}/>:String(row[key])}</dd></div>)}{Array.isArray(row.operations)&&<div><dt className="text-xs text-slate-500">Requested accounts</dt><dd className="mt-1 text-slate-200">{row.operations.map(item=>`Child ${(item as EvmRow).accountIndex}`).join(', ')}</dd></div>}{typeof row.requiresAuthorityApproval==='boolean'&&<div><dt className="text-xs text-slate-500">Next step</dt><dd className="mt-1 text-slate-200">{row.requiresAuthorityApproval?'Awaiting independent administrator approval.':'The server continues automatically.'}</dd></div>}</dl>{typeof row.secret==='string'&&<div><p className="mb-2 text-sm text-amber-200">Save this webhook signing secret now.</p><code className="block break-all text-xs">{row.secret}</code><CopyButton value={row.secret}/></div>}</div>;
}

export function EstimateSummary({value,symbol,networkId=''}:{value:unknown;symbol:string;networkId?:string}) {
  const row=(value&&typeof value==='object'?value:{}) as EvmRow;
  const budget=(row.resourceBudget&&typeof row.resourceBudget==='object'?row.resourceBudget:{}) as EvmRow;
  return <div className="panel-muted grid gap-4 p-4 text-sm sm:grid-cols-2">{[...(isTron(networkId)?[['Energy estimate',row.energyRequired],['Bandwidth estimate',row.bandwidthBytes],['Account activation fee',typeof budget.activationFeeSun==='string'?atomicDisplay(budget.activationFeeSun,6)+' TRX':null],['Recipient activated',row.recipientActivated===true?'Yes':row.recipientActivated===false?'No':'--']]:isTon(networkId)?[['Wallet seqno',row.seqno],['Recipient state',row.recipientState]]:[['Gas limit',row.gasLimit]]),['Maximum network fee',typeof row.maxFeeAtomic==='string'?`${atomicDisplay(row.maxFeeAtomic,nativeDecimals(networkId))} ${symbol}`:null]].map(([label,amount])=><div key={String(label)}><p className="text-xs text-slate-500">{String(label)}</p><p className="mt-1 break-all font-medium tabular-nums text-slate-200">{String(amount??'--')}</p></div>)}<p className="text-xs text-slate-400 sm:col-span-2">Estimate only. Final network fees are recorded after confirmation.</p></div>;
}
