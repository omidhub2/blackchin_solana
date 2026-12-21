export function safeRpcResult(method,response,body,requestId){
 const allowed=['eth_chainId','eth_getBlockByNumber','eth_blockNumber','eth_getLogs','eth_getTransactionReceipt','eth_gasPrice','eth_maxPriorityFeePerGas'];
 const retry=response.headers.get('retry-after');
 return {method:allowed.includes(method)?method:'other',httpStatus:response.status,...(Number.isInteger(body?.error?.code)?{rpcErrorCode:body.error.code}:{}),responseIdMatches:body?.id===requestId,...(retry&&/^\d{1,6}$/.test(retry)?{retryAfterSeconds:Number(retry)}:{})};
}

export async function probePublicNodeScanner(input,emit=row=>console.log(JSON.stringify(row))){
 const limit=input.maxBlocks??25;
 if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw Error('Probe block limit must be between 1 and 100');
 const {pathToFileURL}=await import('node:url');
 const {rpcFor}=await import(pathToFileURL(input.runtime+'/services/evm/config.mjs').href);
 const originalFetch=globalThis.fetch;let requests=0,blocks=0,last=null;
 globalThis.fetch=async(url,options)=>{
  requests++;const request=JSON.parse(options.body),response=await originalFetch(url,options);
  const body=await response.clone().json().catch(()=>null);
  last=safeRpcResult(request.method,response,body,request.id);
  if(!response.ok||body?.error||body?.id!==request.id)emit({check:'rpc_rejection',...last});
  return response;
 };
 try{
  const rpc=rpcFor(input.config);await rpc.verifyNetworkIdentity();const final=await rpc.finalizedHeight();
  const owned=new Set(input.accounts.map(row=>row.toLowerCase()));
  let previous=input.state.hash.toLowerCase();
  for(let height=BigInt(input.state.height)+1n;height<=final&&blocks<limit;height++){
   const tag='0x'+height.toString(16),block=await rpc.call('eth_getBlockByNumber',[tag,true]);
   if(!block||BigInt(block.number)!==height||block.parentHash?.toLowerCase()!==previous)throw {code:'CANONICAL_BLOCK_MISMATCH'};
   for(const tx of block.transactions){if(tx.to&&owned.has(tx.to.toLowerCase())&&BigInt(tx.value)>0n)await rpc.receipt(tx.hash);}
   if(input.state.tokens.length&&owned.size){
    const addresses=[...owned];
    for(let offset=0;offset<addresses.length;offset+=100){
     const logs=await rpc.call('eth_getLogs',[{fromBlock:tag,toBlock:tag,address:input.state.tokens,topics:[input.transferTopic,null,addresses.slice(offset,offset+100).map(address=>'0x'+address.slice(2).padStart(64,'0'))]}]);
     if(!Array.isArray(logs))throw {code:'INVALID_TRANSFER_LOGS'};
     for(const hash of new Set(logs.map(log=>log.transactionHash)))await rpc.receipt(hash);
    }
   }
   previous=block.hash.toLowerCase();blocks++;
   if(blocks%25===0)emit({check:'scanner_probe_progress',blocksRead:blocks,requests,noDatabaseWrites:true});
  }
  emit({check:'scanner_read_only_probe',ok:true,blocksRead:blocks,requests,noDatabaseWrites:true});
 }catch(error){
  emit({check:'scanner_read_only_probe',ok:false,blocksRead:blocks,requests,error:typeof error?.code==='string'&&/^[A-Z_]{1,80}$/.test(error.code)?error.code:'RPC_PROBE_FAILED',lastRequest:last,noDatabaseWrites:true});
 }finally{globalThis.fetch=originalFetch;}
}
