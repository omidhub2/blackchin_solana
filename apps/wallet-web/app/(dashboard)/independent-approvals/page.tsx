'use client';
import {useEffect,useState} from 'react';
import {useMutation,useQuery,useQueryClient} from '@tanstack/react-query';
import {PageHeader} from '@/components/page-header';
import {Panel,Field} from '@/components/ui';
import {StatusBadge} from '@/components/status-badge';
import {api} from '@/lib/api';
import {formatDateTime,formatSol} from '@/lib/format';

type Review={reference:string;status:string;expires_at:string;grant_expires_at:string|null;
  context:{tenantId:string;publicKey:string;toPublicKey:string;lamports:number;network:string;operation:string}};
const base='/independent-approvals';
function localDate(date:Date){return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,19);}
export default function IndependentApprovalsPage(){
  const cache=useQueryClient();
  const session=useQuery({queryKey:['unified-review-session'],queryFn:()=>api.get<{email:string;canApprove:boolean}>(base+'/session')});
  const list=useQuery({queryKey:['unified-review-requests'],queryFn:()=>api.get<{items:Review[]}>(base+'/requests'),refetchInterval:10000});
  const [selected,setSelected]=useState<Review|null>(null),[action,setAction]=useState<'approve'|'reject'>('approve');
  const [expiry,setExpiry]=useState(''),[totp,setTotp]=useState(''),[notice,setNotice]=useState('');
  const mutation=useMutation({mutationFn:()=>{
    if(!selected)throw new Error('Select a request first.');
    return api.post(base+'/requests/'+encodeURIComponent(selected.reference)+'/'+action,
      {totp,...(action==='approve'?{expiresAt:new Date(expiry).toISOString()}:{})});
  },onSuccess:async()=>{setTotp('');setSelected(null);setNotice('Decision recorded. Approved transfers continue automatically on the server. Check Withdrawals for progress.');await cache.invalidateQueries({queryKey:['unified-review-requests']});await cache.invalidateQueries({queryKey:['notification-reviews']});}});
  useEffect(()=>{try{const id=decodeURIComponent(window.location.hash.slice(1));if(id)document.getElementById(id)?.scrollIntoView({block:'center'});}catch{}},[list.data]);
  function choose(row:Review,decision:'approve'|'reject'){
    mutation.reset();setNotice('');setTotp('');setSelected(row);setAction(decision);
    setExpiry(localDate(new Date(Math.min(Date.now()+900000,new Date(row.expires_at).getTime()))));
  }
  const error=session.error??list.error;
  return <div className="space-y-6">
    <PageHeader title="Independent approvals" subtitle="Review signing requests with your existing dashboard account."/>
    <Panel className="space-y-2 p-5">
      <p className="text-sm text-slate-300">{session.data?.canApprove?'You are the designated second administrator. Use a fresh code from your existing dashboard Authenticator to decide.':'Read-only access. Only the designated second administrator may approve or reject.'}</p>
      <p className="text-xs text-slate-400">After approval, the server automatically continues the existing withdrawal. The client can be closed. Check Withdrawals for signing, broadcast and confirmation status. Same-root collections to Child 0 remain automatically verified by Authority.</p>
    </Panel>
    {error?<p role="alert" className="text-rose-300">Authority review is unavailable. {error.message}</p>:null}
    {notice?<p role="status" className="text-emerald-300">{notice}</p>:null}
    {selected&&session.data?.canApprove?<Panel className="space-y-4 p-5">
      <h2 className="text-lg font-semibold">{action==='approve'?'Approve signing':'Reject request'}</h2>
      <dl className="space-y-2 break-all text-sm text-slate-300">
        <div>Reference: {selected.reference}</div><div>Network: {selected.context.network}</div>
        <div>Source: {selected.context.publicKey}</div><div>Destination: {selected.context.toPublicKey}</div>
        <div>Amount: {formatSol(String(selected.context.lamports))} SOL</div>
        <div>Request deadline: {formatDateTime(selected.expires_at)}</div>
      </dl>
      <form className="space-y-4" onSubmit={event=>{event.preventDefault();mutation.mutate();}}>
        {action==='approve'?<Field label="Signing permission expires at (local time)"><input className="field-input w-full" type="datetime-local" step="1" required value={expiry} onChange={event=>setExpiry(event.target.value)}/></Field>:null}
        <Field label="Fresh dashboard Authenticator code"><input className="field-input w-full" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} value={totp} onChange={event=>setTotp(event.target.value.replace(/\D/g,''))} required/></Field>
        <p className="text-xs text-slate-400">Use a code not already used for dashboard login or another decision. Expiry must be 30 seconds to 15 minutes ahead and within the request deadline.</p>
        {mutation.error?<p role="alert" className="text-rose-300">{mutation.error.message}</p>:null}
        <div className="flex gap-3"><button className="btn-primary" disabled={mutation.isPending}>{mutation.isPending?'Saving...':action==='approve'?'Confirm approval':'Confirm rejection'}</button><button className="btn-secondary" type="button" disabled={mutation.isPending} onClick={()=>{setSelected(null);setTotp('');}}>Cancel</button></div>
      </form>
    </Panel>:null}
    {list.isLoading?<p className="text-slate-400">Loading requests...</p>:null}
    {!error&&!list.isLoading&&!list.data?.items.length?<Panel className="p-5 text-slate-400">No signing requests yet.</Panel>:null}
    {list.data?.items.map(row=><div id={row.reference} key={row.reference} className="scroll-mt-24"><Panel className="space-y-3 p-5">
      <div className="flex flex-wrap justify-between gap-3"><h2 className="break-all font-mono text-sm">{row.reference}</h2><StatusBadge status={row.status}/></div>
      <div className="break-all text-sm text-slate-400">Tenant #{row.context.tenantId} | {row.context.network} | {formatSol(String(row.context.lamports))} SOL</div>
      <div className="break-all text-xs text-slate-400">From: {row.context.publicKey}<br/>To: {row.context.toPublicKey}</div>
      <p className="text-xs text-slate-400">Deadline: {formatDateTime(row.expires_at)}{row.grant_expires_at?' | Permission expires: '+formatDateTime(row.grant_expires_at):''}</p>
      {session.data?.canApprove&&row.status==='pending'&&Date.parse(row.expires_at)>Date.now()?<div className="flex gap-3"><button className="btn-primary" disabled={mutation.isPending} onClick={()=>choose(row,'approve')}>Approve and set expiry</button><button className="btn-secondary" disabled={mutation.isPending} onClick={()=>choose(row,'reject')}>Reject</button></div>:null}
    </Panel></div>)}
  </div>;
}
