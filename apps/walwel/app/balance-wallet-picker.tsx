'use client';

import {useCallback,useEffect,useId,useRef,useState,type CSSProperties,type KeyboardEvent} from 'react';
import {createPortal} from 'react-dom';
import {Check,ChevronDown,Layers,Search,Wallet,X} from 'lucide-react';
import {useI18n} from './i18n';

type Account={id:string;rootId:string;label:string;index:number;kind:string;address:string};
type Root={id:string;label:string};
type Choice={value:string;title:string;detail:string;group:string|null;all?:boolean;account?:boolean};
type Props={networkId:string;networkName:string;roots:Root[];accounts:Account[];value:string;disabled?:boolean;formatAddress:(address:string)=>string;onChange:(value:string)=>void};
const shorten=(address:string)=>address.length>22?address.slice(0,9)+'…'+address.slice(-7):address;

export function BalanceWalletPicker({networkId,networkName,roots,accounts,value,disabled,formatAddress,onChange}:Props){
 const {t}=useI18n(),id=useId(),trigger=useRef<HTMLButtonElement>(null),popup=useRef<HTMLDivElement>(null),input=useRef<HTMLInputElement>(null),list=useRef<HTMLDivElement>(null);
 const optionRefs=useRef(new Map<string,HTMLButtonElement>());
 const [open,setOpen]=useState(false),[search,setSearch]=useState(''),[active,setActive]=useState(0),[position,setPosition]=useState<CSSProperties>({});
 const choices:Choice[]=[{value:'all',title:t('All wallets'),detail:networkName,group:null,all:true}];
 for(const root of roots){
  const children=accounts.filter(a=>a.rootId===root.id).sort((a,b)=>a.index-b.index);
  choices.push({value:'root:'+root.id,title:t('All children'),detail:children.length+' '+t('accounts'),group:root.id});
  for(const account of children)choices.push({value:'account:'+account.id,title:account.kind==='hot'?t('Hot wallet'):t('Child')+' '+account.index,detail:shorten(formatAddress(account.address)),group:root.id,account:true});
 }
 const current=choices.find(choice=>choice.value===value);
 const currentRoot=roots.find(root=>root.id===current?.group);
 const filtered=choices.filter(choice=>[choice.title,choice.detail,roots.find(root=>root.id===choice.group)?.label,accounts.find(account=>'account:'+account.id===choice.value)?.address].filter(Boolean).join(' ').toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
 const measure=useCallback(()=>{
  if(!trigger.current)return;
  const rect=trigger.current.getBoundingClientRect(),width=Math.min(380,window.innerWidth-24),below=window.innerHeight-rect.bottom-12,above=rect.top-12;
  if(rect.bottom<0||rect.top>window.innerHeight){setOpen(false);return;}
  const left=Math.max(12,Math.min(document.documentElement.dir==='rtl'?rect.right-width:rect.left,window.innerWidth-width-12));
  if(Math.max(above,below)<240)setPosition({left,width,top:12,maxHeight:window.innerHeight-24});
  else setPosition({left,width,...(below>=Math.min(420,above)?{top:rect.bottom+8,maxHeight:Math.min(480,below-8)}:{bottom:window.innerHeight-rect.top+8,maxHeight:Math.min(480,above-8)})});
 },[]);
 const close=(restoreFocus=false)=>{setOpen(false);if(restoreFocus)trigger.current?.focus();};
 const choose=(choice:Choice)=>{if(disabled)return;onChange(choice.value);close(true);};
 const expand=(last=false)=>{if(disabled)return;setSearch('');setActive(last?choices.length-1:Math.max(0,choices.findIndex(choice=>choice.value===value)));measure();setOpen(true);};

 useEffect(()=>{
  if(!open)return;
  const frame=requestAnimationFrame(()=>input.current?.focus());
  const outside=(event:PointerEvent)=>{if(!popup.current?.contains(event.target as Node)&&!trigger.current?.contains(event.target as Node))setOpen(false);};
  const reposition=(event:Event)=>{if(!popup.current?.contains(event.target as Node))measure();};
  document.addEventListener('pointerdown',outside);window.addEventListener('resize',measure);window.addEventListener('scroll',reposition,true);
  return()=>{cancelAnimationFrame(frame);document.removeEventListener('pointerdown',outside);window.removeEventListener('resize',measure);window.removeEventListener('scroll',reposition,true);};
 },[open,measure]);
 useEffect(()=>{
  if(!open)return;
  const option=optionRefs.current.get(filtered[active]?.value),container=list.current;
  if(!option||!container)return;
  const row=option.getBoundingClientRect(),viewport=container.getBoundingClientRect();
  if(row.top<viewport.top)container.scrollTop-=viewport.top-row.top;
  else if(row.bottom>viewport.bottom)container.scrollTop+=row.bottom-viewport.bottom;
 },[open,active,search]);
 useEffect(()=>{if(disabled)setOpen(false);},[disabled]);

 const keys=(event:KeyboardEvent)=>{
  if(event.nativeEvent.isComposing)return;
  if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close(true);}
  else if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();setActive(index=>filtered.length?(index+(event.key==='ArrowDown'?1:-1)+filtered.length)%filtered.length:0);}
  else if(event.key==='Enter'&&event.target===input.current){event.preventDefault();if(filtered[active])choose(filtered[active]);}
  else if(event.key==='Tab'){
   const focusable=Array.from(document.querySelectorAll<HTMLElement>('button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex="0"]')).filter(element=>element.tabIndex>=0&&element.getClientRects().length&&!popup.current?.contains(element));
   const index=focusable.indexOf(trigger.current!),next=focusable[index+(event.shiftKey?-1:1)];
   close();if(next){event.preventDefault();next.focus();}
  }
 };

 return <div className="mw-balance-picker">
  <button ref={trigger} type="button" className="mw-balance-picker-trigger" aria-label={t('Wallet and Child account')} aria-haspopup="dialog" aria-expanded={open} aria-controls={open?id:undefined} disabled={disabled} onClick={()=>open?close():expand()} onKeyDown={event=>{if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();expand(event.key==='ArrowUp');}}}>
   <span className="mw-picker-trigger-icon">{current?.all?<Layers size={19}/>:<Wallet size={19}/>}</span>
   <span className="mw-picker-trigger-copy"><strong>{currentRoot?.label??current?.title??t('No wallet selected')}</strong><small>{current?.account?current.title+' · '+current.detail:currentRoot?t('All children'):networkName}</small></span>
   <ChevronDown size={17} className={open?'is-open':''}/>
  </button>
  {open&&createPortal(<div ref={popup} id={id} role="dialog" aria-label={t('Select wallet')} aria-modal="false" className="mw-wallet-popover" style={position} onKeyDown={keys}>
   <div className="mw-wallet-popover-heading"><div><strong>{t('Select wallet')}</strong><span><img src={'/networks/'+networkId+'.png'} width={15} height={15} alt=""/>{networkName}</span></div><button type="button" className="icon-button" aria-label={t('Close wallet selector')} onClick={()=>close(true)}><X size={17}/></button></div>
   <div className="mw-wallet-popover-search"><Search size={17}/><input ref={input} role="combobox" aria-label={t('Search wallets')} aria-expanded="true" aria-autocomplete="list" aria-controls={id+'-list'} aria-activedescendant={filtered[active]?id+'-option-'+active:undefined} value={search} onChange={event=>{setSearch(event.target.value);setActive(0);}} placeholder={t('Search wallet, Child or address')} autoComplete="off" spellCheck={false}/></div>
   <div ref={list} id={id+'-list'} role="listbox" aria-label={t('Wallet and Child account')} className="mw-wallet-popover-list">
    {filtered.map((choice,index)=><div key={choice.value}>
     {choice.group&&choice.group!==filtered[index-1]?.group&&<div className="mw-wallet-popover-group"><Wallet size={13}/><span>{roots.find(root=>root.id===choice.group)?.label}</span></div>}
     <button ref={node=>{if(node)optionRefs.current.set(choice.value,node);else optionRefs.current.delete(choice.value);}} type="button" role="option" id={id+'-option-'+index} aria-label={choice.title+' · '+choice.detail} aria-selected={value===choice.value} tabIndex={-1} className={'mw-wallet-choice'+(choice.account?' is-child':'')} data-value={choice.value} data-active={index===active} onPointerMove={()=>setActive(index)} onClick={()=>choose(choice)}>
      <span className="mw-wallet-choice-icon">{choice.all?<Layers size={18}/>:choice.account?<span>{accounts.find(account=>'account:'+account.id===choice.value)?.index}</span>:<Wallet size={18}/>}</span>
      <span className="mw-wallet-choice-copy"><strong>{choice.title}</strong><small className={choice.account?'is-address':''}>{choice.detail}</small></span>
      {value===choice.value&&<span className="mw-wallet-choice-check"><Check size={15}/></span>}
     </button>
    </div>)}
    {!filtered.length&&<div className="mw-wallet-popover-empty"><Search size={24}/><strong>{t('No wallets found.')}</strong><span>{t('Try another name or address.')}</span></div>}
   </div>
  </div>,document.body)}
 </div>;
}
