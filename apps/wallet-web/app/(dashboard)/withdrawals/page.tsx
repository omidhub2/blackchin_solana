'use client';

import { useQuery } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { useState } from 'react';

import { DataTable, type Column } from '@/components/data-table';
import { PageHeader } from '@/components/page-header';
import { StatusBadge } from '@/components/status-badge';
import { api } from '@/lib/api';
import { explorerUrl, formatDateTime, formatSol, shortAddress, shortSignature } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import type { ListResponse, WithdrawalRecord } from '@/lib/types';

const statuses = ['all', 'processing', 'completed', 'failed'];

export default function WithdrawalsPage() {
  const { t } = useI18n();
  const [status, setStatus] = useState('all');

  const authorityReview = useQuery({
    queryKey: ['authority-review-url'],
    queryFn: () => api.get<{ url: string | null }>('/authority-review')
  });
  const withdrawals = useQuery({
    queryKey: ['withdrawals', status],
    queryFn: () => api.get<ListResponse<WithdrawalRecord>>('/withdrawals', {
      limit: 200,
      status: status === 'all' ? undefined : status
    }),
    refetchInterval: 10000
  });

  const columns: Column<WithdrawalRecord>[] = [
    { key: 'key', header: 'Idempotency key', render: (row) => <span className="mono text-slate-300">{shortAddress(row.idempotencyKey, 10)}</span> },
    { key: 'from', header: 'Source', render: (row) => <span className="mono text-slate-300">{shortAddress(row.fromPublicKey, 6)}</span> },
    { key: 'to', header: 'Destination', render: (row) => <span className="mono text-slate-300">{shortAddress(row.toPublicKey, 6)}</span> },
    { key: 'amount', header: t('common.amount'), render: (row) => <span className="mono text-slate-100">{formatSol(row.amountLamports)} SOL</span> },
    { key: 'signature', header: t('common.signature'), render: (row) => {
      const link = explorerUrl(row.network, row.signature);
      return row.signature ? (
        <span className="inline-flex items-center gap-1.5">
          <span className="mono text-slate-300">{shortSignature(row.signature)}</span>
          {link ? <a href={link} target="_blank" rel="noreferrer" className="text-cyan-400 hover:text-cyan-300"><ExternalLink size={12} /></a> : null}
        </span>
      ) : <span className="text-slate-500">—</span>;
    } },
    { key: 'status', header: t('common.status'), render: (row) => <StatusBadge status={row.status} /> },
    { key: 'phase', header: 'Signing stage', render: (row) => <div className="space-y-1">
      <StatusBadge status={row.workflowStage === 'reserved' && row.status !== 'processing' ? row.status : row.workflowStage ?? row.status} />
      {row.lastErrorCode ? <p className="text-xs text-rose-300">{row.lastErrorCode}</p> : null}
      <details className="text-xs text-slate-400"><summary className="cursor-pointer">Stage history</summary>
        {(row.workflowHistory ?? []).map((event, index) => <p key={index}>{formatDateTime(event.at)}: {event.stage} ({event.status}) {event.errorCode ?? ''}</p>)}
      </details>
    </div> },
    { key: 'created', header: t('common.created'), render: (row) => <span className="text-[11px] text-slate-500">{formatDateTime(row.createdAt)}</span> }
  ];

  return (
    <div className="space-y-6">
      <PageHeader title={t('withdrawals.title')} subtitle={t('withdrawals.subtitle')}
        actions={authorityReview.data?.url ? <a className="btn-primary" href={authorityReview.data.url} target="_blank" rel="noopener noreferrer">Independent Authority review</a> : undefined} />
      <p className="text-sm text-slate-400">Awaiting authority means no signature has been requested from Rust. The designated second administrator reviews requests in the independent panel. After approval, resume with the same withdrawal idempotency key. Reconciliation required means the signer outcome must be recovered before any new send.</p>
      <DataTable
        columns={columns}
        rows={withdrawals.data?.items ?? []}
        loading={withdrawals.isLoading}
        error={withdrawals.error ? withdrawals.error.message : null}
        onRetry={() => withdrawals.refetch()}
        emptyTitle={t('common.noData')}
        toolbar={
          <select value={status} onChange={(event) => setStatus(event.target.value)} className="select w-auto !py-2 text-xs">
            {statuses.map((item) => <option key={item} value={item}>{item === 'all' ? t('common.all') : item}</option>)}
          </select>
        }
      />
    </div>
  );
}