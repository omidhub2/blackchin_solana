import {amount,digest,fail,id,parseAtomic,formatAtomic} from './domain.mjs';
import {transaction} from './engine.mjs';
export const USD_QUOTA_SQL=`SELECT COALESCE(sum(r.usd_micro),0)::text AS used FROM evm_usd_reservations r JOIN evm_withdrawals w
 ON w.network_id=r.network_id AND w.tenant_id=r.tenant_id AND w.id=r.withdrawal_id
 WHERE w.network_id=$1 AND w.tenant_id=$2 AND w.status NOT IN('failed','rejected') AND
 (w.created_at>=(date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') OR w.updated_at>=(date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') OR w.status IN('awaiting_authority','signing','signed','broadcast','under_review'))`;
export const budgetLock=(networkId,tenantId)=>networkId+':network-usd-quota:'+tenantId;
export function valueUsd(atomic,decimals,quote){
 amount(atomic);if(!Number.isInteger(decimals)||decimals<0||decimals>36||!/^\d+$/.test(quote?.priceE8??'')||BigInt(quote.priceE8)<=0n)throw fail('INVALID_USD_QUOTE');
 const numerator=BigInt(atomic)*BigInt(quote.priceE8)*1000000n,denominator=10n**BigInt(decimals)*100000000n;
 const result=(numerator+denominator-1n)/denominator;amount(result.toString());return result.toString();
}
export function createNetworkPolicy({db,networkId,quotePrice=null}){
 if(!['bsc-mainnet','ethereum-mainnet','polygon-mainnet'].includes(networkId))throw Error('Network USD policy requires a supported Mainnet');
 return {
  mode:'network-usd',
  async quote(asset,atomic){if(!quotePrice)throw fail('USD_PRICE_UNAVAILABLE');const quote=await quotePrice(asset);return {...quote,usdMicro:valueUsd(atomic,asset.decimals,quote)};},
  async configure(reviewer,{tenantId,maxSingleUsd,dailyLimitUsd,maxFeeAtomic,enabled=true,frozen=true,expectedVersion=0}){
   id(tenantId);const single=amount(parseAtomic(maxSingleUsd,6)),daily=amount(parseAtomic(dailyLimitUsd,6));amount(maxFeeAtomic);
   if(!Number.isSafeInteger(expectedVersion)||expectedVersion<0||BigInt(daily)<BigInt(single))throw fail('INVALID_POLICY');
   return transaction(db,async client=>{
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)',[budgetLock(networkId,tenantId)]);
    const old=(await client.query('SELECT * FROM evm_network_policies WHERE network_id=$1 AND tenant_id=$2 FOR UPDATE',[networkId,tenantId])).rows[0];
    if(Number(old?.version??0)!==expectedVersion)throw fail('POLICY_VERSION_CONFLICT');
    const changed=!old||old.max_single_usd_micro!==single||old.daily_usd_micro!==daily||old.max_fee!==maxFeeAtomic,actualFrozen=changed||frozen!==false;
    await client.query(`INSERT INTO evm_network_policies(network_id,tenant_id,max_single_usd_micro,daily_usd_micro,max_fee,enabled,frozen) VALUES($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT(network_id,tenant_id) DO UPDATE SET max_single_usd_micro=EXCLUDED.max_single_usd_micro,daily_usd_micro=EXCLUDED.daily_usd_micro,max_fee=EXCLUDED.max_fee,enabled=EXCLUDED.enabled,frozen=EXCLUDED.frozen,version=evm_network_policies.version+1`,[networkId,tenantId,single,daily,maxFeeAtomic,enabled===true,actualFrozen]);
    await client.query('INSERT INTO evm_audit(network_id,tenant_id,actor,event,details) VALUES($1,$2,$3,$4,$5::jsonb)',[networkId,tenantId,reviewer,'network_policy.configured',JSON.stringify({maxSingleUsd,dailyLimitUsd,maxFeeAtomic,frozen:actualFrozen,version:expectedVersion+1})]);
    return {version:expectedVersion+1,frozen:actualFrozen,mode:'network-usd'};
   });
  },
  async check(client,tenantId,asset,atomic){
   await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)',[budgetLock(networkId,tenantId)]);
   const policy=(await client.query('SELECT * FROM evm_network_policies WHERE network_id=$1 AND tenant_id=$2',[networkId,tenantId])).rows[0];
   if(!policy?.enabled||policy.frozen)throw fail('WITHDRAWALS_FROZEN');
   const quote=await this.quote(asset,atomic);
   if(BigInt(quote.usdMicro)>BigInt(policy.max_single_usd_micro))throw fail('WITHDRAWAL_USD_LIMIT_EXCEEDED');
   const usage=(await client.query(USD_QUOTA_SQL,[networkId,tenantId])).rows[0];
   if(BigInt(usage.used)+BigInt(quote.usdMicro)>BigInt(policy.daily_usd_micro))throw fail('DAILY_USD_LIMIT_EXCEEDED');
   return {...policy,usdQuote:quote};
  },
  async record(client,tenantId,withdrawalId,quote){
   await client.query('INSERT INTO evm_usd_reservations(network_id,tenant_id,withdrawal_id,usd_micro,quote) VALUES($1,$2,$3,$4,$5::jsonb)',[networkId,tenantId,withdrawalId,quote.usdMicro,JSON.stringify(quote)]);
  },
  async authorize(client,row){
   const policy=(await client.query('SELECT p.*,a.status AS account_status,r.status AS root_status FROM evm_network_policies p JOIN evm_accounts a ON a.network_id=p.network_id AND a.tenant_id=p.tenant_id JOIN evm_roots r ON r.network_id=a.network_id AND r.tenant_id=a.tenant_id AND r.id=a.root_id WHERE p.network_id=$1 AND p.tenant_id=$2 AND a.id=$3',[networkId,row.tenant_id,row.account_id])).rows[0];
   const reservation=(await client.query('SELECT * FROM evm_usd_reservations WHERE network_id=$1 AND tenant_id=$2 AND withdrawal_id=$3',[networkId,row.tenant_id,row.id])).rows[0];
   if(!reservation||digest(reservation.quote)!==digest(row.signing_context.usdQuote)||reservation.usd_micro!==row.signing_context.usdQuote?.usdMicro)throw fail('USD_RESERVATION_MISMATCH');
   if(!policy?.enabled||policy.frozen||policy.account_status!=='active'||policy.root_status!=='active'||BigInt(reservation.usd_micro)>BigInt(policy.max_single_usd_micro)||BigInt(row.max_fee_atomic)>BigInt(policy.max_fee))return false;
   const quota=(await client.query(USD_QUOTA_SQL,[networkId,row.tenant_id])).rows[0];return BigInt(quota.used)<=BigInt(policy.daily_usd_micro);
  }
 };
}
