'use client';

import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { usePathname } from 'next/navigation';
import { QRCodeSVG } from 'qrcode.react';
import { ArrowUpRight, RefreshCw } from 'lucide-react';
import { api } from '@/lib/api';
import type { SessionResponse } from '@/lib/types';
import { Field, InlineError, Modal, Panel } from './ui';
import { CopyButton } from './copy-button';
import { PageHeader } from './page-header';
import { EvmOperations, isEvmOperations } from './evm-operations';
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
export function EvmDashboard({networkId,onNetworkChange,session,onLogout,children}:{networkId:string;onNetworkChange:(value:string)=>void;session:SessionResponse;onLogout:()=>void;children:ReactNode}) {
  const path=usePathname(),cache=useQueryClient(),network=evmNetworks.find(row=>row.id===networkId)!;
  const [tenantId,setTenantId]=useState(''),[selectedAsset,setSelectedAsset]=useState(''),[dialog,setDialog]=useState(''),[receive,setReceive]=useState<Account|null>(null),[result,setResult]=useState<unknown>(null),[estimate,setEstimate]=useState<unknown>(null);
  const [form,setForm]=useState<Record<string,string>>({});
  useEffect(()=>{setDialog('');setResult(null);setEstimate(null);setReceive(null);},[path]);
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
    if(dialog==='tagHot')input={tenantId,accountId:form.accountId,enabled:true};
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
  const rowsView=(rows:Row[],kind:string,loading=false,error:string|null=null)=><EvmRecords rows={rows} resource={kind} roots={roots.data?.items} accounts={accounts.data?.items} assets={assets.data?.items} loading={loading} error={error}/>;
  const tenantControl=<Field label="Tenant"><select aria-label="Tenant" className="input min-w-[180px] !py-2" value={tenantId} onChange={event=>{setTenantId(event.target.value);}}><option value="">All tenants</option>{tenants.data?.items.map(tenant=><option key={tenant.id} value={String(tenant.id)}>{tenant.displayName} / #{tenant.id}</option>)}</select></Field>;
  return <EvmShell path={path} networkName={network.name} symbol={network.symbol} networkPicker={<NetworkPicker value={networkId} onChange={onNetworkChange}/>} pending={pending.length} connected={enabled} displayName={session.user.displayName} onLogout={onLogout}>
      {isEvmOperations(path)?<EvmOperations path={path} networkId={networkId} networkName={network.name} symbol={network.symbol} tenantId={tenantId} tenantFilter={tenantControl} roots={roots.data?.items??[]} accounts={accounts.data?.items??[]} assets={assets.data?.items??[]} asset={asset} health={health.data} loading={health.isLoading||roots.isLoading||accounts.isLoading} ready={ready} canWrite={canWrite} onAsset={setSelectedAsset} onOpen={open} onReceive={setReceive} onRetry={()=>void refresh()}/>:<PageHeader title={links.find(([href])=>href===path)?.[1]??'Network workspace'} subtitle={`${network.name} / ${network.symbol} / Chain ${network.chainId}`} actions={<>{tenantControl}<button className="btn-secondary !p-3" aria-label="Refresh network" onClick={()=>void refresh()}><RefreshCw size={17}/></button></>}/>}
      {health.error&&<InlineError message={health.error.message} onRetry={()=>void health.refetch()}/>}
      {enabled&&[assets.error,roots.error,accounts.error].filter(Boolean).map((error,index)=><InlineError key={index} message={(error as Error).message}/>)}
      {tenants.error&&<InlineError message={tenants.error.message}/>}
      {enabled&&!ready&&<div className="rounded-xl border border-amber-400/20 bg-amber-400/5 p-4 text-sm text-amber-200">Network connected. Execution remains disabled until the required services are healthy and activation is enabled.</div>}
      {['/api-credentials','/settings'].includes(path)?<><p className="text-xs text-slate-400">Shared platform settings apply to authenticated users and credentials across networks.</p>{children}</>:null}
      {enabled&&path==='/withdrawals'&&health.data?.withdrawalsEnabled===false&&<p className="text-sm text-amber-200">Receive-only mode: withdrawals are disabled for this network.</p>}
      {enabled&&path==='/withdrawals'&&<button className="btn-primary" disabled={!canWrite||!ready||!tenantId||health.data?.withdrawalsEnabled===false} onClick={()=>open('submit',{idempotencyKey:crypto.randomUUID()})}><ArrowUpRight size={16}/>New withdrawal</button>}
      {enabled&&resource&&rowsView(records.data?.items??[],resource,records.isLoading,records.error?.message??null)}
      {enabled&&path==='/independent-approvals'&&<div className="space-y-4">{reviews.error&&<InlineError message={reviews.error.message}/>}<p className="text-sm text-slate-400">Approval is bound to this network, asset, source, destination, amount and fee ceiling. The server continues automatically.</p>{pending.map(row=><Panel key={String(row.id)} className="p-5"><ReviewSummary row={row} roots={roots.data?.items??[]} assets={assets.data?.items??[]} symbol={network.symbol}/>{canApprove&&<div className="flex gap-3">{['approve','reject'].map(action=><button key={action} className="btn-secondary" onClick={()=>open('review',{id:String(row.id),tenantId:String(row.tenant_id),action,minutes:'15',deadline:String(row.expires_at)})}>{action==='approve'?'Approve':'Reject'}</button>)}</div>}</Panel>)}{!pending.length&&<p>No pending approvals.</p>}</div>}
      {enabled&&path==='/security'&&<><div className="flex flex-wrap gap-3"><button className="btn-secondary" disabled={!canWrite||!tenantId} onClick={()=>open('destination',{action:'request'})}>Register destination</button>{canApprove&&<><button className="btn-secondary" onClick={()=>open('token',{enabled:'false'})}>Register / enable token</button><button className="btn-secondary" disabled={!tenantId} onClick={()=>open('policy',{assetId:asset?.id??'',expectedVersion:'0',enabled:'true',frozen:'true'})}>Configure withdrawal policy</button></>}</div><Panel className="p-4"><h2 className="mb-3 font-semibold">Approved destinations</h2>{rowsView(destinations.data?.items??[],'destinations')}{canApprove&&destinations.data?.items.map(row=><div key={String(row.address)} className="mt-3 flex flex-wrap items-center gap-3 text-xs"><code>{String(row.address)}</code>{(row.status==='pending'?['approve']:row.status==='active'?['revoke']:['reactivate']).map(action=><button className="btn-secondary" key={action} onClick={()=>open('destination',{tenantId:String(row.tenant_id),destination:String(row.address),label:String(row.label),action})}>{action}</button>)}</div>)}</Panel></>}
      {enabled&&path==='/network'&&<><Panel className="p-5"><h2 className="mb-3 font-semibold">{network.name} configuration</h2><p className="mb-5 text-sm text-slate-400">Chain identity and RPC credentials are protected service configuration. Policy and token changes require the second administrator in Security.</p>{rowsView(health.data?.workers??[],'workers')}</Panel><Panel className="p-5"><h2 className="mb-3 font-semibold">Assets</h2>{rowsView((assets.data?.items??[]) as unknown as Row[],'assets')}</Panel></>}
      {enabled&&path==='/webhooks'&&<><button className="btn-primary" disabled={!tenantId||!canWrite} onClick={()=>open('createWebhook')}>Add HTTPS endpoint</button>{!tenantId?<p>Select a tenant to manage endpoints.</p>:<Panel className="p-4">{rowsView(hooks.data?.items??[],'webhooks')}</Panel>}</>}
      {result!=null&&!dialog&&<OperationResult value={result}/>}
    <Modal open={!!dialog} title={({createRoot:'Create wallet',derive:'Add child accounts',submit:'Request withdrawal',review:'Independent approval',token:'Register token',policy:'Withdrawal policy',destination:'Withdrawal destination',createWebhook:'Add webhook',tagHot:'Register hot wallet'} as Record<string,string>)[dialog]??'Wallet operation'} onClose={()=>{setDialog('');setResult(null);submit.reset();getEstimate.reset();}}>
      <form className="space-y-4" onSubmit={(event:FormEvent)=>{event.preventDefault();submit.mutate();}}>
        {dialog==='createRoot'&&field('label','Wallet label')}
        {dialog==='tagHot'&&<Field label="Existing child account"><select className="input" required value={form.accountId??''} onChange={event=>setForm({...form,accountId:event.target.value})}><option value="">Select account</option>{accounts.data?.items.filter(row=>row.tenant_id===tenantId&&row.status==='active'&&!row.is_hot&&!roots.data?.items.some(root=>root.id===row.root_id&&root.kind==='hot')).map(row=><option key={row.id} value={row.id}>{roots.data?.items.find(root=>root.id===row.root_id)?.label} / Child {row.account_index} / {row.address}</option>)}</select></Field>}
        {dialog==='derive'&&<><Field label="HD wallet"><select aria-label="HD wallet" className="input" required value={form.rootId??''} onChange={event=>{const root=roots.data?.items.find(row=>row.id===event.target.value);setForm({...form,rootId:event.target.value,tenantId:root?.tenant_id??tenantId});}}><option value="">Select HD wallet</option>{roots.data?.items.filter(row=>row.status==='active').map(root=><option key={root.id} value={root.id}>{root.label} / Tenant #{root.tenant_id}</option>)}</select></Field>{field('count','Number of accounts (1-50)','number')}</>}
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
