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
  const wallet = walletFromPublicKey(pair.publicKey.toString('hex'));
  try { return operation(wallet, pair); }
  finally { pair.secretKey.fill(0); child.key.fill(0); child.chainCode.fill(0); master.key.fill(0); master.chainCode.fill(0); }
}
export function walletAddress(seed, index) { return withWallet(seed, index, wallet => wallet.address.toRawString()); }


export function walletFromPublicKey(publicKey) {
  if(typeof publicKey!=='string'||! /^[0-9a-f]{64}$/.test(publicKey))throw fail('TON_PUBLIC_KEY_INVALID');
  return WalletContractV5R1.create({publicKey:Buffer.from(publicKey,'hex'),walletId:{networkGlobalId:-239,context:{walletVersion:'v5r1',workchain:0,subwalletNumber:0}}});
}
export function walletIdentity(seed,index){return withWallet(seed,index,(wallet,pair)=>({address:wallet.address.toRawString(),publicKey:pair.publicKey.toString('hex'),walletVersion:'v5r1'}));}
function outgoingMessage(context) {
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
  return message;
}
function sponsoredMessage(context, child, body) {
  const payer = context.feeSponsor;
  if (context.asset?.kind !== 'jetton' || !Number.isInteger(context.accountIndex) || context.accountIndex <= 0 ||
      payer?.accountIndex !== 0 || address(payer.from) !== address(context.to) ||
      address(payer.from) === address(context.from) || !Number.isSafeInteger(payer.seqno) || payer.seqno < 0 ||
      !['active','uninitialized'].includes(payer.sourceState) ||
      payer.sourceState === 'uninitialized' && payer.seqno !== 0 ||
      atomic(payer.amountAtomic) > atomic(context.maxFeeAtomic)) throw fail('TON_FEE_SPONSOR_REJECTED');
  return internal({ to: child.address, value: atomic(payer.amountAtomic), bounce: true,
    init: context.sourceState === 'uninitialized' ? child.init : undefined, body });
}
// Signature placeholder is for read-only fee emulation with ignore_chksig=true.
// This does not produce an authorized payment and never leaves via broadcast.
export async function feeDraft(context,publicKey) {
  const wallet=walletFromPublicKey(publicKey);
  if(wallet.address.toRawString()!==address(context.from))throw fail('TON_SIGNER_ADDRESS_MISMATCH');
  let sender = wallet, state = context.sourceState;
  let body=await wallet.createTransfer({seqno:context.seqno,timeout:context.validUntil,signer:async()=>Buffer.alloc(64),authType:context.feeSponsor?'internal':'external',sendMode:SendMode.PAY_GAS_SEPARATELY|SendMode.IGNORE_ERRORS,messages:[outgoingMessage(context)]});
  if (context.feeSponsor) {
    const message = sponsoredMessage(context, wallet, body);
    sender = walletFromPublicKey(context.feeSponsor.publicKey);
    if (sender.address.toRawString() !== address(context.feeSponsor.from)) throw fail('TON_FEE_SPONSOR_REJECTED');
    state = context.feeSponsor.sourceState;
    body = await sender.createTransfer({seqno:context.feeSponsor.seqno,timeout:context.validUntil,signer:async()=>Buffer.alloc(64),authType:'external',sendMode:3,messages:[message]});
  }
  return {body:body.toBoc().toString('base64'),initCode:state==='uninitialized'?sender.init.code.toBoc().toString('base64'):'',initData:state==='uninitialized'?sender.init.data.toBoc().toString('base64'):''};
}

// TEP-467 identity survives validator normalization of src/init/importFee.
export function normalizedExternalHash(boc) {
  const message=loadMessage(Cell.fromBase64(boc).beginParse());
  return externalMessageHash(message);
}
export function externalMessageHash(message) {
  if(message.info.type!=='external-in')throw fail('TON_EXTERNAL_MESSAGE_REQUIRED');
  return beginCell().store(storeMessage({...message,init:null,info:{...message.info,src:undefined,importFee:0n}},{forceRef:true})).endCell().hash().toString('hex');
}

export function signIntent(seed, context, now = Date.now()) {
  if (context.accountIndex > 0 && address(context.to) !== walletAddress(seed, 0)) throw fail('CHILD_DESTINATION_RESTRICTED');
  if (context.networkId !== TON.id || context.chainId !== TON.chainId || context.operation !== 'sign' ||
      !Number.isSafeInteger(context.seqno) || context.seqno < 0 || context.seqno > 0xffffffff ||
      !Number.isSafeInteger(context.validUntil) || context.validUntil <= Math.floor(now / 1000) || context.validUntil > Math.floor(now / 1000) + 900 ||
      !['active', 'uninitialized'].includes(context.sourceState) || context.sourceState === 'uninitialized' && context.seqno !== 0) throw fail('TON_SIGNING_CONTEXT_REJECTED');
  atomic(context.maxFeeAtomic);
  return withWallet(seed, context.accountIndex, (wallet, pair) => {
    if (wallet.address.toRawString() !== address(context.from)) throw fail('TON_SIGNER_ADDRESS_MISMATCH');
    if (address(context.from) === address(context.to)) throw fail('SELF_TRANSFER_REJECTED');
    const message = outgoingMessage(context);
    let body = wallet.createTransfer({ seqno: context.seqno, timeout: context.validUntil, secretKey: pair.secretKey, authType: context.feeSponsor ? 'internal' : 'external', sendMode: SendMode.PAY_GAS_SEPARATELY | SendMode.IGNORE_ERRORS, messages: [message] });
    let sender = wallet, state = context.sourceState;
    if (context.feeSponsor) {
      const relayed = sponsoredMessage(context, wallet, body);
      body = withWallet(seed, 0, (payer, keys) => {
        if (payer.address.toRawString() !== address(context.feeSponsor.from) ||
            keys.publicKey.toString('hex') !== context.feeSponsor.publicKey) throw fail('TON_FEE_SPONSOR_REJECTED');
        sender = payer;
        return payer.createTransfer({seqno:context.feeSponsor.seqno,timeout:context.validUntil,secretKey:keys.secretKey,authType:'external',sendMode:3,messages:[relayed]});
      });
      state = context.feeSponsor.sourceState;
    }
    const cell = beginCell().store(storeMessage(external({ to: sender.address, init: state === 'uninitialized' ? sender.init : undefined, body }))).endCell();
    const signedBoc=cell.toBoc().toString('base64');
    return { signedBoc, messageHash: cell.hash().toString('hex'), normalizedMessageHash:normalizedExternalHash(signedBoc), from: wallet.address.toRawString(), seqno: context.seqno, validUntil: context.validUntil };
  });
}
