import { Address, beginCell, internal } from '@ton/core';
import { address, atomic, fail } from './domain.mjs';

export function nativeMessage({ to, amountAtomic, recipientState, comment = '' }) {
  if (!['active', 'uninitialized'].includes(recipientState)) throw fail('TON_RECIPIENT_STATE_UNAVAILABLE');
  if (typeof comment !== 'string' || Buffer.byteLength(comment, 'utf8') > 120) throw fail('TON_COMMENT_TOO_LONG');
  return internal({ to: Address.parseRaw(address(to)), value: atomic(amountAtomic), bounce: recipientState === 'active',
    body: comment ? beginCell().storeUint(0, 32).storeStringTail(comment).endCell() : undefined });
}
export function jettonBody({ queryId, amountAtomic, to, responseAddress, comment = '' }) {
  if (typeof queryId !== 'string' || !/^(0|[1-9][0-9]*)$/.test(queryId) || BigInt(queryId) >= 2n ** 64n) throw fail('INVALID_TON_QUERY_ID');
  if (typeof comment !== 'string' || Buffer.byteLength(comment) > 120) throw fail('TON_COMMENT_TOO_LONG');
  const forward = beginCell().storeUint(0, 32).storeStringTail(comment).endCell();
  return beginCell().storeUint(0x0f8a7ea5, 32).storeUint(BigInt(queryId), 64).storeCoins(atomic(amountAtomic))
    .storeAddress(Address.parseRaw(address(to))).storeAddress(Address.parseRaw(address(responseAddress)))
    .storeBit(false).storeCoins(1n).storeBit(true).storeRef(forward).endCell();
}

// Match the complete wallet identity before accepting a Jetton deposit.
export function verifyJettonWallet({ expectedMaster, expectedOwner, expectedWallet, actualMaster, actualOwner, actualWallet }) {
  if (address(expectedMaster) !== address(actualMaster) || address(expectedOwner) !== address(actualOwner) || address(expectedWallet) !== address(actualWallet)) throw fail('JETTON_WALLET_IDENTITY_MISMATCH');
  return true;
}

// A wallet seqno advancing is insufficient evidence of successful recipient execution.
export function traceOutcome({ finalized, complete, aborted, bounced, recipientSucceeded, amountReceived, expectedAmount }) {
  if (finalized !== true || complete !== true) return 'processing';
  if (aborted === true || bounced === true) return 'failed';
  if (recipientSucceeded !== true || amountReceived !== expectedAmount) return 'under_review';
  atomic(amountReceived);
  return 'confirmed';
}
