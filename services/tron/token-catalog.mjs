import {assetId,address,fail} from './domain.mjs';
import {transaction} from './engine.mjs';

// Reviewed TRON Mainnet contracts; this is a catalog, not an investment ranking.
// Legacy USDC/USDJ/USDDOLD and rebasing stUSDT are deliberately not included.
export const TRON_TOKENS=Object.freeze([
  {
    "symbol": "USDT",
    "contract": "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
    "decimals": 6,
    "source": "https://docs.justlend.org/developers/contracts.json"
  },
  {
    "symbol": "USDD",
    "contract": "TXDk8mbtRbXeYuMNS83CfKPaYYT8XWv9Hz",
    "decimals": 18,
    "source": "https://docs.justlend.org/developers/contracts.json"
  },
  {
    "symbol": "USD1",
    "contract": "TPFqcBAaaUMCSVRCqPaQ9QnzKhmuoLR6Rc",
    "decimals": 18,
    "source": "https://docs.justlend.org/developers/contracts.json"
  },
  {
    "symbol": "TUSD",
    "contract": "TUpMhErZL2fhh4sVNULAbNKLokS4GjC1F4",
    "decimals": 18,
    "source": "https://docs.justlend.org/developers/contracts.json"
  },
  {
    "symbol": "wstUSDT",
    "contract": "TGkxzkDKyMeq2T7edKnyjZoFypyzjkkssq",
    "decimals": 18,
    "source": "https://docs.justlend.org/developers/contracts.json"
  },
  {
    "symbol": "sTRX",
    "contract": "TU3kjFuhtEo42tsCBtfYUAZxoqQ4yuSLQ5",
    "decimals": 18,
    "source": "https://docs.justlend.org/developers/contracts.json"
  },
  {
    "symbol": "BTC",
    "contract": "TN3W4H6rK2ce4vX9YnFQHwKENnHjoxb3m9",
    "decimals": 8,
    "source": "https://docs.justlend.org/developers/contracts.json"
  },
  {
    "symbol": "WBTC",
    "contract": "TYhWwKpw43ENFWBTGpzLHn3882f2au7SMi",
    "decimals": 8,
    "source": "https://docs.justlend.org/developers/contracts.json"
  },
  {
    "symbol": "ETH",
    "contract": "THb4CqiFdwNHsWsQCs4JhzwjMWys4aqCbF",
    "decimals": 18,
    "source": "https://docs.justlend.org/developers/contracts.json"
  },
  {
    "symbol": "ETHB",
    "onChainSymbol": "ETH",
    "contract": "TRFe3hT5oYhjSZ6f3ji5FJ7YCfrkWnHRvh",
    "decimals": 18,
    "source": "https://docs.justlend.org/developers/contracts.json"
  },
  {
    "symbol": "SUN",
    "contract": "TSSMHYeV2uE9qYH95DqyoCuNCzEL1NvU3S",
    "decimals": 18,
    "source": "https://docs.justlend.org/developers/contracts.json"
  },
  {
    "symbol": "JST",
    "contract": "TCFLL5dx5ZJdKnWuesXxi1VPwjLVmWZZy9",
    "decimals": 18,
    "source": "https://docs.justlend.org/developers/contracts.json"
  },
  {
    "symbol": "WIN",
    "contract": "TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7",
    "decimals": 6,
    "source": "https://docs.justlend.org/developers/contracts.json"
  },
  {
    "symbol": "BTT",
    "contract": "TAFjULxiVgT4qWk6UZwjqwZXTSaGaqnVp4",
    "decimals": 18,
    "source": "https://docs.justlend.org/developers/contracts.json"
  },
  {
    "symbol": "NFT",
    "contract": "TFczxzPhnThNSqr5by8tvxsdCFRRz6cPNq",
    "decimals": 6,
    "source": "https://docs.justlend.org/developers/contracts.json"
  },
  {
    "symbol": "HTX",
    "contract": "TUPM7K8REVzD2UdV4R5fe5M8XbnR2DdoJ6",
    "decimals": 18,
    "source": "https://docs.justlend.org/developers/contracts.json"
  },
  {
    "symbol": "U",
    "contract": "TFNirp6PbqYE1ZTtWuCMUKJWLNZkoCoeFJ",
    "decimals": 18,
    "source": "https://docs.justlend.org/developers/contracts.json"
  },
  {
    "symbol": "WTRX",
    "contract": "TNUC9Qb1rRpS5CbWLmNMxXBjyFoydXjWFR",
    "decimals": 6,
    "source": "https://docs.sun.io/protocols/smart-router/reference/calculation-service/"
  },
  {
    "symbol": "SUNDOG",
    "contract": "TXL6rJbvmjD46zeN1JssfgxvSo99qC8MRT",
    "decimals": 18,
    "source": "https://sunpump.meme/token/TXL6rJbvmjD46zeN1JssfgxvSo99qC8MRT"
  },
  {
    "symbol": "TRUMP",
    "contract": "TXZQuyCasxN42bjAcYpP2xwYVMCF6gHBnv",
    "decimals": 18,
    "source": "https://gettrumpmemes.com/"
  }
].map(Object.freeze));

export async function verifyTronTokens(rpc,{onVerified=()=>{}}={}){
 if(rpc.networkId!=='tron-mainnet')throw fail('TRON_NETWORK_REQUIRED');
 await rpc.verifyNetworkIdentity();if(await rpc.probeTokenLogs()!==true)throw fail('TOKEN_LOG_SUPPORT_REQUIRED');
 const verified=[];
 for(const expected of TRON_TOKENS){
  address(expected.contract);const actual=await rpc.inspectToken(expected.contract);
  if(actual.networkId!=='tron-mainnet'||actual.contract!==expected.contract||actual.symbol!==(expected.onChainSymbol??expected.symbol)||actual.decimals!==expected.decimals||!/^0x[a-f0-9]{64}$/.test(actual.codeHash))throw fail('TRC20_CATALOG_IDENTITY_MISMATCH','TRON token identity differs: '+expected.symbol,409);
  const token={...expected,id:assetId('tron-mainnet',expected.contract),codeHash:actual.codeHash};
  verified.push(token);await onVerified(token);
 }
 return verified;
}

export async function configureTronTokens(db,verified,actor,{restore=null}={}){
 if(verified.length!==TRON_TOKENS.length||verified.some((row,index)=>row.id!==assetId('tron-mainnet',TRON_TOKENS[index].contract)||row.contract!==TRON_TOKENS[index].contract||row.symbol!==TRON_TOKENS[index].symbol||row.decimals!==TRON_TOKENS[index].decimals||!/^0x[a-f0-9]{64}$/.test(row.codeHash)))throw fail('INVALID_TOKEN_CATALOG');
 return transaction(db,async client=>{
  await client.query("SELECT pg_advisory_xact_lock(hashtext('tron-mainnet:token-catalog')::bigint)");
  if((await client.query('SELECT current_user AS role')).rows[0]?.role!=='tron_mainnet_reviewer')throw fail('REVIEWER_DATABASE_ROLE_REQUIRED');
  const instance=(await client.query('SELECT network_id,chain_id FROM tron_instance')).rows;
  if(instance.length!==1||instance[0].network_id!=='tron-mainnet'||instance[0].chain_id!=='tron-mainnet')throw fail('TRON_DATABASE_NETWORK_MISMATCH');
  const before=[];
  for(const token of verified){
   const old=(await client.query('SELECT * FROM tron_assets WHERE network_id=$1 AND id=$2 FOR UPDATE',['tron-mainnet',token.id])).rows[0];
   if(old&&(old.kind!=='trc20'||old.contract_address!==token.contract||old.decimals!==token.decimals||old.code_hash!==token.codeHash))throw fail('TOKEN_IDENTITY_CHANGED');
   before.push({id:token.id,symbol:old?.symbol??token.symbol,enabled:old?.enabled===true});
   const previous=restore?.find(row=>row.id===token.id);
   if(restore&&(!previous||typeof previous.enabled!=='boolean'||typeof previous.symbol!=='string'))throw fail('INVALID_CATALOG_SNAPSHOT');
   // Preserve an operator's existing disable decision. New catalog assets are
   // enabled only after all twenty chain identities have passed verification.
   const enabled=restore?previous.enabled:old?old.enabled===true:true;
   await client.query(`INSERT INTO tron_assets(network_id,id,kind,symbol,decimals,contract_address,code_hash,enabled) VALUES($1,$2,'trc20',$3,$4,$5,$6,$7)
    ON CONFLICT(network_id,id) DO UPDATE SET enabled=EXCLUDED.enabled,symbol=EXCLUDED.symbol`,['tron-mainnet',token.id,restore?previous.symbol:token.symbol,token.decimals,token.contract,token.codeHash,enabled]);
  }
  const cursor=(await client.query("SELECT height FROM tron_scanner_cursor WHERE network_id='tron-mainnet'")).rows[0];
  await client.query('INSERT INTO tron_audit(network_id,tenant_id,actor,event,details) VALUES($1,NULL,$2,$3,$4::jsonb)',['tron-mainnet',actor,restore?'assets.catalog_restored':'assets.catalog_enabled',JSON.stringify({scannerCursor:cursor?.height??null,historicalBackfill:false,tokens:verified.map(({id,symbol,onChainSymbol,contract,decimals,codeHash,source})=>({id,symbol,onChainSymbol,contract,decimals,codeHash,source}))})]);
  return before;
 });
}
