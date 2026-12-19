import {address,fail} from './domain.mjs';
export function createUsdPrices({networkId,fetchImpl=fetch,now=()=>Date.now(),apiKey=null}){
 if(networkId!=='tron-mainnet')throw fail('TRON_NETWORK_REQUIRED');
 const cache=new Map(),pending=new Map();
 return async asset=>{
  if(asset.network_id&&asset.network_id!==networkId||typeof asset.id!=='string'||!asset.id.startsWith(networkId+':'))throw fail('USD_PRICE_NETWORK_MISMATCH');
  const native=asset.kind==='native';if(!native&&asset.kind!=='trc20')throw fail('TRON_ASSET_KIND_REQUIRED');
  const key=native?'tron':address(asset.contract_address),old=cache.get(key);
  if(old&&now()-old.received<60000&&now()-old.quote.timestamp<300000)return old.quote;
  if(pending.has(key))return pending.get(key);
  const task=(async()=>{
   const url=new URL(native?'https://api.coingecko.com/api/v3/simple/price':'https://api.coingecko.com/api/v3/simple/token_price/tron');
   url.searchParams.set(native?'ids':'contract_addresses',key);url.searchParams.set('vs_currencies','usd');url.searchParams.set('include_last_updated_at','true');url.searchParams.set('precision','8');
   let response,body;try{response=await fetchImpl(url,{headers:apiKey?{'x-cg-demo-api-key':apiKey}:{},redirect:'error',signal:AbortSignal.timeout(10000)});body=await response.json();}catch{throw fail('USD_PRICE_UNAVAILABLE','A fresh USD price is unavailable.',503);}
   const row=body?.[key],stamp=row?.last_updated_at*1000;
   if(!response.ok||typeof row?.usd!=='number'||!Number.isFinite(row.usd)||row.usd<=0||row.usd>1e9||!Number.isSafeInteger(stamp)||stamp>now()+30000||now()-stamp>300000)throw fail('USD_PRICE_UNAVAILABLE','A fresh USD price is unavailable for this asset.',503);
   const quote={source:'coingecko',networkId,contract:native?'native:tron':key,priceE8:(BigInt(row.usd.toFixed(8).replace('.',''))+1n).toString(),timestamp:stamp};
   if(cache.size>=1000)cache.delete(cache.keys().next().value);cache.set(key,{received:now(),quote});return quote;
  })();pending.set(key,task);try{return await task;}finally{pending.delete(key);}
 };
}
