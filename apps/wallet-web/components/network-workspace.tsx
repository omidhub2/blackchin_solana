'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Globe, Lock } from 'lucide-react';
import { api } from '@/lib/api';
import type { SessionResponse } from '@/lib/types';
import { PageHeader } from './page-header';
import { Field, InlineError, Panel } from './ui';

type Network = { id: string; name: string; family: string; environment: string; symbol: string; decimals: number;
  runtimeAvailable: boolean; identity: Record<string, string> | null; nativeAssetId: string };
type Catalog = { currentNetworkId: string | null; items: Network[]; profileDraftsEnabled: boolean };
type Profile = { rpcSecretRef: string; fallbackRpcSecretRef: string; requiredConfirmations: number | null;
  startHeight: string | null; maxFeeAtomic: string | null; parameters: Record<string, string | null> };
type Draft = { networkId: string; version: number; profile: Profile; editable: boolean; updatedAt: string | null };
const parameterLabels: Record<string, string> = { gasLimitCeiling: 'Gas limit ceiling', feeRateCeiling: 'Fee rate ceiling', energyLimit: 'Energy limit', bandwidthLimit: 'Bandwidth limit' };

function ProfileForm({ draft, network, canEdit }: { draft: Draft; network: Network; canEdit: boolean }) {
  const [profile, setProfile] = useState(draft.profile);
  const cache = useQueryClient();
  const save = useMutation({
    mutationFn: () => api.patch(`/networks/${network.id}/profile`, { expectedVersion: draft.version, profile }),
    onSuccess: () => cache.invalidateQueries({ queryKey: ['network-profile', network.id] })
  });
  const editable = canEdit && draft.editable && !save.isPending;
  const submit = (event: FormEvent) => { event.preventDefault(); if (editable) save.mutate(); };
  return <form onSubmit={submit} className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="font-semibold text-slate-100">{network.name} / Configuration draft</h2>
      <span className="chip border-white/10 text-slate-300">Version {draft.version}</span>
    </div>
    <p className="text-sm leading-6 text-slate-300">Drafts prepare each network independently. Saving does not enable transfers, start workers or change the running Solana configuration.</p>
    {!draft.editable && <p className="flex items-center gap-2 text-sm text-amber-200"><Lock size={16}/> {network.runtimeAvailable ? 'Current runtime settings are protected.' : 'Draft storage requires migration 0030 and operator activation.'}</p>}
    <div className="grid gap-4 md:grid-cols-2">
      <Field label="Primary RPC secret reference" hint="Reference only. Do not paste a URL, API key or password.">
        <input aria-label="Primary RPC secret reference" className="input" value={profile.rpcSecretRef} disabled={!editable} placeholder="secret:bsc/mainnet/primary" maxLength={160} onChange={event => setProfile({ ...profile, rpcSecretRef: event.target.value })}/>
      </Field>
      <Field label="Fallback RPC secret reference">
        <input className="input" value={profile.fallbackRpcSecretRef} disabled={!editable} maxLength={160} onChange={event => setProfile({ ...profile, fallbackRpcSecretRef: event.target.value })}/>
      </Field>
      <Field label="Required confirmations" hint="A draft threshold; finality rules remain adapter-specific.">
        <input aria-label="Required confirmations" className="input" type="number" min="1" max="100000" value={profile.requiredConfirmations ?? ''} disabled={!editable} onChange={event => setProfile({ ...profile, requiredConfirmations: event.target.value === '' ? null : Number(event.target.value) })}/>
      </Field>
      <Field label="Scanner start height">
        <input className="input" inputMode="numeric" pattern="[0-9]+" value={profile.startHeight ?? ''} disabled={!editable} onChange={event => setProfile({ ...profile, startHeight: event.target.value || null })}/>
      </Field>
      <Field label={`Maximum fee (${network.symbol} atomic units)`}>
        <input className="input" inputMode="numeric" pattern="[0-9]+" value={profile.maxFeeAtomic ?? ''} disabled={!editable} onChange={event => setProfile({ ...profile, maxFeeAtomic: event.target.value || null })}/>
      </Field>
      {Object.entries(profile.parameters).map(([key, value]) => <Field key={key} label={parameterLabels[key] ?? key}>
        <input className="input" inputMode="numeric" pattern="[1-9][0-9]*" value={value ?? ''} disabled={!editable} onChange={event => setProfile({ ...profile, parameters: { ...profile.parameters, [key]: event.target.value || null } })}/>
      </Field>)}
    </div>
    {save.error && <InlineError message={save.error.message}/>}
    {canEdit && draft.editable && <button className="btn-primary" disabled={save.isPending}>{save.isPending ? 'Saving draft...' : 'Save configuration draft'}</button>}
    {!canEdit && draft.editable && <p className="text-sm text-slate-400">Only the designated second administrator can edit network drafts.</p>}
  </form>;
}

export function NetworkWorkspace({ children }: { children: ReactNode }) {
  const [selection, setSelection] = useState('');
  const catalog = useQuery({ queryKey: ['network-catalog'], queryFn: () => api.get<Catalog>('/networks') });
  const session = useQuery({ queryKey: ['session'], queryFn: () => api.get<SessionResponse>('/auth/session') });
  const networkId = selection || catalog.data?.currentNetworkId || '';
  const network = catalog.data?.items.find(row => row.id === networkId);
  const draft = useQuery({ queryKey: ['network-profile', networkId], queryFn: () => api.get<Draft>(`/networks/${networkId}/profile`), enabled: Boolean(network), retry: false });
  return <div className="space-y-6">
    <PageHeader title="Networks" subtitle="Separate network identities, configuration drafts and runtime readiness."/>
    {catalog.error && <InlineError message={catalog.error.message} onRetry={() => catalog.refetch()}/>}
    <Panel className="p-5">
      <Field label="Selected network">
        <select aria-label="Selected network" className="select" value={networkId} disabled={!catalog.data} onChange={event => setSelection(event.target.value)}>
          {!catalog.data && <option value="">Loading networks...</option>}
          {catalog.data?.items.map(row => <option key={row.id} value={row.id}>{row.name} / {row.environment}{row.runtimeAvailable ? ' / Current runtime' : ' / Not installed'}</option>)}
        </select>
      </Field>
      {network && <div className="mt-4 flex flex-wrap gap-3 text-xs text-slate-300">
        <span className="chip border-white/10">{network.family.toUpperCase()}</span><span className="chip border-white/10">{network.symbol} / {network.decimals} decimals</span>
        <span className="chip border-white/10">{network.id}</span>
        {network.identity && Object.entries(network.identity).map(([key, value]) => <span className="break-all" key={key}>{key}: {value}</span>)}
      </div>}
    </Panel>
    {network?.runtimeAvailable ? children : network && <Panel className="space-y-3 p-6"><Globe className="text-cyan-300"/><h2 className="font-semibold text-white">{network.name} runtime is not installed</h2><p className="text-sm leading-6 text-slate-300">Balances, wallet creation, deposits and withdrawals are unavailable for this network. Other networks continue independently.</p></Panel>}
    {draft.error && <InlineError message={draft.error.message} onRetry={() => draft.refetch()}/>}
    {draft.data && network && <Panel className="p-5"><ProfileForm key={`${network.id}:${draft.data.version}`} draft={draft.data} network={network} canEdit={session.data?.canSecondApprove === true}/></Panel>}
  </div>;
}
