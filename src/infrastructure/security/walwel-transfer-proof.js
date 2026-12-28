import {createHmac,timingSafeEqual} from 'node:crypto';
import {canonical,digest,protocolError as fail} from '../../core/networks/canonical.js';

const chains=Object.freeze({'bsc-mainnet':'56','ethereum-mainnet':'1','polygon-mainnet':'137','tron-mainnet':'tron-mainnet','ton-mainnet':'-239'});
const integer=value=>typeof value==='string'&&/^(0|[1-9]\d{0,77})$/.test(value);
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const reject=()=>{throw fail('WALWEL_TRANSFER_PROOF_REJECTED');};
// The API reads the user's reviewed fee ceiling before private verification.
// Only the private Authority can authenticate the proof and issue signing permission.
export function walwelTransferFeeCeiling(token){
  try {if(typeof token!=='string'||token.length>8192)reject();const body=JSON.parse(Buffer.from(token.split('.')[0],'base64url'));if(!integer(body.feeLimitAtomic)||BigInt(body.feeLimitAtomic)<=0n)reject();return body.feeLimitAtomic;}catch{reject();}
}
export function createWalwelTransferProof({key,tenantId,now=()=>Date.now()}){
  if(!Buffer.isBuffer(key)||key.length!==32||!/^\d+$/.test(String(tenantId)))throw Error('Dedicated Walwel transfer identity required');
  const mac=payload=>createHmac('sha256',key).update('walwel-user-transfer-v2\0'+payload).digest('base64url');
  function validate(b){
    if(b.version!==2||b.tenantId!==String(tenantId)||(!Object.hasOwn(chains,b.networkId)||chains[b.networkId]!==b.chainId)||!uuid(b.userId)||!uuid(b.actionId)||!uuid(b.rootId)||!uuid(b.accountId)||b.idempotencyKey!=='walwel:'+b.actionId||!Number.isSafeInteger(b.accountIndex)||b.accountIndex<0||!integer(b.amountAtomic)||BigInt(b.amountAtomic)<=0n||!integer(b.feeLimitAtomic)||BigInt(b.feeLimitAtomic)<=0n||!Number.isSafeInteger(b.mfaStep)||b.mfaStep<=0||!integer(b.authVersion)||typeof b.assetId!=='string'||typeof b.from!=='string'||typeof b.to!=='string'||!Number.isSafeInteger(b.expiresAt))reject();
  }
  return {
    issue(input){const body={...input,version:2,tenantId:String(tenantId),chainId:chains[input.networkId],expiresAt:now()+90000};validate(body);const payload=Buffer.from(canonical(body)).toString('base64url');return payload+'.'+mac(payload);},
    verify(token,context,{allowExpired=false}={}){
      if(typeof token!=='string'||token.length>8192)reject();const [payload,signature,extra]=token.split('.');const expected=mac(payload??'');if(extra!==undefined||typeof signature!=='string'||signature.length!==expected.length||!timingSafeEqual(Buffer.from(signature),Buffer.from(expected)))reject();
      let b;try{b=JSON.parse(Buffer.from(payload,'base64url'));}catch{reject();}validate(b);
      if(b.expiresAt>now()+90000||(!allowExpired&&b.expiresAt<=now())||context.operation!=='sign'||context.requester?.kind!=='tenant'||context.requester.purpose!=='walwel'||String(context.requester.tenantId)!==b.tenantId||!context.requester.scopes?.includes('withdrawals:submit'))reject();
      for(const field of ['tenantId','networkId','chainId','rootId','accountId','accountIndex','idempotencyKey','from','to','amountAtomic'])if(context[field]!==b[field])reject();
      if(context.asset?.id!==b.assetId||!integer(context.maxFeeAtomic)||BigInt(context.maxFeeAtomic)>BigInt(b.feeLimitAtomic)||(context.networkId==='tron-mainnet'&&(!integer(context.maxFeeSun)||BigInt(context.maxFeeSun)>BigInt(b.feeLimitAtomic))))reject();
      return b;
    }
  };
}

// A wallet transfer cannot fall back to corporate/manual review if a caller
// drops its purpose marker. A verified proof remains mandatory for signing.
export function usesWalwelUserMfa(context){
  return context.operation==='sign'&&(context.requester?.purpose==='walwel'||
    context.requester?.walwelProof!==undefined||typeof context.idempotencyKey==='string'&&context.idempotencyKey.startsWith('walwel:'));
}

// Runs only inside the private review service. Business API and workers never
// receive the HMAC key. A persisted exact context and live credential are required.
export async function authorizeWalwelTransfer({db,business,context,codec,authorize,prefix,now=()=>Date.now()}){
  if(!['evm','tron','ton'].includes(prefix)||!codec||!authorize||!business)reject();
  const rows=(await db.query(`SELECT context_hash,status,reviewer,expires_at FROM ${prefix}_authority_requests WHERE network_id=$1 AND tenant_id=$2 AND id=$3`,[context.networkId,context.tenantId,context.id])).rows;
  const row=rows[0];if(!row||row.context_hash!==digest(context))reject();
  const already=row.status==='approved'&&row.reviewer?.startsWith('walwel_user:');
  const claims=codec.verify(context.requester.walwelProof,context,{allowExpired:already});
  if(already&&row.reviewer!=='walwel_user:'+claims.userId+':'+claims.actionId)reject();
  if(!await authorize(context))throw fail('REQUESTER_AUTHORIZATION_REVOKED');
  const saved=(await business.query(`SELECT signing_context,status FROM ${prefix}_withdrawals WHERE network_id=$1 AND tenant_id=$2 AND id=$3`,[context.networkId,context.tenantId,context.id])).rows[0];
  if(!saved||digest(saved.signing_context)!==digest(context)||!['awaiting_authority','signing','under_review'].includes(saved.status))reject();
  if(already)return;
  const client=await db.connect();try{
    await client.query('BEGIN');const locked=(await client.query(`SELECT context_hash,status,expires_at FROM ${prefix}_authority_requests WHERE network_id=$1 AND tenant_id=$2 AND id=$3 FOR UPDATE`,[context.networkId,context.tenantId,context.id])).rows[0];
    if(!locked||locked.context_hash!==digest(context)||locked.status!=='pending'||new Date(locked.expires_at).getTime()<=now())reject();
    const issuer='walwel_user:'+claims.userId+':'+claims.actionId;
    await client.query(`UPDATE ${prefix}_authority_requests SET status='approved',reviewer=$4 WHERE network_id=$1 AND tenant_id=$2 AND id=$3`,[context.networkId,context.tenantId,context.id,issuer]);
    await client.query(`INSERT INTO ${prefix}_authority_audit(network_id,tenant_id,request_id,reviewer,action,context_hash) VALUES($1,$2,$3,$4,$5,$6)`,[context.networkId,context.tenantId,context.id,issuer,'walwel_user_mfa',digest(context)]);
    await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}
}
