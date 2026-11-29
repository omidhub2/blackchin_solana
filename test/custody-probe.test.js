import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCustodyProbe } from '../src/infrastructure/security/custody-probe.js';
import { createAuthorityServer } from '../src/infrastructure/security/authority-server.js';

test('authenticated authority health never issues a signing capability and fails closed', { skip: process.platform === 'win32' }, async () => {
  const directory=mkdtempSync(join(tmpdir(),'blackchin-health-'));
  const socketPath=join(directory,'authority.sock');
  const token='a'.repeat(64);
  let available=true;
  let grants=0;
  const server=createAuthorityServer({socketPath,token,authorize:async()=>{grants++;throw new Error();},
    health:async()=>{if(!available)throw new Error('private-error');}});
  server.listen(socketPath); await once(server,'listening');
  try {
    const probe=createCustodyProbe({socketPath,token});
    assert.equal(await probe(),true);
    await assert.rejects(createCustodyProbe({socketPath,token:'b'.repeat(64)}));
    available=false;
    await assert.rejects(probe,error=>error.message==='Custody health unavailable');
    assert.equal(grants,0);
  } finally { await new Promise(resolve=>server.close(resolve));rmSync(directory,{recursive:true,force:true}); }
});

test('custody health transport rejects malformed oversized and stalled responses', { skip: process.platform === 'win32' }, async () => {
  for(const response of ['{"ok":true,"result":{"ready":false}}\n','bad-json\n','x'.repeat(1025),null]) {
    const directory=mkdtempSync(join(tmpdir(),'blackchin-health-'));
    const socketPath=join(directory,'probe.sock');
    const server=createServer(socket=>{socket.on('error',()=>{});socket.on('data',()=>{if(response!==null)socket.end(response);});});
    server.listen(socketPath);await once(server,'listening');
    try { await assert.rejects(createCustodyProbe({socketPath,token:'a'.repeat(64),timeoutMs:100})); }
    finally { await new Promise(resolve=>server.close(resolve));rmSync(directory,{recursive:true,force:true}); }
  }
});
