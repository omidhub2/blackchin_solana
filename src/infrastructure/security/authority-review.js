import { createHash, timingSafeEqual } from 'node:crypto';

const FIELDS = ['operation','tenantId','hdWalletId','network','accountIndex','publicKey','toPublicKey','lamports','intentId'];
export function reviewContext(context) {
  if (!['sign','lookup-intent'].includes(context?.operation)) throw new Error('Unsupported review operation');
  return Object.fromEntries(FIELDS.map(key => [key, context[key]]));
}
export function sameReviewContext(a, b) {
  return JSON.stringify(reviewContext(a)) === JSON.stringify(reviewContext(b));
}

// Called only AFTER identity/transfer validation and only when no approval exists.
export async function enqueueAuthorityReview(db, reference, context, maxFee = 5000) {
  const business = reviewContext(context);
  await db.query(`INSERT INTO authority_review_requests(reference,context,max_fee_lamports)
    VALUES($1,$2::jsonb,$3) ON CONFLICT(reference) DO NOTHING`, [reference, JSON.stringify(business), maxFee]);
  const result = await db.query(`SELECT context,status,expires_at FROM authority_review_requests WHERE reference=$1`, [reference]);
  const row = result.rows[0];
  if (!row || !sameReviewContext(row.context, business) || row.status !== 'pending' || new Date(row.expires_at).getTime() <= Date.now()) {
    throw new Error('Independent authorization rejected');
  }
  const error = new Error('Awaiting independent administrator approval');
  error.code = 'AUTHORITY_APPROVAL_PENDING';
  throw error;
}

export async function reviewAuthorityRequest(db, { reference, reviewer, action, isSecondApprover = false, expiresAt = null }) {
  if (!isSecondApprover || !['approve','reject'].includes(action) || typeof reviewer !== 'string' || !reviewer) throw new Error('Invalid review');
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(`SELECT * FROM authority_review_requests
      WHERE reference=$1 AND expires_at>clock_timestamp() FOR UPDATE`, [reference]);
    const row = result.rows[0];
    if (!row || row.status !== 'pending') throw new Error('Request expired or was already decided');
    const reviewers = [...new Set([...row.reviewers, reviewer])];
    const status = action === 'reject' ? 'rejected' : 'approved';
    const grantExpiry = action === 'approve' ? new Date(expiresAt ?? Math.min(Date.now()+300000,new Date(row.expires_at).getTime())) : null;
    if (grantExpiry && (!Number.isFinite(grantExpiry.getTime()) || grantExpiry.getTime()<Date.now()+30000 ||
        grantExpiry.getTime()>Date.now()+900000 || grantExpiry.getTime()>new Date(row.expires_at).getTime())) throw new Error('Expiry must be within 30 seconds to 15 minutes and the request deadline');
    if (status === 'approved') {
      // The business identity is immutable. The exact fresh message is bound
      // by the Authority on consumption after its independent RPC checks.
      await client.query(`INSERT INTO signer_authority_approvals(reference,context,max_fee_lamports,expires_at)
        VALUES($1,$2::jsonb,$3,$4::timestamptz)`,
        [reference, JSON.stringify(reviewContext(row.context)), row.max_fee_lamports, grantExpiry.toISOString()]);
    }
    await client.query(`UPDATE authority_review_requests SET status=$2,reviewers=$3,reviewed_at=clock_timestamp(),grant_expires_at=$4 WHERE reference=$1`,
      [reference, status, reviewers, grantExpiry]);
    await client.query(`INSERT INTO authority_review_audit(reference,reviewer,action,details) VALUES($1,$2,$3,$4::jsonb)`, [reference,reviewer,action,JSON.stringify({grantExpiresAt:grantExpiry?.toISOString()??null})]);
    await client.query('COMMIT');
    return { reference, status, reviewers, grantExpiresAt:grantExpiry?.toISOString()??null };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
}

export const digest = value => createHash('sha256').update(value).digest('hex');
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
