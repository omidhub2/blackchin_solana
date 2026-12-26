import test from 'node:test';
import assert from 'node:assert/strict';
import { Address } from '@ton/core';
import { address, displayAddress, atomic } from '../domain.mjs';
import { jettonBody, nativeMessage, verifyJettonWallet, traceOutcome } from '../messages.mjs';
const owner = new Address(0, Buffer.alloc(32, 1)), recipient = new Address(0, Buffer.alloc(32, 2));
test('Mainnet address identity normalizes bounce flags and rejects testnet/checksum errors', () => {
  assert.equal(address(owner.toString({ bounceable: false })), owner.toRawString());
  assert.equal(address(displayAddress(owner.toRawString())), owner.toRawString());
  assert.throws(() => address(owner.toString({ testOnly: true })));
  assert.throws(() => address('0x' + '1'.repeat(40)));
  assert.throws(() => atomic(1000));
});
test('Native recipient state determines bounce behavior and Jetton quantities retain exact decimals', () => {
  assert.equal(nativeMessage({ to: recipient.toRawString(), amountAtomic: '1000000000', recipientState: 'uninitialized' }).info.bounce, false);
  const slice = jettonBody({ queryId: '4', amountAtomic: '1000001', to: recipient.toRawString(), responseAddress: owner.toRawString() }).beginParse();
  assert.equal(slice.loadUint(32), 0x0f8a7ea5); assert.equal(slice.loadUintBig(64), 4n); assert.equal(slice.loadCoins(), 1000001n);
  assert.equal(slice.loadAddress().toRawString(), recipient.toRawString()); slice.loadAddress(); assert.equal(slice.loadBit(), false); assert.equal(slice.loadCoins(), 1n);
});
test('Jetton owner/master/wallet validation rejects a spoofed deposit', () => {
  const value = { expectedMaster: owner.toRawString(), expectedOwner: owner.toRawString(), expectedWallet: recipient.toRawString(), actualMaster: owner.toRawString(), actualOwner: owner.toRawString(), actualWallet: recipient.toRawString() };
  assert.equal(verifyJettonWallet(value), true);
  assert.throws(() => verifyJettonWallet({ ...value, actualMaster: recipient.toRawString() }));
});
test('Source wallet success cannot finalize a bounced or incomplete payment', () => {
  const value = { finalized: true, complete: true, aborted: false, bounced: false, recipientSucceeded: true, amountReceived: '100', expectedAmount: '100' };
  assert.equal(traceOutcome(value), 'confirmed');
  assert.equal(traceOutcome({ ...value, bounced: true }), 'failed');
  assert.equal(traceOutcome({ ...value, complete: false }), 'processing');
  assert.equal(traceOutcome({ ...value, amountReceived: '99' }), 'under_review');
});
