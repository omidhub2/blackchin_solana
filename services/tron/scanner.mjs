import {TronWeb} from 'tronweb';
import {randomUUID,hexAddress,sun,fail} from './domain.mjs';
import {transaction,emit} from './engine.mjs';
import {TRANSFER_TOPIC} from './execution-rpc.mjs';
const base58=value=>TronWeb.address.fromHex(value.length===40?'41'+value:value);
export function createTronScanner({db,networkId,rpc,startHeight}){
 if(networkId!=='tron-mainnet'||!/^\d+$/.test(startHeight))throw fail('EXPLICIT_TRON_START_HEIGHT_REQUIRED');
 return {networkId,async run(batch=1){
  const lock=await db.connect();let locked=false;
  try{
   locked=(await lock.query('SELECT pg_try_advisory_lock(hashtext($1)::bigint) AS locked',[networkId+':scanner'])).rows[0].locked;if(!locked)return;
   await rpc.verifyNetworkIdentity();const finalized=BigInt(await rpc.finalizedHeight());
   let cursor=(await db.query('SELECT * FROM tron_scanner_cursor WHERE network_id=$1',[networkId])).rows[0];
   if(cursor?.status==='quarantined')throw fail('SCANNER_QUARANTINED');
   if(cursor){const old=await rpc.call('/walletsolidity/getblockbynum',{num:Number(cursor.height)});if(old.blockID!==cursor.block_hash){await db.query("UPDATE tron_scanner_cursor SET status='quarantined',last_error='FINALIZED_REORG',updated_at=now() WHERE network_id=$1",[networkId]);throw fail('FINALIZED_REORG');}}
   let height=cursor?BigInt(cursor.height)+1n:BigInt(startHeight);
   const accounts=(await db.query('SELECT * FROM tron_accounts WHERE network_id=$1',[networkId])).rows;
   const assets=(await db.query('SELECT * FROM tron_assets WHERE network_id=$1 AND enabled=true',[networkId])).rows;
   const owners=new Map(accounts.map(row=>[hexAddress(row.address).slice(2),row]));
   const tokens=new Map(assets.filter(row=>row.kind==='trc20').map(row=>[hexAddress(row.contract_address).slice(2),row]));const native=assets.find(row=>row.kind==='native');
   for(let count=0;count<batch&&height<=finalized;count++,height++){
    const block=await rpc.call('/walletsolidity/getblockbynum',{num:Number(height)}),header=block.block_header?.raw_data;
    if(header?.number!==Number(height)||! /^[a-f0-9]{64}$/.test(block.blockID??'')||BigInt('0x'+block.blockID.slice(0,16))!==height||cursor&&header.parentHash!==cursor.block_hash)throw fail('TRON_BLOCK_IDENTITY_MISMATCH');
    const infos=accounts.length?await rpc.call('/walletsolidity/gettransactioninfobyblocknum',{num:Number(height)}):[];
    if(!Array.isArray(infos))throw fail('INVALID_TRON_RECEIPTS');
    const receipts=new Map(infos.map(info=>[info.id,info]));const events=[];
    for(const tx of block.transactions??[]){
     const info=receipts.get(tx.txID);if(!info)continue;
     if(info.blockNumber!==Number(height))throw fail('RECEIPT_CHAIN_MISMATCH');
     if(!tx.ret?.length||tx.ret.some(row=>row.contractRet!=='SUCCESS')||info.receipt?.result&&info.receipt.result!=='SUCCESS')continue;
     if(native)for(const [index,entry]of (tx.raw_data?.contract??[]).entries())if(entry.type==='TransferContract'){
      const value=entry.parameter?.value,owner=owners.get(value?.to_address?.slice(2).toLowerCase());
      if(owner){const atomic=sun(value.amount);if(BigInt(atomic)>0n)events.push({owner,asset:native,hash:tx.txID,index:'native:'+index,from:base58(value.owner_address),atomic});}
     }
     for(const [index,log]of (info.log??[]).entries()){
      const token=tokens.get(log.address?.toLowerCase());if(!token||log.topics?.[0]!==TRANSFER_TOPIC||log.topics.length!==3)continue;
      const owner=owners.get(log.topics[2]?.slice(-40).toLowerCase());if(!owner)continue;
      if(! /^[a-f0-9]{64}$/i.test(log.data??'')||! /^[a-f0-9]{64}$/i.test(log.topics[1]))throw fail('INVALID_TRC20_TRANSFER_LOG');
      const atomic=BigInt('0x'+log.data).toString();if(BigInt(atomic)>0n)events.push({owner,asset:token,hash:tx.txID,index:'log:'+index,from:base58(log.topics[1].slice(-40)),atomic});
     }
    }
    await transaction(db,async client=>{
     for(const event of events){
      const inserted=await client.query("INSERT INTO tron_chain_events(network_id,tenant_id,account_id,asset_id,tx_hash,event_index,direction,counterparty,amount_atomic,block_number,block_hash,status) VALUES($1,$2,$3,$4,$5,$6,'deposit',$7,$8,$9,$10,'confirmed') ON CONFLICT DO NOTHING RETURNING tx_hash",[networkId,event.owner.tenant_id,event.owner.id,event.asset.id,event.hash,event.index,event.from,event.atomic,height.toString(),block.blockID]);
      if(inserted.rows.length)await emit(client,networkId,event.owner.tenant_id,'deposit.confirmed',{accountId:event.owner.id,assetId:event.asset.id,hash:event.hash,from:event.from,amountAtomic:event.atomic,blockNumber:height.toString()});
     }
     await client.query("INSERT INTO tron_scanner_cursor(network_id,height,block_hash) VALUES($1,$2,$3) ON CONFLICT(network_id) DO UPDATE SET height=EXCLUDED.height,block_hash=EXCLUDED.block_hash,updated_at=now()",[networkId,height.toString(),block.blockID]);
    });cursor={height:height.toString(),block_hash:block.blockID};
   }
  }finally{if(locked)await lock.query('SELECT pg_advisory_unlock(hashtext($1)::bigint)',[networkId+':scanner']).catch(()=>{});lock.release();}
 }};
}
