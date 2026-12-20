import test from 'node:test';
import assert from 'node:assert/strict';
import {keccak256} from 'ethers';
import {createTronRpc} from '../execution-rpc.mjs';
import {GENESIS} from '../transactions.mjs';
const contract='TXDk8mbtRbXeYuMNS83CfKPaYYT8XWv9Hz',other='TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
function reader(meta,info){
 let infoCalls=0;
 const rpc=createTronRpc({url:'https://rpc.example.test/',genesisBlockId:GENESIS,apiKey:'fixture-only',fetchImpl:async(url)=>{
  const path=new URL(url).pathname;
  let body;
  if(path==='/wallet/getblockbynum')body={blockID:GENESIS,block_header:{raw_data:{number:0}}};
  else if(path==='/wallet/getcontract')body=meta;
  else if(path==='/wallet/getcontractinfo'){body=info;infoCalls++;}
  else if(path.endsWith('/triggerconstantcontract'))body={constant_result:[BigInt(18).toString(16).padStart(64,'0')]};
  else throw Error('Unexpected read: '+path);
  return {ok:true,status:200,json:async()=>body};
 }});
 return {rpc,infoCalls:()=>infoCalls};
}
test('existing deployment-bytecode fingerprints stay unchanged',async()=>{
 const r=reader({contract_address:contract,bytecode:'6000'},{smart_contract:{contract_address:contract},runtimecode:'6001'});
 assert.equal((await r.rpc.verifyToken(contract,18)).codeHash,keccak256('0x6000'));assert.equal(r.infoCalls(),0);
});
test('factory tokens bind the actual runtime code and exact returned contract address',async()=>{
 const r=reader({contract_address:contract},{smart_contract:{contract_address:contract},runtimecode:'6001'});
 assert.equal((await r.rpc.verifyToken(contract,18)).codeHash,keccak256('0x6001'));assert.equal(r.infoCalls(),1);
 for(const info of [{smart_contract:{contract_address:other},runtimecode:'6001'},{smart_contract:{contract_address:contract},runtimecode:''}]){
  const bad=reader({contract_address:contract},info);await assert.rejects(bad.rpc.verifyToken(contract,18));
 }
});
test('a malformed deployment response cannot silently fall back to another fingerprint',async()=>{
 const r=reader({contract_address:contract,bytecode:'not-hex'},{smart_contract:{contract_address:contract},runtimecode:'6001'});
 await assert.rejects(r.rpc.verifyToken(contract,18),{code:'TOKEN_CONTRACT_NOT_FOUND'});assert.equal(r.infoCalls(),0);
});
