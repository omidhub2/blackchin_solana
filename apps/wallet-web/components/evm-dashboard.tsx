'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import { QRCodeSVG } from 'qrcode.react';
import { ArrowDownLeft, ArrowUpRight, Layers, ShieldCheck, RefreshCw, Wallet, Bell } from 'lucide-react';
import { api } from '@/lib/api';
import type { SessionResponse } from '@/lib/types';
import { Field, InlineError, Modal, Panel } from './ui';
import { CopyButton } from './copy-button';

export const evmNetworks = [
  {id:'ethereum-mainnet',name:'Ethereum',symbol:'ETH',chainId:'1'},
  {id:'bsc-mainnet',name:'BNB Smart Chain',symbol:'BNB',chainId:'56'},
  {id:'ethereum-sepolia',name:'Ethereum Sepolia',symbol:'ETH',chainId:'11155111'},
  {id:'bsc-testnet',name:'BNB Smart Chain Testnet',symbol:'tBNB',chainId:'97'}
];
export function NetworkPicker({value,onChange}:{value:string;onChange:(value:string)=>void}) {
  return <select aria-label="Active network" className="input max-w-[230px] !py-2" value={value} onChange={event=>onChange(event.target.value)}>
    <option value="solana">Solana (current cluster)</option>
    {evmNetworks.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}
  </select>;
}
type Row=Record<string,unknown>;
type Root={id:string;tenant_id:string;label:string;kind:string;status:string;next_index:string};
type Account={id:string;tenant_id:string;root_id:string;account_index:string;address:string;status:string;is_hot:boolean};
type Asset={id:string;symbol:string;decimals:number;kind:string;contract_address:string|null;enabled:boolean};
type Health={ready:boolean;executionReady:boolean;withdrawalsEnabled?:boolean;workers:Row[]};
const links=[['/','Overview'],['/wallets','Wallets'],['/hd-wallets','HD wallets'],['/child-wallets','Child wallets'],['/hot-wallets','Hot wallets'],['/addresses','Addresses'],['/deposits','Deposits'],['/withdrawals','Withdrawals'],['/independent-approvals','Independent approvals'],['/transactions','Transactions'],['/activity','Activity'],['/webhooks','Webhooks'],['/api-credentials','API credentials'],['/network','Network'],['/security','Security'],['/settings','Settings']];
const pretty=(value:unknown)=>typeof value==='object'?JSON.stringify(value):String(value??'');
function Records({rows}:{rows:Row[]}) {
  if(!rows.length)return <p className="py-8 text-center text-sm text-slate-400">No records for this network and tenant.</p>;
  const keys=Object.keys(rows[0]).filter(key=>!['context','signing_context','unsigned_tx','signed_tx','secret_envelope','result','request_hash'].includes(key));
  return <div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr>{keys.map(key=><th key={key} className="whitespace-nowrap border-b border-white/10 p-3 text-slate-400">{key.replaceAll('_',' ')}</th>)}</tr></thead><tbody>{rows.map((row,index)=><tr key={String(row.id??index)}>{keys.map(key=><td key={key} className="max-w-[280px] truncate border-b border-white/5 p-3" title={pretty(row[key])}>{pretty(row[key])||'—'}</td>)}</tr>)}</tbody></table></div>;
}
function AtomicBalance({networkId,tenantId,account,asset}:{networkId:string;tenantId:string;account:Account;asset:Asset}) {
  const result=useQuery({queryKey:['evm',networkId,tenantId,'balance',account.id,asset.id],queryFn:()=>api.post<{amount:string;symbol:string}>(`/evm/${networkId}/query`,{operation:'balance',input:{tenantId:account.tenant_id,accountId:account.id,assetId:asset.id}}),refetchInterval:15000,retry:false});
  return <span className="font-mono text-sm">{result.isLoading?'Loading...':result.error?'Unavailable':`${result.data?.amount} ${result.data?.symbol}`}</span>;
}
export function EvmDashboard({networkId,onNetworkChange,session,onLogout,children}:{networkId:string;onNetworkChange:(value:string)=>void;session:SessionResponse;onLogout:()=>void;children:ReactNode}) {
  const path=usePathname(),cache=useQueryClient(),network=evmNetworks.find(row=>row.id===networkId)!;
  const [tenantId,setTenantId]=useState(''),[selectedAsset,setSelectedAsset]=useState(''),[dialog,setDialog]=useState(''),[receive,setReceive]=useState<Account|null>(null),[result,setResult]=useState<unknown>(null),[estimate,setEstimate]=useState<unknown>(null);
  const [form,setForm]=useState<Record<string,string>>({});
  const query=<T,>(operation:string,input:Row={})=>api.post<T>(`/evm/${networkId}/query`,{operation,input:{tenantId:tenantId||null,...input}});
  const health=useQuery({queryKey:['evm',networkId,'health'],queryFn:()=>query<Health>('health'),retry:false,refetchInterval:15000});
  const enabled=health.isSuccess;
  const assets=useQuery({queryKey:['evm',networkId,'assets'],queryFn:()=>query<{items:Asset[]}>('assets'),enabled});
  const roots=useQuery({queryKey:['evm',networkId,tenantId,'roots'],queryFn:()=>query<{items:Root[]}>('roots'),enabled,refetchInterval:10000});
  const accounts=useQuery({queryKey:['evm',networkId,tenantId,'accounts'],queryFn:()=>query<{items:Account[]}>('accounts'),enabled,refetchInterval:10000});
  const resource=({'/deposits':'deposits','/withdrawals':'withdrawals','/transactions':'transactions','/activity':'activity','/security':'policies'} as Record<string,string>)[path];
  const records=useQuery({queryKey:['evm',networkId,tenantId,resource],queryFn:()=>query<{items:Row[]}>('list',{resource}),enabled:enabled&&Boolean(resource),refetchInterval:5000});
  const destinations=useQuery({queryKey:['evm',networkId,tenantId,'destinations'],queryFn:()=>query<{items:Row[]}>('list',{resource:'destinations'}),enabled:enabled&&path==='/security',refetchInterval:10000});
  const hooks=useQuery({queryKey:['evm',networkId,tenantId,'webhooks'],queryFn:()=>query<{items:Row[]}>('webhooks'),enabled:enabled&&!!tenantId&&path==='/webhooks'});
  const reviews=useQuery({queryKey:['evm',networkId,'reviews'],queryFn:()=>api.get<{items:Row[];canApprove:boolean}>(`/evm-review/${networkId}/requests`),enabled,refetchInterval:5000,retry:false,staleTime:0,gcTime:0,refetchOnMount:"always"});
  const asset=assets.data?.items.find(row=>row.id===selectedAsset)??assets.data?.items.find(row=>row.kind==='native');
  const canWrite=['admin','operator'].includes(session.user.role),canApprove=reviews.data?.canApprove===true&&!reviews.isFetching;
  const ready=health.data?.executionReady===true;
  const refresh=()=>cache.invalidateQueries({queryKey:['evm',networkId]});
  const open=(name:string,defaults:Record<string,string>={})=>{setDialog(name);setForm(defaults);setEstimate(null);setResult(null);};
  const submit=useMutation({mutationFn:async()=>{
    let input:Row={tenantId,...form},operation=dialog;
    if(dialog==='review') {input={tenantId:form.tenantId,id:form.id,action:form.action,expiresAt:new Date(Math.min(Date.now()+Number(form.minutes)*60000,Date.parse(form.deadline))).toISOString(),totp:form.totp};}
    if(dialog==='derive')input={tenantId:form.tenantId||tenantId,rootId:form.rootId,count:Number(form.count)};
    if(dialog==='token')input={contract:form.contract,symbol:form.symbol,decimals:Number(form.decimals),enabled:form.enabled==='true',totp:form.totp};
    if(dialog==='policy')input={...input,expectedVersion:Number(form.expectedVersion),enabled:form.enabled==='true',frozen:form.frozen!=='false'};
    if(['review','token','policy','destination'].includes(dialog))return api.post(`/evm-review/${networkId}/${dialog}`,input);
    if(dialog==='submit') {if(!estimate)throw Error('Estimate the exact transfer before submitting.'); input={tenantId,accountId:form.accountId,assetId:asset?.id,to:form.to,amount:form.amount,idempotencyKey:form.idempotencyKey};}
    if(dialog==='createRoot')input={tenantId,label:form.label,kind:form.kind??'hd'};
    return api.post(`/evm/${networkId}/execute`,{operation,input});
  },onSuccess:value=>{setResult(value);void refresh();}});
  const getEstimate=useMutation({mutationFn:()=>query('estimate',{accountId:form.accountId,assetId:asset?.id,to:form.to,amount:form.amount}),onSuccess:setEstimate});
  const field=(key:string,label:string,type='text')=><Field key={key} label={label}><input className="input" type={type} required value={form[key]??''} onChange={event=>{setForm({...form,[key]:event.target.value});setEstimate(null);}}/></Field>;
  const pending=reviews.data?.items.filter(row=>row.status==='pending'&&Date.parse(String(row.expires_at))>Date.now())??[];
  const walletPage=['/wallets','/hd-wallets','/child-wallets','/hot-wallets','/addresses'].includes(path);
  return <div className="min-h-screen bg-[#15171a] text-slate-200">
    <aside className="fixed inset-y-0 hidden w-[240px] overflow-y-auto border-r border-white/10 bg-[#1f2125] p-4 lg:block">
      <p className="mb-1 text-lg font-bold tracking-widest">BLACKCHIN</p><p className="mb-7 text-xs text-cyan-300">{network.name} / {network.symbol}</p>
      <nav className="space-y-1">{links.map(([href,label])=><Link className={`flex justify-between rounded-lg px-3 py-2 text-sm ${path===href?'bg-cyan-400/10 text-cyan-200':'text-slate-400 hover:bg-white/5'}`} key={href} href={href}>{label}{href==='/independent-approvals'&&pending.length>0&&<span className="rounded-full bg-amber-400/20 px-2 text-amber-200">{pending.length}</span>}</Link>)}</nav>
    </aside>
    <div className="lg:pl-[240px]"><header className="sticky top-0 z-30 flex flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-[#1f2125] p-4">
      <NetworkPicker value={networkId} onChange={onNetworkChange}/><div className="flex items-center gap-3 text-xs"><span className={enabled?'text-emerald-300':'text-amber-300'}>{enabled?'Connected':'Not configured'}</span><Link href="/independent-approvals" className="flex gap-1" aria-label={`${pending.length} pending approvals`}><Bell size={16}/>{pending.length}</Link><span>{session.user.displayName}</span><button className="btn-secondary" onClick={onLogout}>Sign out</button></div>
      <nav className="flex w-full gap-3 overflow-x-auto lg:hidden">{links.map(([href,label])=><Link className="whitespace-nowrap text-xs" key={href} href={href}>{label}</Link>)}</nav>
    </header>
    <main className="mx-auto max-w-[1500px] space-y-6 p-5 md:p-8">
      <div className="flex flex-wrap items-end justify-between gap-4"><div><p className="mb-2 text-xs uppercase tracking-widest text-cyan-300">EVM / Chain {network.chainId}</p><h1 className="text-2xl font-semibold">{links.find(([href])=>href===path)?.[1]??'Network workspace'}</h1><p className="mt-2 text-sm text-slate-400">{network.name} · Native {network.symbol} and registered tokens</p></div><div className="flex items-end gap-3"><Field label="Tenant ID (empty = all)"><input className="input w-32" inputMode="numeric" value={tenantId} onChange={event=>setTenantId(event.target.value)}/></Field><button className="btn-secondary" aria-label="Refresh network" onClick={()=>void refresh()}><RefreshCw size={16}/></button></div></div>
      {health.error&&<InlineError message={health.error.message} onRetry={()=>void health.refetch()}/>}
      {enabled&&[assets.error,roots.error,accounts.error].filter(Boolean).map((error,index)=><InlineError key={index} message={(error as Error).message}/>)}
      {enabled&&!ready&&<div className="rounded-xl border border-amber-400/20 bg-amber-400/5 p-4 text-sm text-amber-200">Network connected. Execution remains disabled until custody, scanner and withdrawal workers are healthy and activation is enabled.</div>}
      {['/api-credentials','/settings'].includes(path)?<><p className="text-xs text-slate-400">Shared platform settings apply to authenticated users and credentials across networks.</p>{children}</>:null}
      {enabled&&path==='/'&&<><div className="grid gap-4 md:grid-cols-3">{[[Layers,'HD wallets',roots.data?.items.length],[Wallet,'Accounts',accounts.data?.items.length],[ShieldCheck,'Awaiting review',pending.length]].map(([Icon,label,value],index)=>{const Component=Icon as typeof Layers;return <Panel key={index} className="p-6"><Component size={20} className="mb-3 text-cyan-300"/><p className="text-sm text-slate-400">{String(label)}</p><p className="mt-2 text-3xl font-semibold">{value==null?'Loading...':String(value)}</p></Panel>;})}</div><Panel className="p-5"><h2 className="mb-4 font-semibold">Worker health</h2><Records rows={health.data?.workers??[]}/></Panel></>}
      {enabled&&walletPage&&<>
        <div className="flex flex-wrap gap-3"><button className="btn-primary" disabled={!canWrite||!ready||!tenantId} onClick={()=>open('createRoot',{kind:path==='/hot-wallets'?'hot':'hd'})}>New {path==='/hot-wallets'?'hot':'HD'} wallet</button><select aria-label="Balance asset" className="input max-w-xs" value={asset?.id??''} onChange={event=>setSelectedAsset(event.target.value)}>{assets.data?.items.filter(row=>row.enabled).map(row=><option key={row.id} value={row.id}>{row.symbol} · {row.kind==='native'?'Native':row.contract_address}</option>)}</select></div>
        {roots.data?.items.map(root=><Panel key={root.id} className="overflow-hidden"><div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 p-5"><div><h2 className="font-semibold">{root.label}</h2><p className="mt-1 text-xs text-slate-400">HD {root.id} · Tenant {root.tenant_id} · {root.kind} · {root.status}</p></div><button className="btn-secondary" disabled={!canWrite||!ready||root.status!=='active'} onClick={()=>open('derive',{rootId:root.id,tenantId:root.tenant_id,count:'1'})}>Add accounts</button></div>
          {accounts.data?.items.filter(row=>row.root_id===root.id&&(path!=='/hot-wallets'||row.is_hot||root.kind==='hot')).map(account=><div key={account.id} className="flex flex-wrap items-center justify-between gap-4 border-b border-white/5 p-5"><div><p className="font-medium">Child {account.account_index}</p><div className="mt-2 flex items-center gap-2"><code className="break-all text-xs text-slate-400">{account.address}</code><CopyButton value={account.address}/></div></div><div className="flex items-center gap-4">{asset&&<AtomicBalance networkId={networkId} tenantId={tenantId} account={account} asset={asset}/>}<button aria-label={`Receive Child ${account.account_index}`} className="btn-secondary" onClick={()=>setReceive(account)}><ArrowDownLeft size={16}/>Receive</button></div></div>)}
        </Panel>)}
        {roots.isSuccess&&!roots.data?.items.length&&<p className="py-10 text-center text-slate-400">No wallets in this network scope. Select a tenant to create one.</p>}
      </>}
      {enabled&&path==='/withdrawals'&&health.data?.withdrawalsEnabled===false&&<p className="text-sm text-amber-200">Receive-only mode: withdrawals are disabled for this network.</p>}
      {enabled&&path==='/withdrawals'&&<button className="btn-primary" disabled={!canWrite||!ready||!tenantId||health.data?.withdrawalsEnabled===false} onClick={()=>open('submit',{idempotencyKey:crypto.randomUUID()})}><ArrowUpRight size={16}/>New withdrawal</button>}
      {enabled&&resource&&<Panel className="p-3">{records.error?<InlineError message={records.error.message}/>:<Records rows={records.data?.items??[]}/>}</Panel>}
      {enabled&&path==='/independent-approvals'&&<div className="space-y-4">{reviews.error&&<InlineError message={reviews.error.message}/>}<p className="text-sm text-slate-400">Approval is bound to this network, asset, source, destination, amount and fee ceiling. The server continues automatically.</p>{pending.map(row=><Panel key={String(row.id)} className="p-5"><p className="font-mono text-sm">{String(row.id)} · Tenant {String(row.tenant_id)}</p><pre className="my-4 max-h-60 overflow-auto whitespace-pre-wrap break-all text-xs text-slate-400">{JSON.stringify(row.context,null,2)}</pre><p className="mb-3 text-xs">Expires {String(row.expires_at)}</p>{canApprove&&<div className="flex gap-3">{['approve','reject'].map(action=><button key={action} className="btn-secondary" onClick={()=>open('review',{id:String(row.id),tenantId:String(row.tenant_id),action,minutes:'15',deadline:String(row.expires_at)})}>{action==='approve'?'Approve':'Reject'}</button>)}</div>}</Panel>)}{!pending.length&&<p>No pending approvals.</p>}</div>}
      {enabled&&path==='/security'&&<><div className="flex flex-wrap gap-3"><button className="btn-secondary" disabled={!canWrite||!tenantId} onClick={()=>open('destination',{action:'request'})}>Register destination</button>{canApprove&&<><button className="btn-secondary" onClick={()=>open('token',{enabled:'false'})}>Register / enable token</button><button className="btn-secondary" disabled={!tenantId} onClick={()=>open('policy',{assetId:asset?.id??'',expectedVersion:'0',enabled:'true',frozen:'true'})}>Configure withdrawal policy</button></>}</div><Panel className="p-4"><h2 className="mb-3 font-semibold">Approved destinations</h2><Records rows={destinations.data?.items??[]}/>{canApprove&&destinations.data?.items.map(row=><div key={String(row.address)} className="mt-3 flex flex-wrap items-center gap-3 text-xs"><code>{String(row.address)}</code>{(row.status==='pending'?['approve']:row.status==='active'?['revoke']:['reactivate']).map(action=><button className="btn-secondary" key={action} onClick={()=>open('destination',{tenantId:String(row.tenant_id),destination:String(row.address),label:String(row.label),action})}>{action}</button>)}</div>)}</Panel></>}
      {enabled&&path==='/network'&&<><Panel className="p-5"><h2 className="mb-3 font-semibold">{network.name} configuration</h2><p className="mb-5 text-sm text-slate-400">Chain identity and RPC credentials are protected service configuration. Policy and token changes require the second administrator in Security.</p><Records rows={health.data?.workers??[]}/></Panel><Panel className="p-5"><h2 className="mb-3 font-semibold">Assets</h2><Records rows={(assets.data?.items??[]) as unknown as Row[]}/></Panel></>}
      {enabled&&path==='/webhooks'&&<><button className="btn-primary" disabled={!tenantId||!canWrite} onClick={()=>open('createWebhook')}>Add HTTPS endpoint</button>{!tenantId?<p>Select a tenant to manage endpoints.</p>:<Panel className="p-4"><Records rows={hooks.data?.items??[]}/></Panel>}</>}
      {result!=null&&!dialog&&<pre className="panel overflow-auto p-4 text-xs">{JSON.stringify(result,null,2)}</pre>}
    </main></div>
    <Modal open={!!dialog} title={`${network.name} · ${dialog}`} onClose={()=>{setDialog('');setResult(null);submit.reset();getEstimate.reset();}}>
      <form className="space-y-4" onSubmit={(event:FormEvent)=>{event.preventDefault();submit.mutate();}}>
        {dialog==='createRoot'&&field('label','Wallet label')}
        {dialog==='derive'&&<>{field('rootId','HD wallet ID')}{field('count','Number of accounts (1–50)','number')}</>}
        {dialog==='submit'&&<><Field label="Source child"><select className="input" required value={form.accountId??''} onChange={event=>{setForm({...form,accountId:event.target.value});setEstimate(null);}}><option value="">Select account</option>{accounts.data?.items.map(row=><option key={row.id} value={row.id}>Child {row.account_index} · {row.root_id.slice(0,8)} · {row.address}</option>)}</select></Field><Field label="Asset"><select className="input" value={asset?.id??''} onChange={event=>{setSelectedAsset(event.target.value);setEstimate(null);}}>{assets.data?.items.filter(row=>row.enabled).map(row=><option key={row.id} value={row.id}>{row.symbol} · {row.contract_address??'Native'}</option>)}</select></Field>{field('to','Approved recipient address')}{field('amount',`Amount (${asset?.symbol??network.symbol})`)}{field('idempotencyKey','Idempotency key (preserve for retries)')}<button type="button" className="btn-secondary" disabled={getEstimate.isPending} onClick={()=>getEstimate.mutate()}>Estimate gas and balance</button>{estimate!=null&&<pre className="overflow-auto rounded-xl bg-black/20 p-3 text-xs">{JSON.stringify(estimate,null,2)}</pre>}{getEstimate.error&&<InlineError message={getEstimate.error.message}/>}<p className="text-xs text-amber-200">Submitting creates a real {network.name} withdrawal request for independent approval.</p></>}
        {dialog==='review'&&<>{field('minutes','Approval validity in minutes (maximum 15)','number')}{field('totp','Fresh Authenticator code')}</>}
        {dialog==='token'&&<>{field('contract','Token contract address')}{field('symbol','Display symbol')}{field('decimals','Verified decimals','number')}{field('enabled','Enable token: true / false')}{field('totp','Fresh Authenticator code')}</>}
        {dialog==='policy'&&<>{['assetId','maxAmountAtomic','dailyLimitAtomic','maxFeeAtomic','expectedVersion','enabled','frozen','totp'].map(key=>field(key,({assetId:'Asset ID',maxAmountAtomic:'Maximum per withdrawal (atomic units)',dailyLimitAtomic:'Daily limit (atomic units)',maxFeeAtomic:`Maximum gas fee (${network.symbol} wei)`,expectedVersion:'Current policy version',enabled:'Enabled: true / false',frozen:'Frozen: true / false',totp:'Fresh Authenticator code'} as Record<string,string>)[key]))}<p className="text-xs text-amber-200">Changing limits freezes the policy. Save again with its new version and frozen=false to unfreeze.</p></>}
        {dialog==='destination'&&<>{field('destination','Destination address')}{field('label','Destination label')}{field('totp','Fresh Authenticator code')}<p className="text-xs text-slate-400">Action: {form.action}. A different administrator must approve a new destination.</p></>}
        {dialog==='createWebhook'&&field('url','Public HTTPS webhook URL','url')}
        {submit.error&&<InlineError message={submit.error.message}/>}
        {result!=null?<><p role="status" className="text-emerald-300">Request accepted. Preserve the result for status checks.</p><pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(result,null,2)}</pre></>:<button className="btn-primary" disabled={submit.isPending||dialog==='submit'&&!estimate}>{submit.isPending?'Submitting...':dialog==='submit'?'Request withdrawal':dialog==='review'?form.action:'Save'}</button>}
      </form>
    </Modal>
    <Modal open={!!receive} title={`Receive ${asset?.symbol??network.symbol} on ${network.name}`} onClose={()=>setReceive(null)}>{receive&&<div className="space-y-4 text-center"><div className="mx-auto w-fit rounded-xl bg-white p-4"><QRCodeSVG value={receive.address} size={200}/></div><p className="text-sm">Child {receive.account_index} · HD {receive.root_id.slice(0,8)}</p><code className="block break-all text-xs">{receive.address}</code><CopyButton value={receive.address}/><p className="text-xs text-amber-200">Use {network.name} only. Other networks do not share this balance.</p></div>}</Modal>
  </div>;
}
