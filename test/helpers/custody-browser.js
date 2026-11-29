import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';

/** Starts the production frontend; all requests reach the existing real API. */
export async function exerciseCustodyBrowser({ db, approve, password }) {
  const frontend=spawn(process.execPath,[resolve('apps/wallet-web/node_modules/next/dist/bin/next'),'start','-p','3001','-H','127.0.0.1'],{
    cwd:resolve('apps/wallet-web'),env:{...process.env,BLACKCHIN_API_URL:'http://127.0.0.1:3000'},stdio:['ignore','pipe','pipe']});
  let browser;
  let frontendLog='';
  frontend.stderr.on('data',chunk=>{frontendLog+=chunk;});
  try {
    const deadline=Date.now()+30000;
    let ready=false;
    while(Date.now()<deadline){
      if(frontend.exitCode!==null)throw new Error('Frontend failed: '+frontendLog);
      try{ready=(await fetch('http://127.0.0.1:3001/login',{signal:AbortSignal.timeout(1000)})).ok;}catch{}
      if(ready)break;
      await new Promise(resolve=>setTimeout(resolve,200));
    }
    assert.equal(ready,true);
    browser=spawn(process.execPath,[resolve('apps/wallet-web/e2e/custody.browser.mjs')],{
      env:{...process.env,CUSTODY_BROWSER_PASSWORD:password},stdio:['pipe','pipe','pipe']});
    let pending='';let diagnostic='';let approvalError;
    browser.stderr.on('data',chunk=>{diagnostic+=chunk;});
    browser.stdout.on('data',chunk=>{
      pending+=chunk;
      while(pending.includes('\n')){
        const end=pending.indexOf('\n');const line=pending.slice(0,end);pending=pending.slice(end+1);
        let event;try{event=JSON.parse(line);}catch{continue;}
        if(event.browser==='passed')console.log(line);
        if(event.approval){
          (async()=>{
            const data=event.approval;
            assert.equal(data.operation,'create');assert.equal(data.tenantId,'42');assert.equal(data.network,'devnet');assert.equal(data.accountIndex,0);
            assert.match(String(data.hdWalletId),/^[1-9][0-9]*$/);
            assert.equal(data.approvalReference,`hd-wallet-create:42:${data.hdWalletId}`);
            const row=(await db.query('SELECT label,status,custody_provider FROM hd_wallets WHERE tenant_id=42 AND id=$1',[data.hdWalletId])).rows[0];
            assert.deepEqual(row,{label:'Browser remote integration',status:'provisioning',custody_provider:'rust-remote'});
            await approve(data.approvalReference,{operation:'create',tenantId:'42',hdWalletId:String(data.hdWalletId),network:'devnet',accountIndex:0});
            browser.stdin.write('approved\n');
          })().catch(error=>{approvalError=error;browser.kill('SIGTERM');});
        }
      }
    });
    const timeout=setTimeout(()=>browser.kill('SIGKILL'),90000);
    try {const [code]=await once(browser,'exit');if(approvalError)throw approvalError;assert.equal(code,0,diagnostic.replaceAll(password,'[REDACTED]'));}
    finally{clearTimeout(timeout);}
  } finally {
    for(const child of [browser,frontend])if(child&&child.exitCode===null&&child.signalCode===null){const exited=once(child,'exit');child.kill('SIGTERM');await exited;}
  }
}
