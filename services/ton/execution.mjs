import {assertNetworkChildDestination} from '../../src/core/wallets/child-destination.js';
import {randomBytes} from 'node:crypto';
import {TON,address,atomic,fail} from './domain.mjs';
import {walletFromPublicKey,feeDraft} from './wallet.mjs';
import {walwelTransferFeeCeiling} from '../../src/infrastructure/security/walwel-transfer-proof.js';
import {valueUsd} from './network-policy.mjs';
import {transaction} from './storage.mjs';

export function createExecution({rpc,db,policy,quotePrice=null,attachedJettonNativeAtomic='100000000',now=Date.now}){
  atomic(attachedJettonNativeAtomic);
  async function prepare({account,asset,to,amountAtomic,comment='',context=null}){
    const from=address(account.address),wallet=walletFromPublicKey(account.public_key);
    if(wallet.address.toRawString()!==from)throw fail('TON_ACCOUNT_KEY_MISMATCH');
    const info=await rpc.accountInfo(from),recipient=await rpc.balance(to);
    if(!['active','uninitialized'].includes(info.state)||!['active','uninitialized'].includes(recipient.state))throw fail('TON_WALLET_FROZEN');
    if(info.state==='active'&&info.codeHash!==wallet.init.code.hash().toString('hex'))throw fail('TON_WALLET_CODE_CHANGED');
    const seqno=await rpc.seqno(from),validUntil=context?.validUntil??Math.floor(now()/1000)+900;
    if(context&&(seqno!==context.seqno||info.state!==context.sourceState||validUntil<=Math.floor(now()/1000)))throw fail('TON_SIGNING_STATE_CHANGED');
    const draft={networkId:TON.id,chainId:TON.chainId,operation:'sign',accountIndex:Number(account.account_index??0),from,to:address(to),asset,amountAtomic,seqno,validUntil,sourceState:info.state,recipientState:recipient.state,comment,maxFeeAtomic:context?.maxFeeAtomic??'1000000000000'};
    if(asset.kind==='jetton'){
      const verified=await rpc.inspectToken(asset.master_address);if(verified.codeHash!==asset.code_hash||verified.decimals!==asset.decimals)throw fail('JETTON_ASSET_IDENTITY_CHANGED');
      const jetton=await rpc.jettonWallet(asset.master_address,from);if(BigInt(jetton.amountAtomic)<atomic(amountAtomic))throw fail('INSUFFICIENT_TOKEN_BALANCE');
      Object.assign(draft,{jettonWallet:jetton.address,jettonWalletVerified:true,attachedNativeAtomic:context?.attachedNativeAtomic??attachedJettonNativeAtomic,queryId:context?.queryId??randomBytes(8).readBigUInt64BE().toString()});
    }
    const estimatedFee=BigInt(await rpc.estimateFee(from,await feeDraft(draft,account.public_key)));
    let maximum=estimatedFee*2n+10000n+(asset.kind==='jetton'?BigInt(draft.attachedNativeAtomic):0n);
    const payerCandidate=asset.kind==='jetton'&&Number(account.account_index)>0&&!account.is_hot&&account.tenant_id&&account.root_id
      ? (await db.query("SELECT * FROM ton_accounts WHERE network_id=$1 AND tenant_id=$2 AND root_id=$3 AND account_index=0 AND address=$4 AND status='active' AND NOT is_hot",
          [TON.id,account.tenant_id,account.root_id,address(to)])).rows[0] : null;
    if (context?.feeSponsor || payerCandidate&&!context || BigInt(info.balance)<maximum+(asset.kind==='native'?atomic(amountAtomic):0n)) {
      if (asset.kind !== 'jetton' || Number(account.account_index) <= 0 || account.is_hot ||
          !account.tenant_id || !account.root_id) throw fail('INSUFFICIENT_BALANCE_FOR_AMOUNT_AND_FEE');
      const payer=payerCandidate;
      if (!payer) throw fail('TON_FEE_SPONSOR_NOT_FOUND');
      const payerWallet=walletFromPublicKey(payer.public_key),payerInfo=await rpc.accountInfo(payer.address);
      if (!['active','uninitialized'].includes(payerInfo.state) || payerWallet.address.toRawString()!==address(payer.address) ||
          payerInfo.state==='active'&&payerInfo.codeHash!==payerWallet.init.code.hash().toString('hex')) throw fail('TON_FEE_SPONSOR_REJECTED');
      const payerSeqno=await rpc.seqno(payer.address);
      draft.feeSponsor={accountId:payer.id,accountIndex:0,from:address(payer.address),publicKey:payer.public_key,
        seqno:payerSeqno,sourceState:payerInfo.state,amountAtomic:maximum.toString()};
      if (context?.feeSponsor) {
        const old=context.feeSponsor;
        if (old.accountId!==payer.id || old.from!==draft.feeSponsor.from || old.publicKey!==payer.public_key ||
            old.seqno!==payerSeqno || old.sourceState!==payerInfo.state || BigInt(old.amountAtomic)<maximum) throw fail('TON_SPONSOR_STATE_CHANGED');
        draft.feeSponsor.amountAtomic=old.amountAtomic;
      } else if (context) throw fail('TON_FEE_REVIEW_REQUIRED');
      const sponsorFee=BigInt(await rpc.estimateFee(payer.address,await feeDraft(draft,account.public_key)));
      maximum=BigInt(draft.feeSponsor.amountAtomic)+sponsorFee*2n+10000n;
      if (BigInt(payerInfo.balance)<maximum) throw fail('TON_SPONSOR_INSUFFICIENT_BALANCE');
    }
    return {...draft,estimatedFeeAtomic:estimatedFee.toString(),maxFeeAtomic:maximum.toString(),availableAtomic:info.balance};
  }
  return {prepare,async preflight(context){
    const owned=(await db.query('SELECT a.*,r.status AS root_status FROM ton_accounts a JOIN ton_roots r ON r.network_id=a.network_id AND r.tenant_id=a.tenant_id AND r.id=a.root_id WHERE a.network_id=$1 AND a.tenant_id=$2 AND a.id=$3',[TON.id,context.tenantId,context.accountId])).rows[0];
    const asset=(await db.query('SELECT * FROM ton_assets WHERE network_id=$1 AND id=$2 AND enabled=true',[TON.id,context.asset.id])).rows[0];
    const row=(await db.query('SELECT * FROM ton_withdrawals WHERE network_id=$1 AND tenant_id=$2 AND id=$3',[TON.id,context.tenantId,context.id])).rows[0];
    if(!owned||owned.status!=='active'||owned.root_status!=='active'||owned.root_id!==context.rootId||owned.address!==context.from||Number(owned.account_index)!==context.accountIndex||!asset||asset.kind!==context.asset.kind||asset.decimals!==context.asset.decimals||asset.master_address!==context.asset.master_address||asset.code_hash!==context.asset.code_hash||!row||!(context.walwelUserPolicy===true&&context.requester?.purpose==='walwel')&&!await policy.authorize(db,row))return false;
    await assertNetworkChildDestination({db,table:'ton_accounts',networkId:TON.id,tenantId:context.tenantId,account:owned,to:context.to,normalize:address,error:(message,code,status)=>fail(code,message,status)});
    if(context.requester?.purpose==='walwel'&&BigInt(context.maxFeeAtomic)>BigInt(walwelTransferFeeCeiling(context.requester.walwelProof)))return false;
    if(context.requester?.purpose!=='walwel'&&!(await db.query("SELECT address FROM ton_destinations WHERE network_id=$1 AND tenant_id=$2 AND address=$3 AND status='active'",[TON.id,context.tenantId,context.to])).rows.length)return false;
    const fresh=await prepare({account:owned,asset,to:context.to,amountAtomic:context.amountAtomic,comment:context.comment,context});
    if(BigInt(fresh.maxFeeAtomic)>BigInt(context.maxFeeAtomic)||fresh.recipientState!==context.recipientState)return false;
    if(asset.kind==='jetton'&&!(fresh.jettonWallet===context.jettonWallet&&fresh.attachedNativeAtomic===context.attachedNativeAtomic&&fresh.queryId===context.queryId))return false;
    if(context.walwelUserPolicy===true&&context.requester?.purpose==='walwel')return true;
    if(!quotePrice)return false;
    const privateQuote=await quotePrice(asset),effectiveUsd=valueUsd(context.amountAtomic,asset.decimals,privateQuote,asset.id,now());
    return transaction(db,async client=>{await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)',[TON.id+':usd-quota:'+context.tenantId]);
      await client.query('UPDATE ton_usd_reservations SET usd_micro=GREATEST(usd_micro,$4::numeric) WHERE network_id=$1 AND tenant_id=$2 AND withdrawal_id=$3',[TON.id,context.tenantId,context.id,effectiveUsd]);
      if(!await policy.authorize(client,row))throw fail('PRIVATE_USD_LIMIT_EXCEEDED');
      await client.query("INSERT INTO ton_audit(network_id,tenant_id,actor,event,details) VALUES($1,$2,'ton-authority','withdrawal.price_verified',$3::jsonb)",[TON.id,context.tenantId,JSON.stringify({withdrawalId:context.id,effectiveUsd,quote:privateQuote})]);return true;});
  }};
}
