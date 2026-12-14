import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { dashboardRoutes } from '../src/api/routes/dashboard.routes.js';

test('dashboard hides capability from the first admin and rejects forged direct approval HTTP requests',async()=>{
  const previous=process.env.DASHBOARD_SECOND_APPROVER_EMAIL;
  process.env.DASHBOARD_SECOND_APPROVER_EMAIL='admin2@example.com';
  const calls=[];
  const app=Fastify();
  app.decorate('services',{
    deps:{db:null},
    dashboardAuth:{
      async authenticate(token){if(!['first','second'].includes(token))return null;return {sessionId:token,expiresAt:new Date(Date.now()+60000),user:{id:token,role:'admin',email:token==='first'?'admin1@example.com':'admin2@example.com'}};},
      verifyCsrf(){return true;}
    },
    tenantWithdrawalPolicy:{
      async requestDestinationReactivation(input){calls.push(input);return {id:'1',status:'pending',createdBy:input.requestedBy};},
      async unfreeze(input){calls.push(input);return {tenantId:input.tenantId,emergencyFrozen:false};},
      async activateDestination(input){calls.push(input);return {id:'1',tenantId:'1',network:'devnet',destinationPublicKey:'11111111111111111111111111111111'};},
      async issueApproval(input){calls.push(input);return {tenantId:'1',credentialId:'1',approvalReference:input.approvalReference};}
    }
  });
  app.setErrorHandler((error,_request,reply)=>reply.code(error.statusCode??500).send({error:error.code}));
  await app.register(dashboardRoutes,{prefix:'/api/v1/dashboard'});
  try {
    for(const token of ['first','second']){
      const headers={cookie:'bc_dashboard_session='+token,'x-csrf-token':'test-csrf'};
      const session=await app.inject({method:'GET',url:'/api/v1/dashboard/auth/session',headers});
      assert.equal(session.json().canSecondApprove,token==='second');
      if(token==='first')for(const [method,path] of [['POST','/tenants'],['PUT','/tenants/1/status'],['POST','/tenants/1/credentials'],['POST','/credentials/1/revoke'],['POST','/hot-wallets'],['PUT','/sweeper/policy']]){
        const response=await app.inject({method,url:'/api/v1/dashboard'+path,headers,payload:{}});
        assert.equal(response.statusCode,403,response.body);
      }
      if(token==='first')for(const [method,path] of [['PUT',''],['PATCH',''],['DELETE',''],['POST','/freeze'],['POST','/unfreeze']]){
        const denied=await app.inject({method,url:'/api/v1/dashboard/tenants/1/withdrawal-policy'+path,headers,...(method==='DELETE'?{}:{payload:{}})});
        assert.equal(denied.statusCode,403,denied.body);
      }
      const unfrozen=await app.inject({method:'POST',url:'/api/v1/dashboard/tenants/1/withdrawal-policy/unfreeze',headers,payload:{}});
      assert.equal(unfrozen.statusCode,token==='second'?200:403,unfrozen.body);

      const activated=await app.inject({method:'POST',url:'/api/v1/dashboard/tenants/1/withdrawal-destinations/1/activate',headers,payload:{}});
      assert.equal(activated.statusCode,token==='second'?200:403,activated.body);
      const approval=await app.inject({method:'POST',url:'/api/v1/dashboard/tenants/1/withdrawal-approvals',headers,payload:{
        credentialId:'1',approvalReference:'second-admin-test-reference',walletPublicKey:'11111111111111111111111111111111',
        destinationPublicKey:'Stake11111111111111111111111111111111111111',network:'devnet',amountSol:'0.0001',expiresInSeconds:300
      }});
      assert.equal(approval.statusCode,token==='second'?201:403,approval.body);
    }
    assert.equal(calls.length,3);
    assert.equal(calls[1].approvedBy,'admin2@example.com');
    assert.equal(calls[2].issuer,'dashboard:admin2@example.com');
    const reactivation=await app.inject({method:'POST',url:'/api/v1/dashboard/tenants/1/withdrawal-destinations/1/reactivate',headers:{cookie:'bc_dashboard_session=first','x-csrf-token':'test-csrf'},payload:{}});
    assert.equal(reactivation.statusCode,200,reactivation.body);
    assert.equal(calls[3].requestedBy,'admin1@example.com');
  }finally{
    await app.close();
    if(previous===undefined)delete process.env.DASHBOARD_SECOND_APPROVER_EMAIL;else process.env.DASHBOARD_SECOND_APPROVER_EMAIL=previous;
  }
});
