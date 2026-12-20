import {address,fail} from './domain.mjs';
const PRICING={
 'polygon-mainnet':{platform:'polygon-pos',wrapped:'0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270'},
 'bsc-mainnet':{platform:'binance-smart-chain',wrapped:'0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c'},
 'ethereum-mainnet':{platform:'ethereum',wrapped:'0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2'}
};
// Price data is requested only by chain+contract, never by an ambiguous symbol.
export function createUsdPrices({networkId,fetchImpl=fetch,now=()=>Date.now(),apiKey=null}){
 const selected=PRICING[networkId];if(!selected)throw Error('USD pricing requires a supported Mainnet');
 const cache=new Map(),pending=new Map();
 return async asset=>{
  if(asset.network_id&&asset.network_id!==networkId||asset.id&&!asset.id.startsWith(networkId+':'))throw fail('USD_PRICE_NETWORK_MISMATCH');
  const contract=asset.kind==='native'?selected.wrapped:address(asset.contract_address),cached=cache.get(contract);
  if(cached&&now()-cached.receivedAt<60000&&now()-cached.timestamp<300000)return cached.quote;
  if(pending.has(contract))return pending.get(contract);
  const task=(async()=>{
   const url=new URL('https://api.coingecko.com/api/v3/simple/token_price/'+selected.platform);
   url.searchParams.set('contract_addresses',contract);url.searchParams.set('vs_currencies','usd');url.searchParams.set('include_last_updated_at','true');url.searchParams.set('precision','8');
   let response,body;try{response=await fetchImpl(url,{headers:apiKey?{'x-cg-demo-api-key':apiKey}:{},redirect:'error',signal:AbortSignal.timeout(10000)});body=await response.json();}catch{throw fail('USD_PRICE_UNAVAILABLE','A fresh USD price is unavailable. Try again later.',503);}
   const row=body?.[contract],stamp=row?.last_updated_at*1000;
   if(!response.ok||typeof row?.usd!=='number'||!Number.isFinite(row.usd)||row.usd<=0||row.usd>1e9||!Number.isSafeInteger(stamp)||stamp>now()+30000||now()-stamp>300000)throw fail('USD_PRICE_UNAVAILABLE','A fresh USD price is unavailable for this asset.',503);
   // The endpoint is explicitly requested at 8 decimal places. Add one unit
   // conservatively, then perform all valuation and quota arithmetic as integers.
   const fixed=row.usd.toFixed(8),priceE8=BigInt(fixed.replace('.',''))+1n;
   const quote={source:'coingecko',networkId,contract,priceE8:priceE8.toString(),timestamp:stamp};
   if(cache.size>=1000)cache.delete(cache.keys().next().value);
   cache.set(contract,{quote,timestamp:stamp,receivedAt:now()});return quote;
  })();pending.set(contract,task);try{return await task;}finally{pending.delete(contract);}
 };
}
