import { enqueueAuthorityReview, reviewContext } from './authority-review.js';
import { createHash, randomUUID, sign, createPublicKey, verify } from 'node:crypto';
import { Message, PublicKey } from '@solana/web3.js';

const FIELDS = ['operation', 'tenantId', 'hdWalletId', 'network', 'accountIndex', 'publicKey', 'toPublicKey', 'lamports', 'intentId', 'active'];
import { assertCustodyNetwork } from './custody-network.js';

function deny() { throw new Error('Independent authorization rejected'); }

function identity(context, network) {
  if (!context || !['create', 'derive', 'sign', 'set-root-status', 'set-child-status', 'lookup-intent'].includes(context.operation) || context.network !== network ||
      !/^[1-9][0-9]{0,18}$/.test(context.tenantId) || !/^[1-9][0-9]{0,18}$/.test(context.hdWalletId) ||
      !Number.isSafeInteger(context.accountIndex) || context.accountIndex < 0 || context.accountIndex > 0x7fffffff) deny();
  return JSON.stringify(FIELDS.map((field) => context[field] ?? null));
}

function validateTransfer(context) {
  if (typeof context.message !== 'string' || context.message.length > 2048 ||
      !Number.isSafeInteger(context.lamports) || context.lamports <= 0 ||
      typeof context.intentId !== 'string' || !/^[A-Za-z0-9._:-]{16,128}$/.test(context.intentId)) deny();
  const bytes = Buffer.from(context.message, 'base64');
  const from = new PublicKey(context.publicKey).toBuffer();
  const to = new PublicKey(context.toPublicKey).toBuffer();
  if (bytes.toString('base64') !== context.message || bytes.length !== 150 ||
      !bytes.subarray(0, 4).equals(Buffer.from([1, 0, 1, 3])) ||
      !bytes.subarray(4, 36).equals(from) || !bytes.subarray(36, 68).equals(to) ||
      !bytes.subarray(68, 100).equals(Buffer.alloc(32)) || bytes.subarray(100, 132).equals(Buffer.alloc(32)) ||
      !bytes.subarray(132, 142).equals(Buffer.from([1, 2, 2, 0, 1, 12, 2, 0, 0, 0])) ||
      bytes.readBigUInt64LE(142) !== BigInt(context.lamports) || from.equals(to) || to.equals(Buffer.alloc(32))) deny();
  return Message.from(bytes);
}

async function checkTransfer(context, rpc, maxFee, genesis) {
  const parsed = validateTransfer(context);
  if (await rpc.getGenesisHash() !== genesis) deny();
  if ((await rpc.isBlockhashValid(parsed.recentBlockhash, { commitment: 'confirmed' })).value !== true) deny();
  const fee = (await rpc.getFeeForMessage(parsed, 'confirmed')).value;
  if (!Number.isSafeInteger(fee) || fee < 0 || BigInt(fee) > BigInt(maxFee)) deny();
}

/** Manual approvals are written by the designated independent reviewer.
 * Collection-only approvals additionally require trusted signer-registry proof.
 * The API supplies only a reference and public request context. */
export function createIndependentAuthority({ db, privateKey, rpc, now = () => Date.now(), network = 'devnet', env = process.env, reviewEnabled = false, reviewMaxFeeLamports = 5000, collectionPolicy = null, walwelProofCodec = null, walwelOnly = false }) {
  const genesis = assertCustodyNetwork(network, env);
  if (collectionPolicy !== null && typeof collectionPolicy !== 'function') throw new TypeError('Invalid collection policy');
  if (privateKey?.asymmetricKeyType !== 'ed25519') throw new TypeError('An Ed25519 authority key is required');
  if(walwelOnly&&!walwelProofCodec)throw new TypeError('A dedicated Walwel proof verifier is required');
  const verificationKey = createPublicKey(privateKey);
  return async function authorize({ approvalReference, context }) {
    if (typeof approvalReference !== 'string' || !/^[A-Za-z0-9._:-]{16,128}$/.test(approvalReference)) deny();
    const requestedIdentity = identity(context, network);
    if(walwelOnly&&context.tenantId!==walwelProofCodec.tenantId)deny();
    const hash = createHash('sha256').update(requestedIdentity).update('\n').update(context.message ?? '').digest('hex');
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL synchronous_commit=on; SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'");
      if (reviewEnabled && context.operation === 'lookup-intent') {
        // A cached-signature lookup cannot sign or broadcast. Permit it only
        // for the exact message this Authority previously approved for signing;
        // the immutable stored capability is cryptographically checked again.
        validateTransfer(context);
        const signedIdentity = identity({ ...context, operation: 'sign' }, network);
        const signedHash = createHash('sha256').update(signedIdentity).update('\n').update(context.message).digest('hex');
        const previous = await client.query(`SELECT capability FROM signer_authority_approvals
          WHERE request_hash=$1 AND context->>'operation'='sign'
            AND context->>'tenantId'=$2 AND context->>'intentId'=$3 AND capability IS NOT NULL LIMIT 1`,
        [signedHash, context.tenantId, context.intentId]);
        const prior = previous.rows[0]?.capability;
        if (prior) {
          const bytes = Buffer.from(prior.payload, 'base64');
          if (!verify(null, bytes, verificationKey, Buffer.from(prior.signature, 'base64'))) deny();
          const grant = JSON.parse(bytes.toString('utf8'));
          if (identity(grant, network) !== signedIdentity || grant.message !== context.message) deny();
          const payload = Buffer.from(JSON.stringify({ version: 1, nonce: randomUUID(), expiresAt: Math.floor(now() / 1000) + 90,
            ...Object.fromEntries(FIELDS.filter(field => context[field] !== undefined).map(field => [field, context[field]])),
            message: context.message }));
          const capability = { payload: payload.toString('base64'), signature: sign(null, payload, privateKey).toString('base64') };
          await client.query('COMMIT');
          return capability;
        }
      }
      let found = await client.query(`SELECT context, max_fee_lamports, expires_at, request_hash, capability, authorization_mode
        FROM signer_authority_approvals WHERE reference=$1 AND enabled
        AND expires_at > clock_timestamp() FOR UPDATE`, [approvalReference]);
      let row = found.rows[0];
      let walwelVerified=walwelProofCodec?.verify(context.walwelProof,context,approvalReference)===true;
      if(context.walwelProof!==undefined&&!walwelVerified)deny();
      if(context.operation==='sign'&&typeof context.intentId==='string'&&context.intentId.startsWith('walwel-withdrawal:')&&!walwelVerified)deny();
      // Reconciliation recovers only a previously authorized exact message.
      // A lookup capability cannot sign or broadcast a new transfer.
      if(!walwelVerified&&context.operation==='lookup-intent'&&context.tenantId===walwelProofCodec?.tenantId&&context.network===walwelProofCodec.network){
        validateTransfer(context);
        const recoveryReference='withdrawal-recovery:'+createHash('sha256').update(`${context.tenantId}:${context.intentId}`).digest('hex');
        if(approvalReference!==recoveryReference)deny();
        const prior=(await client.query(`SELECT context,request_hash,capability FROM signer_authority_approvals
          WHERE authorization_mode='walwel' AND enabled AND context->>'operation'='sign'
          AND context->>'tenantId'=$1 AND context->>'intentId'=$2`,[context.tenantId,context.intentId])).rows;
        const original={...context,operation:'sign'};
        const originalHash=createHash('sha256').update(identity(original,network)).update('\n').update(context.message).digest('hex');
        walwelVerified=prior.some(previous=>{
          try{const capability=previous.capability,payload=Buffer.from(capability.payload,'base64');
            const grant=JSON.parse(payload.toString('utf8'));
            return previous.request_hash===originalHash&&identity(previous.context,network)===identity(original,network)&&
              verify(null,payload,verificationKey,Buffer.from(capability.signature,'base64'))&&
              identity(grant,network)===identity(original,network)&&grant.message===context.message;
          }catch{return false;}
        });
        if(!walwelVerified)deny();
      }
      if(row?.authorization_mode==='walwel'&&!walwelVerified)deny();
      if(walwelOnly&&!walwelVerified)deny();
      if(!row&&walwelVerified){
        const approved=Object.fromEntries(FIELDS.filter(field=>context[field]!==undefined).map(field=>[field,context[field]]));
        await client.query('SELECT public.prepare_walwel_approval($1,$2::jsonb)',[approvalReference,JSON.stringify(approved)]);
        found=await client.query(`SELECT context,max_fee_lamports,expires_at,request_hash,capability,authorization_mode
          FROM signer_authority_approvals WHERE reference=$1 AND enabled AND expires_at>clock_timestamp() FOR UPDATE`,[approvalReference]);
        row=found.rows[0];
        if(!row)deny();
      }
      let collectionVerified = false;
      if (!row && reviewEnabled && context.operation === 'sign' && collectionPolicy) {
        validateTransfer(context);
        collectionVerified = await collectionPolicy(context);
        if (collectionVerified) {
          await client.query('SELECT public.prepare_collection_approval($1,$2::jsonb)',[approvalReference,JSON.stringify(reviewContext(context))]);
          found = await client.query(`SELECT context,max_fee_lamports,expires_at,request_hash,capability,authorization_mode
            FROM signer_authority_approvals WHERE reference=$1 AND enabled AND expires_at>clock_timestamp() FOR UPDATE`,[approvalReference]);
          row = found.rows[0];
        }
      }
      if (row?.authorization_mode === 'collection' && !collectionVerified &&
          (!collectionPolicy || !await collectionPolicy(context))) deny();
      if (!row && reviewEnabled && ['sign', 'lookup-intent'].includes(context.operation)) {
        validateTransfer(context);
        // Release this transaction before queuing; a pending response must be durable.
        await client.query('ROLLBACK');
        return await enqueueAuthorityReview(client, approvalReference, context, reviewMaxFeeLamports);
      }
      if (!row || identity(row.context, network) !== requestedIdentity) deny();
      if (row.request_hash) {
        if (row.request_hash !== hash || !row.capability) deny();
        const grant = JSON.parse(Buffer.from(row.capability.payload, 'base64').toString('utf8'));
        const currentKey = verify(null, Buffer.from(row.capability.payload, 'base64'), verificationKey, Buffer.from(row.capability.signature, 'base64'));
        if (currentKey && grant.expiresAt * 1000 > now()) {
          await client.query('COMMIT');
          return row.capability;
        }
        if (!['derive','set-root-status','set-child-status'].includes(context.operation)&&!(walwelVerified&&context.operation==='lookup-intent')) deny();
      }
      if (context.operation === 'sign') {
        if (context.active !== undefined) deny();
        await checkTransfer(context, rpc, row.max_fee_lamports, genesis);
      } else if (context.operation === 'lookup-intent') {
        validateTransfer(context);
      } else if (context.message !== undefined || context.publicKey !== undefined || context.toPublicKey !== undefined ||
          context.lamports !== undefined || context.intentId !== undefined ||
          (['create', 'set-root-status'].includes(context.operation) && context.accountIndex !== 0)) deny();
      if (context.operation.startsWith('set-')) {
        if (typeof context.active !== 'boolean') deny();
        const revision = row.context.lifecycleVersion;
        if ((network === 'mainnet-beta' && revision === undefined) ||
            (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1)) ||
            (context.lifecycleVersion !== undefined && context.lifecycleVersion !== revision)) deny();
      } else if (context.active !== undefined) deny();
      const expiresAt = Math.min(Math.floor(now() / 1000) + 90, Math.floor(new Date(row.expires_at).getTime() / 1000));
      if (expiresAt * 1000 <= now()) deny();
      const approved = Object.fromEntries(FIELDS.filter((field) => row.context[field] !== undefined).map((field) => [field, row.context[field]]));
      const payload = Buffer.from(JSON.stringify({ version: 1, nonce: randomUUID(), expiresAt, ...approved,
        ...(context.operation.startsWith('set-') && row.context.lifecycleVersion !== undefined ? { lifecycleVersion: row.context.lifecycleVersion } : {}),
        ...(['sign', 'lookup-intent'].includes(context.operation) ? { message: context.message } : {}) }));
      const capability = { payload: payload.toString('base64'), signature: sign(null, payload, privateKey).toString('base64') };
      const updated = await client.query(`UPDATE signer_authority_approvals SET request_hash=$2, capability=$3::jsonb
        WHERE reference=$1 AND (request_hash IS NULL OR (request_hash=$2 AND (context->>'operation' IN ('derive','set-root-status','set-child-status') OR (authorization_mode='walwel' AND context->>'operation'='lookup-intent'))))`, [approvalReference, hash, JSON.stringify(capability)]);
      if (updated.rowCount !== 1) deny();
      await client.query('COMMIT');
      return capability;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if (error?.code === 'AUTHORITY_APPROVAL_PENDING') throw error;
      throw new Error('Independent authorization rejected');
    } finally { client.release(); }
  };
}
