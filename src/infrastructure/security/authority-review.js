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

export async function reviewAuthorityRequest(db, { reference, reviewer, action }) {
  if (!['approve','reject'].includes(action) || typeof reviewer !== 'string' || !reviewer) throw new Error('Invalid review');
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(`SELECT * FROM authority_review_requests
      WHERE reference=$1 AND expires_at>clock_timestamp() FOR UPDATE`, [reference]);
    const row = result.rows[0];
    if (!row || row.status !== 'pending' || row.reviewers.includes(reviewer)) throw new Error('Request expired, already reviewed, or requires another administrator');
    const reviewers = [...row.reviewers, reviewer];
    const status = action === 'reject' ? 'rejected' : reviewers.length >= 2 ? 'approved' : 'pending';
    if (status === 'approved') {
      // The business identity is immutable. The exact fresh message is bound
      // by the Authority on consumption after its independent RPC checks.
      await client.query(`INSERT INTO signer_authority_approvals(reference,context,max_fee_lamports,expires_at)
        VALUES($1,$2::jsonb,$3,LEAST($4::timestamptz,clock_timestamp()+interval '5 minutes'))`,
        [reference, JSON.stringify(reviewContext(row.context)), row.max_fee_lamports, row.expires_at]);
    }
    await client.query(`UPDATE authority_review_requests SET status=$2,reviewers=$3,reviewed_at=clock_timestamp() WHERE reference=$1`,
      [reference, status, reviewers]);
    await client.query(`INSERT INTO authority_review_audit(reference,reviewer,action) VALUES($1,$2,$3)`, [reference,reviewer,action]);
    await client.query('COMMIT');
    return { reference, status, reviewers };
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
