'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { usePathname } from 'next/navigation';
import { QRCodeSVG } from 'qrcode.react';
import { ArrowDownLeft, ArrowUpRight, Layers, ShieldCheck, RefreshCw, Wallet, Plus, Search, GitBranch } from 'lucide-react';
import { api } from '@/lib/api';
import type { SessionResponse } from '@/lib/types';
import { Field, InlineError, Modal, Panel } from './ui';
import { CopyButton } from './copy-button';
import { PageHeader } from './page-header';
import { StatCard } from './stat-card';
import { StatusBadge } from './status-badge';
import { shortAddress } from '@/lib/format';
import { EvmShell, EvmRecords, evmNavigation, ReviewSummary, OperationResult, EstimateSummary } from './evm-presentation';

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
const links=evmNavigation.flatMap(group=>group.items.map(([href,label])=>[href,label]));
function AtomicBalance({networkId,tenantId,account,asset}:{networkId:string;tenantId:string;account:Account;asset:Asset}) {
  const result=useQuery({queryKey:['evm',networkId,tenantId,'balance',account.id,asset.id],queryFn:()=>api.post<{amount:string;symbol:string}>(`/evm/${networkId}/query`,{operation:'balance',input:{tenantId:account.tenant_id,accountId:account.id,assetId:asset.id}}),refetchInterval:15000,retry:false});
  return <span className="font-mono text-sm">{result.isLoading?'Loading...':result.error?'Unavailable':`${result.data?.amount} ${result.data?.symbol}`}</span>;
}
export function EvmDashboard({networkId,onNetworkChange,session,onLogout,children}:{networkId:string;onNetworkChange:(value:string)=>void;session:SessionResponse;onLogout:()=>void;children:ReactNode}) {
  const path=usePathname(),cache=useQueryClient(),network=evmNetworks.find(row=>row.id===networkId)!;
  const [tenantId,setTenantId]=useState(''),[selectedAsset,setSelectedAsset]=useState(''),[dialog,setDialog]=useState(''),[receive,setReceive]=useState<Account|null>(null),[result,setResult]=useState<unknown>(null),[estimate,setEstimate]=useState<unknown>(null);
  const [form,setForm]=useState<Record<string,string>>({});
  const [walletSearch,setWalletSearch]=useState(''),[rootFilter,setRootFilter]=useState('');
  const tenants=useQuery({queryKey:['evm-tenants'],queryFn:()=>api.get<{items:{id:string|number;displayName:string;tenantCode:string}[]}>('/tenants',{limit:200})});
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
  const visibleRoots=(roots.data?.items??[]).filter(root=>!rootFilter||root.id===rootFilter).filter(root=>!walletSearch||[root.label,root.id,...(accounts.data?.items.filter(account=>account.root_id===root.id).map(account=>account.address)??[])].some(value=>value.toLowerCase().includes(walletSearch.toLowerCase()))).filter(root=>path!=='/hot-wallets'||root.kind==='hot'||accounts.data?.items.some(account=>account.root_id===root.id&&account.is_hot));
  const rowsView=(rows:Row[],kind:string,loading=false,error:string|null=null)=><EvmRecords rows={rows} resource={kind} roots={roots.data?.items} accounts={accounts.data?.items} assets={assets.data?.items} loading={loading} error={error}/>;
  const walletName=(id:unknown)=>roots.data?.items.find(root=>root.id===id)?.label??'HD wallet';
  return <EvmShell path={path} networkName={network.name} symbol={network.symbol} networkPicker={<NetworkPicker value={networkId} onChange={onNetworkChange}/>} pending={pending.length} connected={enabled} displayName={session.user.displayName} onLogout={onLogout}>
      <PageHeader title={links.find(([href])=>href===path)?.[1]??'Network workspace'} subtitle={`${network.name} / ${network.symbol} / Chain ${network.chainId}`} actions={<><Field label="Tenant"><select aria-label="Tenant" className="input min-w-[180px] !py-2" value={tenantId} onChange={event=>{setTenantId(event.target.value);setRootFilter('');}}><option value="">All tenants</option>{tenants.data?.items.map(tenant=><option key={tenant.id} value={String(tenant.id)}>{tenant.displayName} / #{tenant.id}</option>)}</select></Field><button className="btn-secondary !p-3" aria-label="Refresh network" onClick={()=>void refresh()}><RefreshCw size={17}/></button></>}/>
      {health.error&&<InlineError message={health.error.message} onRetry={()=>void health.refetch()}/>}
      {enabled&&[assets.error,roots.error,accounts.error].filter(Boolean).map((error,index)=><InlineError key={index} message={(error as Error).message}/>)}
      {tenants.error&&<InlineError message={tenants.error.message}/>}
      {enabled&&!ready&&<div className="rounded-xl border border-amber-400/20 bg-amber-400/5 p-4 text-sm text-amber-200">Network connected. Execution remains disabled until the required services are healthy and activation is enabled.</div>}
      {['/api-credentials','/settings'].includes(path)?<><p className="text-xs text-slate-400">Shared platform settings apply to authenticated users and credentials across networks.</p>{children}</>:null}
      {enabled&&path==='/'&&<><div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"><StatCard label="HD wallets" value={roots.data?.items.length??'--'} icon={Layers} hint="Independent wallet roots"/><StatCard label="Child wallets" value={accounts.data?.items.length??'--'} icon={GitBranch} accent="violet" hint="Accounts in this network scope"/><StatCard label="Awaiting review" value={pending.length} icon={ShieldCheck} accent="amber" hint="Requests requiring independent approval"/><StatCard label="Transfer mode" value={health.data?.withdrawalsEnabled===false?'Receive only':ready?'Enabled':'Not ready'} icon={Wallet} accent="emerald" hint={network.name}/></div><div className="space-y-3"><h2 className="text-base font-semibold text-slate-200">Service health</h2>{rowsView(health.data?.workers??[],'workers')}</div></>}
      {enabled&&walletPage&&<>
        <div className="panel flex flex-wrap items-end gap-3 p-4"><div className="relative min-w-[180px] flex-1"><Search size={16} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-slate-500"/><input aria-label="Search wallets" placeholder="Search wallet name or address..." className="input ps-10" value={walletSearch} onChange={event=>setWalletSearch(event.target.value)}/></div><select aria-label="HD wallet filter" className="input w-full sm:max-w-[220px]" value={rootFilter} onChange={event=>setRootFilter(event.target.value)}><option value="">All HD wallets</option>{roots.data?.items.map(root=><option key={root.id} value={root.id}>{root.label}</option>)}</select><select aria-label="Balance asset" className="input w-full sm:max-w-[160px]" value={asset?.id??''} onChange={event=>setSelectedAsset(event.target.value)}>{assets.data?.items.filter(row=>row.enabled).map(row=><option key={row.id} value={row.id}>{row.symbol} / {row.kind==='native'?'Native':'Token'}</option>)}</select><button className="btn-primary" disabled={!canWrite||!ready||!tenantId} onClick={()=>open('createRoot',{kind:path==='/hot-wallets'?'hot':'hd'})}><Plus size={16}/>New {path==='/hot-wallets'?'hot':'HD'} wallet</button>{!tenantId&&<p className="w-full text-xs text-slate-400">Choose a tenant above to create a wallet.</p>}</div>
        {roots.isLoading&&<div className="skeleton h-44 rounded-2xl"/>}
        {visibleRoots.map(root=><Panel key={root.id} className="overflow-hidden"><div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.08] bg-white/[0.025] px-5 py-5"><div className="flex min-w-0 items-center gap-4"><span className="rounded-xl border border-cyan-400/15 bg-cyan-400/10 p-3 text-cyan-300"><Layers size={20}/></span><div className="min-w-0"><div className="flex flex-wrap items-center gap-3"><h2 className="text-base font-semibold text-white">{root.label}</h2><StatusBadge status={root.status}/></div><p className="mt-1.5 text-xs text-slate-400">Tenant #{root.tenant_id} / {root.kind==='hot'?'Hot wallet':'HD wallet'} / {accounts.data?.items.filter(account=>account.root_id===root.id).length??0} child wallets</p><details className="mt-2 text-xs text-slate-500"><summary className="cursor-pointer">Wallet identifier</summary><div className="mt-2 flex flex-wrap items-center gap-2"><code className="break-all">{root.id}</code><CopyButton value={root.id}/></div></details></div></div><button className="btn-secondary" disabled={!canWrite||!ready||root.status!=='active'} onClick={()=>open('derive',{rootId:root.id,tenantId:root.tenant_id,count:'1'})}><Plus size={16}/>Add accounts</button></div>
          {accounts.data?.items.filter(row=>row.root_id===root.id&&(path!=='/hot-wallets'||row.is_hot||root.kind==='hot')).map(account=><div key={account.id} className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.06] px-5 py-5 last:border-0"><div className="flex min-w-0 items-start gap-3"><span className="rounded-xl border border-white/10 bg-white/[0.03] p-2.5 text-slate-400"><GitBranch size={16}/></span><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><p className="text-sm font-semibold text-slate-100">Child {account.account_index}</p>{account.account_index==='0'&&<span className="chip border-cyan-400/20 bg-cyan-400/5 text-cyan-300">Primary account</span>}</div><div className="mt-2 flex flex-wrap items-center gap-2"><code className="mono text-xs text-slate-400" title={account.address}>{shortAddress(account.address,10)}</code><CopyButton value={account.address}/></div></div></div><div className="flex flex-wrap items-center gap-4"><div className="text-end"><p className="mb-1 text-[11px] uppercase tracking-wider text-slate-500">On-chain balance</p>{asset&&<AtomicBalance networkId={networkId} tenantId={tenantId} account={account} asset={asset}/>}</div><button aria-label={`Receive Child ${account.account_index}`} className="btn-secondary" onClick={()=>setReceive(account)}><ArrowDownLeft size={16}/>Receive</button></div></div>)}
          {!accounts.data?.items.some(account=>account.root_id===root.id)&&<div className="px-5 py-8 text-center text-sm text-slate-400">{root.status==='active'?'No child accounts yet. Use Add accounts to create the first one.':'Wallet setup is in progress.'}</div>}
        </Panel>)}
        {roots.isSuccess&&!visibleRoots.length&&<Panel className="px-6 py-12 text-center"><Wallet size={28} className="mx-auto mb-3 text-slate-500"/><p className="text-base font-medium text-slate-300">No matching wallets</p><p className="mt-2 text-sm text-slate-500">Choose a tenant, adjust your filters or create a new HD wallet.</p></Panel>}
      </>}
      {enabled&&path==='/withdrawals'&&health.data?.withdrawalsEnabled===false&&<p className="text-sm text-amber-200">Receive-only mode: withdrawals are disabled for this network.</p>}
      {enabled&&path==='/withdrawals'&&<button className="btn-primary" disabled={!canWrite||!ready||!tenantId||health.data?.withdrawalsEnabled===false} onClick={()=>open('submit',{idempotencyKey:crypto.randomUUID()})}><ArrowUpRight size={16}/>New withdrawal</button>}
      {enabled&&resource&&rowsView(records.data?.items??[],resource,records.isLoading,records.error?.message??null)}
      {enabled&&path==='/independent-approvals'&&<div className="space-y-4">{reviews.error&&<InlineError message={reviews.error.message}/>}<p className="text-sm text-slate-400">Approval is bound to this network, asset, source, destination, amount and fee ceiling. The server continues automatically.</p>{pending.map(row=><Panel key={String(row.id)} className="p-5"><ReviewSummary row={row} roots={roots.data?.items??[]} assets={assets.data?.items??[]} symbol={network.symbol}/>{canApprove&&<div className="flex gap-3">{['approve','reject'].map(action=><button key={action} className="btn-secondary" onClick={()=>open('review',{id:String(row.id),tenantId:String(row.tenant_id),action,minutes:'15',deadline:String(row.expires_at)})}>{action==='approve'?'Approve':'Reject'}</button>)}</div>}</Panel>)}{!pending.length&&<p>No pending approvals.</p>}</div>}
      {enabled&&path==='/security'&&<><div className="flex flex-wrap gap-3"><button className="btn-secondary" disabled={!canWrite||!tenantId} onClick={()=>open('destination',{action:'request'})}>Register destination</button>{canApprove&&<><button className="btn-secondary" onClick={()=>open('token',{enabled:'false'})}>Register / enable token</button><button className="btn-secondary" disabled={!tenantId} onClick={()=>open('policy',{assetId:asset?.id??'',expectedVersion:'0',enabled:'true',frozen:'true'})}>Configure withdrawal policy</button></>}</div><Panel className="p-4"><h2 className="mb-3 font-semibold">Approved destinations</h2>{rowsView(destinations.data?.items??[],'destinations')}{canApprove&&destinations.data?.items.map(row=><div key={String(row.address)} className="mt-3 flex flex-wrap items-center gap-3 text-xs"><code>{String(row.address)}</code>{(row.status==='pending'?['approve']:row.status==='active'?['revoke']:['reactivate']).map(action=><button className="btn-secondary" key={action} onClick={()=>open('destination',{tenantId:String(row.tenant_id),destination:String(row.address),label:String(row.label),action})}>{action}</button>)}</div>)}</Panel></>}
      {enabled&&path==='/network'&&<><Panel className="p-5"><h2 className="mb-3 font-semibold">{network.name} configuration</h2><p className="mb-5 text-sm text-slate-400">Chain identity and RPC credentials are protected service configuration. Policy and token changes require the second administrator in Security.</p>{rowsView(health.data?.workers??[],'workers')}</Panel><Panel className="p-5"><h2 className="mb-3 font-semibold">Assets</h2>{rowsView((assets.data?.items??[]) as unknown as Row[],'assets')}</Panel></>}
      {enabled&&path==='/webhooks'&&<><button className="btn-primary" disabled={!tenantId||!canWrite} onClick={()=>open('createWebhook')}>Add HTTPS endpoint</button>{!tenantId?<p>Select a tenant to manage endpoints.</p>:<Panel className="p-4">{rowsView(hooks.data?.items??[],'webhooks')}</Panel>}</>}
      {result!=null&&!dialog&&<OperationResult value={result}/>}
    <Modal open={!!dialog} title={({createRoot:'Create wallet',derive:'Add child accounts',submit:'Request withdrawal',review:'Independent approval',token:'Register token',policy:'Withdrawal policy',destination:'Withdrawal destination',createWebhook:'Add webhook'} as Record<string,string>)[dialog]??'Wallet operation'} onClose={()=>{setDialog('');setResult(null);submit.reset();getEstimate.reset();}}>
      <form className="space-y-4" onSubmit={(event:FormEvent)=>{event.preventDefault();submit.mutate();}}>
        {dialog==='createRoot'&&field('label','Wallet label')}
        {dialog==='derive'&&<><div className="panel-muted p-3 text-sm text-slate-200">{walletName(form.rootId)}</div>{field('count','Number of accounts (1-50)','number')}</>}
        {dialog==='submit'&&<><Field label="Source child"><select className="input" required value={form.accountId??''} onChange={event=>{setForm({...form,accountId:event.target.value});setEstimate(null);}}><option value="">Select account</option>{accounts.data?.items.map(row=><option key={row.id} value={row.id}>Child {row.account_index} · {row.root_id.slice(0,8)} · {row.address}</option>)}</select></Field><Field label="Asset"><select className="input" value={asset?.id??''} onChange={event=>{setSelectedAsset(event.target.value);setEstimate(null);}}>{assets.data?.items.filter(row=>row.enabled).map(row=><option key={row.id} value={row.id}>{row.symbol} · {row.contract_address??'Native'}</option>)}</select></Field>{field('to','Approved recipient address')}{field('amount',`Amount (${asset?.symbol??network.symbol})`)}{field('idempotencyKey','Idempotency key (preserve for retries)')}<button type="button" className="btn-secondary" disabled={getEstimate.isPending} onClick={()=>getEstimate.mutate()}>Estimate gas and balance</button>{estimate!=null&&<EstimateSummary value={estimate} symbol={network.symbol}/>}{getEstimate.error&&<InlineError message={getEstimate.error.message}/>}<p className="text-xs text-amber-200">Submitting creates a real {network.name} withdrawal request for independent approval.</p></>}
        {dialog==='review'&&<>{field('minutes','Approval validity in minutes (maximum 15)','number')}{field('totp','Fresh Authenticator code')}</>}
        {dialog==='token'&&<>{field('contract','Token contract address')}{field('symbol','Display symbol')}{field('decimals','Verified decimals','number')}{field('enabled','Enable token: true / false')}{field('totp','Fresh Authenticator code')}</>}
        {dialog==='policy'&&<>{['assetId','maxAmountAtomic','dailyLimitAtomic','maxFeeAtomic','expectedVersion','enabled','frozen','totp'].map(key=>field(key,({assetId:'Asset ID',maxAmountAtomic:'Maximum per withdrawal (atomic units)',dailyLimitAtomic:'Daily limit (atomic units)',maxFeeAtomic:`Maximum gas fee (${network.symbol} wei)`,expectedVersion:'Current policy version',enabled:'Enabled: true / false',frozen:'Frozen: true / false',totp:'Fresh Authenticator code'} as Record<string,string>)[key]))}<p className="text-xs text-amber-200">Changing limits freezes the policy. Save again with its new version and frozen=false to unfreeze.</p></>}
        {dialog==='destination'&&<>{field('destination','Destination address')}{field('label','Destination label')}{field('totp','Fresh Authenticator code')}<p className="text-xs text-slate-400">Action: {form.action}. A different administrator must approve a new destination.</p></>}
        {dialog==='createWebhook'&&field('url','Public HTTPS webhook URL','url')}
        {submit.error&&<InlineError message={submit.error.message}/>}
        {result!=null?<OperationResult value={result}/>:<button className="btn-primary" disabled={submit.isPending||dialog==='submit'&&!estimate}>{submit.isPending?'Submitting...':dialog==='submit'?'Request withdrawal':dialog==='review'?form.action:'Save'}</button>}
      </form>
    </Modal>
    <Modal open={!!receive} title={`Receive ${asset?.symbol??network.symbol} on ${network.name}`} onClose={()=>setReceive(null)}>{receive&&<div className="space-y-4 text-center"><div className="mx-auto w-fit rounded-xl bg-white p-4"><QRCodeSVG value={receive.address} size={200}/></div><p className="text-sm">Child {receive.account_index} · HD {receive.root_id.slice(0,8)}</p><code className="block break-all text-xs">{receive.address}</code><CopyButton value={receive.address}/><p className="text-xs text-amber-200">Use {network.name} only. Other networks do not share this balance.</p></div>}</Modal>
  </EvmShell>;
}
