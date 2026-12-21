const READS=new Set(['eth_chainId','eth_blockNumber','eth_getBlockByNumber','eth_getLogs','eth_getTransactionReceipt','eth_getBalance','eth_getCode','eth_call','eth_getTransactionCount','eth_gasPrice','eth_maxPriorityFeePerGas','eth_estimateGas','trace_block']);
export function createReadRpcPolicy({intervalMs=0,retries=0,now=()=>Date.now(),sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}){
 if(!Number.isSafeInteger(intervalMs)||intervalMs<0||intervalMs>5000||!Number.isSafeInteger(retries)||retries<0||retries>2)throw Error('Invalid bounded RPC read policy');
 let next=0,blockedUntil=0,admission=Promise.resolve();
 const limited=()=>Object.assign(Error('RPC provider rate limit'),{code:'EVM_RPC_RATE_LIMITED'});
 async function gate(){
  const turn=admission.then(async()=>{for(;;){const wait=Math.max(next,blockedUntil)-now();if(wait>10000)throw limited();if(wait<=0)break;await sleep(wait);}next=now()+intervalMs;});
  admission=turn.catch(()=>{});return turn;
 }
 return async(method,request)=>{
  for(let attempt=0;;attempt++){
   await gate();
   try{return await request();}
   catch(error){
    if(error.code!=='EVM_RPC_RATE_LIMITED')throw error;
    const delay=Number.isFinite(error.retryAfterMs)&&error.retryAfterMs>=0?error.retryAfterMs:1000*2**attempt;
    blockedUntil=Math.max(blockedUntil,now()+Math.min(delay,3600000));
    if(!READS.has(method)||attempt>=retries||delay>10000)throw error;
   }
  }
 };
}
