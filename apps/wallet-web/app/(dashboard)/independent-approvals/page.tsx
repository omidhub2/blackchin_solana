'use client';

import { useQuery } from '@tanstack/react-query';
import { DataTable, type Column } from '@/components/data-table';
import { PageHeader } from '@/components/page-header';
import { StatusBadge } from '@/components/status-badge';
import { api } from '@/lib/api';
import { formatDateTime, formatSol, shortAddress } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import type { ListResponse, WithdrawalRecord } from '@/lib/types';

export default function IndependentApprovalsPage() {
  const {t}=useI18n();
  const panel=useQuery({queryKey:['authority-review-url'],queryFn:()=>api.get<{url:string|null}>('/authority-review')});
  const requests=useQuery({queryKey:['pending-independent-approvals'],queryFn:async()=>{
    const items:WithdrawalRecord[]=[];
    for(let offset=0;;offset+=200){
      const page=await api.get<ListResponse<WithdrawalRecord>>('/withdrawals',{status:'processing',limit:200,offset});
      items.push(...page.items.filter(row=>row.workflowStage==='awaiting_authority'));
      if(page.items.length<200)break;
    }
    return items;
  },refetchInterval:10000});
  const columns:Column<WithdrawalRecord>[]=[
    {key:'key',header:'Request',render:row=><span className="mono break-all">{row.idempotencyKey}</span>},
    {key:'tenant',header:'Tenant',render:row=>row.tenantId},
    {key:'from',header:'Source',render:row=><span title={row.fromPublicKey}>{shortAddress(row.fromPublicKey,8)}</span>},
    {key:'to',header:'Destination',render:row=><span title={row.toPublicKey}>{shortAddress(row.toPublicKey,8)}</span>},
    {key:'amount',header:'SOL',render:row=>formatSol(row.amountLamports)},
    {key:'stage',header:'Status',render:row=><StatusBadge status={row.workflowStage}/>},
    {key:'created',header:'Created',render:row=>formatDateTime(row.createdAt)},
    {key:'review',header:'Independent review',render:row=>panel.data?.url
      ? <a className="btn-secondary" href={`${panel.data.url}?reference=${encodeURIComponent(row.approvalReference ?? '')}`} target="_blank" rel="noopener noreferrer">View request and expiry</a>
      : <span className="text-amber-300">Review panel not configured</span>}
  ];
  return <div className="space-y-6">
    <PageHeader title={t('nav.independentApprovals')} subtitle="Transfers requiring the designated second administrator's approval."/>
    <p className="text-sm text-slate-400">Transfers from a nonzero Child to Child 0 of the same HD wallet are automatically authorized after independent registry verification. All other transfers require the second administrator. Approval and expiry controls are available only to that account in the independent panel.</p>
    {panel.error ? <p role="alert" className="text-rose-300">Unable to load the independent review panel.</p> : null}
    <DataTable columns={columns} rows={requests.data??[]} loading={requests.isLoading} error={requests.error?.message??null} onRetry={()=>requests.refetch()} emptyTitle="No transfers awaiting independent approval"/>
  </div>;
}
