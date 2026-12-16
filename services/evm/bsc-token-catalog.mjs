import { assetId, ERC20, fail } from './domain.mjs';
import { transaction } from './engine.mjs';

// BSC contracts, not contracts on Ethereum or Binance exchange tickers.
// Primary registry: https://tokens.pancakeswap.finance/pancakeswap-extended.json
export const BSC_TOKEN_SOURCE = 'https://tokens.pancakeswap.finance/pancakeswap-extended.json';
export const BSC_TOKENS = Object.freeze([
  { symbol:'USDT', name:'Binance Pegged USDT', contract:'0x55d398326f99059ff775485246999027b3197955' },
  { symbol:'USDC', name:'Binance Pegged USD Coin', contract:'0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d' },
  { symbol:'BTCB', name:'Binance Pegged Bitcoin', contract:'0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c' },
  { symbol:'ETH', name:'Binance Pegged ETH', contract:'0x2170ed0880ac9a755fd29b2688956bd959f933f8' },
  { symbol:'WBNB', name:'Wrapped BNB', contract:'0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c' },
  { symbol:'CAKE', name:'PancakeSwap Token', contract:'0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82' }
].map(row => Object.freeze({ ...row, decimals:18, networkId:'bsc-mainnet' })));

export async function verifyBscTokens(rpc) {
  if (rpc.networkId !== 'bsc-mainnet') throw fail('BSC_MAINNET_REQUIRED');
  await rpc.verifyNetworkIdentity();
  const verified = [];
  for (const token of BSC_TOKENS) verified.push({ ...token, ...await rpc.verifyToken(token.contract, token.decimals), id:assetId('bsc-mainnet',token.contract) });
  const height = await rpc.finalizedHeight(), block = '0x'+height.toString(16);
  const logs = await rpc.call('eth_getLogs', [{fromBlock:block,toBlock:block,address:verified.map(row=>row.contract),topics:[ERC20.getEvent('Transfer').topicHash]}]);
  if (!Array.isArray(logs)) throw fail('TOKEN_LOG_SUPPORT_REQUIRED');
  return verified;
}

// One transaction: a conflict in any token leaves the entire catalog unchanged.
// Deployment uses the existing restricted reviewer DB role, never the API role.
export async function configureBscTokens(db, verified, actor, restore = null) {
  if (verified.length !== BSC_TOKENS.length || verified.some((row,index)=>row.id !== assetId('bsc-mainnet',BSC_TOKENS[index].contract) || row.contract !== BSC_TOKENS[index].contract || row.symbol !== BSC_TOKENS[index].symbol || row.decimals !== 18 || !/^0x[0-9a-f]{64}$/.test(row.codeHash))) throw fail('INVALID_TOKEN_CATALOG');
  return transaction(db, async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('bsc-mainnet:token-catalog')::bigint)");
    const identity = (await client.query('SELECT current_user AS role')).rows[0];
    if (identity?.role !== 'evm_bsc_mainnet_reviewer') throw fail('REVIEWER_DATABASE_ROLE_REQUIRED');
    const instance = (await client.query('SELECT network_id,chain_id FROM evm_instance')).rows;
    if (instance.length !== 1 || instance[0].network_id !== 'bsc-mainnet' || String(instance[0].chain_id) !== '56') throw fail('BSC_MAINNET_REQUIRED');
    const before = [];
    for (const token of verified) {
      const old = (await client.query('SELECT * FROM evm_assets WHERE network_id=$1 AND id=$2 FOR UPDATE',['bsc-mainnet',token.id])).rows[0];
      if (old && (old.kind !== 'erc20' || old.contract_address !== token.contract || old.decimals !== token.decimals || old.code_hash !== token.codeHash)) throw fail('TOKEN_IDENTITY_CHANGED');
      before.push({ id:token.id, enabled:old?.enabled === true, symbol:old?.symbol ?? token.symbol });
      const previous = restore?.find(row=>row.id === token.id);
      if (restore && (!previous || typeof previous.enabled !== 'boolean')) throw fail('INVALID_CATALOG_SNAPSHOT');
      await client.query(`INSERT INTO evm_assets(network_id,id,kind,symbol,decimals,contract_address,code_hash,enabled) VALUES($1,$2,'erc20',$3,$4,$5,$6,$7)
        ON CONFLICT(network_id,id) DO UPDATE SET enabled=EXCLUDED.enabled,symbol=EXCLUDED.symbol`, ['bsc-mainnet',token.id,previous?.symbol ?? token.symbol,token.decimals,token.contract,token.codeHash,previous ? previous.enabled : true]);
    }
    const cursor = (await client.query("SELECT height FROM evm_scanner_cursor WHERE network_id='bsc-mainnet'")).rows[0];
    await client.query('INSERT INTO evm_audit(network_id,tenant_id,actor,event,details) VALUES($1,NULL,$2,$3,$4::jsonb)', ['bsc-mainnet',actor,restore?'assets.catalog_restored':'assets.catalog_enabled',JSON.stringify({source:BSC_TOKEN_SOURCE,scannerCursor:cursor?.height ?? null,tokens:verified.map(row=>({id:row.id,codeHash:row.codeHash,decimals:row.decimals})),historicalBackfill:false})]);
    return before;
  });
}
