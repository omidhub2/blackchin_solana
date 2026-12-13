'use client';
import {useEffect, useRef, useState} from 'react';
import {useMutation, useQuery} from '@tanstack/react-query';
import {Bell, CheckCircle2, Send, ShieldCheck} from 'lucide-react';
import {api} from '@/lib/api';
import {Panel} from '@/components/ui';
import {PageHeader} from '@/components/page-header';

type Receipt={eventId:string;eventType:string;verified:boolean;receivedAt:string;
  payload:{idempotencyKey?:string;signature?:string;status?:string;code?:string;message?:string;demo?:boolean;reservationReleased?:boolean}};

export default function WebhookDemoPage(){
  const receipts=useQuery({queryKey:['webhook-demo-receipts'],queryFn:()=>api.get<{items:Receipt[];receiverUrl:string}>('/webhook-demo/receipts'),refetchInterval:2000});
  const [permission,setPermission]=useState('default'),[notice,setNotice]=useState('');
  const seen=useRef<Set<string>>(new Set()),ready=useRef(false);
  const test=useMutation({mutationFn:()=>api.post<{eventId:string}>('/webhook-demo/test'),
    onSuccess:()=>setNotice('Test queued. Waiting for a verified HTTPS delivery...')});
  useEffect(()=>{if('Notification' in window)setPermission(Notification.permission);},[]);
  useEffect(()=>{
    const items=receipts.data?.items;if(!items)return;
    if(!ready.current){items.forEach(item=>seen.current.add(item.eventId));ready.current=true;return;}
    for(const item of [...items].reverse()){
      if(seen.current.has(item.eventId))continue;
      seen.current.add(item.eventId);
      const text=item.payload.demo?'Webhook test received':`${item.payload.idempotencyKey??'Withdrawal'}: ${item.payload.status??item.eventType}`;
      setNotice(text);
      if(permission==='granted')new Notification('BLACKCHIN webhook',{body:text,icon:'/icon.svg',tag:item.eventId});
    }
  },[receipts.data,permission]);
  async function enable(){if('Notification' in window)setPermission(await Notification.requestPermission());else setPermission('unsupported');}
  return <div className="space-y-6">
    <PageHeader title="Webhook notifications" subtitle="Live receipts from the verified webhook receiver on this VPS."/>
    <Panel className="space-y-4 p-6">
      <div className="flex items-center gap-3 text-emerald-300"><ShieldCheck size={24}/><h2 className="font-semibold">Signed HTTPS delivery</h2></div>
      <p className="text-sm text-slate-400">Each item appears only after its HMAC signature is verified and the receiver saves it. This page does not send SOL.</p>
      <code className="block break-all rounded-xl bg-black/20 p-3 text-xs text-emerald-200">{receipts.data?.receiverUrl??'https://91.239.211.189/webhooks/demo/withdrawals'}</code>
      <div className="flex flex-wrap gap-3">
        <button className="btn-secondary flex items-center gap-2" onClick={enable}><Bell size={16}/>Enable browser notifications</button>
        <button className="btn-primary flex items-center gap-2" disabled={test.isPending||receipts.isError} onClick={()=>test.mutate()}><Send size={16}/>{test.isPending?'Queuing...':'Send test notification'}</button>
      </div>
      <p className="text-xs text-slate-500">Browser permission: {permission}. Keep this page open to see browser alerts; receipts remain saved after you close it.</p>
      {notice?<p role="status" className="rounded-xl border border-emerald-400/20 bg-emerald-400/10 p-3 text-sm text-emerald-200">{notice}</p>:null}
      {receipts.error||test.error?<p role="alert" className="text-sm text-rose-300">{receipts.error?.message??test.error?.message}</p>:null}
    </Panel>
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
