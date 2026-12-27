'use client';
import {networkApi,isTron,isTon} from './network-protocol';

import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { usePathname } from 'next/navigation';
import { QRCodeSVG } from 'qrcode.react';
import { RefreshCw } from 'lucide-react';
import { api } from '@/lib/api';
import type { SessionResponse } from '@/lib/types';
import { Field, InlineError, Modal, Panel } from './ui';
import { CopyButton } from './copy-button';
import { PageHeader } from './page-header';
import { EvmOperations, isEvmOperations } from './evm-operations';
import { EvmChain, isEvmChain } from './evm-chain';
import { EvmSecurity } from './evm-security';
import { EvmPlatform, EvmPolicyFields, isEvmPlatform, policyAtomic } from './evm-platform';
import { EvmTokenImport } from './evm-tokens';
import { EvmShell, EvmRecords, evmNavigation, OperationResult, EstimateSummary } from './evm-presentation';

export const evmNetworks = [
  {id:'ton-mainnet',name:'TON',symbol:'GRAM',chainId:'-239'},
  {id:'polygon-mainnet',name:'Polygon',symbol:'POL',chainId:'137'},
  {id:'tron-mainnet',name:'TRON',symbol:'TRX',chainId:'Mainnet'},
  {id:'ethereum-mainnet',name:'Ethereum',symbol:'ETH',chainId:'1'},
  {id:'bsc-mainnet',name:'BNB Smart Chain',symbol:'BNB',chainId:'56'}
];
export function NetworkPicker({value,onChange}:{value:string;onChange:(value:string)=>void}) {
  return <select aria-label="Active network" className="input !h-11 !w-[min(15rem,65vw)] !max-w-none shrink-0 !py-2" value={value} onChange={event=>onChange(event.target.value)}>
    <option value="solana">Solana (current cluster)</option>
    {evmNetworks.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}
  </select>;
}
type Row=Record<string,unknown>;
type Root={id:string;tenant_id:string;label:string;kind:string;status:string;next_index:string};
type Account={id:string;tenant_id:string;root_id:string;account_index:string;address:string;status:string;is_hot:boolean};
type Asset={id:string;symbol:string;decimals:number;kind:string;contract_address:string|null;enabled:boolean};
type Health={ready:boolean;executionReady:boolean;withdrawalsEnabled?:boolean;policyMode?:string;workers:Row[]};
const links=evmNavigation.flatMap(group=>group.items.map(([href,label])=>[href,label]));
export function EvmDashboard({networkId,onNetworkChange,session,onLogout,children}:{networkId:string;onNetworkChange:(value:string)=>void;session:SessionResponse;onLogout:()=>void;children:ReactNode}) {
  const path=usePathname(),cache=useQueryClient(),network=evmNetworks.find(row=>row.id===networkId)!;
  const [tenantId,setTenantId]=useState(''),[selectedAsset,setSelectedAsset]=useState(''),[dialog,setDialog]=useState(''),[receive,setReceive]=useState<Account|null>(null),[result,setResult]=useState<unknown>(null),[estimate,setEstimate]=useState<unknown>(null);
  const [form,setForm]=useState<Record<string,string>>({});
  const [tokenContract,setTokenContract]=useState<string|null>(null);
  useEffect(()=>{setDialog('');setResult(null);setEstimate(null);setReceive(null);setTokenContract(null);},[path,networkId]);
  const tenants=useQuery({queryKey:['evm-tenants'],queryFn:()=>api.get<{items:{id:string|number;displayName:string;tenantCode:string}[]}>('/tenants',{limit:200})});
  const query=<T,>(operation:string,input:Row={})=>api.post<T>(`${networkApi(networkId)}/query`,{operation,input:{tenantId:tenantId||null,...input}});
  const health=useQuery({queryKey:['evm',networkId,'health'],queryFn:()=>query<Health>('health'),retry:false,refetchInterval:15000});
  const enabled=health.isSuccess;
  const assets=useQuery({queryKey:['evm',networkId,'assets'],queryFn:()=>query<{items:Asset[]}>('assets'),enabled});
  const roots=useQuery({queryKey:['evm',networkId,tenantId,'roots'],queryFn:()=>query<{items:Root[]}>('roots'),enabled,refetchInterval:10000});
  const accounts=useQuery({queryKey:['evm',networkId,tenantId,'accounts'],queryFn:()=>query<{items:Account[]}>('accounts'),enabled,refetchInterval:10000});
  const resource=({'/deposits':'deposits','/withdrawals':'withdrawals','/transactions':'transactions','/activity':'activity','/security':'policies'} as Record<string,string>)[path];
  const records=useQuery({queryKey:['evm',networkId,tenantId,resource],queryFn:()=>query<{items:Row[]}>('list',{resource,tenantId:resource==='policies'?null:tenantId||null}),enabled:enabled&&Boolean(resource),refetchInterval:5000});
  const destinations=useQuery({queryKey:['evm',networkId,tenantId,'destinations'],queryFn:()=>query<{items:Row[]}>('list',{resource:'destinations'}),enabled:enabled&&path==='/security',refetchInterval:10000});
  const hooks=useQuery({queryKey:['evm',networkId,tenantId,'webhooks'],queryFn:()=>query<{items:Row[]}>('webhooks'),enabled:enabled&&!!tenantId&&path==='/webhooks'});
  const reviews=useQuery({queryKey:['evm',networkId,'reviews'],queryFn:()=>api.get<{items:Row[];canApprove:boolean}>(`${networkApi(networkId,true)}/requests`),enabled,refetchInterval:5000,retry:false,staleTime:0,gcTime:0,refetchOnMount:"always"});
  const asset=assets.data?.items.find(row=>row.id===selectedAsset)??assets.data?.items.find(row=>row.kind==='native');
  const canWrite=['admin','operator'].includes(session.user.role),canApprove=reviews.data?.canApprove===true&&!reviews.isFetching;
  const ready=health.data?.executionReady===true;
  const refresh=()=>cache.invalidateQueries({queryKey:['evm',networkId]});
  const open=(name:string,defaults:Record<string,string>={})=>{setDialog(name);setForm(defaults);setEstimate(null);setResult(null);};
  const submit=useMutation({mutationFn:async()=>{
    let input:Row={tenantId,...form},operation=dialog;
    if(dialog==='tagHot')input={tenantId,accountId:form.accountId,enabled:true};
    if(dialog==='derive')input={tenantId:form.tenantId||tenantId,rootId:form.rootId,count:Number(form.count)};
    if(dialog==='policy'){const selected=assets.data?.items.find(row=>row.id===form.assetId),native=assets.data?.items.find(row=>row.kind==='native');if(!selected||!native)throw Error('Select an available asset.');input={tenantId:form.tenantId||tenantId,assetId:form.assetId,maxAmountAtomic:policyAtomic(form.maxAmount,selected.decimals),dailyLimitAtomic:policyAtomic(form.dailyLimit,selected.decimals),maxFeeAtomic:policyAtomic(form.maxFee,native.decimals),expectedVersion:Number(form.expectedVersion),enabled:form.enabled==='true',frozen:form.frozen!=='false',totp:form.totp};}
    if(['policy','destination'].includes(dialog))return api.post(`${networkApi(networkId,true)}/${dialog}`,input);
    if(dialog==='submit') {if(!estimate)throw Error('Estimate the exact transfer before submitting.'); input={tenantId,accountId:form.accountId,assetId:asset?.id,to:form.to,amount:form.amount,idempotencyKey:form.idempotencyKey};}
    if(dialog==='createRoot')input={tenantId,label:form.label,kind:form.kind??'hd'};
    return api.post(`${networkApi(networkId)}/execute`,{operation,input});
  },onSuccess:value=>{setResult(value);void refresh();}});
  const getEstimate=useMutation({mutationFn:()=>query('estimate',{accountId:form.accountId,assetId:asset?.id,to:form.to,amount:form.amount}),onSuccess:setEstimate});
  const field=(key:string,label:string,type='text')=><Field key={key} label={label}><input className="input" type={type} required value={form[key]??''} onChange={event=>{setForm({...form,[key]:event.target.value});setEstimate(null);}}/></Field>;
  const pending=reviews.data?.items.filter(row=>row.status==='pending'&&Date.parse(String(row.expires_at))>Date.now())??[];
  const rowsView=(rows:Row[],kind:string,loading=false,error:string|null=null)=><EvmRecords rows={rows} resource={kind} roots={roots.data?.items} accounts={accounts.data?.items} assets={assets.data?.items} loading={loading} error={error}/>;
  const tenantControl=<Field label="Tenant"><select aria-label="Tenant" className="input min-w-[180px] !py-2" value={tenantId} onChange={event=>{setTenantId(event.target.value);}}><option value="">All tenants</option>{tenants.data?.items.map(tenant=><option key={tenant.id} value={String(tenant.id)}>{tenant.displayName} / #{tenant.id}</option>)}</select></Field>;
  return <EvmShell path={path} networkName={network.name} symbol={network.symbol} networkPicker={<NetworkPicker value={networkId} onChange={onNetworkChange}/>} pending={pending.length} connected={enabled} displayName={session.user.displayName} onLogout={onLogout}>
      {isEvmOperations(path)?<EvmOperations path={path} networkId={networkId} networkName={network.name} symbol={network.symbol} tenantId={tenantId} tenantFilter={tenantControl} roots={roots.data?.items??[]} accounts={accounts.data?.items??[]} assets={assets.data?.items??[]} asset={asset} health={health.data} loading={health.isLoading||roots.isLoading||accounts.isLoading} ready={ready} canWrite={canWrite} onAsset={setSelectedAsset} onOpen={open} onReceive={setReceive} onRetry={()=>void refresh()}/>:isEvmChain(path)?<EvmChain key={path} path={path} networkId={networkId} networkName={network.name} symbol={network.symbol} tenantId={tenantId} tenantFilter={tenantControl} rows={records.data?.items??[]} loading={health.isLoading||records.isLoading} error={records.error?.message??null} enabled={enabled} roots={roots.data?.items??[]} accounts={accounts.data?.items??[]} assets={assets.data?.items??[]} reviews={reviews.data?.items??[]} reviewsLoading={reviews.isLoading} reviewsError={reviews.error?.message??null} canApprove={canApprove} canWrite={canWrite} ready={ready} withdrawalsEnabled={health.data?.withdrawalsEnabled} onOpen={open} onRetry={()=>void refresh()}/>:isEvmPlatform(path)||['/api-credentials','/settings'].includes(path)?null:<PageHeader title={links.find(([href])=>href===path)?.[1]??'Network workspace'} subtitle={`${network.name} / ${network.symbol} / ${isTron(networkId)?'Mainnet':'Chain '+network.chainId}`} actions={<>{tenantControl}<button className="btn-secondary !p-3" aria-label="Refresh network" onClick={()=>void refresh()}><RefreshCw size={17}/></button></>}/>}
      {path==='/security'?(health.isLoading?<Panel className="min-h-[28rem] p-5" ><p role="status">Loading network security...</p></Panel>:<EvmSecurity key={networkId} networkId={networkId} networkName={network.name} symbol={network.symbol} policyMode={health.data?.policyMode??'per-asset'} tenantId={tenantId} onTenant={setTenantId} assets={assets.data?.items??[]} policies={records.data?.items??[]} destinations={destinations.data?.items??[]} roots={roots.data?.items??[]} accounts={accounts.data?.items??[]} reviews={reviews.data?.items??[]} canApprove={reviews.data?.canApprove===true&&!reviews.isError} canWrite={canWrite&&enabled} loading={health.isLoading||records.isLoading} error={records.error?.message??destinations.error?.message??null} reviewError={reviews.error?.message??null} onRefresh={()=>void refresh()}/>):isEvmPlatform(path)&&<EvmPlatform networkId={networkId} key={networkId+path} path={path} networkName={network.name} symbol={network.symbol} chainId={network.chainId} tenantId={tenantId} tenantFilter={tenantControl} assets={assets.data?.items??[]} policies={records.data?.items??[]} destinations={destinations.data?.items??[]} hooks={hooks.data?.items??[]} workers={health.data?.workers??[]} canApprove={canApprove} canWrite={canWrite} withdrawalsEnabled={health.data?.withdrawalsEnabled} loading={health.isLoading||records.isLoading||hooks.isLoading} error={records.error?.message??hooks.error?.message??null} reviewError={reviews.error?.message??null} onRetry={()=>void refresh()} onImport={contract=>setTokenContract(contract??'')} onOpen={open}/>}
      {health.error&&<InlineError message={health.error.message} onRetry={()=>void health.refetch()}/>}
      {enabled&&[assets.error,roots.error,accounts.error].filter(Boolean).map((error,index)=><InlineError key={index} message={(error as Error).message}/>)}
      {tenants.error&&<InlineError message={tenants.error.message}/>}
      {enabled&&!ready&&<div className="rounded-xl border border-amber-400/20 bg-amber-400/5 p-4 text-sm text-amber-200">Execution is not ready. {health.data?.workers.filter(row=>row.status==='error').map(row=>String(row.name)+': '+String(row.last_error??'Unavailable')).join('; ')||'Check worker readiness and network activation in Network Status.'}</div>}
      {['/api-credentials','/settings'].includes(path)?<><p className="text-xs text-slate-400">Shared platform settings apply to authenticated users and credentials across networks.</p>{children}</>:null}
      {enabled&&resource&&!isEvmChain(path)&&!isEvmPlatform(path)&&rowsView(records.data?.items??[],resource,records.isLoading,records.error?.message??null)}
      {result!=null&&!dialog&&<OperationResult value={result}/>}
    {tokenContract!==null&&reviews.data?.canApprove===true&&!reviews.isError&&<EvmTokenImport key={networkId+':'+tokenContract} networkId={networkId} networkName={network.name} initialContract={tokenContract} onClose={()=>setTokenContract(null)} onSaved={()=>void refresh()}/>}
    <Modal open={!!dialog} title={({createRoot:'Create wallet',derive:'Add child accounts',submit:'Request withdrawal',token:'Register token',policy:'Withdrawal policy',destination:'Withdrawal destination',createWebhook:'Add webhook',tagHot:'Register hot wallet'} as Record<string,string>)[dialog]??'Wallet operation'} onClose={()=>{setDialog('');setResult(null);submit.reset();getEstimate.reset();}}>
      <form className="space-y-4" onSubmit={(event:FormEvent)=>{event.preventDefault();submit.mutate();}}>
        {dialog==='createRoot'&&field('label','Wallet label')}
        {dialog==='tagHot'&&<Field label="Existing child account"><select className="input" required value={form.accountId??''} onChange={event=>setForm({...form,accountId:event.target.value})}><option value="">Select account</option>{accounts.data?.items.filter(row=>row.tenant_id===tenantId&&row.status==='active'&&!row.is_hot&&!roots.data?.items.some(root=>root.id===row.root_id&&root.kind==='hot')).map(row=><option key={row.id} value={row.id}>{roots.data?.items.find(root=>root.id===row.root_id)?.label} / Child {row.account_index} / {row.address}</option>)}</select></Field>}
        {dialog==='derive'&&<><Field label="HD wallet"><select aria-label="HD wallet" className="input" required value={form.rootId??''} onChange={event=>{const root=roots.data?.items.find(row=>row.id===event.target.value);setForm({...form,rootId:event.target.value,tenantId:root?.tenant_id??tenantId});}}><option value="">Select HD wallet</option>{roots.data?.items.filter(row=>row.status==='active').map(root=><option key={root.id} value={root.id}>{root.label} / Tenant #{root.tenant_id}</option>)}</select></Field>{field('count','Number of accounts (1-50)','number')}</>}
        {dialog==='submit'&&<><Field label="Source child"><select className="input" required value={form.accountId??''} onChange={event=>{setForm({...form,accountId:event.target.value});setEstimate(null);}}><option value="">Select account</option>{accounts.data?.items.map(row=><option key={row.id} value={row.id}>Child {row.account_index} · {row.root_id.slice(0,8)} · {row.address}</option>)}</select></Field><Field label="Asset"><select className="input" value={asset?.id??''} onChange={event=>{setSelectedAsset(event.target.value);setEstimate(null);}}>{assets.data?.items.filter(row=>row.enabled).map(row=><option key={row.id} value={row.id}>{row.symbol} · {row.contract_address??'Native'}</option>)}</select></Field>{field('to','Approved recipient address')}{field('amount',`Amount (${asset?.symbol??network.symbol})`)}{field('idempotencyKey','Idempotency key (preserve for retries)')}<button type="button" className="btn-secondary" disabled={getEstimate.isPending} onClick={()=>getEstimate.mutate()}>{isTon(networkId)?'Estimate network fee and balance':isTron(networkId)?'Estimate resources and balance':'Estimate gas and balance'}</button>{estimate!=null&&<EstimateSummary value={estimate} symbol={network.symbol} networkId={networkId}/>}{getEstimate.error&&<InlineError message={getEstimate.error.message}/>}<p className="text-xs text-amber-200">Submitting creates a real {network.name} withdrawal request for independent approval.</p></>}
        {dialog==='policy'&&<EvmPolicyFields form={form} setForm={setForm} assets={assets.data?.items??[]} policies={records.data?.items??[]} symbol={network.symbol}/>}
        {dialog==='destination'&&<>{field('destination','Destination address')}{field('label','Destination label')}{field('totp','Fresh Authenticator code')}<p className="text-xs text-slate-400">Action: {form.action}. A different administrator must approve a new destination.</p></>}
        {dialog==='createWebhook'&&field('url','Public HTTPS webhook URL','url')}
        {submit.error&&<InlineError message={submit.error.message}/>}
        {result!=null?<OperationResult value={result}/>:<button className="btn-primary" disabled={submit.isPending||dialog==='submit'&&!estimate}>{submit.isPending?'Submitting...':dialog==='submit'?'Request withdrawal':'Save'}</button>}
      </form>
    </Modal>
    <Modal open={!!receive} title={`Receive ${asset?.symbol??network.symbol} on ${network.name}`} onClose={()=>setReceive(null)}>{receive&&<div className="space-y-4 text-center"><div className="mx-auto w-fit rounded-xl bg-white p-4"><QRCodeSVG value={receive.address} size={200}/></div><p className="text-sm">Child {receive.account_index} · HD {receive.root_id.slice(0,8)}</p><code className="block break-all text-xs">{receive.address}</code><CopyButton value={receive.address}/><p className="text-xs text-amber-200">Use {network.name} only. Other networks do not share this balance.</p></div>}</Modal>
  </EvmShell>;
}
