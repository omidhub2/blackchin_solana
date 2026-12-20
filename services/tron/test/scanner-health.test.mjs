import test from 'node:test';
import assert from 'node:assert/strict';
import {scannerReadiness} from '../scanner-health.mjs';
const now=1800000000000,height=1000,hash=height.toString(16).padStart(16,'0')+'a'.repeat(48);
const cursor={height:String(height),block_hash:hash};
const block={blockID:hash,block_header:{raw_data:{number:height,timestamp:now-60000}}};
const probe=(options={})=>scannerReadiness({cursor,head:981n,quarantined:false,now,rpc:{call:async(path,input)=>{assert.equal(path,'/walletsolidity/getblockbynum');assert.deepEqual(input,{num:height});return block;}},...options});
test('cached head behind the cursor needs an exact fresh solidity block anchor',async()=>{
 const result=await probe();assert.equal(result.caughtUp,true);assert.equal(result.scannerStatus,'caught_up_verified');assert.equal(result.scannerLagBlocks,'0');assert.equal(result.providerHeadLagBlocks,'19');
});
test('quarantine, divergent hashes, old anchors and unavailable proof never advertise readiness',async()=>{
 assert.equal((await probe({quarantined:true})).caughtUp,false);
 for(const variant of [{...block,blockID:'b'.repeat(64)},{...block,block_header:{raw_data:{number:height,timestamp:now-180001}}},{...block,block_header:{raw_data:{number:height-1,timestamp:now}}}]){
  assert.equal((await probe({rpc:{call:async()=>variant}})).caughtUp,false);
 }
 assert.equal((await probe({rpc:{call:async()=>{throw Error('offline');}}})).caughtUp,false);
});
test('large backward disagreement, missing cursor and actual backlog remain blocked',async()=>{
 assert.equal((await probe({head:899n})).caughtUp,false);
 assert.equal((await probe({cursor:null})).caughtUp,false);
 assert.equal((await probe({head:1101n})).caughtUp,false);
 assert.equal((await probe({head:1100n})).caughtUp,true);
});
