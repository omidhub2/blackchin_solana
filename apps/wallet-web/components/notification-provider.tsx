'use client';

import {useQuery, useQueryClient} from '@tanstack/react-query';
import {createContext, useCallback, useContext, useEffect, useMemo, useState} from 'react';
import {api} from '@/lib/api';

export type Notice={id:string;category:string;eventType:string;tenantId:string|null;walletPublicKey:string|null;
  payload:Record<string,unknown>;createdAt:string};
export type PendingReview={reference:string;expires_at:string;created_at:string;
  context:{tenantId:string;intentId?:string;publicKey:string;toPublicKey:string;lamports:number}};
type Feed={counts:Record<string,number>;items:Notice[];watermark:string|null;retentionDays:number};
type ReviewFeed={count:number;items:PendingReview[];canApprove:boolean};
type Notifications={feed?:Feed;reviews?:ReviewFeed;total:number;loading:boolean;error:boolean;
  counts:Record<string,number>;markRead:(category?:string)=>void;refresh:()=>void};
const Context=createContext<Notifications>({total:0,loading:true,error:false,counts:{},markRead:()=>{},refresh:()=>{}});
const categories=['deposits','withdrawals','transactions','wallets','hd-wallets','child-wallets','hot-wallets','security','webhooks','activity'];

export function NotificationProvider({userId,children}:{userId:string;children:React.ReactNode}){
  const cache=useQueryClient(),storageKey=`bc-notifications-read:${userId}`;
  const [seen,setSeen]=useState<Record<string,string>>({}),[ready,setReady]=useState(false);
  useEffect(()=>{
    const read=()=>{try{const saved=JSON.parse(localStorage.getItem(storageKey)??'{}');
      setSeen(Object.fromEntries(categories.filter(key=>typeof saved?.[key]==='string'&&Number.isFinite(Date.parse(saved[key]))).map(key=>[key,saved[key]])));
    }catch{setSeen({});}setReady(true);};
    read();const sync=(event:StorageEvent)=>{if(event.key===storageKey)read();};
    window.addEventListener('storage',sync);return()=>window.removeEventListener('storage',sync);
  },[storageKey]);
  const feed=useQuery({queryKey:['notifications',userId,seen],queryFn:()=>api.get<Feed>('/notifications',seen),enabled:ready,refetchInterval:10000});
  const reviews=useQuery({queryKey:['notification-reviews',userId],queryFn:()=>api.get<ReviewFeed>('/independent-approvals/notifications'),enabled:ready,refetchInterval:5000});
  const markRead=useCallback((category?:string)=>{
    const watermark=feed.data?.watermark;if(!watermark)return;
    setSeen(current=>{const updated={...current};for(const key of category?[category]:categories){
      if(categories.includes(key)&&(!updated[key]||Date.parse(watermark)>Date.parse(updated[key])))updated[key]=watermark;
    }try{localStorage.setItem(storageKey,JSON.stringify(updated));}catch{}return updated;});
  },[feed.data?.watermark,storageKey]);
  const refresh=useCallback(()=>{void cache.invalidateQueries({queryKey:['notifications']});void cache.invalidateQueries({queryKey:['notification-reviews']});},[cache]);
  const counts=useMemo(()=>{
    const result:Record<string,number>={};for(const [category,value] of Object.entries(feed.data?.counts??{}))result[`/${category}`]=value;
    result['/independent-approvals']=reviews.data?.count??0;
    result['/withdrawals']=(result['/withdrawals']??0)+(reviews.data?.count??0);return result;
  },[feed.data,reviews.data]);
  const total=Object.values(feed.data?.counts??{}).reduce((sum,count)=>sum+count,0)+(reviews.data?.count??0);
  const value=useMemo(()=>({feed:feed.data,reviews:reviews.data,total,counts,markRead,refresh,
    loading:!ready||feed.isLoading||reviews.isLoading,error:feed.isError||reviews.isError}),
    [feed.data,feed.isLoading,feed.isError,reviews.data,reviews.isLoading,reviews.isError,total,counts,markRead,refresh,ready]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useNotifications(){return useContext(Context);}

export function NotificationBadge({count,label}:{count:number;label:string}){
  if(!count)return null;
  return <span aria-label={`${count} ${label}`} className="inline-flex min-w-5 shrink-0 items-center justify-center rounded-full border border-emerald-300/25 bg-emerald-400/15 px-1.5 py-0.5 text-[11px] font-semibold leading-4 text-emerald-200">{count>99?'99+':count}</span>;
}
