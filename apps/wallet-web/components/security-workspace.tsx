'use client';
import {useState,type ReactNode} from 'react';
import {useQuery,useMutation,useQueryClient} from '@tanstack/react-query';
import {PageHeader} from './page-header';
import {Field,Panel} from './ui';
import {StatusBadge} from './status-badge';
import {api} from '@/lib/api';
import {useI18n} from '@/lib/i18n';
import type {TenantRecord,ListResponse} from '@/lib/types';
export type SecuritySections=Partial<Record<'dialogs'|'registry'|'policies'|'controls'|'destinations'|'approvals'|'history'|'notice'|'wallets'|'extra',ReactNode>>;
export function SecurityPolicyDetails({subtitle,details,onClose}:{subtitle:string;details:string[][];onClose:()=>void}){return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget)onClose();}}><section role="dialog" aria-modal="true" aria-labelledby="policy-details-title" className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-white/10 bg-slate-950 p-6 shadow-2xl"><div className="mb-5 flex items-start justify-between gap-4"><div><h2 id="policy-details-title" className="text-lg font-semibold text-slate-100">Withdrawal policy details</h2><p className="mt-1 text-sm text-slate-400">{subtitle}</p></div><button type="button" className="btn-secondary !px-3 !py-1.5 text-xs" onClick={onClose}>Close</button></div><dl className="grid gap-3 sm:grid-cols-2">{details.map(([label,value])=><div key={label} className="rounded-xl border border-white/[0.08] bg-white/[0.03] p-3"><dt className="text-xs text-slate-500">{label}</dt><dd className="mt-1 break-words text-sm text-slate-200">{value}</dd></div>)}</dl></section></div>;}
export function SecurityWorkspace({title,subtitle,sections}:{title:string;subtitle:string;sections:SecuritySections}){return <div className="space-y-6" data-testid="security-workspace"><PageHeader title={title} subtitle={subtitle}/>{(['dialogs','registry','policies','controls','destinations','approvals','history','notice','wallets','extra'] as const).map(key=>sections[key]!=null?<section key={key} data-security-section={key}>{sections[key]}</section>:null)}</div>;}
export function SecurityTenantRegistry({canSecondApprove,onSelect,walletSummary}:{canSecondApprove:boolean;onSelect:(id:string)=>void;walletSummary?:(tenant:TenantRecord)=>string}){
const {t}=useI18n(),queryClient=useQueryClient();const inputClass='input field-input w-full',selectClass=inputClass;
const [newTenantCode,setNewTenantCode]=useState(''),[newTenantName,setNewTenantName]=useState(''),[newTenantPurpose,setNewTenantPurpose]=useState<'partner'|'walwel'>('partner');
const tenants=useQuery({queryKey:['tenants'],queryFn:()=>api.get<ListResponse<TenantRecord>>('/tenants',{limit:200})});
const setTenantId=onSelect;
const createTenantMutation=useMutation({mutationFn:()=>api.post<{tenant:TenantRecord}>('/tenants',{tenantCode:newTenantCode.trim(),displayName:newTenantName.trim(),purpose:newTenantPurpose}),onSuccess:async({tenant})=>{setNewTenantCode('');setNewTenantName('');setNewTenantPurpose('partner');onSelect(tenant.id);await queryClient.invalidateQueries({queryKey:['tenants']});await queryClient.invalidateQueries({queryKey:['evm-tenants']});await queryClient.invalidateQueries({queryKey:['security']});}});
const tenantStatusMutation=useMutation({mutationFn:({id,status}:{id:string;status:'active'|'suspended'|'disabled'})=>api.put('/tenants/'+id+'/status',{status}),onSuccess:async()=>{await queryClient.invalidateQueries({queryKey:['tenants']});await queryClient.invalidateQueries({queryKey:['evm-tenants']});await queryClient.invalidateQueries({queryKey:['security']});}});
return <><Panel className="space-y-4 p-5">
        <div>
          <h2 className="text-sm font-semibold text-slate-200">Tenant registry</h2>
          <p className="mt-1 text-xs text-slate-500">Create a company tenant or a dedicated Walwel customer-wallet tenant. New tenants start pending. Activate the tenant, then configure its withdrawal policy below. API credentials are managed under API credentials.</p>
        </div>
        <form className="grid gap-3 md:grid-cols-[1fr_1fr_1fr_auto]" onSubmit={(event) => {
          event.preventDefault();
          createTenantMutation.mutate();
        }}>
          <Field label="Application type">
            <select className={selectClass} value={newTenantPurpose}
              onChange={event=>setNewTenantPurpose(event.target.value as 'partner'|'walwel')}>
              <option value="partner">Partner / company</option>
              <option value="walwel">Walwel customer wallet</option>
            </select>
          </Field>
          <Field label="Tenant code">
            <input
              className={inputClass}
              value={newTenantCode}
              onChange={(event) => setNewTenantCode(event.target.value)}
              minLength={2}
              maxLength={64}
              pattern="[A-Za-z0-9][A-Za-z0-9._-]{1,63}"
              placeholder="acme-prod"
              required
            />
          </Field>
          <Field label="Display name">
            <input
              className={inputClass}
              value={newTenantName}
              onChange={(event) => setNewTenantName(event.target.value)}
              maxLength={160}
              placeholder="Acme Production"
              required
            />
          </Field>
          <div className="flex items-end">
            <button
              type="submit"
              className="btn-primary w-full"
              disabled={!canSecondApprove || createTenantMutation.isPending || !newTenantCode.trim() || !newTenantName.trim()}
            >
              {createTenantMutation.isPending ? t('common.loading') : 'Create tenant'}
            </button>
          </div>
        </form>
        <div className="space-y-2">
          {(tenants.data?.items ?? []).map((tenant) => (
            <div key={tenant.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-3">
              <button type="button" className="min-w-0 text-left" onClick={() => setTenantId(tenant.id)}>
                <span className="block truncate text-sm text-slate-200">{tenant.displayName} <span className="text-xs text-slate-500">· {tenant.tenantCode} · #{tenant.id}</span></span>
                <span className="mt-1 block text-[11px] text-slate-500">{tenant.hdWallets} HD wallets · {tenant.childWallets} child wallets</span>
              </button>
              <div className="flex items-center gap-2">
                <StatusBadge status={tenant.status} />
                {tenant.status !== 'active' ? (
                  <button
                    type="button"
                    className="btn-secondary !px-3 !py-1.5 text-xs"
                    disabled={!canSecondApprove || tenantStatusMutation.isPending}
                    onClick={() => tenantStatusMutation.mutate({ id: tenant.id, status: 'active' })}
                  >
                    Activate
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn-secondary !px-3 !py-1.5 text-xs"
                    disabled={!canSecondApprove || tenantStatusMutation.isPending}
                    onClick={() => tenantStatusMutation.mutate({ id: tenant.id, status: 'suspended' })}
                  >
                    Suspend
                  </button>
                )}
              </div>
            </div>
          ))}
          {tenants.isLoading ? <p className="text-xs text-slate-500">{t('common.loading')}</p> : null}
          {tenants.isSuccess && (tenants.data?.items ?? []).length === 0 ? <p className="text-xs text-slate-500">No tenants created yet.</p> : null}
          {tenants.error ? <p className="text-xs text-rose-300">{tenants.error.message}</p> : null}
        </div>
      </Panel>{createTenantMutation.error&&<p role="alert" className="text-sm text-rose-300">{createTenantMutation.error.message}</p>}{tenantStatusMutation.error&&<p role="alert" className="text-sm text-rose-300">{tenantStatusMutation.error.message}</p>}</>;}
