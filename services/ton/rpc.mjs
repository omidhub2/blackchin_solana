import { randomUUID } from 'node:crypto';
import { Address, beginCell, Cell } from '@ton/core';
import { address, fail, transactionHash } from './domain.mjs';
import { verifyJettonWallet } from './messages.mjs';

const USDT_MASTER=address('EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs');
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
      try{for(let attempt=0;attempt<3;attempt++){response=await fetchImpl('https://toncenter.com/api/'+path,{method:body===undefined?'GET':'POST',redirect:'error',signal:AbortSignal.timeout(15000),
        headers:{Accept:'application/json',...(body===undefined?{}:{'Content-Type':'application/json'}),...(apiKey?{'X-API-Key':apiKey}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});if(response.status!==429||body?.method==='sendBoc'||attempt===2)break;await response.body?.cancel();await new Promise(resolve=>setTimeout(resolve,1000*2**attempt));}}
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
      // TON Center v2 also documents a native {ok,result,@extra} envelope.
      // It has no JSON-RPC id; a JSON-RPC-shaped reply must still echo our id.
      if(body?.jsonrpc){
        const correlated=Object.hasOwn(result,'id')?result.id===body.id:
          result.jsonrpc===undefined&&result.ok===true&&Object.hasOwn(result,'result');
        if(!correlated)throw fail('TON_RPC_RESPONSE_ID_MISMATCH');
      }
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
  async function walletAddressFor(master,owner){const argument=beginCell().storeAddress(Address.parseRaw(address(owner))).endCell().toBoc().toString('base64');return stackAddress((await get('get_wallet_address',master,[['tvm.Slice',argument]]))[0]);}
  const indexed=(path,params)=>request('v3/'+path+'?'+new URLSearchParams(Object.entries(params).map(([key,value])=>[key,String(value)])));
  return Object.freeze({head,verifyNetworkIdentity:head,balance,
    walletAddressFor,
    async finalizedAnchor(){const h=await head(),row=await rpc('getBlockHeader',{workchain:-1,shard:h.last.shard,seqno:h.last.seqno,root_hash:h.last.root_hash,file_hash:h.last.file_hash});if(!Number.isSafeInteger(row.gen_utime)||row.gen_utime<=0||row.id?.seqno!==h.last.seqno||row.id?.root_hash!==h.last.root_hash)throw fail('TON_MASTERCHAIN_ANCHOR_INVALID');return {seqno:h.last.seqno,time:row.gen_utime};},
    async accountInfo(owner){const row=await rpc('getAddressInformation',{address:address(owner)});if(!uint(row.balance)||!['active','uninitialized','frozen'].includes(row.state))throw fail('TON_ACCOUNT_INVALID');return {...row,codeHash:row.state==='active'?Cell.fromBase64(row.code).hash().toString('hex'):null};},
    async estimateFee(owner,draft){const result=await rpc('estimateFee',{address:address(owner),body:draft.body,init_code:draft.initCode,init_data:draft.initData,ignore_chksig:true});const rows=[result.source_fees,...(result.destination_fees??[])];let total=0n;for(const row of rows){if(!row)throw fail('TON_FEE_RESPONSE_INVALID');for(const name of ['gas_fee','storage_fee','fwd_fee','in_fwd_fee']){const value=typeof row[name]==='number'&&Number.isSafeInteger(row[name])?String(row[name]):row[name];if(!uint(value))throw fail('TON_FEE_RESPONSE_INVALID');total+=BigInt(value);}}if(total<=0n)throw fail('TON_FEE_RESPONSE_INVALID');return total.toString();},
    async indexedHead(){const result=await indexed('masterchainInfo',{});if(!Number.isSafeInteger(result.last?.seqno)||result.last.seqno<0)throw fail('TON_INDEXER_HEAD_INVALID');return result.last.seqno;},
    async indexedTransactions(owner,{afterLt='0',limit=20}={}){if(!uint(afterLt)||!Number.isInteger(limit)||limit<1||limit>100)throw fail('TON_PAGE_CURSOR_INVALID');const result=await indexed('transactions',{account:address(owner),start_lt:(BigInt(afterLt)+1n).toString(),sort:'asc',limit});if(!Array.isArray(result.transactions)||result.transactions.length>limit)throw fail('TON_HISTORY_INVALID');return result.transactions;},
    async inspectToken(master){
      const contract=address(master);await head();
      const result=await indexed('jetton/masters',{address:contract,limit:2});
      if(!Array.isArray(result.jetton_masters)||result.jetton_masters.length!==1)throw fail('JETTON_MASTER_NOT_FOUND');
      const row=result.jetton_masters[0];if(address(row.address)!==contract)throw fail('JETTON_MASTER_IDENTITY_MISMATCH');
      const onchain=await rpc('getAddressInformation',{address:contract});if(onchain.state!=='active')throw fail('JETTON_MASTER_NOT_ACTIVE');
      const codeHash=Cell.fromBase64(onchain.code).hash().toString('hex');
      if(Buffer.from(row.code_hash,'base64').toString('hex')!==codeHash&&row.code_hash!==codeHash)throw fail('JETTON_CODE_IDENTITY_MISMATCH');
      const data=await get('get_jetton_data',contract);if(data.length!==5||stackNumber(data[0])<0n)throw fail('JETTON_MASTER_INVALID');
      const metadata=row.jetton_content??{},decimals=Number(metadata.decimals??9);
      // Tether's indexed content can contain only decimals and its issuer URI.
      // Supply display metadata only for the pinned official master, without
      // following arbitrary token URIs or changing contract/decimals validation.
      const knownUsdt=contract===USDT_MASTER;
      const symbol=String(metadata.symbol??(knownUsdt?'USDT':'')).replace('USD\u20ae','USDT');
      if(!Number.isInteger(decimals)||decimals<0||decimals>36||! /^[A-Za-z0-9._-]{1,16}$/.test(symbol))throw fail('JETTON_METADATA_UNSUPPORTED');
      return {networkId:'ton-mainnet',chainId:'-239',contract,name:String(metadata.name??(knownUsdt?'Tether USD':symbol)).slice(0,100),symbol,decimals,codeHash};
    },
    async seqno(owner){const info=await balance(owner);if(info.state==='uninitialized')return 0;if(info.state!=='active')throw fail('TON_WALLET_FROZEN');const value=stackNumber((await get('seqno',owner))[0]);if(value>0xffffffffn)throw fail('TON_SEQNO_INVALID');return Number(value);},
    async jettonWallet(master,owner){
      const wallet=await walletAddressFor(master,owner);
      if((await balance(wallet)).state==='uninitialized')return {address:wallet,owner:address(owner),master:address(master),amountAtomic:'0',verified:true};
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
