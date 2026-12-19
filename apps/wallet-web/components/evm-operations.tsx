'use client';
import {networkApi,accountPath,isTron} from './network-protocol';

import { useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Activity, ArrowDownToLine, ArrowRight, ArrowUpFromLine, CheckCircle2, Clock, Cpu, Flame, GitBranch, Layers, MapPin, Plus, Radio, Server, Webhook, XCircle } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { formatDateTime, formatNumber, formatRelative, humanize, shortAddress } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import type { OverviewResponse, SeriesPoint } from '@/lib/types';
import { DataTable, type Column } from './data-table';
import { PageHeader } from './page-header';
import { StatCard } from './stat-card';
import { StatusBadge } from './status-badge';
import { ActivityCharts, StatusDistribution } from './charts';
import { CopyButton } from './copy-button';
import { Field, InlineError } from './ui';
import { AddressCell, type EvmRow, type EvmRoot, type EvmAccount, type EvmAsset } from './evm-presentation';

type Root=EvmRoot&{created_at?:string};
type Account=EvmAccount&{created_at?:string};
type Health={ready:boolean;executionReady:boolean;withdrawalsEnabled?:boolean;workers:EvmRow[]};
type Props={path:string;networkId:string;networkName:string;symbol:string;tenantId:string;tenantFilter:ReactNode;roots:Root[];accounts:Account[];assets:EvmAsset[];asset?:EvmAsset;health?:Health;loading:boolean;error?:string|null;ready:boolean;canWrite:boolean;onAsset:(id:string)=>void;onOpen:(name:string,defaults?:Record<string,string>)=>void;onReceive:(account:Account)=>void;onRetry:()=>void};

const operationPaths=['/','/wallets','/hd-wallets','/child-wallets','/hot-wallets','/addresses'];
export const isEvmOperations=(path:string)=>operationPaths.includes(path);

function Balance({networkId,account,asset}:{networkId:string;account:Account;asset:EvmAsset}) {
  const balance=useQuery({queryKey:['evm',networkId,account.tenant_id,'balance',account.id,asset.id],queryFn:()=>api.post<{amount:string;symbol:string;activated?:boolean}>(`${networkApi(networkId)}/query`,{operation:'balance',input:{tenantId:account.tenant_id,accountId:account.id,assetId:asset.id}}),refetchInterval:15000,retry:false});
  return <span className="mono whitespace-nowrap text-slate-300">{balance.isLoading?'...':balance.error?'Unavailable':`${balance.data?.amount??'--'} ${balance.data?.symbol??asset.symbol}`}{isTron(networkId)&&balance.data?.activated===false&&<span className="mt-1 block font-sans text-xs text-amber-300">Not activated on chain</span>}</span>;
}

function ServiceRow({icon:Icon,label,status,detail}:{icon:typeof Server;label:string;status:string;detail?:string}) {
  return <div className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.05] bg-white/[0.02] px-3.5 py-3"><div className="flex items-center gap-3"><span className="grid h-8 w-8 place-items-center rounded-lg border border-white/10 bg-white/[0.03] text-slate-300"><Icon size={15}/></span><div><p className="text-xs font-medium text-slate-200">{label}</p>{detail&&<p className="text-[10px] text-slate-500">{detail}</p>}</div></div><StatusBadge status={status}/></div>;
}

function useRecent(props:Props,enabled:boolean) {
  const query=(resource:string)=>api.post<{items:EvmRow[]}>(`${networkApi(props.networkId)}/query`,{operation:'list',input:{tenantId:props.tenantId||null,resource}});
  const transactions=useQuery({queryKey:['evm',props.networkId,props.tenantId,'overview-transactions'],queryFn:()=>query('transactions'),enabled,refetchInterval:15000});
  const withdrawals=useQuery({queryKey:['evm',props.networkId,props.tenantId,'overview-withdrawals'],queryFn:()=>query('withdrawals'),enabled,refetchInterval:15000});
  return {transactions,withdrawals};
}

function Overview(props:Props&{range:string}) {
  const {t}=useI18n();
  const {transactions,withdrawals}=useRecent(props,props.health?.ready===true);
  const endpoint=useQuery({queryKey:['evm',props.networkId,props.tenantId,'overview-webhooks'],queryFn:()=>api.post<{items:EvmRow[]}>(`${networkApi(props.networkId)}/query`,{operation:'webhooks',input:{tenantId:props.tenantId}}),enabled:!!props.tenantId&&props.health?.ready===true,refetchInterval:15000});
  const windowMs=props.range==='24h'?86400000:props.range==='7d'?7*86400000:30*86400000;
  const stamp=Date.now(),since=stamp-windowMs;
  const date=(row:EvmRow)=>String(row.created_at??row.createdAt??'');
  const inRange=(row:EvmRow)=>new Date(date(row)).getTime()>=since;
  const tx=(transactions.data?.items??[]).filter(inRange),requests=(withdrawals.data?.items??[]).filter(inRange);
  const confirmed=tx.filter(row=>['confirmed','completed','credited'].includes(String(row.status))).length;
  const pending=requests.filter(row=>['awaiting_authority','signing','signed','broadcast'].includes(String(row.status))).length;
  const failed=requests.filter(row=>['failed','rejected'].includes(String(row.status))).length;
  const underReview=requests.filter(row=>row.status==='under_review').length;
  const deposits=tx.filter(row=>row.direction==='deposit');
  const hot=props.accounts.filter(account=>account.is_hot||props.roots.some(root=>root.id===account.root_id&&root.kind==='hot'));
  const worker=(name:string)=>props.health?.workers.find(row=>row.name===name);
  const series=useMemo(()=>{
    const hourly=props.range==='24h',step=hourly?3600000:86400000;
    const first=Math.floor(since/step)*step,last=Math.floor(stamp/step)*step;
    const points=(rows:EvmRow[]):SeriesPoint[]=>{
      const counts=new Map<number,number>();
      for(const row of rows){const time=new Date(date(row)).getTime();if(!Number.isFinite(time)||time<since||time>stamp)continue;const bucket=Math.floor(time/step)*step;counts.set(bucket,(counts.get(bucket)??0)+1);}
      const result:SeriesPoint[]=[];for(let bucket=first;bucket<=last;bucket+=step)result.push({bucket:new Date(bucket).toISOString(),count:counts.get(bucket)??0});return result;
    };
    return {bucket:hourly?'hour':'day',wallets:points(props.roots as unknown as EvmRow[]),addresses:points(props.accounts as unknown as EvmRow[]),deposits:points(deposits),withdrawals:points(requests)} as OverviewResponse['series'];
  // Dates are recomputed when refreshed records or the selected range change.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[props.range,props.roots,props.accounts,transactions.data,withdrawals.data]);
  const values=(loading:boolean,value:number)=>loading?'--':formatNumber(value);
  return <>
    {[transactions.error,withdrawals.error,endpoint.error].filter(Boolean).map((error,index)=><InlineError key={index} message={(error as Error).message}/>)}
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" data-testid="operations-overview-stats">
      <StatCard label={t('overview.hdWallets')} value={values(props.loading,props.roots.filter(root=>root.kind==='hd').length)} icon={Layers} accent="cyan" hint={`${new Set(props.roots.map(root=>root.tenant_id)).size} tenants`}/>
      <StatCard label={t('overview.childWallets')} value={values(props.loading,props.accounts.length)} icon={GitBranch} accent="blue" hint={`${props.accounts.filter(account=>account.status==='active').length} monitored`}/>
      <StatCard label={t('overview.hotWallets')} value={values(props.loading,hot.length)} icon={Flame} accent="amber" hint={`${hot.filter(account=>account.status==='active').length} active`}/>
      <StatCard label={t('overview.registeredAddresses')} value={values(props.loading,props.accounts.length)} icon={MapPin} accent="violet" hint={props.networkName}/>
      <StatCard label={t('overview.deposits')} value={values(transactions.isLoading||!!transactions.error,deposits.length)} icon={ArrowDownToLine} accent="emerald" hint={`${deposits.filter(row=>row.status==='confirmed').length} confirmed`}/>
      <StatCard label={t('overview.withdrawals')} value={values(withdrawals.isLoading||!!withdrawals.error,requests.length)} icon={ArrowUpFromLine} accent="cyan" hint={`${pending} processing`}/>
      <StatCard label={t('overview.transactions')} value={values(transactions.isLoading||!!transactions.error,tx.length)} icon={Activity} accent="blue" hint={`${confirmed} confirmed / ${failed} failed withdrawals`}/>
      <StatCard label={t('overview.webhookEndpoints')} value={!props.tenantId||endpoint.isLoading||endpoint.error?'--':endpoint.data?.items.length??0} icon={Webhook} accent="violet" hint={!props.tenantId?'Select a tenant':`${endpoint.data?.items.filter(row=>row.enabled).length??0} enabled`}/>
    </div>
    <div className="grid gap-4 xl:grid-cols-[2fr_1fr]"><div className="panel p-5"><div className="mb-4 flex items-center justify-between"><h2 className="text-sm font-semibold text-slate-200">{t('overview.serviceHealth')}</h2><span className="text-[11px] text-slate-500">{props.networkName}</span></div><div className="grid gap-2.5 sm:grid-cols-2">
      <ServiceRow icon={Server} label={t('overview.rpcHealth')} status={props.health?.ready?'ok':'unavailable'} detail={props.networkName}/>
      <ServiceRow icon={Radio} label={t('overview.scanner')} status={String(worker('scanner')?.status??'unavailable')} detail={worker('scanner')?.last_success?formatRelative(String(worker('scanner')?.last_success)):'No scan yet'}/>
      <ServiceRow icon={Cpu} label={t('overview.signer')} status={String(worker('custody')?.status??'unavailable')} detail="Isolated remote signer"/>
      <ServiceRow icon={Webhook} label={t('overview.webhooks')} status={String(worker('webhooks')?.status??'unavailable')} detail={worker('webhooks')?.last_success?formatRelative(String(worker('webhooks')?.last_success)):undefined}/>
    </div><div className="mt-4 grid grid-cols-3 gap-2.5">{[[CheckCircle2,t('overview.confirmed'),confirmed,'emerald'],[Clock,t('overview.pending'),pending,'amber'],[XCircle,t('overview.failed'),failed,'rose']].map(([Icon,label,count,tone])=>{const Component=Icon as typeof Clock;return <div key={String(label)} className={`rounded-xl border px-3 py-2.5 ${tone==='emerald'?'border-emerald-400/10 bg-emerald-400/[0.04]':tone==='amber'?'border-amber-400/10 bg-amber-400/[0.04]':'border-rose-400/10 bg-rose-400/[0.04]'}`}><p className={`flex items-center gap-1.5 text-[10px] uppercase tracking-wider ${tone==='emerald'?'text-emerald-300':tone==='amber'?'text-amber-300':'text-rose-300'}`}><Component size={12}/>{String(label)}</p><p className="mt-1 text-lg font-semibold text-white">{String(count)}</p></div>;})}</div></div><StatusDistribution confirmed={confirmed} pending={pending} failed={failed} underReview={underReview}/></div>
    {transactions.isSuccess&&withdrawals.isSuccess?<><ActivityCharts series={series}/><p className="text-xs text-slate-500">Activity charts and counts use up to the latest 200 indexed records per list in the selected period.</p></>:<div className="grid gap-4 lg:grid-cols-2">{[0,1,2,3].map(index=><div key={index} className="skeleton h-64 rounded-2xl"/>)}</div>}
    <div className="panel overflow-hidden"><div className="flex items-center justify-between border-b border-white/[0.06] px-5 py-4"><h2 className="text-sm font-semibold text-slate-200">{t('overview.recentActivity')}</h2><span className="text-[11px] text-slate-500">{tx.length} events</span></div><div className="divide-y divide-white/[0.04]">{!tx.length?<p className="px-5 py-8 text-center text-sm text-slate-500">{t('overview.noEvents')}</p>:tx.slice(0,12).map((row,index)=><div key={String(row.tx_hash??index)+index} className="flex flex-wrap items-center gap-3 px-5 py-3 text-xs"><span className="grid h-7 w-7 place-items-center rounded-lg border border-white/10 bg-white/[0.03] text-cyan-300"><Activity size={13}/></span><div className="min-w-0 flex-1"><p className="truncate font-medium text-slate-200">{humanize(String(row.direction))} / {humanize(String(row.status))}</p><p className="truncate text-[11px] text-slate-500">{shortAddress(props.accounts.find(account=>account.id===row.account_id)?.address)} / Tenant {String(row.tenant_id??props.tenantId)}</p></div><span className="text-[11px] text-slate-500">{formatRelative(date(row))}</span></div>)}</div></div>
  </>;
}

function Inventory(props:Props) {
  const {t}=useI18n();
  const hot=props.accounts.filter(account=>account.is_hot||props.roots.some(root=>root.id===account.root_id&&root.kind==='hot'));
  const cards=[{href:'/hd-wallets',label:t('overview.hdWallets'),value:props.roots.filter(root=>root.kind==='hd').length,icon:Layers,accent:'cyan' as const},{href:'/child-wallets',label:t('overview.childWallets'),value:props.accounts.length,icon:GitBranch,accent:'blue' as const},{href:'/hot-wallets',label:t('overview.hotWallets'),value:hot.length,icon:Flame,accent:'amber' as const}];
  return <><div className="grid gap-4 sm:grid-cols-3" data-testid="operations-inventory-cards">{cards.map(card=><Link key={card.href} href={card.href} className="group"><StatCard label={card.label} value={props.loading?'--':card.value} icon={card.icon} accent={card.accent}/><span className="mt-2 inline-flex items-center gap-1 text-[11px] text-slate-500 transition group-hover:text-cyan-300">{t('common.details')}<ArrowRight size={12} className="rtl:rotate-180"/></span></Link>)}</div><div className="panel p-5"><h2 className="mb-3 text-sm font-semibold text-slate-200">{t('overview.addressGrowth')}</h2><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{[{label:t('overview.registeredAddresses'),value:props.accounts.length},{label:t('overview.monitoredAddresses'),value:props.accounts.filter(account=>account.status==='active').length},{label:'Hot accounts',value:hot.length},{label:t('common.active'),value:hot.filter(account=>account.status==='active').length}].map(item=><div key={item.label} className="panel-muted p-4"><p className="text-[10px] uppercase tracking-[0.16em] text-slate-500">{item.label}</p><p className="mt-1.5 text-xl font-semibold text-white">{props.loading?'--':item.value}</p></div>)}</div></div></>;
}

export function EvmOperations(props:Props) {
  const {t}=useI18n();
  const [range,setRange]=useState('24h');
  const rootName=(id:string)=>props.roots.find(root=>root.id===id)?.label??shortAddress(id,4);
  const hot=(account:Account)=>account.is_hot||props.roots.some(root=>root.id===account.root_id&&root.kind==='hot');
  const assetFilter=<Field label="Balance asset"><select className="input !py-2" aria-label="Balance asset" value={props.asset?.id??''} onChange={event=>props.onAsset(event.target.value)}>{props.assets.filter(asset=>asset.enabled).map(asset=><option key={asset.id} value={asset.id}>{asset.symbol}</option>)}</select></Field>;
  const tenant=(id:string)=><span className="mono text-slate-400">#{id}</span>;
  const network=()=> <span title={props.networkName} className="chip whitespace-nowrap border-white/10 bg-white/[0.04] text-slate-300">{props.networkId}</span>;
  const address=(row:Account)=><div className="flex items-center gap-2"><span className="mono whitespace-nowrap text-slate-200" title={row.address}>{shortAddress(row.address,8)}</span><CopyButton value={row.address} label=""/></div>;
  const created=(row:{created_at?:string})=><span className="whitespace-nowrap text-[11px] text-slate-500">{formatDateTime(row.created_at)}</span>;
  const rootColumns:Column<Root>[]=[
    {key:'id',header:'ID',render:row=><AddressCell value={row.id}/>},
    {key:'label',header:t('form.label'),render:row=><span className="text-slate-200">{row.label}</span>},
    {key:'tenant',header:t('common.tenant'),render:row=>tenant(row.tenant_id)},
    {key:'network',header:t('common.network'),render:network},
    {key:'custody',header:t('hd.custody'),render:()=> <span className="whitespace-nowrap text-slate-300">Remote signer</span>},
    {key:'children',header:t('hd.childCount'),render:row=><span className="text-slate-200">{props.accounts.filter(account=>account.root_id===row.id).length}</span>},
    {key:'next',header:t('hd.nextIndex'),render:row=><span className="mono text-slate-400">{row.next_index}</span>},
    {key:'status',header:t('common.status'),render:row=><StatusBadge status={row.status}/>},
    {key:'created',header:t('common.created'),render:created},
    {key:'actions',header:t('common.actions'),searchable:false,render:row=>props.canWrite?<button className="btn-secondary !px-2.5 !py-1.5 text-[11px]" disabled={!props.ready||row.status!=='active'} onClick={()=>props.onOpen('derive',{rootId:row.id,tenantId:row.tenant_id,count:'1'})}><GitBranch size={12}/>Add accounts</button>:null},
    {key:'search',header:'',className:'hidden',render:row=>`${row.id} ${row.label} ${row.tenant_id} ${row.status}`}
  ];
  const childColumns:Column<Account>[]=[
    {key:'address',header:t('common.address'),render:address},
    {key:'parent',header:t('child.parent'),render:row=><span className="inline-block max-w-[180px] truncate align-middle text-slate-400" title={rootName(row.root_id)}>{rootName(row.root_id)}</span>},
    {key:'index',header:t('child.index'),render:row=><span className="mono whitespace-nowrap text-slate-300">Child {row.account_index}</span>},
    {key:'path',header:t('child.path'),render:row=><span className="mono whitespace-nowrap text-[11px] text-slate-500">{accountPath(props.networkId,row.account_index)}</span>},
    {key:'tenant',header:t('common.tenant'),render:row=>tenant(row.tenant_id)},
    {key:'network',header:t('common.network'),render:network},
    {key:'status',header:t('common.status'),render:row=><StatusBadge status={row.status}/>},
    {key:'created',header:t('common.created'),render:created},
    {key:'balance',header:props.asset?.symbol??'Balance',render:row=>props.asset?<Balance networkId={props.networkId} account={row} asset={props.asset}/>:null},
    {key:'receive',header:'',searchable:false,render:row=><button className="btn-secondary !px-2.5 !py-1.5 text-[11px]" aria-label={`Receive Child ${row.account_index}`} onClick={()=>props.onReceive(row)}>QR</button>},
    {key:'search',header:'',className:'hidden',render:row=>`${row.address} ${rootName(row.root_id)} Child ${row.account_index} ${row.tenant_id}`}
  ];
  const addressColumns:Column<Account>[]=[childColumns[0],
    {key:'type',header:t('common.type'),render:row=><span className="chip border-white/10 bg-white/[0.04] text-slate-300">{hot(row)?'Hot wallet':'HD child'}</span>},
    {key:'parent',header:t('child.parent'),render:row=><span className="mono text-slate-400">{rootName(row.root_id)} / Child {row.account_index}</span>},
    ...childColumns.filter(column=>['tenant','network','status','created','receive','search'].includes(column.key))];
  const hotColumns:Column<Account>[]=[childColumns[0],
    {key:'label',header:t('form.label'),render:row=><span className="text-slate-300">{rootName(row.root_id)} / Child {row.account_index}</span>},
    childColumns[4],
    {key:'signing',header:t('hot.signing'),render:()=> <StatusBadge status={props.health?.withdrawalsEnabled===false?'disabled':'under_review'} label={props.health?.withdrawalsEnabled===false?'Disabled':'Policy controlled'}/>},
    {key:'policy',header:'Transfer limits',render:()=> <Link href="/security" className="text-cyan-300 hover:underline">Tenant withdrawal policy</Link>},
    childColumns[6],
    {key:'actions',header:t('common.actions'),searchable:false,render:()=> <Link href="/security" className="btn-secondary !px-2.5 !py-1.5 text-[11px]">View policy</Link>},
    childColumns[10]
  ];
  const titles:Record<string,string>={'/':t('overview.title'),'/wallets':t('wallets.title'),'/hd-wallets':t('hd.title'),'/child-wallets':t('child.title'),'/hot-wallets':t('hot.title'),'/addresses':t('addresses.title')};
  const subtitles:Record<string,string>={'/':t('overview.subtitle'),'/wallets':t('wallets.subtitle'),'/hd-wallets':`Tenant-isolated BIP39 / BIP32 ${props.networkName} roots and their derivation namespaces.`,'/child-wallets':`Derived ${props.networkName} addresses, derivation metadata and lifecycle state.`,'/hot-wallets':'Explicitly designated operational accounts governed by tenant withdrawal policies.','/addresses':t('addresses.subtitle')};
  const createDisabled=!props.canWrite||!props.ready||!props.tenantId;
  const actions=<>{props.path==='/'&&<div className="flex items-center gap-1 rounded-xl border border-white/10 bg-white/[0.03] p-1">{['24h','7d','30d'].map(value=><button key={value} className={`rounded-lg px-3 py-1.5 text-[11px] font-medium transition ${range===value?'bg-cyan-400/15 text-cyan-200':'text-slate-500 hover:text-slate-200'}`} onClick={()=>setRange(value)}>{value.toUpperCase()}</button>)}</div>}{props.tenantFilter}{props.path==='/hd-wallets'&&props.canWrite&&<button className="btn-primary" disabled={createDisabled} onClick={()=>props.onOpen('createRoot',{kind:'hd'})}><Plus size={15}/>{t('hd.create')}</button>}{props.path==='/child-wallets'&&props.canWrite&&<button className="btn-primary" disabled={!props.ready||!props.roots.some(root=>root.status==='active')} onClick={()=>props.onOpen('derive',{count:'1'})}><GitBranch size={15}/>{t('child.generate')}</button>}{props.path==='/hot-wallets'&&props.canWrite&&<button className="btn-primary" disabled={createDisabled||!props.accounts.some(account=>account.tenant_id===props.tenantId&&account.status==='active'&&!hot(account))} onClick={()=>props.onOpen('tagHot',{enabled:'true'})}><Plus size={15}/>{t('hot.register')}</button>}</>;
  return <div className="space-y-6" data-testid={`evm-operations-${props.path.slice(1)||'overview'}`}><PageHeader title={titles[props.path]} subtitle={subtitles[props.path]} actions={actions}/>{props.error&&<InlineError message={props.error} onRetry={props.onRetry}/>}{props.path==='/'&&<Overview {...props} range={range}/>} {props.path==='/wallets'&&<Inventory {...props}/>}{props.path==='/hd-wallets'&&<DataTable columns={rootColumns} rows={props.roots.filter(root=>root.kind==='hd')} loading={props.loading} onRetry={props.onRetry} emptyTitle={t('common.noData')}/>}{props.path==='/child-wallets'&&<DataTable columns={childColumns} rows={props.accounts} loading={props.loading} onRetry={props.onRetry} emptyTitle={t('common.noData')} toolbar={assetFilter}/>}{props.path==='/hot-wallets'&&<DataTable columns={hotColumns} rows={props.accounts.filter(hot)} loading={props.loading} onRetry={props.onRetry} emptyTitle={t('common.noData')}/>}{props.path==='/addresses'&&<DataTable columns={addressColumns} rows={props.accounts} loading={props.loading} onRetry={props.onRetry} emptyTitle={t('common.noData')}/>}</div>;
}
