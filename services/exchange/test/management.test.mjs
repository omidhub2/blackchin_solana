import test from 'node:test';
import assert from 'node:assert/strict';
import {createWalwelApp} from '../../../apps/walwel/server/app.mjs';
import {registerExchangeAdmin} from '../admin.mjs';
import {registerManagementReports} from '../management-reports.mjs';
test('independent staff cookie required; customer cookie and public registration cannot grant staff access',async()=>{
 const staff={id:'independent-staff',status:'active',mfa_verified:true,email:'staff@example.invalid'};
 const db={query:async()=>({rows:[{count:1}]})};
 const auth={authenticate:async token=>token==='staff-token'?staff:null,csrf:(_u,v)=>v==='staff-csrf'};
 const app=createWalwelApp({db,auth,wallets:{},origin:'https://management.example.invalid',application:'management',signupEnabled:false,admin:context=>registerExchangeAdmin({...context,db,wallets:{},customerRoutes:false,prefix:'/api/management/admin',staffAudit:true,authorize:async(_db,user)=>({...user,adminRole:'administrator'})})});
 try{
  const foreign=await app.inject({url:'/api/management/admin/session',headers:{cookie:'__Host-exchange-session=customer-token; __Host-walwel-session=wallet-token'}});assert.equal(foreign.statusCode,401);
  const valid=await app.inject({url:'/api/management/admin/session',headers:{cookie:'__Host-management-session=staff-token'}});assert.equal(valid.statusCode,200);assert.equal(valid.json().user.id,staff.id);
  assert.equal((await app.inject({url:'/api/exchange/admin/session',headers:{cookie:'__Host-management-session=staff-token'}})).statusCode,404);
  assert.equal((await app.inject({method:'POST',url:'/api/management/auth/register',headers:{origin:'https://management.example.invalid','content-type':'application/json'},payload:{}})).statusCode,403);
 }finally{await app.close()}
});
test('customer app retains verification but embedded admin endpoints are absent',async()=>{
 const routes=[];registerExchangeAdmin({app:{get:(url)=>routes.push(url),route:r=>routes.push(r.url)},adminRoutes:false,db:{},wallets:{}});
 assert.deepEqual(routes,['/api/exchange/verification','/api/exchange/verification']);
});
test('financial menus disclose disconnected engines instead of fabricated execution histories',async()=>{
 const routes=[];registerManagementReports({app:{route:r=>routes.push(r)},session:async()=>({id:'staff'}),authorize:async()=>({id:'staff',adminRole:'administrator'}),rate:async()=>{},db:{},core:{}});
 for(const resource of ['orders','trades','banking']){
  const result=await routes.find(r=>r.url.endsWith('/'+resource)).handler({});assert.equal(result.available,false);assert.deepEqual(result.items,[]);
 }
});
