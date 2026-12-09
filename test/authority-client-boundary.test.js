import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createAuthorityClient } from '../src/infrastructure/security/authority-client.js';
import { createRemoteWalletSigner, PreSignerFailure } from '../src/infrastructure/security/remote-wallet-signer.js';

for (const [wire,code] of [['AUTHORIZATION_REJECTED','AUTHORITY_REJECTED'],['AUTHORITY_APPROVAL_PENDING','AUTHORITY_APPROVAL_PENDING']]) {
  test('socket protocol distinguishes '+wire+' before any signer invocation',async()=>{
    const path=process.platform==='win32' ? '\\\\.\\pipe\\bc-review-'+randomUUID() : join(tmpdir(),'bc-review-'+randomUUID()+'.sock');
    const server=createServer(socket=>socket.once('data',()=>socket.end(JSON.stringify({ok:false,error:wire})+'\n')));
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(path,resolve);});
    try {
      const authorize=createAuthorityClient({socketPath:path,token:'a'.repeat(32)});
      let called=false;
      const signer=createRemoteWalletSigner({authorize,signer:{async signMessage(){called=true;}}});
      await assert.rejects(()=>signer.forWallet({tenantId:'1',hdWalletId:'1',accountIndex:0,publicKey:'test-source',network:'devnet',toPublicKey:'test-destination',amountLamports:'100000',intentId:'socket-test-intent-001',approvalReference:'socket-test-reference-001'})(Buffer.alloc(150)),
        error=>error instanceof PreSignerFailure&&error.code===code);
      assert.equal(called,false);
    } finally { await new Promise(resolve=>server.close(resolve)); }
  });
}

test('failure to save the invocation boundary after a grant still cannot call Rust',async()=>{
  let called=false;
  const signer=createRemoteWalletSigner({authorize:async()=>({payload:'test',signature:'test'}),signer:{async signMessage(){called=true;}}});
  await assert.rejects(()=>signer.forWallet({tenantId:'1',hdWalletId:'1',accountIndex:0,publicKey:'test-source',network:'devnet',toPublicKey:'test-destination',amountLamports:'100000',intentId:'boundary-test-intent-001',approvalReference:'boundary-test-reference-001',onAuthorized:async()=>{throw new Error('DB unavailable');}})(Buffer.alloc(150)),
    error=>error instanceof PreSignerFailure&&error.code==='SIGNING_PREPARATION_FAILED');
  assert.equal(called,false);
});
