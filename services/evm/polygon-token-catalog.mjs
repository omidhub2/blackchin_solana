import {assetId,ERC20,fail} from './domain.mjs';
import {transaction} from './engine.mjs';
export const POLYGON_TOKEN_SOURCE='https://tokens.uniswap.org';
// Native USDC and bridged USDC.e remain distinct contract identities.
// New QUICK: https://blog.quickswap.exchange/posts/new-quick-is-listing-on-binance
// WPOL display follows the POL migration; historical contract metadata may say WMATIC.
export const POLYGON_TOKENS=Object.freeze([
  {
    "symbol": "1INCH",
    "name": "1inch",
    "contract": "0x9c2c5fd7b07e95ee044ddeba0e97a665f142394f",
    "decimals": 18,
    "networkId": "polygon-mainnet"
  },
  {
    "symbol": "AAVE",
    "name": "Aave",
    "contract": "0xd6df932a45c0f255f85145f286ea0b292b21c90b",
    "decimals": 18,
    "networkId": "polygon-mainnet"
  },
  {
    "symbol": "BAL",
    "name": "Balancer",
    "contract": "0x9a71012b13ca4d3d0cdc72a177df3ef03b0e76a3",
    "decimals": 18,
    "networkId": "polygon-mainnet"
  },
  {
    "symbol": "COMP",
    "name": "Compound",
    "contract": "0x8505b9d2254a7ae468c0e9dd10ccea3a837aef5c",
    "decimals": 18,
    "networkId": "polygon-mainnet"
  },
  {
    "symbol": "CRV",
    "name": "Curve DAO Token",
    "contract": "0x172370d5cd63279efa6d502dab29171933a610af",
    "decimals": 18,
    "networkId": "polygon-mainnet"
  },
  {
    "symbol": "DAI",
    "name": "Dai Stablecoin",
    "contract": "0x8f3cf7ad23cd3cadbd9735aff958023239c6a063",
    "decimals": 18,
    "networkId": "polygon-mainnet"
  },
  {
    "symbol": "GHST",
    "name": "Aavegotchi",
    "contract": "0x385eeac5cb85a38a9a07a70c73e0a3271cfb54a7",
    "decimals": 18,
    "networkId": "polygon-mainnet"
  },
  {
    "symbol": "GRT",
    "name": "The Graph",
    "contract": "0x5fe2b58c013d7601147dcdd68c143a77499f5531",
    "decimals": 18,
    "networkId": "polygon-mainnet"
  },
  {
    "symbol": "LDO",
    "name": "Lido DAO",
    "contract": "0xc3c7d422809852031b44ab29eec9f1eff2a58756",
    "decimals": 18,
    "networkId": "polygon-mainnet"
  },
  {
    "symbol": "LINK",
    "name": "ChainLink Token",
    "contract": "0x53e0bca35ec356bd5dddfebbd1fc0fd03fabad39",
    "decimals": 18,
    "networkId": "polygon-mainnet"
  },
  {
    "symbol": "QUICK",
    "name": "QuickSwap",
    "contract": "0xb5c064f955d8e7f38fe0460c556a72987494ee17",
    "decimals": 18,
    "networkId": "polygon-mainnet"
  },
  {
    "symbol": "SNX",
    "name": "Synthetix Network Token",
    "contract": "0x50b728d8d964fd00c2d0aad81718b71311fef68a",
    "decimals": 18,
    "networkId": "polygon-mainnet"
  },
  {
    "symbol": "SUSHI",
    "name": "Sushi",
    "contract": "0x0b3f868e0be5597d5db7feb59e1cadbb0fdda50a",
    "decimals": 18,
    "networkId": "polygon-mainnet"
  },
  {
    "symbol": "UNI",
    "name": "Uniswap",
    "contract": "0xb33eaad8d922b1083446dc23f610c2567fb5180f",
    "decimals": 18,
    "networkId": "polygon-mainnet"
  },
  {
    "symbol": "USDC",
    "name": "USDCoin",
    "contract": "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359",
    "decimals": 6,
    "networkId": "polygon-mainnet"
  },
  {
    "symbol": "USDC.e",
    "onChainSymbol": "USDC",
    "name": "USDCoin (PoS)",
    "contract": "0x2791bca1f2de4661ed88a30c99a7a9449aa84174",
    "decimals": 6,
    "networkId": "polygon-mainnet"
  },
  {
    "symbol": "USDT",
    "onChainSymbol": "USDT0",
    "name": "Tether USD",
    "contract": "0xc2132d05d31c914a87c6611c10748aeb04b58e8f",
    "decimals": 6,
    "networkId": "polygon-mainnet"
  },
  {
    "symbol": "WBTC",
    "name": "Wrapped BTC",
    "contract": "0x1bfd67037b42cf73acf2047067bd4f2c47d9bfd6",
    "decimals": 8,
    "networkId": "polygon-mainnet"
  },
  {
    "symbol": "WETH",
    "name": "Wrapped Ether",
    "contract": "0x7ceb23fd6bc0add59e62ac25578270cff1b9f619",
    "decimals": 18,
    "networkId": "polygon-mainnet"
  },
  {
    "symbol": "WPOL",
    "name": "Wrapped POL",
    "contract": "0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270",
    "decimals": 18,
    "networkId": "polygon-mainnet"
  }
].map(Object.freeze));
export async function verifyPolygonTokens(rpc){
 if(rpc.networkId!=='polygon-mainnet')throw fail('POLYGON_MAINNET_REQUIRED');
 await rpc.verifyNetworkIdentity();const verified=[];
 for(const row of POLYGON_TOKENS){
  const actual=await rpc.inspectToken(row.contract);
  if(actual.decimals!==row.decimals||actual.symbol!==(row.onChainSymbol??row.symbol))throw fail('TOKEN_METADATA_MISMATCH');
  verified.push({...row,codeHash:actual.codeHash,id:assetId('polygon-mainnet',row.contract)});
 }
 const tag='0x'+(await rpc.finalizedHeight()).toString(16);
 // Polygon's primary RPC must support the complete selected-contract filter.
 // Canonical blocks and matching receipts are checked by the existing scanner.
 const logs=await rpc.call('eth_getLogs',[{fromBlock:tag,toBlock:tag,address:verified.map(r=>r.contract),topics:[ERC20.getEvent('Transfer').topicHash]}]);
 if(!Array.isArray(logs))throw fail('TOKEN_LOG_SUPPORT_REQUIRED');
 return verified;
}
export async function configurePolygonTokens(db,verified,actor){
 if(verified.length!==POLYGON_TOKENS.length||verified.some((r,i)=>r.id!==assetId('polygon-mainnet',POLYGON_TOKENS[i].contract)||r.contract!==POLYGON_TOKENS[i].contract||r.symbol!==POLYGON_TOKENS[i].symbol||r.decimals!==POLYGON_TOKENS[i].decimals||!/^0x[0-9a-f]{64}$/.test(r.codeHash)))throw fail('INVALID_TOKEN_CATALOG');
 return transaction(db,async client=>{
  if((await client.query('SELECT current_user AS role')).rows[0].role!=='evm_polygon_mainnet_reviewer')throw fail('REVIEWER_DATABASE_ROLE_REQUIRED');
  const instance=(await client.query('SELECT network_id,chain_id FROM evm_instance')).rows;
  if(instance.length!==1||instance[0].network_id!=='polygon-mainnet'||instance[0].chain_id!=='137')throw fail('POLYGON_MAINNET_REQUIRED');
  await client.query("SELECT pg_advisory_xact_lock(hashtext('polygon-mainnet:token-catalog')::bigint)");
  for(const token of verified){
   const old=(await client.query('SELECT * FROM evm_assets WHERE network_id=$1 AND id=$2 FOR UPDATE',['polygon-mainnet',token.id])).rows[0];
   if(old&&(old.kind!=='erc20'||old.contract_address!==token.contract||old.decimals!==token.decimals||old.code_hash!==token.codeHash))throw fail('TOKEN_IDENTITY_CHANGED');
   await client.query(`INSERT INTO evm_assets(network_id,id,kind,symbol,decimals,contract_address,code_hash,enabled) VALUES($1,$2,'erc20',$3,$4,$5,$6,true) ON CONFLICT(network_id,id) DO NOTHING`,['polygon-mainnet',token.id,token.symbol,token.decimals,token.contract,token.codeHash]);
  }
  await client.query('INSERT INTO evm_audit(network_id,tenant_id,actor,event,details) VALUES($1,NULL,$2,$3,$4::jsonb)',['polygon-mainnet',actor,'assets.catalog_enabled',JSON.stringify({source:POLYGON_TOKEN_SOURCE,tokens:verified.map(r=>({id:r.id,decimals:r.decimals,codeHash:r.codeHash}))})]);
 });
}
