import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { emitEvent } from '../src/infrastructure/database/webhook-outbox.repository.js';
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 8000 });
try {
  await db.connect(); const eventId = randomUUID();
  await emitEvent(db, { eventId, eventType: 'transaction.under_review', tenantId: '1', network: 'mainnet-beta', returnMinimal: true,
    payload: { demo: true, eventType: 'transaction.under_review', status: 'test', message: 'Verified webhook delivery test. No payment was requested or sent.' } });
  console.log(JSON.stringify({ eventId }));
} catch { console.error('Webhook test could not be queued.'); process.exitCode = 1; }
finally { await db.end(); }
