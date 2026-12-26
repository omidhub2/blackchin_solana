import {TON,fail} from './domain.mjs';
export function createUsdPrices({fetchImpl=fetch,now=Date.now,apiKey=null}={}){
  const cache=new Map();
  return async asset=>{
    if(asset.network_id!==TON.id||! /^[a-z0-9-]{1,100}$/.test(asset.price_id??''))throw fail('USD_PRICE_UNAVAILABLE');
    const saved=cache.get(asset.id);if(saved&&now()-saved.timestamp<60000)return saved;
    const url=new URL('https://api.coingecko.com/api/v3/simple/price');url.searchParams.set('ids',asset.price_id);url.searchParams.set('vs_currencies','usd');url.searchParams.set('include_last_updated_at','true');url.searchParams.set('precision','8');
    let response,result;try{response=await fetchImpl(url,{headers:apiKey?{'x-cg-demo-api-key':apiKey}:{},redirect:'error',signal:AbortSignal.timeout(10000)});result=await response.json();}catch{throw fail('USD_PRICE_UNAVAILABLE');}
    const value=result?.[asset.price_id],timestamp=value?.last_updated_at*1000;
    if(!response.ok||typeof value?.usd!=='number'||!Number.isFinite(value.usd)||value.usd<=0||value.usd>1e9||!Number.isSafeInteger(timestamp)||timestamp>now()+30000||now()-timestamp>300000)throw fail('USD_PRICE_UNAVAILABLE');
    const quote={source:'coingecko',networkId:TON.id,assetId:asset.id,priceE8:(BigInt(value.usd.toFixed(8).replace('.',''))+1n).toString(),timestamp};cache.set(asset.id,quote);return quote;
  };
}
