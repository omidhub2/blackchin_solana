import {address,ERC20,fail} from './domain.mjs';
import {transaction,emit} from './engine.mjs';

// Opt-in direct-transfer scanner. Full blocks retain the original native-transfer
// checks; bounded log windows avoid requesting the same token filter per block.
export function createRangeScanner({db,networkId,rpc,startHeight}){
 return {async run(limit=10){
  if(!Number.isSafeInteger(limit)||limit<1||limit>500)throw fail('INVALID_SCANNER_LIMIT');
  await rpc.verifyNetworkIdentity();const client=await db.connect();let locked=false;
  try{
   locked=(await client.query('SELECT pg_try_advisory_lock(hashtext($1)::bigint) AS locked',[networkId+':scanner'])).rows[0].locked;if(!locked)return;
   const accounts=(await client.query("SELECT * FROM evm_accounts WHERE network_id=$1 AND status='active'",[networkId])).rows;
   const owned=new Map(accounts.map(row=>[row.address,row]));
   const assets=(await client.query('SELECT * FROM evm_assets WHERE network_id=$1 AND enabled=true',[networkId])).rows;
   const tokens=assets.filter(row=>row.kind==='erc20'),native=assets.find(row=>row.kind==='native');
   let cursor=(await client.query('SELECT * FROM evm_scanner_cursor WHERE network_id=$1',[networkId])).rows[0];
   if(cursor?.status==='quarantined')throw fail('SCANNER_QUARANTINED');
   const final=await rpc.finalizedHeight();let height=cursor?BigInt(cursor.height)+1n:BigInt(startHeight),remaining=limit;
   while(height<=final&&remaining>0){
    const size=Number([25n,BigInt(remaining),final-height+1n].reduce((a,b)=>a<b?a:b)),blocks=[];
    for(let offset=0;offset<size;offset+=4){
     const group=await Promise.all(Array.from({length:Math.min(4,size-offset)},(_,i)=>rpc.call('eth_getBlockByNumber',['0x'+(height+BigInt(offset+i)).toString(16),true])));blocks.push(...group);
    }
    let parent=cursor?.block_hash?.toLowerCase();
    for(let i=0;i<blocks.length;i++){
     const block=blocks[i];if(!block||BigInt(block.number)!==height+BigInt(i)||!/^0x[0-9a-f]{64}$/i.test(block.hash)||!Array.isArray(block.transactions))throw fail('INVALID_SCANNER_BLOCK');
     if(parent&&block.parentHash?.toLowerCase()!==parent){await client.query("UPDATE evm_scanner_cursor SET status='quarantined',last_error='FINALIZED_REORG_DETECTED',updated_at=now() WHERE network_id=$1",[networkId]);throw fail('FINALIZED_REORG_DETECTED');}
     parent=block.hash.toLowerCase();
    }
    const logsByHeight=new Map();
    if(tokens.length&&accounts.length){
     for(let offset=0;offset<accounts.length;offset+=100){
      const logs=await rpc.scanTransferLogsRange({first:blocks[0],last:blocks.at(-1),contracts:tokens.map(row=>row.contract_address),toTopics:accounts.slice(offset,offset+100).map(row=>'0x'+row.address.slice(2).padStart(64,'0'))});
      for(const log of logs){
       const number=BigInt(log.blockNumber);if(log.removed||number<height||number>=height+BigInt(size)||log.blockHash?.toLowerCase()!==blocks[Number(number-height)].hash.toLowerCase())throw fail('TOKEN_REORG_EVIDENCE');
       if(!tokens.some(row=>row.contract_address===log.address?.toLowerCase()))throw fail('UNKNOWN_TOKEN_LOG');
       const key=number.toString();if(!logsByHeight.has(key))logsByHeight.set(key,[]);logsByHeight.get(key).push(log);
      }
     }
    }
    for(const block of blocks){
     const number=BigInt(block.number),found=[],receipts=new Map();
     async function receipt(hash){if(!receipts.has(hash))receipts.set(hash,await rpc.receipt(hash));const value=receipts.get(hash);if(!value||value.blockHash?.toLowerCase()!==block.hash.toLowerCase()||value.transactionHash?.toLowerCase()!==hash.toLowerCase())throw fail('SCANNER_RECEIPT_MISMATCH');return value;}
     const add=(to,from,asset,value,hash,eventIndex)=>{const account=owned.get(to.toLowerCase());if(account&&BigInt(value)>0n)found.push({account,from:from.toLowerCase()==='0x'+'0'.repeat(40)?from.toLowerCase():address(from),asset,value:BigInt(value).toString(),hash,eventIndex});};
     if(native)for(const tx of block.transactions){if(tx.to&&owned.has(tx.to.toLowerCase())&&BigInt(tx.value)>0n&&(await receipt(tx.hash)).status==='0x1')add(tx.to,tx.from,native,tx.value,tx.hash,'native:root');}
     for(const log of logsByHeight.get(number.toString())??[]){
      const asset=tokens.find(row=>row.contract_address===log.address.toLowerCase()),verified=await receipt(log.transactionHash);
      if(verified.status!=='0x1'||!verified.logs?.some(row=>row.logIndex===log.logIndex&&row.address?.toLowerCase()===log.address.toLowerCase()&&row.data===log.data&&JSON.stringify(row.topics)===JSON.stringify(log.topics)))throw fail('UNVERIFIED_TOKEN_LOG');
      const decoded=ERC20.decodeEventLog('Transfer',log.data,log.topics);add(decoded.to,decoded.from,asset,decoded.value,log.transactionHash,'log:'+BigInt(log.logIndex));
     }
     await transaction(db,async tx=>{
      for(const event of found){const inserted=await tx.query("INSERT INTO evm_chain_events(network_id,tenant_id,account_id,asset_id,tx_hash,event_index,direction,counterparty,amount_atomic,block_number,block_hash,status) VALUES($1,$2,$3,$4,$5,$6,'deposit',$7,$8,$9,$10,'confirmed') ON CONFLICT DO NOTHING RETURNING tx_hash",[networkId,event.account.tenant_id,event.account.id,event.asset.id,event.hash,event.eventIndex,event.from,event.value,number.toString(),block.hash]);if(inserted.rows.length)await emit(tx,networkId,event.account.tenant_id,'deposit.confirmed',{accountId:event.account.id,address:event.account.address,assetId:event.asset.id,amountAtomic:event.value,hash:event.hash,eventIndex:event.eventIndex});}
      await tx.query("INSERT INTO evm_scanner_cursor(network_id,height,block_hash) VALUES($1,$2,$3) ON CONFLICT(network_id) DO UPDATE SET height=EXCLUDED.height,block_hash=EXCLUDED.block_hash,updated_at=now()",[networkId,number.toString(),block.hash]);
     });
     cursor={height:number.toString(),block_hash:block.hash,status:'running'};
    }
    height+=BigInt(size);remaining-=size;
   }
  }finally{if(locked)await client.query('SELECT pg_advisory_unlock(hashtext($1)::bigint)',[networkId+':scanner']).catch(()=>{});client.release();}
 }};
}
