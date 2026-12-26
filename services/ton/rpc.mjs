import { randomUUID } from 'node:crypto';
import { Address, beginCell, Cell } from '@ton/core';
import { address, fail, transactionHash } from './domain.mjs';
import { verifyJettonWallet } from './messages.mjs';

const uint=value=>typeof value==='string'&&/^(0|[1-9][0-9]{0,35})$/.test(value);
function stackNumber(entry){if(entry?.[0]!=='num'||typeof entry[1]!=='string'||! /^(?:0x[0-9a-f]+|[0-9]+)$/i.test(entry[1]))throw fail('TON_GET_METHOD_INVALID');return BigInt(entry[1]);}
function stackAddress(entry){if(!['cell','slice'].includes(entry?.[0])||typeof entry[1]?.bytes!=='string')throw fail('TON_GET_METHOD_INVALID');return address(Cell.fromBase64(entry[1].bytes).beginParse().loadAddress().toRawString());}
export function createTonRpc({ apiKey, expectedZerostateRootHash, fetchImpl = fetch, intervalMs = 1100 }) {
  if (apiKey !== undefined && (typeof apiKey !== 'string' || apiKey.length < 16 || /[\r\n]/.test(apiKey))) throw fail('TON_API_KEY_INVALID');
  if(!Number.isFinite(intervalMs)||intervalMs<0)throw fail('TON_RPC_PACING_INVALID');
  let queue=Promise.resolve(),nextAt=0;
  async function request(path,body) {
    const previous=queue;let release;queue=new Promise(resolve=>{release=resolve;});await previous;
    try{
      await new Promise(resolve=>setTimeout(resolve,Math.max(0,nextAt-Date.now())));
      nextAt=Date.now()+Math.max(100,intervalMs);
      let response;
      try{response=await fetchImpl('https://toncenter.com/api/'+path,{method:body===undefined?'GET':'POST',redirect:'error',signal:AbortSignal.timeout(15000),
        headers:{Accept:'application/json',...(body===undefined?{}:{'Content-Type':'application/json'}),...(apiKey?{'X-API-Key':apiKey}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});}
      catch{throw fail('TON_RPC_UNAVAILABLE','TON provider unavailable',503);}
      if(!response.ok)throw fail(response.status===429?'TON_RPC_RATE_LIMITED':'TON_RPC_UNAVAILABLE','TON provider unavailable',503);
      const reader=response.body?.getReader();let result;
      try{
        if(!reader)throw fail('TON_RPC_RESPONSE_INVALID');
        const parts=[];let size=0;
        while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>4194304){await reader.cancel();throw fail('TON_RPC_RESPONSE_TOO_LARGE');}parts.push(Buffer.from(value));}
        result=JSON.parse(Buffer.concat(parts).toString('utf8'));
      }catch(error){if(error.code==='TON_RPC_RESPONSE_TOO_LARGE')throw error;throw fail('TON_RPC_RESPONSE_INVALID');}
      if(!result||typeof result!=='object'||Array.isArray(result)||result.ok===false||result.error)throw fail('TON_RPC_REJECTED');
      if(body?.jsonrpc && result.id!==body.id)throw fail('TON_RPC_RESPONSE_ID_MISMATCH');
      return result.result??result;
    }finally{release();}
  }
  const rpc=(method,params={})=>request('v2/jsonRPC',{jsonrpc:'2.0',id:randomUUID(),method,params});
  const get=async(method,owner,args=[])=>{
    const result=await rpc('runGetMethod',{address:address(owner),method,stack:args});
    if(result.exit_code!==0||!Array.isArray(result.stack))throw fail('TON_GET_METHOD_REJECTED');return result.stack;
  };
  async function head(){const result=await rpc('getMasterchainInfo');if(!expectedZerostateRootHash||result.init?.root_hash!==expectedZerostateRootHash||result.last?.workchain!==-1||!Number.isSafeInteger(result.last.seqno)||result.last.seqno<0)throw fail('TON_CHAIN_IDENTITY_INVALID');return result;}
  async function balance(owner){const result=await rpc('getAddressInformation',{address:address(owner)});if(!uint(result.balance)||!['active','uninitialized','frozen'].includes(result.state))throw fail('TON_BALANCE_INVALID');return {amountAtomic:result.balance,state:result.state};}
  return Object.freeze({head,verifyNetworkIdentity:head,balance,
    async seqno(owner){const info=await balance(owner);if(info.state==='uninitialized')return 0;if(info.state!=='active')throw fail('TON_WALLET_FROZEN');const value=stackNumber((await get('seqno',owner))[0]);if(value>0xffffffffn)throw fail('TON_SEQNO_INVALID');return Number(value);},
    async jettonWallet(master,owner){
      const argument=beginCell().storeAddress(Address.parseRaw(address(owner))).endCell().toBoc().toString('base64');
      const wallet=stackAddress((await get('get_wallet_address',master,[['tvm.Slice',argument]]))[0]);
      const data=await get('get_wallet_data',wallet);if(data.length!==4)throw fail('TON_GET_METHOD_INVALID');
      const amount=stackNumber(data[0]);if(amount<0n)throw fail('TON_BALANCE_INVALID');
      verifyJettonWallet({expectedMaster:master,expectedOwner:owner,expectedWallet:wallet,actualMaster:stackAddress(data[2]),actualOwner:stackAddress(data[1]),actualWallet:wallet});
      return {address:wallet,owner:address(owner),master:address(master),amountAtomic:amount.toString(),verified:true};
    },
    async transactions(owner,{limit=100,lt,hash}={}){
      if(!Number.isInteger(limit)||limit<1||limit>100)throw fail('TON_PAGE_LIMIT_INVALID');
      if((lt===undefined)!==(hash===undefined)||lt!==undefined&&(!uint(lt)||typeof hash!=='string'||Buffer.from(hash,'base64').length!==32||Buffer.from(hash,'base64').toString('base64')!==hash))throw fail('TON_PAGE_CURSOR_INVALID');
      const result=await rpc('getTransactions',{address:address(owner),limit,archival:true,...(lt!==undefined?{lt,hash}:{})});
      if(!Array.isArray(result)||result.length>limit)throw fail('TON_HISTORY_INVALID');return result;
    },
    async trace(messageHash){const result=await request('v3/traces?msg_hash='+transactionHash(messageHash)+'&include_actions=true&limit=2');if(!Array.isArray(result.traces)||result.traces.length>1)throw fail('TON_TRACE_IDENTITY_AMBIGUOUS');return result.traces[0]??null;},
    async broadcast(boc){if(typeof boc!=='string'||boc.length>65536||Buffer.from(boc,'base64').toString('base64')!==boc)throw fail('TON_BOC_INVALID');try{Cell.fromBase64(boc);}catch{throw fail('TON_BOC_INVALID');}return rpc('sendBoc',{boc});},
  });
}
