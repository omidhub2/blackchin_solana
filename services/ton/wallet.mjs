import { beginCell, external, storeMessage, SendMode, Cell, loadMessage } from '@ton/core';
import { WalletContractV5R1 } from '@ton/ton/dist/wallets/v5r1/WalletContractV5R1.js';
import { keyPairFromSeed } from '@ton/crypto';
import { deriveSlip10MasterKey, deriveSlip10Path } from '../../src/blockchain/solana/hd/slip10-ed25519.js';
import { address, atomic, fail, TON } from './domain.mjs';
import { jettonBody, nativeMessage } from './messages.mjs';
import { internal } from '@ton/core';

export function withWallet(rootSeed, accountIndex, operation) {
  if (!Buffer.isBuffer(rootSeed) || rootSeed.length !== 32 || !Number.isInteger(accountIndex) || accountIndex < 0 || accountIndex >= 2147483648) throw fail('TON_KEY_CONTEXT_REJECTED');
  const master = deriveSlip10MasterKey(rootSeed);
  const child = deriveSlip10Path(master, `m/44'/607'/0'/0'/${accountIndex}'`);
  const pair = keyPairFromSeed(child.key);
  const wallet = WalletContractV5R1.create({ publicKey: pair.publicKey, walletId: { networkGlobalId: -239, context: { walletVersion: 'v5r1', workchain: 0, subwalletNumber: 0 } } });
  try { return operation(wallet, pair); }
  finally { pair.secretKey.fill(0); child.key.fill(0); child.chainCode.fill(0); master.key.fill(0); master.chainCode.fill(0); }
}
export function walletAddress(seed, index) { return withWallet(seed, index, wallet => wallet.address.toRawString()); }

// TEP-467 identity survives validator normalization of src/init/importFee.
export function normalizedExternalHash(boc) {
  const message=loadMessage(Cell.fromBase64(boc).beginParse());
  if(message.info.type!=='external-in')throw fail('TON_EXTERNAL_MESSAGE_REQUIRED');
  return beginCell().store(storeMessage({...message,init:null,info:{...message.info,src:undefined,importFee:0n}},{forceRef:true})).endCell().hash().toString('hex');
}

export function signIntent(seed, context, now = Date.now()) {
  if (context.networkId !== TON.id || context.chainId !== TON.chainId || context.operation !== 'sign' ||
      !Number.isSafeInteger(context.seqno) || context.seqno < 0 || context.seqno > 0xffffffff ||
      !Number.isSafeInteger(context.validUntil) || context.validUntil <= Math.floor(now / 1000) || context.validUntil > Math.floor(now / 1000) + 900 ||
      !['active', 'uninitialized'].includes(context.sourceState) || context.sourceState === 'uninitialized' && context.seqno !== 0) throw fail('TON_SIGNING_CONTEXT_REJECTED');
  atomic(context.maxFeeAtomic);
  return withWallet(seed, context.accountIndex, (wallet, pair) => {
    if (wallet.address.toRawString() !== address(context.from)) throw fail('TON_SIGNER_ADDRESS_MISMATCH');
    if (address(context.from) === address(context.to)) throw fail('SELF_TRANSFER_REJECTED');
    let message;
    if (context.asset?.kind === 'native' && context.asset.id === TON.id + ':native') {
      message = nativeMessage({ to: context.to, amountAtomic: context.amountAtomic, recipientState: context.recipientState, comment: context.comment ?? '' });
    } else if (context.asset?.kind === 'jetton') {
      if (context.asset.id !== TON.id + ':jetton:' + address(context.asset.master_address)) throw fail('JETTON_ASSET_IDENTITY_MISMATCH');
      if (context.jettonWalletVerified !== true) throw fail('JETTON_WALLET_VERIFICATION_REQUIRED');
      const attached = atomic(context.attachedNativeAtomic);
      if (attached > atomic(context.maxFeeAtomic)) throw fail('NETWORK_FEE_LIMIT_EXCEEDED');
      message = internal({ to: address(context.jettonWallet), value: attached, bounce: true,
        body: jettonBody({ queryId: context.queryId, amountAtomic: context.amountAtomic, to: context.to, responseAddress: context.from, comment: context.comment ?? '' }) });
    } else throw fail('TON_ASSET_REQUIRED');
    const body = wallet.createTransfer({ seqno: context.seqno, timeout: context.validUntil, secretKey: pair.secretKey, authType: 'external', sendMode: SendMode.PAY_GAS_SEPARATELY | SendMode.IGNORE_ERRORS, messages: [message] });
    const cell = beginCell().store(storeMessage(external({ to: wallet.address, init: context.sourceState === 'uninitialized' ? wallet.init : undefined, body }))).endCell();
    const signedBoc=cell.toBoc().toString('base64');
    return { signedBoc, messageHash: cell.hash().toString('hex'), normalizedMessageHash:normalizedExternalHash(signedBoc), from: wallet.address.toRawString(), seqno: context.seqno, validUntil: context.validUntil };
  });
}
