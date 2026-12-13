'use client';
import {Bell, CheckCheck, RefreshCw, ShieldCheck, X} from 'lucide-react';
import Link from 'next/link';
import {useEffect, useId, useRef, useState} from 'react';
import {formatDateTime, formatSol} from '@/lib/format';
import {NotificationBadge, useNotifications, type Notice} from './notification-provider';

function description(item:Notice){
  const names:Record<string,string>={'deposit.detected':'Deposit detected','deposit.confirmed':'Deposit confirmed','deposit.credited':'Deposit credited',
    'deposit.failed':'Deposit needs attention','withdrawal.confirmed':'Withdrawal confirmed','withdrawal.failed':'Withdrawal failed',
    'transaction.under_review':'Transaction awaiting reconciliation','wallet.created':'Wallet created','wallet.child.created':'Child wallet created',
    'webhook.failed':'Webhook delivery failed','webhook_endpoint.created':'Webhook receiver configured','webhook_endpoint.rotated':'Webhook signing key rotated'};
  return names[item.eventType]??item.eventType.replaceAll('_',' ').replaceAll('.',' · ');
}

export function NotificationCenter(){
  const {feed,reviews,total,loading,error,markRead,refresh}=useNotifications();
  const [open,setOpen]=useState(false),root=useRef<HTMLDivElement>(null),button=useRef<HTMLButtonElement>(null),panel=useRef<HTMLDivElement>(null);
  const title=useId(),panelId=useId();
  useEffect(()=>{
    if(!open)return;panel.current?.focus();
    const close=(event:PointerEvent)=>{if(!root.current?.contains(event.target as Node))setOpen(false);};
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'){setOpen(false);button.current?.focus();}};
    document.addEventListener('pointerdown',close);document.addEventListener('keydown',escape);
    return()=>{document.removeEventListener('pointerdown',close);document.removeEventListener('keydown',escape);};
  },[open]);
  return <div className="relative" ref={root} onBlur={event=>{if(event.relatedTarget&&!event.currentTarget.contains(event.relatedTarget as Node))setOpen(false);}}>
    <button ref={button} type="button" className="btn-ghost relative !h-11 !w-11 !p-2" aria-label={`Notifications${total?`: ${total} unread or awaiting review`:''}${error?' (some sources unavailable)':''}`} aria-expanded={open} aria-controls={panelId} onClick={()=>{setOpen(value=>!value);refresh();}}>
      <Bell size={19}/>{total>0?<span className="absolute -end-1 -top-1"><NotificationBadge count={total} label="notifications"/></span>:null}
      {error?<span className="absolute bottom-1 end-1 h-2 w-2 rounded-full bg-amber-300"/>:null}
    </button>
    <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">{loading?'Loading notifications':`${reviews?.count??0} requests awaiting independent review. ${Object.values(feed?.counts??{}).reduce((a,b)=>a+b,0)} unread updates.${error?' Some notification sources are unavailable.':''}`}</span>
    {open?<div ref={panel} id={panelId} role="dialog" aria-labelledby={title} tabIndex={-1} className="fixed end-3 top-[72px] z-50 w-[calc(100vw-24px)] max-w-md overflow-hidden rounded-2xl border border-white/10 bg-[#17191d] shadow-2xl outline-none sm:absolute sm:end-0 sm:top-full sm:mt-3 sm:w-[400px]">
      <div className="flex items-center justify-between border-b border-white/10 p-4"><div><h2 id={title} className="font-semibold text-slate-100">Notifications</h2><p className="mt-1 text-xs text-slate-400">Pending actions and unread updates from the last 7 days</p></div>
        <button type="button" className="btn-ghost min-h-11 min-w-11 !p-2" aria-label="Close notifications" onClick={()=>{setOpen(false);button.current?.focus();}}><X size={17}/></button></div>
      <div className="flex items-center justify-between gap-2 border-b border-white/5 px-3 py-2">
        <button className="btn-ghost min-h-11 text-xs" onClick={()=>markRead()} disabled={!feed||!Object.keys(feed.counts).length}><CheckCheck size={15}/>Mark updates read</button>
        <button className="btn-ghost min-h-11 min-w-11" aria-label="Refresh notifications" onClick={refresh}><RefreshCw size={15}/></button>
      </div>
      <div className="max-h-[65vh] overflow-y-auto overscroll-contain p-2">
        {error?<p role="alert" className="m-2 rounded-xl bg-amber-400/10 p-3 text-sm text-amber-100">Some notifications could not be refreshed. Pending requests may have changed. Try Refresh.</p>:null}
        {loading?<p className="p-4 text-sm text-slate-400">Loading notifications...</p>:null}
        {reviews&&reviews.count>0?<div className="mb-2 rounded-xl border border-amber-300/15 bg-amber-400/5 p-2">
          <Link href="/independent-approvals" onClick={()=>setOpen(false)} className="flex min-h-11 items-center justify-between gap-2 px-2 text-sm font-semibold text-amber-100"><span className="flex items-center gap-2"><ShieldCheck size={16}/>Awaiting approval</span><NotificationBadge count={reviews.count} label="pending approval requests"/></Link>
          <p className="px-2 pb-2 text-xs text-slate-400">{reviews.canApprove?'Your decision is required.':'Waiting for the designated second administrator.'} Reading does not clear these requests.</p>
          {reviews.items.map(item=><Link key={item.reference} href={`/independent-approvals#${encodeURIComponent(item.reference)}`} onClick={()=>setOpen(false)} className="block rounded-lg p-2 hover:bg-white/5">
            <p className="break-all font-mono text-xs text-slate-200">{item.reference}</p><p className="mt-1 text-xs text-slate-400">Tenant #{item.context.tenantId} · {formatSol(String(item.context.lamports))} SOL</p><p className="mt-1 text-xs text-amber-200/80">Expires {formatDateTime(item.expires_at)}</p>
          </Link>)}
        </div>:null}
        {(feed?.items??[]).map(item=><Link key={item.id} href={`/${item.category}`} onClick={()=>{markRead(item.category);setOpen(false);}} className="mb-1 block rounded-xl border border-white/5 p-3 hover:border-emerald-300/20 hover:bg-emerald-400/5">
          <p className="text-sm font-medium text-slate-200">{description(item)}</p>
          <p className="mt-1 text-xs text-slate-400">{item.tenantId?`Tenant #${item.tenantId} · `:''}{item.payload.amountLamports?`${formatSol(String(item.payload.amountLamports))} SOL`:''}</p>
          {item.payload.idempotencyKey?<p className="mt-1 break-all font-mono text-xs text-slate-400">{String(item.payload.idempotencyKey)}</p>:null}
          <time className="mt-1 block text-[11px] text-slate-500">{formatDateTime(item.createdAt)}</time>
        </Link>)}
        {!loading&&!error&&!total?<p className="p-6 text-center text-sm text-slate-400">You are all caught up.</p>:null}
      </div>
      <div className="border-t border-white/10 p-3 text-xs text-slate-400">Read status is saved for your account in this browser. <Link href="/activity" className="text-emerald-200 hover:underline" onClick={()=>setOpen(false)}>View activity</Link></div>
    </div>:null}
  </div>;
}
