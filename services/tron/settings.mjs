import { address, amount, assetId, digest, fail, id, network } from './domain.mjs';
import { transaction } from './engine.mjs';

// Used only inside the private dashboard review process, under its distinct DB login.
export function createTronSettings({ db, networkId, rpc, networkPolicy = null }) {
  network(networkId);
  async function audit(client, tenantId, reviewer, event, details) {
    await client.query('INSERT INTO tron_audit(network_id,tenant_id,actor,event,details) VALUES($1,$2,$3,$4,$5::jsonb)', [networkId, tenantId, reviewer, event, JSON.stringify(details)]);
  }
  return {
    async previewToken({contract}) {
      const verified=await rpc.inspectToken(contract), tokenId=assetId(networkId,verified.contract);
      const old=(await db.query('SELECT * FROM tron_assets WHERE network_id=$1 AND id=$2',[networkId,tokenId])).rows[0];
      let canEnable=false;
      try {canEnable=await rpc.probeTokenLogs(verified.contract)===true;} catch { /* Metadata can still be registered disabled. */ }
      const identityChanged=Boolean(old&&(old.decimals!==verified.decimals||old.code_hash!==verified.codeHash));
      return {...verified,assetId:tokenId,registered:Boolean(old),enabled:old?.enabled===true,canEnable:canEnable&&!identityChanged,identityChanged};
    },
    async token(reviewer, { contract, decimals, symbol, enabled = false, expectedCodeHash }) {
      if (typeof symbol !== 'string' || !/^[A-Za-z0-9._-]{1,16}$/.test(symbol)) throw fail('INVALID_TOKEN_SYMBOL');
      const verified = await rpc.verifyToken(contract, decimals), tokenId = assetId(networkId, verified.contract);
      if(expectedCodeHash!==undefined){
        const fresh=await rpc.inspectToken(verified.contract);
        if(expectedCodeHash!==verified.codeHash||fresh.codeHash!==verified.codeHash||fresh.symbol!==symbol||fresh.decimals!==decimals)throw fail('TOKEN_PREVIEW_CHANGED','Token information changed. Inspect the contract again.',409);
      }
      if(enabled===true)await rpc.probeTokenLogs(verified.contract);
      return transaction(db, async client => {
        const old = (await client.query('SELECT * FROM tron_assets WHERE network_id=$1 AND id=$2 FOR UPDATE', [networkId, tokenId])).rows[0];
        if (old && (old.decimals !== decimals || old.code_hash !== verified.codeHash)) throw fail('TOKEN_IDENTITY_CHANGED');
        await client.query(`INSERT INTO tron_assets(network_id,id,kind,symbol,decimals,contract_address,code_hash,enabled) VALUES($1,$2,'trc20',$3,$4,$5,$6,$7)
          ON CONFLICT(network_id,id) DO UPDATE SET enabled=EXCLUDED.enabled,symbol=EXCLUDED.symbol`, [networkId, tokenId, symbol, decimals, verified.contract, verified.codeHash, enabled === true]);
        await audit(client, null, reviewer, 'asset.configured', { assetId: tokenId, decimals, codeHash: verified.codeHash, enabled: enabled === true });
        return { assetId: tokenId, ...verified, enabled: enabled === true };
      });
    },
    async policy(reviewer, input) {
      if(networkPolicy)return networkPolicy.configure(reviewer,input);
      return this.assetPolicy(reviewer,input);
    },
    async assetPolicy(reviewer, { tenantId, assetId: selected, maxAmountAtomic, dailyLimitAtomic, maxFeeAtomic, enabled = true, frozen = true, expectedVersion = 0 }) {
      id(tenantId); amount(maxAmountAtomic); amount(dailyLimitAtomic); amount(maxFeeAtomic);
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || BigInt(dailyLimitAtomic) < BigInt(maxAmountAtomic)) throw fail('INVALID_POLICY');
      return transaction(db, async client => {
        const old = (await client.query('SELECT * FROM tron_policies WHERE network_id=$1 AND tenant_id=$2 AND asset_id=$3 FOR UPDATE', [networkId, tenantId, selected])).rows[0];
        if (Number(old?.version ?? 0) !== expectedVersion) throw fail('POLICY_VERSION_CONFLICT');
        const changed = !old || old.max_amount !== maxAmountAtomic || old.daily_limit !== dailyLimitAtomic || old.max_fee !== maxFeeAtomic;
        // Editing limits freezes the policy. A later fresh-MFA operation explicitly unfreezes.
        const actualFrozen = changed || frozen !== false;
        await client.query(`INSERT INTO tron_policies(network_id,tenant_id,asset_id,max_amount,daily_limit,max_fee,enabled,frozen)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(network_id,tenant_id,asset_id) DO UPDATE SET
          max_amount=EXCLUDED.max_amount,daily_limit=EXCLUDED.daily_limit,max_fee=EXCLUDED.max_fee,enabled=EXCLUDED.enabled,frozen=EXCLUDED.frozen,version=tron_policies.version+1`,
        [networkId, tenantId, selected, maxAmountAtomic, dailyLimitAtomic, maxFeeAtomic, enabled === true, actualFrozen]);
        await audit(client, tenantId, reviewer, 'policy.configured', { assetId: selected, frozen: actualFrozen });
        return { version: expectedVersion + 1, frozen: actualFrozen };
      });
    },
    async destination(reviewer, { tenantId, destination, label, action }) {
      id(tenantId); const normalized = address(destination);
      if (typeof label !== 'string' || !label.trim() || label.length > 100 || !['request','approve','revoke','reactivate'].includes(action)) throw fail('INVALID_DESTINATION');
      return transaction(db, async client => {
        const old = (await client.query('SELECT * FROM tron_destinations WHERE network_id=$1 AND tenant_id=$2 AND address=$3 FOR UPDATE', [networkId, tenantId, normalized])).rows[0];
        if (!old && action === 'request') await client.query('INSERT INTO tron_destinations(network_id,tenant_id,address,label,created_by) VALUES($1,$2,$3,$4,$5)', [networkId, tenantId, normalized, label.trim(), reviewer]);
        else {
          if (!old || action === 'request' || action === 'approve' && (old.status !== 'pending' || old.created_by === reviewer) || action === 'reactivate' && old.status !== 'revoked') throw fail('DESTINATION_REVIEW_CONFLICT');
          const status = action === 'approve' ? 'active' : action === 'revoke' ? 'revoked' : 'pending';
          await client.query("UPDATE tron_destinations SET status=$4,approved_by=$5,label=$6,created_by=CASE WHEN $4='pending' THEN $7 ELSE created_by END WHERE network_id=$1 AND tenant_id=$2 AND address=$3", [networkId, tenantId, normalized, status, status === 'active' ? reviewer : null, label.trim(), reviewer]);
        }
        await audit(client, tenantId, reviewer, 'destination.' + action, { address: normalized });
        return { address: normalized, action };
      });
    }
  };
}
