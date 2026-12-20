// TronGrid may serve a cached solidified head behind another node's verified
// cursor. Accept that narrow case only with a fresh canonical solidity anchor.
export async function scannerReadiness({cursor,head,quarantined,rpc,now=Date.now()}){
 const scanned=cursor?BigInt(cursor.height):null,observed=BigInt(head);
 const lag=scanned===null?null:observed-scanned;
 const result={caughtUp:false,scannerStatus:quarantined?'quarantined':scanned===null?'not_started':'behind',
  scannerHeight:scanned?.toString()??null,observedFinalizedHeight:observed.toString(),
  scannerLagBlocks:lag?.toString()??null,providerHeadLagBlocks:'0'};
 if(quarantined||scanned===null)return result;
 if(lag>=0n)return {...result,caughtUp:lag<=100n,scannerStatus:lag<=100n?'caught_up':'behind'};
 result.scannerStatus='provider_head_behind';result.providerHeadLagBlocks=(-lag).toString();
 if(lag < -100n||scanned>BigInt(Number.MAX_SAFE_INTEGER)||! /^[a-f0-9]{64}$/.test(cursor.block_hash??''))return result;
 let block;try{block=await rpc.call('/walletsolidity/getblockbynum',{num:Number(scanned)});}catch{return {...result,scannerStatus:'anchor_unavailable'};}
 const header=block?.block_header?.raw_data;
 if(block?.blockID!==cursor.block_hash||header?.number!==Number(scanned)||BigInt('0x'+cursor.block_hash.slice(0,16))!==scanned)return {...result,scannerStatus:'anchor_mismatch'};
 if(!Number.isSafeInteger(header.timestamp)||header.timestamp>now+30000||now-header.timestamp>180000)return {...result,scannerStatus:'anchor_stale'};
 return {...result,caughtUp:true,scannerStatus:'caught_up_verified',scannerLagBlocks:'0'};
}
