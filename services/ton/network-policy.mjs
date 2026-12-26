import {TON,atomic,fail} from './domain.mjs';
import {digest} from '../../src/core/networks/canonical.js';

export function valueUsd(amountAtomic,decimals,quote,assetId,now=Date.now()){
  atomic(amountAtomic);
  if(!Number.isInteger(decimals)||decimals<0||decimals>36||quote?.networkId!==TON.id||quote.assetId!==assetId||typeof quote.source!=='string'||!quote.source||
    typeof quote.priceE8!=='string'||! /^[1-9][0-9]{0,20}$/.test(quote.priceE8)||!Number.isSafeInteger(quote.timestamp)||quote.timestamp>now+30000||now-quote.timestamp>300000)throw fail('USD_PRICE_UNAVAILABLE');
  const numerator=BigInt(amountAtomic)*BigInt(quote.priceE8)*1000000n,denominator=10n**BigInt(decimals)*100000000n;
  return ((numerator+denominator-1n)/denominator).toString();
}
const usageSql=`SELECT COALESCE(sum(r.usd_micro),0)::text AS used FROM ton_usd_reservations r JOIN ton_withdrawals w
 ON w.network_id=r.network_id AND w.tenant_id=r.tenant_id AND w.id=r.withdrawal_id
 WHERE r.network_id=$1 AND r.tenant_id=$2 AND r.released_at IS NULL AND
 (w.status NOT IN('confirmed','failed','expired') OR w.created_at>=(date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') OR w.updated_at>=(date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'))`;
export function createNetworkPolicy({quotePrice,now=Date.now}){
  return {
    mode:'network-usd',
    async check(client,tenantId,asset,amountAtomic,to,requester){
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)',[TON.id+':usd-quota:'+tenantId]);
      const policy=(await client.query('SELECT * FROM ton_network_policies WHERE network_id=$1 AND tenant_id=$2',[TON.id,tenantId])).rows[0];
      if(!policy?.enabled||policy.frozen)throw fail('WITHDRAWALS_FROZEN');
      // Only a private MFA verifier may turn a Walwel proof into a capability;
      // skipping the corporate address book here alone never grants signing.
      if(requester?.purpose!=='walwel' && !(await client.query("SELECT address FROM ton_destinations WHERE network_id=$1 AND tenant_id=$2 AND address=$3 AND status='active'",[TON.id,tenantId,to])).rows.length)throw fail('DESTINATION_NOT_APPROVED');
      if(typeof quotePrice!=='function')throw fail('USD_PRICE_UNAVAILABLE');
      const quote=await quotePrice(asset),usdMicro=valueUsd(amountAtomic,asset.decimals,quote,asset.id,now());
      if(BigInt(usdMicro)>BigInt(policy.max_single_usd_micro))throw fail('WITHDRAWAL_USD_LIMIT_EXCEEDED');
      const usage=(await client.query(usageSql,[TON.id,tenantId])).rows[0];
      if(BigInt(usage.used)+BigInt(usdMicro)>BigInt(policy.daily_usd_micro))throw fail('DAILY_USD_LIMIT_EXCEEDED');
      return {...policy,usdQuote:{...quote,usdMicro}};
    },
    async record(client,tenantId,withdrawalId,quote){await client.query('INSERT INTO ton_usd_reservations(network_id,tenant_id,withdrawal_id,usd_micro,quote) VALUES($1,$2,$3,$4,$5::jsonb)',[TON.id,tenantId,withdrawalId,quote.usdMicro,JSON.stringify(quote)]);},
    async authorize(client,row){
      const policy=(await client.query('SELECT * FROM ton_network_policies WHERE network_id=$1 AND tenant_id=$2',[TON.id,row.tenant_id])).rows[0];
      const reservation=(await client.query('SELECT * FROM ton_usd_reservations WHERE network_id=$1 AND tenant_id=$2 AND withdrawal_id=$3',[TON.id,row.tenant_id,row.id])).rows[0];
      if(!reservation||reservation.released_at||digest(reservation.quote)!==digest(row.signing_context.usdQuote)||BigInt(reservation.usd_micro)<BigInt(row.signing_context.usdQuote?.usdMicro??'0'))throw fail('USD_RESERVATION_MISMATCH');
      if(!policy?.enabled||policy.frozen||BigInt(reservation.usd_micro)>BigInt(policy.max_single_usd_micro)||BigInt(row.max_fee_atomic)>BigInt(policy.max_fee))return false;
      const usage=(await client.query(usageSql,[TON.id,row.tenant_id])).rows[0];return BigInt(usage.used)<=BigInt(policy.daily_usd_micro);
    }
  };
}
