/** Read-only notification projection; no access to private Authority storage. */
export const NOTIFICATION_CATEGORIES = ['deposits','withdrawals','transactions','wallets','hd-wallets','child-wallets','hot-wallets','security','webhooks','activity'];

export async function dashboardNotifications(db, seen = {}) {
  const read = {};
  for (const category of NOTIFICATION_CATEGORIES) {
    const value = seen[category];
    if (value !== undefined && (typeof value !== 'string' || !Number.isFinite(Date.parse(value)))) throw new TypeError('Invalid notification cursor');
    read[category] = value ?? '1970-01-01T00:00:00.000Z';
  }
  const result = await db.query(`WITH source AS (
    SELECT 'outbox:'||id AS key,event_type,tenant_id,network,wallet_public_key,hd_wallet_id,payload,created_at
      FROM webhook_outbox WHERE created_at>=now()-interval '7 days'
      AND event_type IN ('wallet.created','wallet.child.created','deposit.detected','deposit.confirmed','deposit.credited','deposit.failed',
        'withdrawal.confirmed','withdrawal.failed','transaction.under_review')
    UNION ALL
    SELECT 'activity:'||id,event_type,tenant_id,network,wallet_public_key,hd_wallet_id,payload,created_at
      FROM operational_events WHERE created_at>=now()-interval '7 days'
      AND (event_type LIKE 'tenant%' OR event_type LIKE 'api_credential.%' OR event_type LIKE 'hot_wallet.%'
        OR event_type IN ('webhook.failed','webhook.delivered','webhook_endpoint.created','webhook_endpoint.rotated'))
  ), classified AS (
    SELECT *,CASE
      WHEN event_type LIKE 'deposit.%' THEN 'deposits'
      WHEN event_type LIKE 'withdrawal.%' OR (event_type='transaction.under_review' AND payload->>'idempotencyKey' IS NOT NULL) THEN 'withdrawals'
      WHEN event_type LIKE 'transaction.%' THEN 'transactions'
      WHEN event_type='wallet.child.created' THEN 'child-wallets'
      WHEN event_type='wallet.created' AND hd_wallet_id IS NOT NULL THEN 'hd-wallets'
      WHEN event_type LIKE 'hot_wallet.%' THEN 'hot-wallets'
      WHEN event_type LIKE 'wallet.%' THEN 'wallets'
      WHEN event_type LIKE 'webhook%' THEN 'webhooks'
      WHEN event_type LIKE 'tenant_withdrawal.%' OR event_type LIKE 'api_credential.%' THEN 'security'
      ELSE 'activity' END AS category FROM source WHERE COALESCE(payload->>'demo','false')<>'true'
  ), latest AS (
    SELECT DISTINCT ON (category,COALESCE(network,''),tenant_id,wallet_public_key,
      CASE WHEN category IN ('deposits','withdrawals','transactions')
        THEN COALESCE(payload->>'idempotencyKey',payload->>'signature',key)
        WHEN event_type IN ('webhook.failed','webhook.delivered') THEN COALESCE(payload->>'eventId',key) ELSE key END) *
    FROM classified ORDER BY category,COALESCE(network,''),tenant_id,wallet_public_key,
      CASE WHEN category IN ('deposits','withdrawals','transactions')
        THEN COALESCE(payload->>'idempotencyKey',payload->>'signature',key)
        WHEN event_type IN ('webhook.failed','webhook.delivered') THEN COALESCE(payload->>'eventId',key) ELSE key END,
      created_at DESC,key DESC
  ), unread AS (
    SELECT * FROM latest WHERE event_type<>'webhook.delivered'
      AND created_at>COALESCE(($1::jsonb->>category)::timestamptz,'epoch'::timestamptz)
  ), totals AS (SELECT category,count(*)::int AS count FROM unread GROUP BY category),
  recent AS (SELECT * FROM unread ORDER BY created_at DESC,key DESC LIMIT 50)
  SELECT COALESCE((SELECT jsonb_object_agg(category,count) FROM totals),'{}'::jsonb) AS counts,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('id',key,'category',category,'eventType',event_type,
      'tenantId',tenant_id::text,'walletPublicKey',wallet_public_key,'payload',payload,'createdAt',created_at)
      ORDER BY created_at DESC,key DESC) FROM recent),'[]'::jsonb) AS items,
    (SELECT to_char(max(created_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') FROM source) AS watermark`, [JSON.stringify(read)]);
  return { ...result.rows[0], retentionDays: 7 };
}
