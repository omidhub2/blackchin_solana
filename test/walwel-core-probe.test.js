import test from 'node:test';
import assert from 'node:assert/strict';
import {runCoreProbe} from '../scripts/walwel-core-probe.mjs';

const env={WALWEL_TENANT_ID:'2',WALWEL_CORE_URL:'http://127.0.0.1:3000/api/v1/tenant',WALWEL_CORE_API_KEY:'fixture-secret-must-not-appear'};
const identity={purpose:'walwel',tenantId:'2',network:'mainnet-beta',remoteCustody:true};
const chains={'bsc-mainnet':'56','ethereum-mainnet':'1','tron-mainnet':'tron-mainnet','polygon-mainnet':'137'};
test('read-only diagnostics isolate the unready network and never perform a write',async()=>{
 const reports=[],requests=[];
 const create=()=>({request:async(method,path)=>{requests.push({method,path});if(path==='/identity')return identity;const networkId=path.split('/')[2];if(path.endsWith('/assets'))return {items:[{kind:'native',enabled:true}]};return {networkId,chainId:chains[networkId],ready:true,executionReady:networkId!=='tron-mainnet'};}});
 assert.equal(await runCoreProbe(create,env,row=>reports.push(row)),1);assert.equal(reports.filter(r=>r.ok===false).length,1);assert.equal(reports.find(r=>!r.ok).networkId,'tron-mainnet');assert.ok(requests.every(r=>r.method==='GET'));assert.equal(reports.length,9);
});
test('probe failures show a safe error code without exception messages or credentials',async()=>{
 const reports=[];const create=()=>({request:async()=>{throw Object.assign(Error(env.WALWEL_CORE_API_KEY+' private URL'),{code:'CORE_SCOPE_REQUIRED',statusCode:403});}});
 assert.equal(await runCoreProbe(create,env,row=>reports.push(row)),1);assert.deepEqual(reports,[{check:'tenant_identity',ok:false,error:'CORE_SCOPE_REQUIRED',httpStatus:403}]);assert.ok(!JSON.stringify(reports).includes(env.WALWEL_CORE_API_KEY));
});
test('a valid tenant and four healthy Mainnet catalogs pass the probe',async()=>{
 const reports=[];const create=()=>({request:async(_method,path)=>{if(path==='/identity')return identity;const networkId=path.split('/')[2];return path.endsWith('/assets')?{items:[{kind:'native',enabled:true}]}:{networkId,chainId:chains[networkId],ready:true,executionReady:true};}});
 assert.equal(await runCoreProbe(create,env,row=>reports.push(row)),0);assert.ok(reports.every(r=>r.ok));
});
