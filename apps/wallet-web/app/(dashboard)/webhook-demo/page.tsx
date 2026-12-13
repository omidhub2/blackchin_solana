'use client';
import {useEffect, useRef, useState} from 'react';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Bell, BellOff, CheckCircle2, Send, ShieldCheck, AlertCircle} from 'lucide-react';
import {api} from '@/lib/api';
import {Field, Modal, Panel} from '@/components/ui';
import {CopyButton} from '@/components/copy-button';
import type {ListResponse, TenantRecord, WebhookEndpoint} from '@/lib/types';
import {PageHeader} from '@/components/page-header';

type Receipt={eventId:string;eventType:string;verified:boolean;receivedAt:string;
  payload:{idempotencyKey?:string;signature?:string;status?:string;code?:string;message?:string;demo?:boolean;reservationReleased?:boolean}};

export default function WebhookDemoPage(){
  const queryClient=useQueryClient();
  const receipts=useQuery({queryKey:['webhook-demo-receipts'],queryFn:()=>api.get<{items:Receipt[];receiverUrl:string}>('/webhook-demo/receipts'),refetchInterval:2000});
  const [permission,setPermission]=useState('default'),[notice,setNotice]=useState('');
  const [enabled,setEnabled]=useState(false),[asking,setAsking]=useState(false);
  const [toast,setToast]=useState<{message:string;error:boolean}|null>(null);
  const [tenantId,setTenantId]=useState('1'),[endpointUrl,setEndpointUrl]=useState(''),[secret,setSecret]=useState<string|null>(null);
  const tenants=useQuery({queryKey:['tenants'],queryFn:()=>api.get<ListResponse<TenantRecord>>('/tenants',{limit:200})});
  const endpoints=useQuery({queryKey:['webhooks','endpoints',tenantId],queryFn:()=>api.get<ListResponse<WebhookEndpoint>>('/webhooks/endpoints',{tenantId}),enabled:Boolean(tenantId)});
  const activeReceiver=endpoints.data?.items.find(item=>item.status==='active');
  const saveReceiver=useMutation({mutationFn:()=>api.post<{secret?:string}>('/webhooks/receiver',{tenantId:Number(tenantId),endpointUrl:endpointUrl.trim()}),
    onSuccess:result=>{setSecret(result.secret??null);setEndpointUrl('');setToast({message:'Webhook receiver saved.',error:false});void queryClient.invalidateQueries({queryKey:['webhooks','endpoints']});}});
  const seen=useRef<Set<string>>(new Set()),ready=useRef(false);
  const test=useMutation({mutationFn:()=>api.post<{eventId:string}>('/webhook-demo/test',{tenantId:Number(tenantId)}),
    onSuccess:()=>{setNotice('Test queued for the selected tenant receiver. No payment was sent.');setToast({message:'Test notification queued.',error:false});}});
  useEffect(()=>{
    function refresh(){if('Notification' in window){setPermission(Notification.permission);try{setEnabled(Notification.permission==='granted'&&localStorage.getItem('bc-browser-notifications')!=='disabled');}catch{setEnabled(Notification.permission==='granted');}}else setPermission('unsupported');}
    refresh();window.addEventListener('focus',refresh);return()=>window.removeEventListener('focus',refresh);
  },[]);
  useEffect(()=>{if(!toast)return;const timer=setTimeout(()=>setToast(null),2000);return()=>clearTimeout(timer);},[toast]);
  useEffect(()=>{
    const items=receipts.data?.items;if(!items)return;
    if(!ready.current){items.forEach(item=>seen.current.add(item.eventId));ready.current=true;return;}
    for(const item of [...items].reverse()){
      if(seen.current.has(item.eventId))continue;
      seen.current.add(item.eventId);
      const text=item.payload.demo?'Webhook test received':`${item.payload.idempotencyKey??'Withdrawal'}: ${item.payload.status??item.eventType}`;
      setNotice(text);
      if(enabled&&permission==='granted'){try{new Notification('BLACKCHIN webhook',{body:text,icon:'/icon.svg',tag:item.eventId});}catch{setToast({message:'Browser notification could not be displayed.',error:true});}}
    }
  },[receipts.data,permission,enabled]);
  async function toggle(){
    if(enabled){setEnabled(false);try{localStorage.setItem('bc-browser-notifications','disabled');}catch{}setToast({message:'Browser notifications disabled.',error:false});return;}
    if(!('Notification' in window)){setPermission('unsupported');setToast({message:'Browser notifications are not supported.',error:true});return;}
    setAsking(true);
    try{const result=await Notification.requestPermission();setPermission(result);setEnabled(result==='granted');
      if(result==='granted'){try{localStorage.setItem('bc-browser-notifications','enabled');}catch{}setToast({message:'Browser notifications enabled.',error:false});}
      else setToast({message:result==='denied'?'Notifications blocked. Allow them in browser site settings.':'Browser notifications were not enabled.',error:true});
    }catch{setToast({message:'Browser notifications could not be enabled.',error:true});}
    finally{setAsking(false);}
  }
  return <div className="space-y-6">
    <div className="pointer-events-none fixed bottom-6 left-4 right-4 z-[100] flex justify-center" role="status" aria-live="polite" aria-atomic="true">
      {toast?<div className={`flex max-w-md items-center gap-3 rounded-2xl border px-5 py-4 text-sm shadow-2xl ${toast.error?'border-amber-400/30 bg-slate-950 text-amber-100':'border-emerald-400/30 bg-slate-950 text-emerald-100'}`}>
        {toast.error?<AlertCircle size={20} className="shrink-0"/>:<CheckCircle2 size={20} className="shrink-0"/>}{toast.message}</div>:null}
    </div>
    <PageHeader title="Webhook notifications" subtitle="Live receipts from the verified webhook receiver on this VPS."/>
    <Panel className="space-y-4 p-6">
      <div className="flex items-center gap-3 text-emerald-300"><ShieldCheck size={24}/><h2 className="font-semibold">Signed HTTPS delivery</h2></div>
      <p className="text-sm text-slate-400">Each item appears only after its HMAC signature is verified and the receiver saves it. This page does not send SOL.</p>
      <code className="block break-all rounded-xl bg-black/20 p-3 text-xs text-emerald-200">{receipts.data?.receiverUrl??'https://91.239.211.189/webhooks/demo/withdrawals'}</code>
      <div className="flex flex-wrap gap-3">
        <button className="btn-secondary flex min-h-11 items-center gap-2" disabled={asking} aria-pressed={enabled} onClick={toggle}>{enabled?<BellOff size={16}/>:<Bell size={16}/>}{asking?'Requesting permission...':enabled?'Disable browser notifications':'Enable browser notifications'}</button>
        <button className="btn-primary flex min-h-11 items-center gap-2" disabled={test.isPending||!activeReceiver||endpoints.isLoading} onClick={()=>test.mutate()}><Send size={16}/>{test.isPending?'Queuing...':'Send test notification'}</button>
      </div>
      <p className="text-xs text-slate-400">Alerts: {enabled?'enabled':'disabled'}. Browser permission: {permission}. Keep this page open to see alerts from the VPS receiver. Disabling alerts applies to this browser and does not stop webhook delivery.</p>
      {permission==='denied'?<p className="text-sm text-amber-200">Notifications are blocked. Open this site&apos;s browser permissions to allow notifications, then enable them here.</p>:null}
      {notice?<p role="status" className="rounded-xl border border-emerald-400/20 bg-emerald-400/10 p-3 text-sm text-emerald-200">{notice}</p>:null}
      {receipts.error||test.error?<p role="alert" className="text-sm text-rose-300">{receipts.error?.message??test.error?.message}</p>:null}
    </Panel>
    <Panel className="space-y-4 p-6">
      <h2 className="font-semibold">Webhook receiver URL</h2>
      <p className="text-sm text-slate-400">Choose the tenant and enter your public HTTPS receiver URL. Saving replaces that tenant&apos;s active webhook receivers. New events are sent to the selected URL, including withdrawal results; this VPS receipt list shows only deliveries to the VPS receiver.</p>
      <form className="space-y-4" onSubmit={event=>{event.preventDefault();saveReceiver.mutate();}}>
        <Field label="Tenant"><select className="input" value={tenantId} onChange={event=>{setTenantId(event.target.value);setEndpointUrl('');saveReceiver.reset();}} disabled={saveReceiver.isPending}>
          {(tenants.data?.items??[]).map(tenant=><option key={tenant.id} value={tenant.id}>{tenant.displayName} · #{tenant.id}</option>)}
        </select></Field>
        <p className="break-all text-sm text-slate-300">Current receiver: {endpoints.isLoading?'Loading...':activeReceiver?.endpointUrl??'None'}</p>
        <Field label="HTTPS receiver URL" hint="Your receiver must accept POST requests and verify the webhook signature."><input className="input" type="url" required maxLength={2048} pattern="https://.*" placeholder="https://example.com/webhooks/withdrawals" value={endpointUrl} disabled={saveReceiver.isPending} onChange={event=>setEndpointUrl(event.target.value)}/></Field>
        <button type="submit" className="btn-primary min-h-11" disabled={saveReceiver.isPending||!tenantId||!endpointUrl.trim()||endpoints.isLoading}>{saveReceiver.isPending?'Saving...':'Save and use this receiver'}</button>
      </form>
      {saveReceiver.error||endpoints.error||tenants.error?<p role="alert" className="text-sm text-rose-300">{saveReceiver.error?.message??endpoints.error?.message??tenants.error?.message}</p>:null}
    </Panel>
    <Modal open={Boolean(secret)} title="Webhook signing secret" onClose={()=>setSecret(null)}>
      <p className="mb-3 text-sm text-slate-300">Save this secret in your receiver&apos;s server configuration to verify webhook signatures. It is shown only once. Never put it in browser code.</p>
      <div className="flex items-center gap-3 rounded-xl bg-black/20 p-3"><code className="min-w-0 break-all text-sm">{secret}</code><CopyButton value={secret??''}/></div>
    </Modal>
    {!receipts.isLoading&&!receipts.isError&&!receipts.data?.items.length?<Panel className="p-6 text-sm text-slate-400">No receipts yet. Send a test notification to verify the complete delivery path.</Panel>:null}
    {receipts.data?.items.map(item=><Panel key={item.eventId} className="space-y-3 p-5">
      <div className="flex flex-wrap justify-between gap-3"><span className="flex items-center gap-2 text-sm font-semibold text-emerald-300"><CheckCircle2 size={16}/>{item.payload.demo?'TEST NOTIFICATION':item.payload.status??item.eventType}</span><time className="text-xs text-slate-500">{new Date(item.receivedAt).toLocaleString()}</time></div>
      <p className="break-all font-mono text-sm">{item.payload.idempotencyKey??item.payload.message??item.eventType}</p>
      <p className="text-xs text-slate-400">{item.verified?'Signature verified':'Unverified'}{item.payload.reservationReleased!==undefined?` · Reservation ${item.payload.reservationReleased?'released':'retained'}`:''}</p>
      {item.payload.code?<p className="font-mono text-xs text-amber-300">{item.payload.code}</p>:null}
      {item.payload.signature?<p className="break-all font-mono text-xs text-slate-500">{item.payload.signature}</p>:null}
      <p className="break-all text-[11px] text-slate-600">Event ID: {item.eventId}</p>
    </Panel>)}
  </div>;
}
