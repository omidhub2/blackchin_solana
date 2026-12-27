import test from 'node:test';
import assert from 'node:assert/strict';
import { Cell, loadMessage, beginCell, storeMessage, ExternalAddress } from '@ton/core';
import { walletAddress, signIntent, normalizedExternalHash } from '../wallet.mjs';
const seed = Buffer.alloc(32, 7);
test('TON child identities are deterministic, distinct and retain caller seed', () => {
  assert.equal(walletAddress(seed, 0), walletAddress(seed, 0));
  assert.notEqual(walletAddress(seed, 0), walletAddress(seed, 1));
  assert.equal(seed.toString('hex'), '07'.repeat(32));
  assert.throws(() => walletAddress(seed, -1));
});
test('Signed TON external message is addressed to its custody wallet and expiry/ownership are enforced', () => {
  const now = 1800000000000;
  const context = { operation: 'sign', networkId: 'ton-mainnet', chainId: '-239', accountIndex: 0,
    from: walletAddress(seed, 0), to: walletAddress(seed, 1), seqno: 0, sourceState: 'uninitialized',
    recipientState: 'uninitialized', validUntil: now / 1000 + 300, amountAtomic: '1000000000', maxFeeAtomic: '100000000', asset: { id: 'ton-mainnet:native', kind: 'native' } };
  const result = signIntent(seed, context, now);
  const cell = Cell.fromBase64(result.signedBoc), message = loadMessage(cell.beginParse());
  assert.equal(message.info.type, 'external-in'); assert.equal(message.info.dest.toRawString(), context.from);
  assert.ok(message.init); assert.equal(cell.hash().toString('hex'), result.messageHash);
  const normalized=beginCell().store(storeMessage({...message,init:null,info:{...message.info,src:new ExternalAddress(123n,16),importFee:55n}},{forceRef:true})).endCell().toBoc().toString('base64');
  assert.equal(normalizedExternalHash(normalized),result.normalizedMessageHash);
  assert.notEqual(result.normalizedMessageHash,result.messageHash);
  assert.throws(() => signIntent(seed, { ...context, from: context.to }, now));
  assert.throws(() => signIntent(seed, { ...context, validUntil: now / 1000 }, now));
  assert.throws(() => signIntent(seed, { ...context, chainId: '-3' }, now));
});


test('private TON signer rejects Child 1 to external or another child while permitting own Child 0',()=>{
 const now=1800000000000;
 const context={operation:'sign',networkId:'ton-mainnet',chainId:'-239',accountIndex:1,
   from:walletAddress(seed,1),to:walletAddress(seed,0),seqno:0,sourceState:'uninitialized',recipientState:'uninitialized',
   validUntil:now/1000+300,amountAtomic:'1000000',maxFeeAtomic:'100000000',asset:{id:'ton-mainnet:native',kind:'native'}};
 assert.ok(signIntent(seed,context,now).signedBoc);
 for(const to of [walletAddress(seed,2),walletAddress(Buffer.alloc(32,8),0)])assert.throws(()=>signIntent(seed,{...context,to},now),{code:'CHILD_DESTINATION_RESTRICTED'});
});
