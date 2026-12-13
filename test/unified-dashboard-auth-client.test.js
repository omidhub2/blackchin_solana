import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createUnifiedDashboardAuth} from '../src/infrastructure/security/unified-dashboard-auth-client.js';
test('core bridge validates private sessions and fails closed without issuing identities',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'dashboard-bridge-'));
  try{
    const path=join(dir,'read.token');writeFileSync(path,'a'.repeat(64),{mode:0o600});
    const env={DASHBOARD_IDENTITY_READ_TOKEN_FILE:path,DASHBOARD_IDENTITY_URL:'http://127.0.0.1:3002'};
    const csrf='c'.repeat(43),token='s'.repeat(43);
    const result={user:{id:'2',email:'admin2@example.com',role:'admin'},csrfTokenHash:createHash('sha256').update(csrf).digest('hex'),expiresAt:new Date(Date.now()+60000).toISOString()};
    let response=result;
    const statFile=path=>({...statSync(path),mode:0o600,isFile:()=>true});
    const auth=createUnifiedDashboardAuth(env,{statFile,fetchImpl:async(url,options)=>{
      assert.equal(url,'http://127.0.0.1:3002/internal/session');assert.equal(options.redirect,'error');
      assert.equal(JSON.parse(options.body).token,token);assert.ok(options.headers.Authorization.startsWith('Bearer '));
      return {ok:true,status:200,json:async()=>response};
    }});
    assert.equal(await auth.authenticate('bad'),null);
    const session=await auth.authenticate(token);assert.equal(session.user.id,'2');assert.equal(auth.verifyCsrf(session,csrf),true);assert.equal(auth.verifyCsrf(session,'x'.repeat(43)),false);
    for(const value of [{...result,expiresAt:'invalid'},{...result,user:{role:'superadmin'}},null]){response=value;await assert.rejects(()=>auth.authenticate(token),e=>e.statusCode===503);}
    await assert.rejects(()=>auth.login({}),e=>e.statusCode===503);
    const unavailable=createUnifiedDashboardAuth(env,{statFile,fetchImpl:async()=>{throw new Error('private failure');}});
    await assert.rejects(()=>unavailable.authenticate(token),e=>e.statusCode===503&&!e.message.includes('private failure'));
    const expired=createUnifiedDashboardAuth(env,{statFile,fetchImpl:async()=>({status:401})});assert.equal(await expired.authenticate(token),null);
    assert.throws(()=>createUnifiedDashboardAuth(env,{statFile:()=>({mode:0o644,size:64,isFile:()=>true})}));
    assert.throws(()=>createUnifiedDashboardAuth({...env,DASHBOARD_IDENTITY_URL:'https://external.example.com'}));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
