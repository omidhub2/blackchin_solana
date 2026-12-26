import {randomUUID} from 'node:crypto';
import {TON,address,fail} from './domain.mjs';
import {transaction,emit} from './storage.mjs';
import {verifiedRecord,nativeCredit,jettonCredit,hashHex} from './chain-evidence.mjs';
import {externalMessageHash} from './wallet.mjs';

export function createTonScanner({db,rpc,now=Date.now}){
  async function register(client,account,assets){
    for(const asset of assets){const watched=asset.kind==='native'?address(account.address):await rpc.walletAddressFor(asset.master_address,account.address);
      await client.query("INSERT INTO ton_scanner_cursors(network_id,account_id,asset_id,watched_address,logical_time,transaction_hash,masterchain_seqno,status) VALUES($1,$2,$3,$4,0,$5,0,'running') ON CONFLICT DO NOTHING",[TON.id,account.id,asset.id,watched,'0'.repeat(64)]);
    }
  }
  async function run(batch=5){
    const lock=await db.connect();let locked=false;
    try{
      locked=(await lock.query('SELECT pg_try_advisory_lock(hashtext($1)::bigint) AS locked',[TON.id+':scanner'])).rows[0].locked;if(!locked)return;
      const assets=(await db.query('SELECT * FROM ton_assets WHERE network_id=$1 AND enabled=true',[TON.id])).rows;
      const missing=(await db.query(`SELECT DISTINCT a.* FROM ton_accounts a CROSS JOIN ton_assets s LEFT JOIN ton_scanner_cursors c ON c.network_id=a.network_id AND c.account_id=a.id AND c.asset_id=s.id WHERE a.network_id=$1 AND s.network_id=a.network_id AND s.enabled=true AND a.status='active' AND c.account_id IS NULL LIMIT 5`,[TON.id])).rows;
      for(const row of missing)await register(db,row,assets);
      const anchor=await rpc.finalizedAnchor(),indexedHead=await rpc.indexedHead();
      if(indexedHead<anchor.seqno-20)throw fail('TON_INDEXER_BEHIND_MASTERCHAIN');
      const watches=(await db.query(`SELECT c.*,a.tenant_id,a.address AS owner FROM ton_scanner_cursors c JOIN ton_accounts a ON a.network_id=c.network_id AND a.id=c.account_id JOIN ton_assets s ON s.network_id=c.network_id AND s.id=c.asset_id WHERE c.network_id=$1 AND s.enabled=true AND a.status='active' ORDER BY c.last_polled_at NULLS FIRST,c.account_id,c.asset_id LIMIT $2`,[TON.id,batch])).rows;
      for(const watch of watches){
        if(watch.status==='quarantined')throw fail('TON_SCANNER_QUARANTINED');
        const asset=assets.find(row=>row.id===watch.asset_id),rows=await rpc.indexedTransactions(watch.watched_address,{afterLt:String(watch.logical_time),limit:20});
        const records=[];let previous={lt:String(watch.logical_time),hash:watch.transaction_hash};
        for(const row of rows){
          if(!Number.isSafeInteger(row.mc_block_seqno)||row.mc_block_seqno>anchor.seqno)break;
          const record=await verifiedRecord(rpc,row,anchor.seqno);
          if(record.owner!==watch.watched_address||record.previousLt!==previous.lt||record.previousHash!==previous.hash){
            await db.query("UPDATE ton_scanner_cursors SET status='quarantined',updated_at=now() WHERE network_id=$1 AND account_id=$2 AND asset_id=$3",[TON.id,watch.account_id,watch.asset_id]);throw fail('TON_ACCOUNT_HISTORY_GAP');
          }
          const credit=asset.kind==='native'?nativeCredit(record,watch.owner):await jettonCredit(rpc,record,{owner:watch.owner,master:asset.master_address,wallet:watch.watched_address});
          records.push({record,credit});previous={lt:record.lt,hash:record.hash};
        }
        const current=await rpc.accountInfo(watch.watched_address),last=current.last_transaction_id;
        const caughtUp=last?.lt===previous.lt&&(previous.lt==='0'||hashHex(last.hash)===previous.hash);
        await transaction(db,async client=>{
          for(const {record,credit}of records){
            await client.query('INSERT INTO ton_seen_transactions(network_id,account_id,watched_address,transaction_hash,logical_time,normalized_external_hash,masterchain_seqno) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING',[TON.id,watch.account_id,watch.watched_address,record.hash,record.lt,record.tx.inMessage?.info.type==='external-in'?externalMessageHash(record.tx.inMessage):null,record.mcSeqno]);
            if(credit){const inserted=await client.query('INSERT INTO ton_deposits(network_id,tenant_id,id,account_id,asset_id,message_hash,transaction_hash,logical_time,masterchain_seqno,amount_atomic,evidence) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb) ON CONFLICT DO NOTHING RETURNING id',[TON.id,watch.tenant_id,randomUUID(),watch.account_id,asset.id,credit.messageHash,record.hash,record.lt,record.mcSeqno,credit.amountAtomic,JSON.stringify(credit)]);if(inserted.rows.length)await emit(client,watch.tenant_id,'deposit.confirmed',{id:inserted.rows[0].id,accountId:watch.account_id,assetId:asset.id,hash:record.hash,amountAtomic:credit.amountAtomic,from:credit.from,masterchainSeqno:record.mcSeqno});}
          }
          await client.query('UPDATE ton_scanner_cursors SET logical_time=$4,transaction_hash=$5,masterchain_seqno=$6,caught_up=$7,last_polled_at=now(),verified_head_seqno=$8,verified_head_time=$9,updated_at=now() WHERE network_id=$1 AND account_id=$2 AND asset_id=$3',[TON.id,watch.account_id,asset.id,previous.lt,previous.hash,records.at(-1)?.record.mcSeqno??watch.masterchain_seqno,caughtUp,anchor.seqno,anchor.time]);
        });
      }
    }finally{if(locked)await lock.query('SELECT pg_advisory_unlock(hashtext($1)::bigint)',[TON.id+':scanner']).catch(()=>{});lock.release();}
  }
  return {register,run};
}
