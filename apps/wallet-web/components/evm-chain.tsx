'use client';
import {networkApi,addressShape,transactionShape,transactionUrl} from './network-protocol';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ExternalLink } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { formatDateTime, formatRelative, humanize, shortAddress } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { DataTable, type Column } from './data-table';
import { PageHeader } from './page-header';
import { StatusBadge } from './status-badge';
import { Field, InlineError, Panel } from './ui';
import { AddressCell, atomicDisplay, type EvmRow, type EvmAccount, type EvmRoot, type EvmAsset } from './evm-presentation';

export const isEvmChain=(path:string)=>['/deposits','/withdrawals','/independent-approvals','/transactions','/activity'].includes(path);
const text=(value:unknown)=>typeof value==='string'||typeof value==='number'?String(value):'';
const localDate=(date:Date)=>new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,19);
const contextOf=(row:EvmRow)=>(row.context&&typeof row.context==='object'?row.context:{}) as EvmRow;
const explorers:Record<string,string>={'bsc-mainnet':'https://bscscan.com','bsc-testnet':'https://testnet.bscscan.com','ethereum-mainnet':'https://etherscan.io','ethereum-sepolia':'https://sepolia.etherscan.io'};

function HashCell({value,networkId}:{value:unknown;networkId:string}) {
  const hash=text(value),url=transactionUrl(networkId,hash);
  return transactionShape(networkId,hash)?<span className="inline-flex items-center gap-1.5"><span className="mono whitespace-nowrap text-slate-200" title={hash}>{shortAddress(hash,8)}</span>{url&&<a href={url} target="_blank" rel="noopener noreferrer" aria-label="View transaction in explorer" className="text-cyan-400 hover:text-cyan-300"><ExternalLink size={12}/></a>}</span>:<span className="text-slate-500">--</span>;
}

type Props={path:string;networkId:string;networkName:string;symbol:string;tenantId:string;tenantFilter:ReactNode;rows:EvmRow[];loading:boolean;error?:string|null;enabled:boolean;roots:EvmRoot[];accounts:EvmAccount[];assets:EvmAsset[];reviews:EvmRow[];reviewsLoading:boolean;reviewsError?:string|null;canApprove:boolean;canWrite:boolean;ready:boolean;withdrawalsEnabled?:boolean;onOpen:(name:string,defaults?:Record<string,string>)=>void;onRetry:()=>void};

export function EvmChain(props:Props) {
  const {t}=useI18n();
  const cache=useQueryClient();
  const [status,setStatus]=useState('all'),[selected,setSelected]=useState<EvmRow|null>(null),[action,setAction]=useState<'approve'|'reject'>('approve');
  const [expiry,setExpiry]=useState(''),[totp,setTotp]=useState(''),[notice,setNotice]=useState('');
  const reviewing=props.path==='/independent-approvals',withdrawals=props.path==='/withdrawals';
  const history=useQuery({queryKey:['evm',props.networkId,props.tenantId,'chain-stage-history'],queryFn:()=>api.post<{items:EvmRow[]}>(`${networkApi(props.networkId)}/query`,{operation:'list',input:{tenantId:props.tenantId||null,resource:'history'}}),enabled:withdrawals&&props.enabled&&props.rows.length>0,refetchInterval:10000,retry:false});
  const native=props.assets.find(asset=>asset.kind==='native');
  const owned=(row:EvmRow)=>props.accounts.find(account=>account.id===(row.account_id??row.accountId));
  const rowAsset=(row:EvmRow)=>props.assets.find(asset=>asset.id===(row.asset_id??row.assetId));
  const amount=(row:EvmRow)=>{const asset=rowAsset(row);return asset?`${atomicDisplay(row.amount_atomic??row.amountAtomic,asset.decimals)} ${asset.symbol}`:'--';};
  const label=(row:EvmRow)=>{const account=owned(row);return account?`${props.roots.find(root=>root.id===account.root_id)?.label??'HD wallet'} / Child ${account.account_index}`:'';};
  const created=(row:EvmRow)=>text(row.created_at??row.createdAt);
  const network=()=> <span className="whitespace-nowrap text-slate-400">{props.networkId}</span>;
  const hash:Column<EvmRow>={key:'hash',header:'Transaction hash',render:row=><HashCell value={row.tx_hash??row.hash} networkId={props.networkId}/>};
  const wallet:Column<EvmRow>={key:'wallet',header:t('common.address'),render:row=><span title={label(row)}><AddressCell value={owned(row)?.address}/></span>};
  const value:Column<EvmRow>={key:'amount',header:t('common.amount'),render:row=><span className="mono whitespace-nowrap text-slate-100">{amount(row)}</span>};
  const block:Column<EvmRow>={key:'block',header:'Block',render:row=><span className="mono text-slate-500">{text(row.block_number)||'--'}</span>};
  const state:Column<EvmRow>={key:'status',header:t('common.status'),render:row=><StatusBadge status={text(row.status)}/>};
  const when:Column<EvmRow>={key:'created',header:t('common.created'),render:row=><span className="whitespace-nowrap text-[11px] text-slate-500">{formatDateTime(created(row))}</span>};
  const source:Column<EvmRow>={key:'from',header:'Source',render:row=><AddressCell value={owned(row)?.address}/>};
  const destination:Column<EvmRow>={key:'to',header:'Destination',render:row=><AddressCell value={row.to??row.destination}/>};
  const search:Column<EvmRow>={key:'search',header:'',className:'hidden',render:row=>[row.id,row.idempotencyKey,row.tx_hash,row.hash,row.counterparty,row.to,owned(row)?.address,label(row),amount(row),row.status,row.errorCode,row.error_code].map(text).join(' ')};
  const stage:Column<EvmRow>={key:'stage',header:'Signing stage',render:row=><div className="space-y-1"><StatusBadge status={text(row.status)}/>{text(row.errorCode??row.error_code)&&<p className="text-xs text-rose-300">{text(row.errorCode??row.error_code)}</p>}<details className="text-xs text-slate-400"><summary className="cursor-pointer">Stage history</summary>{history.isLoading?<p>Loading stages...</p>:history.error?<p role="alert">Stage history is unavailable.</p>:(history.data?.items??[]).filter(event=>event.withdrawal_id===row.id).length?(history.data?.items??[]).filter(event=>event.withdrawal_id===row.id).slice().reverse().map((event,index)=><p key={text(event.id)||index} className="mt-1 whitespace-nowrap">{formatDateTime(text(event.created_at))}: {humanize(text(event.status))}{event.error_code?` / ${text(event.error_code)}`:''}</p>):<p className="mt-1">No stages available in the latest 200 history records.</p>}</details></div>};
  let columns:Column<EvmRow>[];
  if(props.path==='/deposits')columns=[hash,wallet,{key:'counterparty',header:t('transactions.counterparty'),render:row=><AddressCell value={row.counterparty}/>},value,{key:'network',header:t('common.network'),render:network},block,state,when,search];
  else if(withdrawals)columns=[{key:'key',header:'Idempotency key',render:row=><span className="mono whitespace-nowrap text-slate-300" title={text(row.idempotencyKey)}>{shortAddress(text(row.idempotencyKey),10)}</span>},source,destination,value,hash,state,stage,when,search];
  else if(props.path==='/transactions')columns=[hash,{key:'direction',header:t('transactions.direction'),render:row=><span className={`chip whitespace-nowrap ${row.direction==='deposit'?'border-emerald-400/20 bg-emerald-400/10 text-emerald-300':'border-violet-400/20 bg-violet-400/10 text-violet-300'}`}>{humanize(text(row.direction))}</span>},{...wallet,header:t('common.wallet')},value,{key:'fee',header:t('transactions.fee'),render:row=><span className="mono whitespace-nowrap text-slate-500">{typeof row.fee_atomic==='string'?`${atomicDisplay(row.fee_atomic,18)} ${native?.symbol??props.symbol}`:'--'}</span>},block,state,when,search];
  else columns=[
    {key:'event',header:t('activity.event'),render:row=><span className="text-slate-200">{humanize(text(row.event))}</span>},
    {key:'tenant',header:t('activity.tenant'),render:row=><span className="mono text-slate-400">{text(row.tenant_id)||'Platform'}</span>},
    {key:'wallet',header:t('common.address'),render:row=>{const details=(row.details&&typeof row.details==='object'?row.details:{}) as EvmRow;const address=text(details.address??details.destination);const root=props.roots.find(item=>item.id===details.rootId);return addressShape(props.networkId,address)?<AddressCell value={address}/>:<span className="text-slate-400">{root?.label??'--'}</span>;}},
    {key:'network',header:t('common.network'),render:()=> <StatusBadge status="active" label={props.networkId}/>},
    {key:'actor',header:'Actor',render:row=><span className="text-slate-400">{text(row.actor)||'--'}</span>},
    {key:'created',header:t('common.created'),render:row=><span className="text-[11px] text-slate-500" title={formatDateTime(created(row))}>{formatRelative(created(row))}</span>},
    {key:'search',header:'',className:'hidden',render:row=>[row.event,row.actor,row.tenant_id].map(text).join(' ')}
  ];
  const statuses=Array.from(new Set(['all',...(withdrawals?['awaiting_authority','signing','signed','broadcast','completed','under_review','failed','rejected']:['detected','confirming','confirmed','credited','under_review','failed','rejected']),...props.rows.map(row=>text(row.status)).filter(Boolean)]));
  const rows=props.rows.filter(row=>status==='all'||row.status===status);
  const reviewAsset=(context:EvmRow)=>{
    const embedded=(context.asset&&typeof context.asset==='object'?context.asset:{}) as EvmRow;
    const asset=props.assets.find(item=>item.id===(context.assetId??embedded.id));
    if(asset)return asset;
    return typeof embedded.symbol==='string'&&typeof embedded.decimals==='number'&&Number.isInteger(embedded.decimals)&&embedded.decimals>=0&&embedded.decimals<=36?embedded:null;
  };
  const reviewReady=(row:EvmRow)=>{const context=contextOf(row);return context.networkId===props.networkId&&(['create','derive'].includes(text(context.operation))||context.operation==='sign'&&!!reviewAsset(context)&&typeof context.amountAtomic==='string'&&/^[1-9]\d*$/.test(context.amountAtomic)&&addressShape(props.networkId,text(context.from))&&addressShape(props.networkId,text(context.to)));};
  const mutation=useMutation({mutationFn:async()=>{
    if(!props.canApprove||!selected)throw Error('Only the designated second administrator may decide.');
    const context=contextOf(selected);
    if(context.networkId!==props.networkId)throw Error('Review network mismatch.');
    const input:EvmRow={id:text(selected.id),tenantId:text(selected.tenant_id),action,totp};
    if(action==='approve'){
      if(!reviewReady(selected))throw Error('Complete signing details are required before approval.');
      const deadline=Date.parse(expiry);
      if(!Number.isFinite(deadline)||deadline<Date.now()+30000||deadline>Date.now()+900000||deadline>Date.parse(text(selected.expires_at)))throw Error('Expiry must be 30 seconds to 15 minutes ahead and within the request deadline.');
      input.expiresAt=new Date(deadline).toISOString();
    }
    return api.post(`${networkApi(props.networkId,true)}/review`,input);
  },onSuccess:async()=>{setTotp('');setSelected(null);setNotice('Decision recorded. Approved operations continue automatically on the server. Check Withdrawals for progress.');await cache.invalidateQueries({queryKey:['evm',props.networkId]});}});
  function choose(row:EvmRow,decision:'approve'|'reject'){
    mutation.reset();setNotice('');setTotp('');setSelected(row);setAction(decision);
    setExpiry(localDate(new Date(Math.min(Date.now()+900000,Date.parse(text(row.expires_at))))));
  }
  function summary(row:EvmRow){
    const context=contextOf(row),asset=reviewAsset(context);
    const root=props.roots.find(item=>item.id===context.rootId);
    const operation=context.operation==='sign'?'Withdrawal':context.operation==='create'?'Create HD wallet':context.operation==='derive'?'Create child account':'Wallet operation';
    return <><div className="break-all text-sm text-slate-400">Tenant #{text(row.tenant_id)} | {props.networkName} | {operation}{context.accountIndex!=null?` / Child ${text(context.accountIndex)}`:''}{asset&&typeof context.amountAtomic==='string'?` | ${atomicDisplay(context.amountAtomic,Number(asset.decimals))} ${asset.symbol}`:''}</div><div className="break-all text-xs text-slate-400">{root&&<p>Wallet: {root.label}</p>}{context.from!=null&&<p>From: {text(context.from)}</p>}{context.to!=null&&<p>To: {text(context.to)}</p>}</div><p className="text-xs text-slate-400">Deadline: {formatDateTime(text(row.expires_at))}</p>{!reviewReady(row)&&<p className="text-xs text-amber-200">Complete signing details are unavailable. Approval is disabled.</p>}</>;
  }
  const titles:Record<string,string>={'/deposits':t('deposits.title'),'/withdrawals':t('withdrawals.title'),'/transactions':t('transactions.title'),'/activity':t('activity.title'),'/independent-approvals':'Independent approvals'};
  const subtitles:Record<string,string>={'/deposits':`${props.networkName} deposit observations and their confirmation lifecycle.`,'/withdrawals':t('withdrawals.subtitle'),'/transactions':t('transactions.subtitle'),'/activity':'Durable operational events for the selected network and tenant.','/independent-approvals':'Review signing requests with your existing dashboard account.'};
  const reviewRows=props.reviews.filter(row=>!props.tenantId||text(row.tenant_id)===props.tenantId);
  return <div className="space-y-6" data-testid={`evm-chain-${props.path.slice(1)}`}>
    <PageHeader title={titles[props.path]} subtitle={subtitles[props.path]} actions={<>{props.tenantFilter}{withdrawals&&<><Link className="btn-primary" href="/independent-approvals">Independent Authority review</Link>{props.canWrite&&<button className="btn-secondary" disabled={!props.ready||!props.tenantId||props.withdrawalsEnabled===false} onClick={()=>props.onOpen('submit',{idempotencyKey:crypto.randomUUID()})}>New withdrawal</button>}</>}</>}/>
    {withdrawals&&<><p className="text-sm text-slate-400">Awaiting authority means independent approval is pending. After approval, the server continues signing, broadcasting and confirmation automatically. Reconciliation required means the outcome must be recovered before another send.</p>{props.withdrawalsEnabled===false&&<p className="text-sm text-amber-200">Receive-only mode: withdrawals are disabled for this network.</p>}</>}
    {!reviewing&&<><DataTable columns={columns} rows={rows} loading={props.loading} error={props.error??null} onRetry={props.onRetry} emptyTitle={props.path==='/activity'?t('overview.noEvents'):t('common.noData')} toolbar={props.path!=='/activity'?<select aria-label="Status filter" value={status} onChange={event=>setStatus(event.target.value)} className="select w-auto !py-2 text-xs">{statuses.map(item=><option key={item} value={item}>{item==='all'?t('common.all'):humanize(item)}</option>)}</select>:undefined}/>{props.rows.length>=200&&<p className="text-xs text-slate-500">Filters apply to the latest 200 records returned for this network scope.</p>}</>}
    {reviewing&&<>
      <Panel className="space-y-2 p-5"><p className="text-sm text-slate-300">{props.canApprove?'You are the designated second administrator. Use a fresh code from your existing dashboard Authenticator to decide.':'Read-only access. Only the designated second administrator may approve or reject.'}</p><p className="text-xs text-slate-400">After approval, the server automatically continues the existing operation. The client can be closed. Check Withdrawals for signing, broadcast and confirmation status.</p></Panel>
      {props.reviewsError&&<InlineError message={'Authority review is unavailable. '+props.reviewsError} onRetry={props.onRetry}/>}
      {notice&&<p role="status" className="text-emerald-300">{notice}</p>}
      {selected&&props.canApprove&&<Panel className="space-y-4 p-5"><h2 className="text-lg font-semibold">{action==='approve'?'Approve signing':'Reject request'}</h2><dl className="space-y-2 break-all text-sm text-slate-300"><div>Reference: {text(selected.id)}</div></dl>{summary(selected)}<form className="space-y-4" onSubmit={event=>{event.preventDefault();mutation.mutate();}}>{action==='approve'&&<Field label="Signing permission expires at (local time)"><input className="input" type="datetime-local" step="1" required value={expiry} onChange={event=>setExpiry(event.target.value)}/></Field>}<Field label="Fresh dashboard Authenticator code"><input className="input" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required value={totp} onChange={event=>setTotp(event.target.value.replace(/\D/g,''))}/></Field><p className="text-xs text-slate-400">Use a code not already used for dashboard login or another decision. Expiry must be 30 seconds to 15 minutes ahead and within the request deadline.</p>{mutation.error&&<InlineError message={mutation.error.message}/>}<div className="flex gap-3"><button className="btn-primary" disabled={mutation.isPending}>{mutation.isPending?'Saving...':action==='approve'?'Confirm approval':'Confirm rejection'}</button><button type="button" className="btn-secondary" disabled={mutation.isPending} onClick={()=>{setSelected(null);setTotp('');}}>Cancel</button></div></form></Panel>}
      {props.reviewsLoading&&<p className="text-slate-400">Loading requests...</p>}
      {!props.reviewsLoading&&!props.reviewsError&&!reviewRows.length&&<Panel className="p-5 text-slate-400">No signing requests yet.</Panel>}
      {reviewRows.map(row=>{const expired=Date.parse(text(row.expires_at))<=Date.now();return <div key={text(row.id)} className="scroll-mt-24"><Panel className="space-y-3 p-5"><div className="flex flex-wrap justify-between gap-3"><h2 className="break-all font-mono text-sm">{text(row.id)}</h2><StatusBadge status={row.status==='pending'&&expired?'expired':text(row.status)}/></div>{summary(row)}{props.canApprove&&row.status==='pending'&&!expired&&<div className="flex gap-3"><button className="btn-primary" disabled={mutation.isPending||!reviewReady(row)} onClick={()=>choose(row,'approve')}>Approve and set expiry</button><button className="btn-secondary" disabled={mutation.isPending} onClick={()=>choose(row,'reject')}>Reject</button></div>}</Panel></div>;})}
    </>}
  </div>;
}
