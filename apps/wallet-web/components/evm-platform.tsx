'use client';

import {type ReactNode} from 'react';
import {Activity, Bell, Coins, LockKeyhole, Plus, RefreshCw, Server, ShieldCheck} from 'lucide-react';
import {DataTable,type Column} from './data-table';
import {PageHeader} from './page-header';
import {StatCard} from './stat-card';
import {StatusBadge} from './status-badge';
import {Field,InlineError,Panel} from './ui';
import {AddressCell,atomicDisplay,type EvmAsset,type EvmRow} from './evm-presentation';
import {EvmTokenList} from './evm-tokens';
import {formatDateTime} from '@/lib/format';

export const isEvmPlatform=(path:string)=>['/security','/network','/webhooks'].includes(path);
const text=(value:unknown)=>typeof value==='string'||typeof value==='number'?String(value):'';
export function policyDefaults(row:EvmRow|undefined,asset:EvmAsset|undefined,native:EvmAsset|undefined){
  return {assetId:asset?.id??'',expectedVersion:text(row?.version)||'0',enabled:String(row?.enabled??true),frozen:String(row?.frozen??true),
    maxAmount:row?atomicDisplay(text(row.max_amount),asset?.decimals??18):'',dailyLimit:row?atomicDisplay(text(row.daily_limit),asset?.decimals??18):'',maxFee:row?atomicDisplay(text(row.max_fee),native?.decimals??18):''};
}
export function policyAtomic(value:string,decimals:number){
  if(!Number.isInteger(decimals)||decimals<0||decimals>36||!/^\d+(?:\.\d+)?$/.test(value??''))throw Error('Enter a positive decimal amount.');
  const [whole,fraction='']=value.split('.');if(fraction.length>decimals)throw Error(`This asset supports ${decimals} decimals.`);
  const result=BigInt(whole+fraction.padEnd(decimals,'0'));if(result<=0n||result>=2n**256n)throw Error('Amount is outside the supported range.');return result.toString();
}
type Props={path:string;networkName:string;symbol:string;chainId:string;tenantId:string;tenantFilter:ReactNode;assets:EvmAsset[];policies:EvmRow[];destinations:EvmRow[];hooks:EvmRow[];workers:EvmRow[];canApprove:boolean;canWrite:boolean;withdrawalsEnabled?:boolean;loading:boolean;error?:string|null;reviewError?:string|null;onRetry:()=>void;onImport:(contract?:string)=>void;onOpen:(name:string,defaults?:Record<string,string>)=>void};
export function EvmPlatform(p:Props){
  const native=p.assets.find(row=>row.kind==='native');
  const openPolicy=(row?:EvmRow)=>{const asset=p.assets.find(item=>item.id===row?.asset_id)??native;p.onOpen('policy',{...policyDefaults(row,asset,native),tenantId:text(row?.tenant_id)||p.tenantId});};
  const policyColumns:Column<EvmRow>[]=[
    {key:'tenant',header:'Tenant',render:row=>'#'+text(row.tenant_id)},
    {key:'asset',header:'Asset',render:row=>p.assets.find(asset=>asset.id===row.asset_id)?.symbol??text(row.asset_id)},
    {key:'single',header:'Maximum per withdrawal',render:row=>{const a=p.assets.find(asset=>asset.id===row.asset_id);return atomicDisplay(text(row.max_amount),a?.decimals??18)+' '+(a?.symbol??'');}},
    {key:'daily',header:'Daily limit',render:row=>{const a=p.assets.find(asset=>asset.id===row.asset_id);return atomicDisplay(text(row.daily_limit),a?.decimals??18)+' '+(a?.symbol??'');}},
    {key:'status',header:'Policy status',render:row=><StatusBadge status={row.enabled?'enabled':'disabled'}/>},
    {key:'freeze',header:'Emergency freeze',render:row=><StatusBadge status={row.frozen?'frozen':'active'}/>},
    {key:'version',header:'Version',render:row=>'v'+text(row.version)},
    {key:'actions',header:'Actions',searchable:false,render:row=>p.canApprove?<button className="btn-secondary" onClick={()=>openPolicy(row)}>Edit policy</button>:<span className="text-xs text-slate-500">View only</span>}
  ];
  const security=p.path==='/security',webhooks=p.path==='/webhooks';
  return <section className="space-y-6" data-testid="evm-platform">
    <PageHeader title={security?'Security & Policies':webhooks?'Webhooks':'Network Status'} subtitle={`${p.networkName} / ${p.symbol} / Chain ${p.chainId}`} actions={<>{p.tenantFilter}<button className="btn-secondary !p-3" aria-label="Refresh network" onClick={p.onRetry}><RefreshCw size={17}/></button>{webhooks&&<button className="btn-primary" disabled={!p.tenantId||!p.canWrite} onClick={()=>p.onOpen('createWebhook')}><Plus size={16}/> Add endpoint</button>}</>}/>
    {p.reviewError&&security&&<InlineError message={'Approval service: '+p.reviewError}/>}
    {security?<>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"><StatCard label="Withdrawal policies" value={p.policies.length} icon={ShieldCheck}/><StatCard label="Frozen policies" value={p.policies.filter(row=>row.frozen).length} icon={LockKeyhole} accent="amber"/><StatCard label="Approved destinations" value={p.destinations.filter(row=>row.status==='active').length} icon={ShieldCheck} accent="emerald"/><StatCard label="Enabled assets" value={p.assets.filter(row=>row.enabled).length} icon={Coins} accent="violet"/></div>
      {!p.tenantId&&<Panel className="p-5"><p className="text-sm text-slate-300">Select a tenant to configure its withdrawal policy and destinations.</p></Panel>}
      {!p.canApprove&&!p.reviewError&&<p className="text-sm text-slate-400">Read-only policy access. Sign in as the designated second administrator to configure limits and approve destinations.</p>}
      <Panel><div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/5 p-5"><div><h2 className="text-sm font-semibold text-slate-200">Withdrawal controls</h2><p className="mt-1 text-xs text-slate-500">Limits and emergency freeze apply to this network, tenant and asset.</p></div>{p.canApprove&&<button className="btn-primary" disabled={!p.tenantId} onClick={()=>openPolicy()}><Plus size={16}/> Configure withdrawal policy</button>}</div><DataTable columns={policyColumns} rows={p.policies} loading={p.loading} error={p.error} onRetry={p.onRetry} emptyTitle="No withdrawal policies configured"/></Panel>
      <Panel><div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/5 p-5"><div><h2 className="text-sm font-semibold text-slate-200">Approved withdrawal destinations</h2><p className="mt-1 text-xs text-slate-500">A different administrator must approve each new destination.</p></div><button className="btn-secondary" disabled={!p.tenantId||!p.canWrite} onClick={()=>p.onOpen('destination',{action:'request'})}><Plus size={16}/> Register destination</button></div><div className="grid gap-3 p-5 md:grid-cols-2">{p.destinations.map(row=><div key={text(row.tenant_id)+text(row.address)} className="rounded-xl border border-white/10 bg-white/[0.02] p-4"><div className="mb-3 flex items-center justify-between gap-3"><h3 className="font-medium text-slate-200">{text(row.label)}</h3><StatusBadge status={text(row.status)}/></div><AddressCell value={row.address}/><p className="mt-3 text-xs text-slate-500">Tenant #{text(row.tenant_id)} / {p.networkName}</p>{Boolean(row.approved_by)&&<p className="mt-2 text-xs text-slate-400">Approved by {text(row.approved_by)}</p>}<div className="mt-4 flex flex-wrap gap-2">{(row.status==='pending'?(p.canApprove?['approve','revoke']:[]):row.status==='active'?(p.canApprove?['revoke']:[]):p.canWrite?['reactivate']:[]).map(action=><button key={action} className="btn-secondary" onClick={()=>p.onOpen('destination',{tenantId:text(row.tenant_id),destination:text(row.address),label:text(row.label),action})}>{action==='approve'?'Approve destination':action==='revoke'?'Revoke destination':'Request reactivation'}</button>)}</div></div>)}</div>{!p.destinations.length&&<p className="px-5 pb-6 text-sm text-slate-500">No destinations registered for this network and tenant.</p>}</Panel>
      {p.canApprove&&<Panel className="flex flex-wrap items-center justify-between gap-4 p-5"><div><h2 className="text-sm font-semibold">Token management</h2><p className="mt-1 text-xs text-slate-500">Inspect a contract before importing it into this network.</p></div><button className="btn-secondary" onClick={()=>p.onImport()}>Import custom token</button></Panel>}
    </>:webhooks?<>
      <div className="grid gap-4 sm:grid-cols-3"><StatCard label="Endpoints" value={p.hooks.length} icon={Bell}/><StatCard label="Enabled endpoints" value={p.hooks.filter(row=>row.enabled).length} icon={Activity} accent="emerald"/><StatCard label="Delivery worker" value={text(p.workers.find(row=>row.name==='webhooks')?.status)||'Unknown'} icon={Server} accent="violet"/></div>
      {!p.tenantId?<Panel className="p-6 text-sm text-slate-400">Select a tenant to view its webhook endpoints.</Panel>:<Panel><div className="border-b border-white/5 p-5"><h2 className="text-sm font-semibold">Webhook endpoints</h2><p className="mt-1 text-xs text-slate-500">HTTPS event delivery for the selected tenant and network.</p></div><DataTable rows={p.hooks} loading={p.loading} error={p.error} onRetry={p.onRetry} emptyTitle="No webhook endpoints configured" columns={[{key:'url',header:'Endpoint URL',render:row=>text(row.url)},{key:'status',header:'Status',render:row=><StatusBadge status={row.enabled?'enabled':'disabled'}/>},{key:'created',header:'Created',render:row=>formatDateTime(text(row.created_at))}]}/></Panel>}
    </>:<>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"><StatCard label="Network" value={p.networkName} icon={Server}/><StatCard label="Chain ID" value={p.chainId} icon={Activity} accent="blue"/><StatCard label="Transfer service" value={p.withdrawalsEnabled===true?'Enabled':'Receive only'} icon={ShieldCheck} accent="emerald"/><StatCard label="Enabled assets" value={p.assets.filter(row=>row.enabled).length} icon={Coins} accent="violet"/></div>
      <Panel><div className="border-b border-white/5 p-5"><h2 className="text-sm font-semibold">Service health</h2><p className="mt-1 text-xs text-slate-500">Live worker status and the latest successful run.</p></div><DataTable rows={p.workers} loading={p.loading} searchable={false} emptyTitle="Worker status unavailable" columns={[{key:'name',header:'Service',render:row=>text(row.name)},{key:'status',header:'Status',render:row=><StatusBadge status={text(row.status)}/>},{key:'success',header:'Last success',render:row=>row.last_success?formatDateTime(text(row.last_success)):'--'},{key:'error',header:'Last error',render:row=>text(row.last_error)||'--'}]}/></Panel>
      <EvmTokenList assets={p.assets} canImport={p.canApprove} onImport={p.onImport}/>
    </>}
  </section>;
}

export function EvmPolicyFields({form,setForm,assets,policies,symbol}:{form:Record<string,string>;setForm:(form:Record<string,string>)=>void;assets:EvmAsset[];policies:EvmRow[];symbol:string}){
  const selected=assets.find(row=>row.id===form.assetId),native=assets.find(row=>row.kind==='native');
  return <><Field label="Asset"><select aria-label="Policy asset" className="input" required value={form.assetId??''} onChange={event=>{const a=assets.find(row=>row.id===event.target.value),row=policies.find(row=>row.asset_id===event.target.value&&text(row.tenant_id)===form.tenantId);setForm({...form,...policyDefaults(row,a,native),totp:''});}}><option value="">Select asset</option>{assets.filter(row=>row.enabled).map(row=><option key={row.id} value={row.id}>{row.symbol} / {row.contract_address??'Native'}</option>)}</select></Field>{[['maxAmount',`Maximum per withdrawal (${selected?.symbol??symbol})`],['dailyLimit',`Daily limit (${selected?.symbol??symbol})`],['maxFee',`Maximum gas fee (${symbol})`]].map(([key,label])=><Field key={key} label={label}><input className="input" required inputMode="decimal" value={form[key]??''} onChange={event=>setForm({...form,[key]:event.target.value})}/></Field>)}<Field label="Policy status"><select className="input" value={form.enabled??'true'} onChange={event=>setForm({...form,enabled:event.target.value})}><option value="true">Enabled</option><option value="false">Disabled</option></select></Field><Field label="Emergency freeze"><select className="input" value={form.frozen??'true'} onChange={event=>setForm({...form,frozen:event.target.value})}><option value="true">Frozen</option><option value="false">Not frozen</option></select></Field><p className="text-xs text-slate-400">Policy version: v{form.expectedVersion??'0'}. Changing limits freezes the policy. Save again with its updated version to unfreeze.</p><Field label="Fresh Authenticator code"><input className="input" required inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" value={form.totp??''} onChange={event=>setForm({...form,totp:event.target.value})}/></Field></>;
}
