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
type Props={networkId?:string;path:string;networkName:string;symbol:string;chainId:string;tenantId:string;tenantFilter:ReactNode;assets:EvmAsset[];policies:EvmRow[];destinations:EvmRow[];hooks:EvmRow[];workers:EvmRow[];canApprove:boolean;canWrite:boolean;withdrawalsEnabled?:boolean;loading:boolean;error?:string|null;reviewError?:string|null;onRetry:()=>void;onImport:(contract?:string)=>void;onOpen:(name:string,defaults?:Record<string,string>)=>void};
export function EvmPlatform(p:Props){
  const security=p.path==='/security',webhooks=p.path==='/webhooks';
  return <section className="space-y-6" data-testid="evm-platform">
    <PageHeader title={security?'Security & Policies':webhooks?'Webhooks':'Network Status'} subtitle={`${p.networkName} / ${p.symbol} / ${p.networkId==='tron-mainnet'?'Mainnet':'Chain '+p.chainId}`} actions={<>{p.tenantFilter}<button className="btn-secondary !p-3" aria-label="Refresh network" onClick={p.onRetry}><RefreshCw size={17}/></button>{webhooks&&<button className="btn-primary" disabled={!p.tenantId||!p.canWrite} onClick={()=>p.onOpen('createWebhook')}><Plus size={16}/> Add endpoint</button>}</>}/>
    {p.reviewError&&security&&<InlineError message={'Approval service: '+p.reviewError}/>}
    {webhooks?<>
      <div className="grid gap-4 sm:grid-cols-3"><StatCard label="Endpoints" value={p.hooks.length} icon={Bell}/><StatCard label="Enabled endpoints" value={p.hooks.filter(row=>row.enabled).length} icon={Activity} accent="emerald"/><StatCard label="Delivery worker" value={text(p.workers.find(row=>row.name==='webhooks')?.status)||'Unknown'} icon={Server} accent="violet"/></div>
      {!p.tenantId?<Panel className="p-6 text-sm text-slate-400">Select a tenant to view its webhook endpoints.</Panel>:<Panel><div className="border-b border-white/5 p-5"><h2 className="text-sm font-semibold">Webhook endpoints</h2><p className="mt-1 text-xs text-slate-500">HTTPS event delivery for the selected tenant and network.</p></div><DataTable rows={p.hooks} loading={p.loading} error={p.error} onRetry={p.onRetry} emptyTitle="No webhook endpoints configured" columns={[{key:'url',header:'Endpoint URL',render:row=>text(row.url)},{key:'status',header:'Status',render:row=><StatusBadge status={row.enabled?'enabled':'disabled'}/>},{key:'created',header:'Created',render:row=>formatDateTime(text(row.created_at))}]}/></Panel>}
    </>:<>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"><StatCard label="Network" value={p.networkName} icon={Server}/><StatCard label={p.networkId==='tron-mainnet'?'Environment':'Chain ID'} value={p.chainId} icon={Activity} accent="blue"/><StatCard label="Transfer service" value={p.withdrawalsEnabled===true?'Enabled':'Receive only'} icon={ShieldCheck} accent="emerald"/><StatCard label="Enabled assets" value={p.assets.filter(row=>row.enabled).length} icon={Coins} accent="violet"/></div>
      <Panel><div className="border-b border-white/5 p-5"><h2 className="text-sm font-semibold">Service health</h2><p className="mt-1 text-xs text-slate-500">Live worker status and the latest successful run.</p></div><DataTable rows={p.workers} loading={p.loading} searchable={false} emptyTitle="Worker status unavailable" columns={[{key:'name',header:'Service',render:row=>text(row.name)},{key:'status',header:'Status',render:row=><StatusBadge status={text(row.status)}/>},{key:'success',header:'Last success',render:row=>row.last_success?formatDateTime(text(row.last_success)):'--'},{key:'error',header:'Last error',render:row=>text(row.last_error)||'--'}]}/></Panel>
      <EvmTokenList networkId={p.networkId??''} assets={p.assets} canImport={p.canApprove} onImport={p.onImport}/>
    </>}
  </section>;
}

export function EvmPolicyFields({form,setForm,assets,policies,symbol}:{form:Record<string,string>;setForm:(form:Record<string,string>)=>void;assets:EvmAsset[];policies:EvmRow[];symbol:string}){
  const selected=assets.find(row=>row.id===form.assetId),native=assets.find(row=>row.kind==='native');
  return <><Field label="Asset"><select aria-label="Policy asset" className="input" required value={form.assetId??''} onChange={event=>{const a=assets.find(row=>row.id===event.target.value),row=policies.find(row=>row.asset_id===event.target.value&&text(row.tenant_id)===form.tenantId);setForm({...form,...policyDefaults(row,a,native),totp:''});}}><option value="">Select asset</option>{assets.filter(row=>row.enabled).map(row=><option key={row.id} value={row.id}>{row.symbol} / {row.contract_address??'Native'}</option>)}</select></Field>{[['maxAmount',`Maximum per withdrawal (${selected?.symbol??symbol})`],['dailyLimit',`Daily limit (${selected?.symbol??symbol})`],['maxFee',`${symbol==='TRX'?'Maximum network fee':'Maximum gas fee'} (${symbol})`]].map(([key,label])=><Field key={key} label={label}><input className="input" required inputMode="decimal" value={form[key]??''} onChange={event=>setForm({...form,[key]:event.target.value})}/></Field>)}<Field label="Policy status"><select className="input" value={form.enabled??'true'} onChange={event=>setForm({...form,enabled:event.target.value})}><option value="true">Enabled</option><option value="false">Disabled</option></select></Field><Field label="Emergency freeze"><select className="input" value={form.frozen??'true'} onChange={event=>setForm({...form,frozen:event.target.value})}><option value="true">Frozen</option><option value="false">Not frozen</option></select></Field><p className="text-xs text-slate-400">Policy version: v{form.expectedVersion??'0'}. Changing limits freezes the policy. Save again with its updated version to unfreeze.</p><Field label="Fresh Authenticator code"><input className="input" required inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" value={form.totp??''} onChange={event=>setForm({...form,totp:event.target.value})}/></Field></>;
}
