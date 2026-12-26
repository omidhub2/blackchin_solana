import { randomUUID } from 'node:crypto';
import { TON } from './domain.mjs';

export async function transaction(db, fn) {
  const client=await db.connect();
  try {await client.query('BEGIN');const value=await fn(client);await client.query('COMMIT');return value;}
  catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
  finally{client.release();}
}
export async function emit(client,tenantId,eventType,payload) {
  const eventId=randomUUID();
  await client.query('INSERT INTO ton_webhook_outbox(event_id,network_id,tenant_id,event_type,payload) VALUES($1,$2,$3,$4,$5::jsonb)',
    [eventId,TON.id,tenantId,eventType,JSON.stringify({networkId:TON.id,...payload})]);
  return eventId;
}
