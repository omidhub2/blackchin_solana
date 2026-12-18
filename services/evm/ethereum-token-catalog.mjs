import {assetId,ERC20,fail} from './domain.mjs';
import {transaction} from './engine.mjs';
export const ETHEREUM_TOKEN_SOURCE='https://tokens.uniswap.org';
export const ETHEREUM_TOKENS=Object.freeze([
{"symbol":"USDT","name":"Tether USD","contract":"0xdac17f958d2ee523a2206206994597c13d831ec7","decimals":6,"networkId":"ethereum-mainnet"},
{"symbol":"USDC","name":"USDCoin","contract":"0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48","decimals":6,"networkId":"ethereum-mainnet"},
{"symbol":"DAI","name":"Dai Stablecoin","contract":"0x6b175474e89094c44da98b954eedeac495271d0f","decimals":18,"networkId":"ethereum-mainnet"},
{"symbol":"WETH","name":"Wrapped Ether","contract":"0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2","decimals":18,"networkId":"ethereum-mainnet"},
{"symbol":"WBTC","name":"Wrapped BTC","contract":"0x2260fac5e5542a773aa44fbcfedf7c193bc2c599","decimals":8,"networkId":"ethereum-mainnet"},
{"symbol":"LINK","name":"ChainLink Token","contract":"0x514910771af9ca656af840dff83e8264ecf986ca","decimals":18,"networkId":"ethereum-mainnet"},
{"symbol":"UNI","name":"Uniswap","contract":"0x1f9840a85d5af5bf1d1762f925bdaddc4201f984","decimals":18,"networkId":"ethereum-mainnet"},
{"symbol":"AAVE","name":"Aave","contract":"0x7fc66500c84a76ad7e9c93437bfc5ac33e2ddae9","decimals":18,"networkId":"ethereum-mainnet"},
{"symbol":"SHIB","name":"Shiba Inu","contract":"0x95ad61b0a150d79219dcf64e1e6cc01f0b64c4ce","decimals":18,"networkId":"ethereum-mainnet"},
{"symbol":"PEPE","name":"Pepe","contract":"0x6982508145454ce325ddbe47a25d4ec3d2311933","decimals":18,"networkId":"ethereum-mainnet"},
{"symbol":"LDO","name":"Lido DAO","contract":"0x5a98fcbea516cf06857215779fd812ca3bef1b32","decimals":18,"networkId":"ethereum-mainnet"},
{"symbol":"MKR","name":"Maker","contract":"0x9f8f72aa9304c8b593d555f12ef6589cc3a579a2","decimals":18,"networkId":"ethereum-mainnet"},
{"symbol":"CRV","name":"Curve DAO Token","contract":"0xd533a949740bb3306d119cc777fa900ba034cd52","decimals":18,"networkId":"ethereum-mainnet"},
{"symbol":"LUSD","name":"Liquity USD","contract":"0x5f98805a4e8be255a32880fdec7f6728c6568ba0","decimals":18,"networkId":"ethereum-mainnet"},
{"symbol":"FXS","name":"Frax Share","contract":"0x3432b6a60d23ca0dfca7761b7ab56459d9c964d0","decimals":18,"networkId":"ethereum-mainnet"},
{"symbol":"GRT","name":"The Graph","contract":"0xc944e90c64b2c07662a292be6244bdf05cda44a7","decimals":18,"networkId":"ethereum-mainnet"},
{"symbol":"ENS","name":"Ethereum Name Service","contract":"0xc18360217d8f7ab5e7c516566761ea12ce7f9d72","decimals":18,"networkId":"ethereum-mainnet"},
{"symbol":"COMP","name":"Compound","contract":"0xc00e94cb662c3520282e6f5717214004a7f26888","decimals":18,"networkId":"ethereum-mainnet"},
{"symbol":"SUSHI","name":"Sushi","contract":"0x6b3595068778dd592e39a122f4f5a5cf09c90fe2","decimals":18,"networkId":"ethereum-mainnet"},
{"symbol":"SNX","name":"Synthetix Network Token","contract":"0xc011a73ee8576fb46f5e1c5751ca3b9fe0af2a6f","decimals":18,"networkId":"ethereum-mainnet"},
].map(Object.freeze));
export async function verifyEthereumTokens(rpc){
 if(rpc.networkId!=='ethereum-mainnet')throw fail('ETHEREUM_MAINNET_REQUIRED');
 await rpc.verifyNetworkIdentity();const verified=[];
 for(const row of ETHEREUM_TOKENS)verified.push({...row,...await rpc.verifyToken(row.contract,row.decimals),id:assetId('ethereum-mainnet',row.contract)});
 const tag='0x'+(await rpc.finalizedHeight()).toString(16);
 for(let index=0;index<verified.length;index+=5){const logs=await rpc.call('eth_getLogs',[{fromBlock:tag,toBlock:tag,address:verified.slice(index,index+5).map(r=>r.contract),topics:[ERC20.getEvent('Transfer').topicHash]}]);if(!Array.isArray(logs))throw fail('TOKEN_LOG_SUPPORT_REQUIRED');}
 return verified;
}
export async function configureEthereumTokens(db,verified,actor){
 if(verified.length!==ETHEREUM_TOKENS.length||verified.some((r,i)=>r.id!==assetId('ethereum-mainnet',ETHEREUM_TOKENS[i].contract)||r.contract!==ETHEREUM_TOKENS[i].contract||r.symbol!==ETHEREUM_TOKENS[i].symbol||r.decimals!==ETHEREUM_TOKENS[i].decimals||!/^0x[0-9a-f]{64}$/.test(r.codeHash)))throw fail('INVALID_TOKEN_CATALOG');
 return transaction(db,async client=>{
  if((await client.query('SELECT current_user AS role')).rows[0].role!=='evm_ethereum_mainnet_reviewer')throw fail('REVIEWER_DATABASE_ROLE_REQUIRED');
  const instance=(await client.query('SELECT network_id,chain_id FROM evm_instance')).rows;
  if(instance.length!==1||instance[0].network_id!=='ethereum-mainnet'||instance[0].chain_id!=='1')throw fail('ETHEREUM_MAINNET_REQUIRED');
  await client.query("SELECT pg_advisory_xact_lock(hashtext('ethereum-mainnet:token-catalog')::bigint)");
  for(const token of verified){
   const old=(await client.query('SELECT * FROM evm_assets WHERE network_id=$1 AND id=$2 FOR UPDATE',['ethereum-mainnet',token.id])).rows[0];
   if(old&&(old.kind!=='erc20'||old.contract_address!==token.contract||old.decimals!==token.decimals||old.code_hash!==token.codeHash))throw fail('TOKEN_IDENTITY_CHANGED');
   await client.query(`INSERT INTO evm_assets(network_id,id,kind,symbol,decimals,contract_address,code_hash,enabled) VALUES($1,$2,'erc20',$3,$4,$5,$6,true) ON CONFLICT(network_id,id) DO NOTHING`,['ethereum-mainnet',token.id,token.symbol,token.decimals,token.contract,token.codeHash]);
  }
  await client.query('INSERT INTO evm_audit(network_id,tenant_id,actor,event,details) VALUES($1,NULL,$2,$3,$4::jsonb)',['ethereum-mainnet',actor,'assets.catalog_enabled',JSON.stringify({source:ETHEREUM_TOKEN_SOURCE,tokens:verified.map(r=>({id:r.id,decimals:r.decimals,codeHash:r.codeHash}))})]);
 });
}
