import { randomBytes } from 'node:crypto';
import { randomUUID, fail, id } from './domain.mjs';
import { validateWebhookDestination } from '../../src/infrastructure/security/ssrf-guard.js';
import { pinnedHttpsRequest } from '../../src/infrastructure/webhooks/pinned-https.js';
import { buildSignatureHeader } from '../../src/infrastructure/webhooks/webhook-signature.js';

export function createTronWebhooks({ db, networkId, cipher, send = pinnedHttpsRequest }) {
  const aad = (tenantId, endpointId) => `tron-webhook:${networkId}:${tenantId}:${endpointId}`;
  return {
    async list(tenantId) { return { items: (await db.query('SELECT id,url,enabled,created_at FROM tron_webhook_endpoints WHERE network_id=$1 AND tenant_id=$2', [networkId, id(tenantId)])).rows }; },
    async disable(tenantId,endpointId) {
      const result=await db.query('UPDATE tron_webhook_endpoints SET enabled=false WHERE network_id=$1 AND tenant_id=$2 AND id=$3 RETURNING id,enabled',[networkId,id(tenantId),endpointId]);
      if(!result.rows.length)throw fail('WEBHOOK_NOT_FOUND','Webhook endpoint not found',404);
      return result.rows[0];
    },
    async create(tenantId, url) {
      if (!(await validateWebhookDestination(url)).ok) throw fail('INVALID_WEBHOOK_DESTINATION');
      const endpointId = randomUUID(), secret = randomBytes(32).toString('hex');
      const envelope = cipher.encrypt(secret, { aad: aad(id(tenantId), endpointId) });
      await db.query('INSERT INTO tron_webhook_endpoints(network_id,tenant_id,id,url,secret_envelope) VALUES($1,$2,$3,$4,$5::jsonb)', [networkId, tenantId, endpointId, url, JSON.stringify(envelope)]);
      return { id: endpointId, url, secret, warning: 'Save the webhook secret now. It is returned only once.' };
    },
    async run() {
      const client = await db.connect(); let locked = false;
      try {
        locked = (await client.query('SELECT pg_try_advisory_lock(hashtext($1)::bigint) AS locked', [networkId + ':webhooks'])).rows[0].locked;
        if (!locked) return;
        const events = (await client.query('SELECT * FROM tron_outbox WHERE network_id=$1 AND delivered_at IS NULL AND available_at<=now() ORDER BY created_at LIMIT 20', [networkId])).rows;
        for (const event of events) {
          const endpoints = (await client.query('SELECT * FROM tron_webhook_endpoints WHERE network_id=$1 AND tenant_id=$2 AND enabled=true AND created_at<=$3', [networkId, event.tenant_id, event.created_at])).rows;
          let delivered = true;
          for (const endpoint of endpoints) {
            try {
              const e = endpoint.secret_envelope, secret = cipher.decrypt(e.ciphertext, e.iv, e.authTag, { aad: aad(event.tenant_id, endpoint.id), keyVersion: e.keyVersion });
              const body = JSON.stringify({ id: event.id, networkId, tenantId: event.tenant_id, type: event.event_type, data: event.payload });
              const response = await send(endpoint.url, { method: 'POST', signal: AbortSignal.timeout(5000), body,
                headers: { 'Content-Type': 'application/json', 'X-Blackchin-Event-Id': event.id, 'X-Blackchin-Event-Type': event.event_type,
                  'X-Blackchin-Signature': buildSignatureHeader({ secret, eventId: event.id, body }) } });
              if (response.status < 200 || response.status >= 300) delivered = false;
            } catch { delivered = false; }
          }
          await client.query('UPDATE tron_outbox SET attempts=attempts+1,delivered_at=$3,available_at=now()+interval \'30 seconds\' WHERE network_id=$1 AND id=$2', [networkId, event.id, delivered ? new Date() : null]);
        }
      } finally { if (locked) await client.query('SELECT pg_advisory_unlock(hashtext($1)::bigint)', [networkId + ':webhooks']).catch(() => {}); client.release(); }
    }
  };
}
