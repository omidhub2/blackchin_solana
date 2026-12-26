'use client';
import {isTon,networkApi,isTron,addressPattern,addressShape,sameAddress} from './network-protocol';

import { useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { CheckCircle2, Plus, Search, ShieldCheck } from 'lucide-react';
import { api } from '@/lib/api';
import { Field, InlineError, Modal, Panel } from './ui';
import { CopyButton } from './copy-button';

type Asset={id:string;symbol:string;decimals:number;kind:string;contract_address:string|null;enabled:boolean};
type TokenPreview={networkId:string;chainId:string;contract:string;name:string;symbol:string;decimals:number;codeHash:string;registered:boolean;enabled:boolean;canEnable:boolean;identityChanged:boolean};

export function EvmTokenList({networkId,assets,canImport,onImport}:{networkId:string;assets:Asset[];canImport:boolean;onImport:(contract?:string)=>void}){
  const [search,setSearch]=useState('');
  const filtered=assets.filter(row=>[row.symbol,row.contract_address??'native'].join(' ').toLowerCase().includes(search.trim().toLowerCase()));
  return <Panel className="p-5">
    <div className="mb-5 flex flex-wrap items-center justify-between gap-4"><div><h2 className="font-semibold">Network assets <span className="ml-2 text-sm text-slate-400">{assets.length}</span></h2><p className="mt-1 text-sm text-slate-400">Find a token by symbol or contract address.</p></div>{canImport&&<button className="btn-primary" onClick={()=>onImport()}><Plus size={16}/> Import token</button>}</div>
    <label className="relative mb-4 block"><span className="sr-only">Search network tokens</span><Search aria-hidden="true" size={17} className="absolute left-3 top-3 text-slate-400"/><input className="input !pl-10" value={search} onChange={event=>setSearch(event.target.value)} placeholder="Search symbol or contract address"/></label>
    <div className="divide-y divide-white/5">{filtered.map(row=><div key={row.id} className="flex flex-wrap items-center justify-between gap-3 py-4"><div className="min-w-0"><div className="flex items-center gap-2"><span className="font-semibold">{row.symbol}</span><span className="rounded-md bg-white/5 px-2 py-1 text-xs text-slate-400">{row.kind==='native'?'Native':isTon(networkId)?'Jetton':'Token'}</span><span className={row.enabled?'text-xs text-emerald-300':'text-xs text-slate-400'}>{row.enabled?'Enabled':'Disabled'}</span></div><div className="mt-2 flex items-center gap-2 text-xs text-slate-400"><code className="break-all">{row.contract_address??'Native network currency'}</code>{row.contract_address&&<CopyButton value={row.contract_address}/>}</div><p className="mt-1 text-xs text-slate-500">{row.decimals} decimals</p></div>{canImport&&row.contract_address&&<button className="btn-secondary" onClick={()=>onImport(row.contract_address!)}>Manage token</button>}</div>)}</div>
    {!filtered.length&&<div className="py-8 text-center text-sm text-slate-400">No matching tokens.{canImport&&<button className="mt-3 block w-full text-emerald-300" onClick={()=>onImport(addressShape(networkId,search.trim())?search.trim():undefined)}>Import by contract address</button>}</div>}
  </Panel>;
}

export function EvmTokenImport({networkId,networkName,initialContract='',onClose,onSaved}:{networkId:string;networkName:string;initialContract?:string;onClose:()=>void;onSaved:()=>void}){
  const [contract,setContract]=useState(initialContract),[enabled,setEnabled]=useState(true),[totp,setTotp]=useState('');
  const preview=useMutation({mutationFn:(value:string)=>api.post<TokenPreview>(`${networkApi(networkId,true)}/token-preview`,{contract:value})});
  const token=preview.data?.networkId===networkId&&sameAddress(networkId,preview.data.contract,contract.trim())?preview.data:null;
  const save=useMutation({mutationFn:async()=>{
    if(!token||token.identityChanged||enabled&&!token.canEnable)throw Error('Inspect the current token contract before importing.');
    return api.post(`${networkApi(networkId,true)}/token`,{contract:token.contract,symbol:token.symbol,decimals:token.decimals,expectedCodeHash:token.codeHash,enabled,totp});
  },onSuccess:()=>{setTotp('');onSaved();}});
  const changeContract=(value:string)=>{setContract(value);setTotp('');preview.reset();save.reset();};
  const inspect=(event:FormEvent)=>{event.preventDefault();save.reset();setTotp('');preview.mutate(contract.trim());};
  return <div role="dialog" aria-modal="true" aria-label="Import custom token"><Modal open title="Import custom token" onClose={onClose}><div className="space-y-5">
    <div className="rounded-xl border border-emerald-400/15 bg-emerald-400/5 p-4"><p className="text-xs text-slate-400">Selected network</p><p className="mt-1 font-semibold">{networkName}</p><p className="mt-2 text-xs text-slate-400">Import applies to this network for all tenants. Use its exact token contract address.</p></div>
    <form onSubmit={inspect} className="space-y-3"><Field label={isTon(networkId)?"Jetton master address":"Token contract address"}><input aria-label="Token contract address" className="input font-mono" autoComplete="off" spellCheck={false} required pattern={addressPattern(networkId)} value={contract} onChange={event=>changeContract(event.target.value)} placeholder={isTon(networkId)?'EQ? / UQ?':isTron(networkId)?'T...':'0x...'} disabled={save.isPending}/></Field><button className="btn-secondary" disabled={preview.isPending||save.isPending}>{preview.isPending?'Reading token...':'Inspect token'}</button></form>
    {preview.error&&<InlineError message={preview.error.message}/>}
    {token&&<div className="space-y-5" data-testid="token-preview"><div className="rounded-xl border border-white/10 p-4"><div className="mb-4 flex items-center gap-2 text-emerald-300"><ShieldCheck size={18}/><span className="text-sm">Contract metadata read from network</span></div><dl className="grid grid-cols-2 gap-3 text-sm"><dt className="text-slate-400">Token name</dt><dd className="break-words text-right">{token.name}</dd><dt className="text-slate-400">Symbol</dt><dd className="text-right">{token.symbol}</dd><dt className="text-slate-400">Decimals</dt><dd className="text-right">{token.decimals}</dd><dt className="text-slate-400">{isTron(networkId)?'Network':'Chain ID'}</dt><dd className="text-right">{token.chainId}</dd></dl><p className="mt-4 break-all font-mono text-xs text-slate-500">{token.contract}</p></div>
      {token.identityChanged?<InlineError message="This token's contract identity changed. Import is blocked pending investigation."/>:<>
        {!token.canEnable&&<InlineError message="Deposit log verification is unavailable. You can register this token disabled and enable it when the scanner is ready."/>}
        {save.isSuccess?<div role="status" className="flex items-center gap-2 rounded-xl bg-emerald-400/10 p-4 text-emerald-300"><CheckCircle2 size={18}/> Token saved. Asset selectors have been refreshed.</div>:<form className="space-y-4" onSubmit={event=>{event.preventDefault();save.mutate();}}>
          <label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" checked={enabled} onChange={event=>setEnabled(event.target.checked)} disabled={save.isPending}/> Enable deposits and balance selection</label>
          <p className="text-xs leading-relaxed text-slate-400">Contract metadata does not establish token authenticity. Transfer taxes, reflections and rebasing may require a dedicated adapter. Import does not enable withdrawals.</p>
          <Field label="Fresh Authenticator code"><input className="input" aria-label="Fresh Authenticator code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={totp} onChange={event=>setTotp(event.target.value)} disabled={save.isPending}/></Field>
          {save.error&&<InlineError message={save.error.message}/>}
          <button className="btn-primary w-full" disabled={save.isPending||preview.isPending||enabled&&!token.canEnable}>{save.isPending?'Saving token...':token.registered?'Save token settings':'Import token'}</button>
        </form>}
      </>}
    </div>}
  </div></Modal></div>;
}
