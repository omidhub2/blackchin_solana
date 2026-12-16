import { assetId, ERC20, fail } from './domain.mjs';
import { transaction } from './engine.mjs';

// BSC contracts, not contracts on Ethereum or Binance exchange tickers.
// Primary registry: https://tokens.pancakeswap.finance/pancakeswap-extended.json
export const BSC_TOKEN_SOURCE = 'https://tokens.pancakeswap.finance/pancakeswap-extended.json';
export const BSC_TOKENS = Object.freeze([
  {"symbol":"USDT","name":"Binance Pegged USDT","contract":"0x55d398326f99059ff775485246999027b3197955","decimals":18},
  {"symbol":"USDC","name":"Binance Pegged USD Coin","contract":"0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d","decimals":18},
  {"symbol":"FDUSD","name":"First Digital USD","contract":"0xc5f0f7b66764f6ec8c8dff7ba683102295e16409","decimals":18},
  {"symbol":"WBNB","name":"WBNB Token","contract":"0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c","decimals":18},
  {"symbol":"BTCB","name":"Binance Pegged Bitcoin","contract":"0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c","decimals":18},
  {"symbol":"ETH","name":"Binance Pegged ETH","contract":"0x2170ed0880ac9a755fd29b2688956bd959f933f8","decimals":18},
  {"symbol":"CAKE","name":"PancakeSwap Token","contract":"0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82","decimals":18},
  {"symbol":"TWT","name":"Trust Wallet","contract":"0x4b0f1812e5df2a09796481ff14017e6005508003","decimals":18},
  {"symbol":"XVS","name":"Venus Token","contract":"0xcf6bb5389c92bdda8a3747ddb454cb7a64626c63","decimals":18},
  {"symbol":"FLOKI","name":"FLOKI","contract":"0xfb5b838b6cfeedc2873ab27866079ac55363d37e","decimals":9},
  {"symbol":"BabyDoge","name":"Baby Doge Coin","contract":"0xc748673057861a797275cd8a068abb95a902e8de","decimals":9},
  {"symbol":"DOGE","name":"Dogecoin","contract":"0xba2ae424d960c26247dd6c32edc70b295c744c43","decimals":8},
  {"symbol":"XRP","name":"XRP Token","contract":"0x1d2f0da169ceb9fc7b3144628db156f3f6c60dbe","decimals":18},
  {"symbol":"ADA","name":"Cardano Token","contract":"0x3ee2200efb3400fabb9aacf31297cbdd1d435d47","decimals":18},
  {"symbol":"SOL","name":"SOLANA","contract":"0x570a5d26f7765ecb712c0924e4de545b89fd43df","decimals":18},
  {"symbol":"LINK","name":"ChainLink Token","contract":"0xf8a0bf9cf54bb92f17374d9e9a321e6a111a51bd","decimals":18},
  {"symbol":"DOT","name":"Polkadot Token","contract":"0x7083609fce4d1d8dc0c979aab8c869ea2c873402","decimals":18},
  {"symbol":"LTC","name":"Litecoin Token","contract":"0x4338665cbb7b2485a8855a139b75d5e34ab0db94","decimals":18},
  {"symbol":"BCH","name":"Bitcoin Cash Token","contract":"0x8ff795a6f4d97e7887c79bea79aba5cc76444adf","decimals":18},
  {"symbol":"AVAX","name":"Avalanche","contract":"0x1ce0c2827e2ef14d5c4f29a091d735a204794041","decimals":18}
].map(row => Object.freeze({ ...row, networkId:'bsc-mainnet' })));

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
  if (verified.length !== BSC_TOKENS.length || verified.some((row,index)=>row.id !== assetId('bsc-mainnet',BSC_TOKENS[index].contract) || row.contract !== BSC_TOKENS[index].contract || row.symbol !== BSC_TOKENS[index].symbol || row.decimals !== BSC_TOKENS[index].decimals || !/^0x[0-9a-f]{64}$/.test(row.codeHash))) throw fail('INVALID_TOKEN_CATALOG');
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
