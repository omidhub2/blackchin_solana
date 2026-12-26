import {fileURLToPath} from 'node:url';
import {loadConfig,protectedJson,secret,rpcFor,pool,assertDatabase} from './config.mjs';
import {privateClient} from './transport.mjs';
import {assetId,address} from './domain.mjs';
import {verifiedRecord} from './chain-evidence.mjs';
export const USDT='EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs';
if(process.argv[1]===fileURLToPath(import.meta.url)){
  let phase='configuration';
  try{
    const config=loadConfig(process.argv[3]),rpc=rpcFor(config);
    if(process.argv[2]==='--provider'){
      phase='finalized_anchor';const anchor=await rpc.finalizedAnchor();
      phase='indexed_head';const head=await rpc.indexedHead();
      phase='usdt_metadata';const token=await rpc.inspectToken(USDT);
      if(head<anchor.seqno-20||token.decimals!==6)throw Error('Provider metadata/finality mismatch');
      phase='history';const rows=await rpc.indexedTransactions(USDT,{limit:1});if(!rows.length)throw Error('TON history probe empty');phase='archival_evidence';await verifiedRecord(rpc,rows[0],anchor.seqno);
      console.log(JSON.stringify({ok:true,networkId:'ton-mainnet',masterchain:anchor.seqno,indexedHead:head,usdtContract:address(USDT),usdtDecimals:token.decimals}));
    }else if(process.argv[2]==='--catalog'){
      phase='catalog';
      const token=await rpc.inspectToken(USDT);if(token.decimals!==6)throw Error('USDT decimals mismatch');
      const db=pool(config.database,'business');try{await assertDatabase(db,'business',config);const id=assetId(token.contract),old=(await db.query('SELECT * FROM ton_assets WHERE id=$1',[id])).rows[0];if(old&&(old.code_hash!==token.codeHash||old.decimals!==token.decimals))throw Error('Existing USDT identity changed');await db.query("INSERT INTO ton_assets(network_id,id,symbol,name,kind,decimals,master_address,code_hash,price_id,enabled) VALUES('ton-mainnet',$1,'USDT',$2,'jetton',6,$3,$4,'tether',true) ON CONFLICT(id) DO NOTHING",[id,token.name,token.contract,token.codeHash]);}finally{await db.end();}console.log('TON native coin and issuer-verified USDT registered. Existing disable decisions preserved.');
    }else if(process.argv[2]==='--health'){
      phase='service_health';
      const call=privateClient({key:secret(config.bridgeKeyFile),audience:'business',url:'http://127.0.0.1:'+config.port+'/'}),health=await call('/execute',{operation:'health',input:{}},{kind:'dashboard',role:'viewer',userId:'deployment-probe'});if(!health.ready||!health.executionReady)throw Error('TON services not ready');console.log(JSON.stringify({check:'ton_readiness',ok:true,networkId:health.networkId,executionReady:health.executionReady}));
    }else throw Error('Explicit TON check mode required');
  }catch(error){const code=/^(TON|JETTON)_[A-Z0-9_]+$/.test(error?.code??'')?error.code:'TON_READINESS_CHECK_FAILED';console.error(JSON.stringify({check:'ton_readiness',ok:false,phase,code}));process.exitCode=1;}
}
