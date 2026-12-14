/** Offline operator recovery. Never signs, broadcasts, or deletes evidence. */
import { execFileSync } from 'node:child_process';
import pg from 'pg';

const [tenant,key,confirmation]=process.argv.slice(2);
if (process.platform !== 'linux' || process.getuid() !== 0 || !/^[1-9][0-9]*$/.test(tenant??'') ||
    !/^[A-Za-z0-9._:-]{16,128}$/.test(key??'') || confirmation !== 'RESOLVE-UNSIGNED') {
  throw new Error('As root: node --env-file=/etc/blackchin-production/api.env scripts/resolve-unsigned-withdrawal.mjs TENANT KEY RESOLVE-UNSIGNED');
}
if (process.env.SOLANA_NETWORK !== 'mainnet-beta') throw new Error('Explicit Mainnet environment required');
for (const unit of ['blackchin-api','blackchin-signer','blackchin-authority','blackchin-authority-review','blackchin-dashboard-authority-review']) {
  const output=execFileSync('systemctl',['show',unit,'--property=ActiveState','--property=MainPID'],{encoding:'utf8'});
  const values=Object.fromEntries(output.trim().split('\n').map(line=>line.split('=')));
  if (!['inactive','failed'].includes(values.ActiveState) || values.MainPID !== '0') throw new Error('Stop '+unit+' completely before offline recovery');
}
const local=(database,sql)=>execFileSync('sudo',['-u','postgres','psql','-X','-A','-t','-v','ON_ERROR_STOP=1','-d',database,'-c',sql],{encoding:'utf8'}).trim();
// Inputs are restricted above: no quotes, slashes or SQL metacharacters.
const predicate=`tenant_id='${tenant}' AND intent_id='${key}'`;
if (local('blackchin_signer_mainnet',`SELECT count(*) FROM signer_intents WHERE ${predicate}`) !== '0') {
  throw new Error('Signer intent exists: use signature recovery, never mark this request unsigned');
}
local('blackchin_authority_mainnet',`UPDATE signer_authority_approvals SET enabled=false
  WHERE context->>'tenantId'='${tenant}' AND context->>'intentId'='${key}'`);
if (local('blackchin_authority_mainnet',`SELECT count(*) FROM signer_authority_approvals
  WHERE context->>'tenantId'='${tenant}' AND context->>'intentId'='${key}' AND capability IS NOT NULL
  AND to_timestamp((convert_from(decode(capability->>'payload','base64'),'UTF8')::jsonb->>'expiresAt')::bigint)>clock_timestamp()`) !== '0') {
  throw new Error('An issued capability has not expired. Leave services stopped, wait at least 90 seconds and inspect again');
}
local('blackchin_authority_mainnet',`UPDATE authority_review_requests SET status='rejected',reviewed_at=now()
  WHERE context->>'tenantId'='${tenant}' AND context->>'intentId'='${key}' AND status='pending'`);
const db=new pg.Client({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:5000});
try {
  await db.connect(); await db.query('BEGIN');
  const found=await db.query(`SELECT network,status,workflow_stage,transaction_signature,signing_context FROM api_idempotency_keys
    WHERE tenant_id=$1 AND idempotency_key=$2 AND operation='withdrawal' FOR UPDATE`,[tenant,key]);
  const row=found.rows[0];
  if(row?.status==='failed'&&row.workflow_stage==='verified_unsigned'&&!row.transaction_signature){
    await db.query('COMMIT');
    console.log('Original unsigned reservation was already resolved; audit evidence preserved.');
  }else{
  if (!row || row.network!=='mainnet-beta' || row.status!=='processing' || row.transaction_signature ||
      row.signing_context?.intentId!==key || row.signing_context?.tenantId!==tenant) throw new Error('Application record is not an unsigned matching Mainnet intent');
  const result=await db.query(`UPDATE api_idempotency_keys SET status='failed',workflow_stage='verified_unsigned',
    last_error_code='OPERATOR_VERIFIED_NO_SIGNER_INTENT',updated_at=now()
    WHERE tenant_id=$1 AND idempotency_key=$2 AND status='processing' AND transaction_signature IS NULL RETURNING id`,[tenant,key]);
  if (result.rowCount!==1) throw new Error('Recovery state changed');
  await db.query('COMMIT');
  console.log('Unsigned reservation resolved with audit history. Original request preserved. No funds sent. Restart services after reviewing output.');
  }
} catch(error) {
  await db.query('ROLLBACK').catch(()=>{});
  console.error('Recovery stopped:',error.message);
  process.exitCode=1;
} finally { await db.end(); }
