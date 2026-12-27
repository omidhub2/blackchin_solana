import {assertNetworkChildDestination} from '../../src/core/wallets/child-destination.js';
import {walwelTransferFeeCeiling} from '../../src/infrastructure/security/walwel-transfer-proof.js';
import { amount, address, assetId, digest, fail, formatAtomic, id, network, parseAtomic, randomUUID, assertSignedIntent } from './domain.mjs';
import {scannerReadiness} from './scanner-health.mjs';

export async function transaction(db, fn) {
  const client = await db.connect();
  try { await client.query('BEGIN'); const value = await fn(client); await client.query('COMMIT'); return value; }
  catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; } finally { client.release(); }
}
export async function emit(db, networkId, tenantId, eventType, payload) {
  await db.query('INSERT INTO tron_outbox(id,network_id,tenant_id,event_type,payload) VALUES($1,$2,$3,$4,$5::jsonb)', [randomUUID(), networkId, tenantId, eventType, JSON.stringify({ networkId, ...payload })]);
}
const QUOTA_SQL="SELECT COALESCE(sum(amount_atomic),0)::text AS used FROM tron_withdrawals WHERE network_id=$1 AND tenant_id=$2 AND asset_id=$3 AND (created_at>=date_trunc('day',now()) OR updated_at>=date_trunc('day',now()) OR status IN('awaiting_authority','signing','signed','broadcast','under_review')) AND status NOT IN('failed','rejected')";
export function createTronEngine({ db, networkId, rpc, executionEnabled = false, withdrawalsEnabled = true, autoTenantSetup = false, certifySetup = null, networkPolicy = null, now = () => Date.now() }) {
  const config = network(networkId), tenant = value => id(value);
  const query = (sql, params = []) => db.query(sql, [networkId, ...params]);
  const execute = () => { if (!executionEnabled) throw fail('TRON_EXECUTION_DISABLED', 'Execution is not activated for this network', 503); };
  async function asset(assetKey, executor = db) {
    const row = (await executor.query('SELECT * FROM tron_assets WHERE network_id=$1 AND id=$2 AND enabled=true', [networkId, assetKey])).rows[0];
    if (!row) throw fail('ASSET_NOT_ENABLED', 'Select a verified enabled asset', 400);
    return row;
  }
  const destinationRule = (tenantId, owned, to, executor = db) => assertNetworkChildDestination({db:executor,table:'tron_accounts',networkId:networkId,tenantId,account:owned,to,normalize:address,error:(message,code,status)=>fail(code,message,status)});
  async function account(tenantId, accountId, executor = db, lock = false) {
    const row = (await executor.query(`SELECT a.*,r.status AS root_status FROM tron_accounts a JOIN tron_roots r ON r.network_id=a.network_id AND r.tenant_id=a.tenant_id AND r.id=a.root_id
      WHERE a.network_id=$1 AND a.tenant_id=$2 AND a.id=$3${lock ? ' FOR UPDATE OF a' : ''}`, [networkId, tenant(tenantId), accountId])).rows[0];
    if (!row) throw fail('ACCOUNT_NOT_FOUND', 'Account not found', 404);
    return row;
  }
  const publicWithdrawal = row => ({ id: row.id, networkId, idempotencyKey: row.idempotency_key, status: row.status,
    accountId: row.account_id, assetId: row.asset_id, to: row.destination, amountAtomic: row.amount_atomic,
    hash: row.tx_hash, ...(row.signing_context?.usdQuote?{usdValue:formatAtomic(row.signing_context.usdQuote.usdMicro,6),usdPriceTimestamp:row.signing_context.usdQuote.timestamp}:{}), errorCode: row.error_code, expiresAt: row.expires_at, createdAt: row.created_at });
  return {
    networkId, rpc, networkPolicy,
    async health() {
      const instance = (await db.query('SELECT * FROM tron_instance')).rows;
      if (instance.length !== 1 || instance[0].network_id !== networkId || instance[0].chain_id !== config.chainId) throw fail('TRON_DATABASE_NETWORK_MISMATCH');
      await rpc.verifyNetworkIdentity();
      const workers = (await db.query('SELECT * FROM tron_worker_health')).rows;
      const required = withdrawalsEnabled ? ['custody', 'scanner', 'withdrawals'] : ['custody', 'scanner'];
      const executionReady = executionEnabled && required.every(name => workers.some(row => row.name === name && row.status === 'ok' && now() - new Date(row.last_success).getTime() < 60000));
      const quarantined = (await db.query("SELECT network_id FROM tron_scanner_cursor WHERE status='quarantined'")).rows.length > 0;
      const cursor=(await db.query('SELECT height,block_hash FROM tron_scanner_cursor WHERE network_id=$1',[networkId])).rows[0];
      const {caughtUp,...scanner}=await scannerReadiness({cursor,head:await rpc.finalizedHeight(),quarantined,rpc,now:now()});
      return { ready: true, networkId, chainId: config.chainId, symbol: config.symbol, policyMode:networkPolicy?.mode??'per-asset', withdrawalsEnabled, executionReady: executionReady && caughtUp, ...scanner, workers };
    },
    async assets() { return { items: (await query('SELECT * FROM tron_assets WHERE network_id=$1 ORDER BY kind,id')).rows }; },
    async roots(tenantId) { return { items: (await query('SELECT * FROM tron_roots WHERE network_id=$1 AND ($2::text IS NULL OR tenant_id=$2) ORDER BY created_at DESC LIMIT 200', [tenantId ?? null])).rows }; },
    async accounts(tenantId, rootId = null) { return { items: (await query('SELECT * FROM tron_accounts WHERE network_id=$1 AND ($2::text IS NULL OR tenant_id=$2) AND ($3::uuid IS NULL OR root_id=$3) ORDER BY root_id,account_index LIMIT 500', [tenantId ?? null, rootId])).rows }; },
    async createRoot(tenantId, { label, ownerId = null, kind = 'hd' }, requester = null) {
      execute(); tenant(tenantId);
      if (typeof label !== 'string' || !label.trim() || label.length > 100 || !['hd', 'hot'].includes(kind)) throw fail('INVALID_WALLET_INPUT', 'Wallet name and type are required', 400);
      const rootId = randomUUID(), operationId = randomUUID();
      const context = { id: operationId, operation: 'create', networkId, chainId: config.chainId, tenantId, rootId, requester, expiresAt: now() + 900000 };
      if (autoTenantSetup && requester?.kind === 'tenant') { if (!certifySetup) throw fail('WALLET_SETUP_PROOF_REQUIRED'); context.setupProof = certifySetup(context); }
      await transaction(db, async client => {
        await client.query('INSERT INTO tron_roots(network_id,tenant_id,id,label,owner_id,kind) VALUES($1,$2,$3,$4,$5,$6)', [networkId, tenantId, rootId, label.trim(), ownerId, kind]);
        await client.query('INSERT INTO tron_operations(network_id,tenant_id,id,kind,context,context_hash,expires_at) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7)', [networkId, tenantId, operationId, 'create', JSON.stringify(context), digest(context), new Date(context.expiresAt)]);
        await emit(client, networkId, tenantId, 'wallet.provisioning', { rootId, operationId });
      });
      const manual = !(autoTenantSetup && requester?.kind === 'tenant');
      return { rootId, operationId, status: manual ? 'awaiting_authority' : 'processing', requiresAuthorityApproval: manual };
    },
    async derive(tenantId, rootId, count = 1, requester = null) {
      execute(); tenant(tenantId);
      if (!Number.isInteger(count) || count < 1 || count > 50) throw fail('INVALID_CHILD_COUNT', 'Count must be 1-50', 400);
      return transaction(db, async client => {
        const root = (await client.query('SELECT * FROM tron_roots WHERE network_id=$1 AND tenant_id=$2 AND id=$3 FOR UPDATE', [networkId, tenantId, rootId])).rows[0];
        if (!root || root.status !== 'active') throw fail('ROOT_NOT_ACTIVE');
        const start = Number(root.next_index);
        if (start + count > 2147483648 || root.kind === 'hot' && (start !== 0 || count !== 1)) throw fail('CHILD_LIMIT_EXCEEDED');
        const operations = [];
        for (let index = start; index < start + count; index++) {
          const context = { id: randomUUID(), operation: 'derive', networkId, chainId: config.chainId, tenantId, rootId, accountIndex: index, requester, expiresAt: now() + 900000 };
          if (autoTenantSetup && requester?.kind === 'tenant') { if (!certifySetup) throw fail('WALLET_SETUP_PROOF_REQUIRED'); context.setupProof = certifySetup(context); }
          await client.query('INSERT INTO tron_operations(network_id,tenant_id,id,kind,context,context_hash,expires_at) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7)', [networkId, tenantId, context.id, 'derive', JSON.stringify(context), digest(context), new Date(context.expiresAt)]);
          operations.push({ operationId: context.id, accountIndex: index });
        }
        await client.query('UPDATE tron_roots SET next_index=$4 WHERE network_id=$1 AND tenant_id=$2 AND id=$3', [networkId, tenantId, rootId, start + count]);
        const manual = !(autoTenantSetup && requester?.kind === 'tenant');
        return { rootId, operations, status: manual ? 'awaiting_authority' : 'processing', requiresAuthorityApproval: manual };
      });
    },
    async balance(tenantId, accountId, assetKey) {
      const owned = await account(tenantId, accountId), selected = await asset(assetKey);
      await rpc.verifyNetworkIdentity();
      const info=rpc.getBalanceInfo?await rpc.getBalanceInfo(owned.address,selected):{amountAtomic:await rpc.getBalance(owned.address,selected)};
      const atomic=info.amountAtomic;
      return { networkId, accountId, assetId: selected.id, symbol: selected.symbol, decimals: selected.decimals, amountAtomic: atomic, amount: formatAtomic(atomic, selected.decimals),...(typeof info.activated==='boolean'?{activated:info.activated}:{}) };
    },
    async estimate(tenantId, input, requester = null) {
      const owned = await account(tenantId, input.accountId), selected = await asset(input.assetId);
      if (owned.status !== 'active' || owned.root_status !== 'active') throw fail('WALLET_INACTIVE');
      await destinationRule(tenantId, owned, address(input.to));
      const atomic = amount(parseAtomic(input.amount, selected.decimals));
      return { networkId, assetId: selected.id, symbol: selected.symbol, decimals: selected.decimals,
        ...await rpc.estimate({ from: owned.address, to: address(input.to), asset: selected, amountAtomic: atomic }), ...(networkPolicy&&requester?.purpose!=='walwel'?{usdQuote:await networkPolicy.quote(selected,atomic)}:{}) };
    },
    async submit(tenantId, key, input, requester = null) {
      if (!withdrawalsEnabled) throw fail('WITHDRAWALS_DISABLED', 'This network is in receive-only mode.', 403);
      execute(); tenant(tenantId); id(key);
      if ((await db.query("SELECT network_id FROM tron_scanner_cursor WHERE status='quarantined'")).rows.length) throw fail('SCANNER_QUARANTINED');
      const to = address(input.to), selected = await asset(input.assetId), atomic = amount(parseAtomic(input.amount, selected.decimals));
      const requestHash = digest({ networkId, tenantId, accountId: input.accountId, assetId: selected.id, to, amountAtomic: atomic });
      return transaction(db, async client => {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [networkId + ':' + tenantId + ':' + key]);
        const existing = (await client.query('SELECT * FROM tron_withdrawals WHERE network_id=$1 AND tenant_id=$2 AND idempotency_key=$3', [networkId, tenantId, key])).rows[0];
        if (existing) { if (existing.request_hash !== requestHash) throw fail('IDEMPOTENCY_CONFLICT'); return { ...publicWithdrawal(existing), replayed: true }; }
        const owned = await account(tenantId, input.accountId, client, true);
        if (owned.status !== 'active' || owned.root_status !== 'active') throw fail('WALLET_INACTIVE');
        await destinationRule(tenantId, owned, to, client);
        let policy;
        if(requester?.purpose==='walwel')policy={max_fee:walwelTransferFeeCeiling(requester.walwelProof)};
        else if(networkPolicy)policy=await networkPolicy.check(client,tenantId,selected,atomic);
        else {
        // Serialize quota reservations without granting the API policy UPDATE permission.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [networkId+':quota:'+tenantId+':'+selected.id]);
        policy = (await client.query('SELECT * FROM tron_policies WHERE network_id=$1 AND tenant_id=$2 AND asset_id=$3', [networkId, tenantId, selected.id])).rows[0];
        if (!policy?.enabled || policy.frozen) throw fail('WITHDRAWALS_FROZEN');
        if (BigInt(atomic) > BigInt(policy.max_amount)) throw fail('WITHDRAWAL_LIMIT_EXCEEDED');
        const destination = (await client.query("SELECT address FROM tron_destinations WHERE network_id=$1 AND tenant_id=$2 AND address=$3 AND status='active'", [networkId, tenantId, to])).rows[0];
        if (!destination && requester?.purpose!=='walwel') throw fail('DESTINATION_NOT_APPROVED');
        const usage = (await client.query(QUOTA_SQL, [networkId, tenantId, selected.id])).rows[0];
        if (BigInt(usage.used) + BigInt(atomic) > BigInt(policy.daily_limit)) throw fail('DAILY_LIMIT_EXCEEDED');
        }
        const pending = (await client.query("SELECT id FROM tron_withdrawals WHERE network_id=$1 AND tenant_id=$2 AND account_id=$3 AND status IN('awaiting_authority','signing','signed','broadcast','under_review')", [networkId, tenantId, owned.id])).rows;
        if (pending.length) throw fail('WALLET_WITHDRAWAL_IN_PROGRESS');
        const estimate = await rpc.estimate({ from: owned.address, to, asset: selected, amountAtomic: atomic });
        if (requester?.purpose!=='walwel' && BigInt(estimate.maxFeeAtomic) > BigInt(policy.max_fee)) throw fail('NETWORK_FEE_LIMIT_EXCEEDED');
        if(requester?.purpose==='walwel') {
          const ceiling=walwelTransferFeeCeiling(requester.walwelProof);
          if(BigInt(estimate.maxFeeAtomic)>BigInt(ceiling))throw fail('WALWEL_FEE_REVIEW_REQUIRED');
          policy={...policy,max_fee:(BigInt(policy.max_fee)<BigInt(ceiling)?String(policy.max_fee):ceiling)};
        }
        const withdrawalId = randomUUID(), expiresAt = now() + 900000;
        const context = { id: withdrawalId, operation: 'sign', networkId, chainId: config.chainId, tenantId, rootId: owned.root_id,
          accountIndex: Number(owned.account_index), from: owned.address, to, asset: selected, amountAtomic: atomic,
          ...(requester?.purpose==='walwel'?{accountId:owned.id,idempotencyKey:key}:{}),
          ...(requester?.purpose==='walwel'?{walwelUserPolicy:true}:networkPolicy?{usdQuote:policy.usdQuote}:{}), genesisBlockId:config.genesisBlockId,txId:estimate.unsignedHash,transactionExpiresAt:estimate.transactionExpiresAt,energyFeeLimitSun:estimate.energyFeeLimitSun,maxFeeSun:String(policy.max_fee), unsigned: estimate.unsigned, unsignedHash: estimate.unsignedHash, maxFeeAtomic: String(policy.max_fee), requester, expiresAt };
        const row = (await client.query(`INSERT INTO tron_withdrawals(network_id,tenant_id,id,idempotency_key,request_hash,account_id,asset_id,destination,amount_atomic,nonce,unsigned_tx,unsigned_hash,max_fee_atomic,expires_at,signing_context)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb) RETURNING *`, [networkId, tenantId, withdrawalId, key, requestHash, owned.id, selected.id, to, atomic, estimate.nonce, estimate.unsigned, estimate.unsignedHash, policy.max_fee, new Date(expiresAt), JSON.stringify(context)])).rows[0];
        if(networkPolicy&&requester?.purpose!=='walwel')await networkPolicy.record(client,tenantId,withdrawalId,policy.usdQuote);
        await client.query('INSERT INTO tron_nonce_reservations(network_id,tenant_id,account_id,nonce,withdrawal_id) VALUES($1,$2,$3,$4,$5)', [networkId, tenantId, owned.id, estimate.nonce, withdrawalId]);
        await emit(client, networkId, tenantId, 'withdrawal.awaiting_authority', { ...publicWithdrawal(row), context });
        return { ...publicWithdrawal(row), requiresAuthorityApproval: requester?.purpose!=='walwel' };
      });
    },
    async withdrawal(tenantId, key) { const row = (await query('SELECT * FROM tron_withdrawals WHERE network_id=$1 AND tenant_id=$2 AND idempotency_key=$3', [tenant(tenantId), id(key)])).rows[0]; if (!row) throw fail('WITHDRAWAL_NOT_FOUND', 'Withdrawal not found', 404); return publicWithdrawal(row); },
    async list(tenantId, resource) {
      const tables = { withdrawals: 'tron_withdrawals', deposits: 'tron_chain_events', transactions: 'tron_chain_events', activity: 'tron_audit', destinations: 'tron_destinations', policies: 'tron_policies', operations: 'tron_operations', history: 'tron_withdrawal_history', receipts: 'tron_receipts' };
      const table = resource==='policies'&&networkPolicy?'tron_network_policies':tables[resource]; if (!table) throw fail('RESOURCE_NOT_FOUND', 'Resource not found', 404);
      const rows = (await query(`SELECT * FROM ${table} WHERE network_id=$1 AND ($2::text IS NULL OR tenant_id=$2)${resource === 'deposits' ? " AND direction='deposit'" : ''}${['destinations','policies'].includes(resource)?'':' ORDER BY created_at DESC'} LIMIT 200`, [tenantId ?? null])).rows;
      return { networkId, items: resource === 'withdrawals' ? rows.map(publicWithdrawal) : resource==='policies'&&networkPolicy?rows.map(row=>({...row,policy_mode:'network-usd'})):rows };
    },
    async overview(tenantId = null) {
      const counts = {};
      for (const [name, table] of Object.entries({ roots: 'tron_roots', accounts: 'tron_accounts', withdrawals: 'tron_withdrawals', transactions: 'tron_chain_events' })) {
        counts[name] = Number((await query(`SELECT count(*)::text AS count FROM ${table} WHERE network_id=$1 AND ($2::text IS NULL OR tenant_id=$2)`, [tenantId])).rows[0].count);
      }
      return { networkId, counts, executionEnabled };
    },
    async tagHot(tenantId, accountId, enabled) {
      await account(tenantId, accountId);
      await query('UPDATE tron_accounts SET is_hot=$4 WHERE network_id=$1 AND tenant_id=$2 AND id=$3', [tenantId, accountId, enabled === true]);
      return { accountId, isHot: enabled === true };
    }
  };
}

export function createTronWorker({ db, engine, signer, authority, authorize = async()=>false, now = () => Date.now() }) {
  const { networkId, rpc } = engine;
  let setupCursor=null,withdrawalCursor=null;
  async function finishUnsigned(client, row, status, code) {
    await client.query('UPDATE tron_withdrawals SET status=$4,error_code=$5,updated_at=now() WHERE network_id=$1 AND tenant_id=$2 AND id=$3', [networkId, row.tenant_id, row.id, status, code]);
    await client.query('UPDATE tron_nonce_reservations SET released_at=now() WHERE network_id=$1 AND tenant_id=$2 AND withdrawal_id=$3', [networkId, row.tenant_id, row.id]);
    await emit(client, networkId, row.tenant_id, 'withdrawal.' + status, { id: row.id, idempotencyKey: row.idempotency_key, errorCode: code });
  }
  return {
    async setup() {
      const rows = (await db.query("SELECT * FROM tron_operations WHERE network_id=$1 AND ($2::uuid IS NULL OR id>$2) AND status IN('awaiting_authority','under_review') ORDER BY id LIMIT 20", [networkId,setupCursor])).rows;
      setupCursor=rows.length===20?rows.at(-1).id:null;
      let firstError;
      for (const row of rows) try { await transaction(db, async client => {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [networkId + ':' + row.id]);
        const locked = (await client.query('SELECT status FROM tron_operations WHERE network_id=$1 AND tenant_id=$2 AND id=$3 FOR UPDATE', [networkId, row.tenant_id, row.id])).rows[0];
        if (!['awaiting_authority','under_review'].includes(locked.status)) return;
        let result = await signer.lookup(row.context);
        if (result.status !== 'completed') {
          if (now() > row.context.expiresAt) {
            if (now() > row.context.expiresAt + 120000) {
              result = await signer.lookup(row.context, true);
              if (result.status === 'cancelled') {
                await client.query("UPDATE tron_operations SET status='failed',result=$4::jsonb WHERE network_id=$1 AND tenant_id=$2 AND id=$3", [networkId, row.tenant_id, row.id,JSON.stringify({errorCode:'UNSIGNED_AUTHORITY_EXPIRED'})]);
                if(row.kind==='create')await client.query("UPDATE tron_roots SET status='failed' WHERE network_id=$1 AND tenant_id=$2 AND id=$3 AND status='provisioning'",[networkId,row.tenant_id,row.context.rootId]);
                await emit(client,networkId,row.tenant_id,'wallet.setup.failed',{rootId:row.context.rootId,operationId:row.id,errorCode:'UNSIGNED_AUTHORITY_EXPIRED'});
              }
            }
            return;
          }
          await authority.enqueue(row.context);
          const grant = await authority.grant(row.context);
          if (grant.status === 'rejected') {
            await client.query("UPDATE tron_operations SET status='rejected' WHERE network_id=$1 AND tenant_id=$2 AND id=$3", [networkId, row.tenant_id, row.id]);
            if(row.kind==='create')await client.query("UPDATE tron_roots SET status='rejected' WHERE network_id=$1 AND tenant_id=$2 AND id=$3 AND status='provisioning'",[networkId,row.tenant_id,row.context.rootId]);
            await emit(client,networkId,row.tenant_id,'wallet.setup.rejected',{rootId:row.context.rootId,operationId:row.id});return;
          }
          if (grant.status !== 'approved') return;
          if (!await authorize(row.context)) throw fail('REQUESTER_AUTHORIZATION_REVOKED');
          result = { status: 'completed', result: await signer.execute(row.context, grant.capability) };
        }
        if (row.kind === 'create') await client.query("UPDATE tron_roots SET status='active' WHERE network_id=$1 AND tenant_id=$2 AND id=$3", [networkId, row.tenant_id, row.context.rootId]);
        else await client.query('INSERT INTO tron_accounts(network_id,tenant_id,id,root_id,account_index,address) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(network_id,tenant_id,root_id,account_index) DO NOTHING', [networkId, row.tenant_id, randomUUID(), row.context.rootId, row.context.accountIndex, address(result.result.address)]);
        // A receiving address is published only after its child row is registered
        // for deposit scanning. The custody root's first address stays private
        // until Child 0 is explicitly derived.
        const published=row.kind==='create'?{rootId:row.context.rootId}:result.result;
        await client.query("UPDATE tron_operations SET status='completed',result=$4::jsonb WHERE network_id=$1 AND tenant_id=$2 AND id=$3", [networkId, row.tenant_id, row.id, JSON.stringify(published)]);
        await emit(client, networkId, row.tenant_id, 'wallet.' + row.kind + '.completed', published);
      }); } catch(error) { firstError??=error; }
      if(firstError)throw firstError;
    },
    async withdrawals() {
      const rows=(await db.query("SELECT * FROM tron_withdrawals WHERE network_id=$1 AND ($2::uuid IS NULL OR id>$2) AND status IN('awaiting_authority','signing','signed','broadcast','under_review') ORDER BY id LIMIT 20",[networkId,withdrawalCursor])).rows;
      withdrawalCursor=rows.length===20?rows.at(-1).id:null;
      let firstError;
      for(const row of rows){
        const client=await db.connect();let locked=false,budgetLocked=false;
        try{
          locked=(await client.query('SELECT pg_try_advisory_lock(hashtext($1)::bigint) AS locked',[networkId+':withdrawal:'+row.id])).rows[0].locked;if(!locked)continue;
          const live=(await client.query('SELECT * FROM tron_withdrawals WHERE network_id=$1 AND tenant_id=$2 AND id=$3',[networkId,row.tenant_id,row.id])).rows[0];
          if(!['awaiting_authority','signing','signed','broadcast','under_review'].includes(live.status))continue;
          const context=live.signing_context;
          if(!live.signed_tx){
            let saved=await signer.lookup(context);
            if(saved.status!=='completed'){
              if(now()>context.expiresAt+120000){saved=await signer.lookup(context,true);if(saved.status==='cancelled')await transaction(db,c=>finishUnsigned(c,live,'failed','UNSIGNED_AUTHORITY_EXPIRED'));continue;}
              if(now()>context.expiresAt)continue;
              const source=(await client.query('SELECT * FROM tron_accounts WHERE network_id=$1 AND tenant_id=$2 AND id=$3',[networkId,live.tenant_id,live.account_id])).rows[0];
              try {
                if(!source)throw fail('ACCOUNT_NOT_FOUND');
                await assertNetworkChildDestination({db:client,table:'tron_accounts',networkId,tenantId:context.tenantId,account:source,to:context.to,normalize:address,error:(message,code,status)=>fail(code,message,status)});
              } catch(error) {
                if(error.code!=='CHILD_DESTINATION_RESTRICTED')throw error;
                // Existing unsigned requests remain blocked until the durable expiry cancellation.
                continue;
              }
              await authority.enqueue(context);const grant=await authority.grant(context);
              if(grant.status==='rejected'){await transaction(db,c=>finishUnsigned(c,live,'rejected','AUTHORITY_REJECTED'));continue;}
              if(grant.status!=='approved')continue;
              await client.query('SELECT pg_advisory_lock(hashtext($1)::bigint)',[networkId+':network-usd-quota:'+live.tenant_id]);budgetLocked=true;
              if(!(context.walwelUserPolicy===true&&grant.walwelAuthorized===true)&&(!engine.networkPolicy||!await engine.networkPolicy.authorize(client,live)))continue;
              if(context.walwelUserPolicy===true&&grant.walwelAuthorized===true){
                const active=(await client.query("SELECT a.id FROM tron_accounts a JOIN tron_roots r ON r.network_id=a.network_id AND r.tenant_id=a.tenant_id AND r.id=a.root_id JOIN tron_assets s ON s.network_id=a.network_id AND s.id=$4 WHERE a.network_id=$1 AND a.tenant_id=$2 AND a.id=$3 AND a.status='active' AND r.status='active' AND s.enabled=true",[networkId,live.tenant_id,live.account_id,live.asset_id])).rows;
                if(active.length!==1)continue;
              }
              if(!await authorize(context))throw fail('REQUESTER_AUTHORIZATION_REVOKED');
              try{await rpc.preflight(context);}catch(error){
                if(!['INSUFFICIENT_BALANCE','NETWORK_FEE_LIMIT_EXCEEDED','TOKEN_IDENTITY_CHANGED','TRON_TRANSACTION_EXPIRED'].includes(error.code))throw error;
                saved=await signer.lookup(context,true,error.code);
                if(saved.status==='cancelled'){await transaction(db,c=>finishUnsigned(c,live,'failed',error.code));continue;}
                if(saved.status!=='completed')throw error;
              }
              if(saved.status!=='completed'){
                await client.query("UPDATE tron_withdrawals SET status='signing',updated_at=now() WHERE network_id=$1 AND tenant_id=$2 AND id=$3",[networkId,live.tenant_id,live.id]);
                saved={status:'completed',result:await signer.execute(context,grant.capability)};
              }
            }
            const signed=assertSignedIntent(saved.result.signedTransaction,context);if(!signed.isSigned())throw fail('TRON_SIGNATURE_REQUIRED');
            await client.query("UPDATE tron_withdrawals SET signed_tx=$4,tx_hash=$5,status='signed',updated_at=now() WHERE network_id=$1 AND tenant_id=$2 AND id=$3",[networkId,live.tenant_id,live.id,signed.serialized,signed.hash]);
            live.signed_tx=signed.serialized;live.tx_hash=signed.hash;
          }
          const persisted=assertSignedIntent(live.signed_tx,context);if(!persisted.isSigned()||persisted.hash!==live.tx_hash)throw fail('PERSISTED_SIGNATURE_MISMATCH');
          const receipt=await rpc.receipt(live.tx_hash,context);
          if(!receipt){
            // No new transaction is ever built on retry. Expired unknown signatures
            // retain the source/USD reservation for reconciliation.
            if(now()>=context.transactionExpiresAt){await client.query("UPDATE tron_withdrawals SET status='under_review',error_code='SIGNED_TRON_OUTCOME_UNKNOWN',updated_at=now() WHERE network_id=$1 AND tenant_id=$2 AND id=$3",[networkId,live.tenant_id,live.id]);continue;}
            try{await rpc.broadcast(live.signed_tx,context);await client.query("UPDATE tron_withdrawals SET status='broadcast',updated_at=now() WHERE network_id=$1 AND tenant_id=$2 AND id=$3",[networkId,live.tenant_id,live.id]);}
            catch{await client.query("UPDATE tron_withdrawals SET status='under_review',error_code='BROADCAST_OUTCOME_UNKNOWN',updated_at=now() WHERE network_id=$1 AND tenant_id=$2 AND id=$3",[networkId,live.tenant_id,live.id]);}
            continue;
          }
          await transaction(db,async c=>{
            const status=receipt.completed?'completed':'failed';
            await c.query('INSERT INTO tron_receipts(network_id,tenant_id,withdrawal_id,receipt,fee_atomic) VALUES($1,$2,$3,$4::jsonb,$5) ON CONFLICT DO NOTHING',[networkId,live.tenant_id,live.id,JSON.stringify(receipt),receipt.feeSun]);
            await c.query('UPDATE tron_withdrawals SET status=$4,error_code=$5,updated_at=now() WHERE network_id=$1 AND tenant_id=$2 AND id=$3',[networkId,live.tenant_id,live.id,status,receipt.completed?null:'TRON_EXECUTION_FAILED']);
            await c.query('UPDATE tron_nonce_reservations SET released_at=now() WHERE network_id=$1 AND tenant_id=$2 AND withdrawal_id=$3',[networkId,live.tenant_id,live.id]);
            if(receipt.completed)await c.query("INSERT INTO tron_chain_events(network_id,tenant_id,account_id,asset_id,tx_hash,event_index,direction,counterparty,amount_atomic,fee_atomic,block_number,block_hash,status) VALUES($1,$2,$3,$4,$5,'withdrawal','withdrawal',$6,$7,$8,$9,$10,'confirmed') ON CONFLICT DO NOTHING",[networkId,live.tenant_id,live.account_id,live.asset_id,live.tx_hash,live.destination,live.amount_atomic,receipt.feeSun,receipt.blockNumber,receipt.blockId]);
            await emit(c,networkId,live.tenant_id,'withdrawal.'+status,{id:live.id,idempotencyKey:live.idempotency_key,hash:live.tx_hash,assetId:live.asset_id,amountAtomic:live.amount_atomic,feeSun:receipt.feeSun});
          });
        }catch(error){firstError??=error;}finally{
          if(budgetLocked)await client.query('SELECT pg_advisory_unlock(hashtext($1)::bigint)',[networkId+':network-usd-quota:'+row.tenant_id]).catch(()=>{});
          if(locked)await client.query('SELECT pg_advisory_unlock(hashtext($1)::bigint)',[networkId+':withdrawal:'+row.id]).catch(()=>{});
          client.release();
        }
      }
      if(firstError)throw firstError;
    }
  };
}
