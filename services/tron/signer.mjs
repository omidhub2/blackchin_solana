import {TronWeb} from 'tronweb';
import {signTransfer} from './transactions.mjs';
import { randomBytes } from 'node:crypto';
import { HDNodeWallet, Mnemonic } from 'ethers';
import { address, assertSignedIntent, digest, fail, id, network } from './domain.mjs';
import { verifyCapability } from './security.mjs';

export function createTronSigner({ db, networkId, authorityPublicKey, cipher, now = () => Date.now() }) {
  const config = network(networkId);
  const validate = context => {
    if (context.networkId !== networkId || context.chainId !== config.chainId || !['create', 'derive', 'sign'].includes(context.operation) ||
        !/^[0-9a-f-]{36}$/.test(context.id) || !/^[0-9a-f-]{36}$/.test(context.rootId)) throw fail('SIGNER_CONTEXT_REJECTED');
    id(context.tenantId);
    if (context.operation !== 'create' && (!Number.isInteger(context.accountIndex) || context.accountIndex < 0 || context.accountIndex >= 2147483648)) throw fail('INVALID_ACCOUNT_INDEX');
  };
  const aad = context => canonicalAad(networkId, context.tenantId, context.rootId);
  async function lock(client, context) { await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [networkId + ':' + context.tenantId + ':' + context.id]); }
  async function previous(client, context) {
    const row = (await client.query('SELECT * FROM tron_signer_intents WHERE network_id=$1 AND tenant_id=$2 AND id=$3', [networkId, context.tenantId, context.id])).rows[0];
    if (row && row.context_hash !== digest(context)) throw fail('SIGNER_IDEMPOTENCY_CONFLICT');
    return row;
  }
  return {
    async health() {
      const instance = (await db.query('SELECT network_id,chain_id FROM tron_signer_instance')).rows;
      if (instance.length !== 1 || instance[0].network_id !== networkId || instance[0].chain_id !== config.chainId) throw fail('SIGNER_DATABASE_MISMATCH');
      return { ready: true, networkId };
    },
    async firstAddress(tenantId, rootId) {
      const row = (await db.query('SELECT first_address FROM tron_signer_roots WHERE network_id=$1 AND tenant_id=$2 AND id=$3', [networkId, id(tenantId), rootId])).rows[0];
      if (!row) throw fail('SIGNER_ROOT_NOT_FOUND');
      return row.first_address;
    },
    async lookup(context, cancelExpired = false, cancellationReason = null) {
      validate(context);
      const terminal=new Set(['INSUFFICIENT_BALANCE','NETWORK_FEE_LIMIT_EXCEEDED','TOKEN_IDENTITY_CHANGED','TRON_TRANSACTION_EXPIRED']);
      if(cancellationReason!==null&&(!cancelExpired||context.operation!=='sign'||!terminal.has(cancellationReason)))throw fail('INVALID_UNSIGNED_CANCELLATION');
      const client = await db.connect();
      try {
        await client.query('BEGIN'); await lock(client, context);
        const row = await previous(client, context);
        if (row) { await client.query('COMMIT'); return { status: row.status, result: row.result }; }
        if (cancelExpired) {
          if (!Number.isSafeInteger(context.expiresAt) || !cancellationReason&&now() <= context.expiresAt + 120000) throw fail('UNSIGNED_CANCELLATION_TOO_EARLY');
          await client.query("INSERT INTO tron_signer_intents(network_id,tenant_id,id,context_hash,status,result) VALUES($1,$2,$3,$4,'cancelled',$5::jsonb)", [networkId, context.tenantId, context.id, digest(context),JSON.stringify({reason:cancellationReason??'UNSIGNED_AUTHORITY_EXPIRED'})]);
        }
        await client.query('COMMIT');
        return { status: cancelExpired ? 'cancelled' : 'not_found' };
      } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; } finally { client.release(); }
    },
    async execute(context, capability) {
      validate(context);
      if (!Number.isSafeInteger(context.expiresAt) || context.expiresAt <= now()) throw fail('SIGNER_CONTEXT_EXPIRED');
      const claims = verifyCapability(authorityPublicKey, capability, context, now());
      const client = await db.connect();
      let plain;
      try {
        await client.query('BEGIN'); await lock(client, context);
        const row = await previous(client, context);
        if (row) {
          if (row.status !== 'completed') throw fail('SIGNER_INTENT_CANCELLED');
          await client.query('COMMIT'); return row.result;
        }
        await client.query('INSERT INTO tron_signer_grants(jti,request_id) VALUES($1,$2)', [claims.jti, context.id]);
        let result;
        if (context.operation === 'create') {
          const entropy = randomBytes(32);
          try { plain = Buffer.from(Mnemonic.fromEntropy(entropy).phrase); } finally { entropy.fill(0); }
          const wallet = HDNodeWallet.fromPhrase(plain.toString(), '', "m/44'/195'/0'/0/0");
          const envelope = await cipher.encrypt(plain, { aad: aad(context) });
          await client.query('INSERT INTO tron_signer_roots(network_id,tenant_id,id,envelope,first_address) VALUES($1,$2,$3,$4::jsonb,$5)', [networkId, context.tenantId, context.rootId, JSON.stringify(envelope), address(TronWeb.address.fromPrivateKey(wallet.privateKey))]);
          result = { rootId: context.rootId, firstAddress: address(TronWeb.address.fromPrivateKey(wallet.privateKey)) };
        } else {
          const root = (await client.query('SELECT envelope FROM tron_signer_roots WHERE network_id=$1 AND tenant_id=$2 AND id=$3', [networkId, context.tenantId, context.rootId])).rows[0];
          if (!root) throw fail('SIGNER_ROOT_NOT_FOUND');
          plain = await cipher.decrypt(root.envelope, { aad: aad(context) });
          const wallet = HDNodeWallet.fromPhrase(plain.toString(), '', `m/44'/195'/0'/0/${context.accountIndex}`);
          if (context.operation === 'derive') result = { rootId: context.rootId, accountIndex: context.accountIndex, address: address(TronWeb.address.fromPrivateKey(wallet.privateKey)), derivationPath: wallet.path };
          else {
            if (context.accountIndex > 0 && address(context.to) !== address(TronWeb.address.fromPrivateKey(HDNodeWallet.fromPhrase(plain.toString(), '', "m/44'/195'/0'/0/0").privateKey))) throw fail('CHILD_DESTINATION_RESTRICTED');
            if (address(TronWeb.address.fromPrivateKey(wallet.privateKey)) !== address(context.from)) throw fail('SIGNER_ADDRESS_MISMATCH');
            const unsigned=JSON.parse(context.unsigned);
            const signed=await signTransfer(unsigned,context,wallet.privateKey,{now:now()});
            result={signedTransaction:JSON.stringify(signed),hash:signed.txID,from:context.from};
          }
        }
        await client.query("INSERT INTO tron_signer_intents(network_id,tenant_id,id,context_hash,status,result) VALUES($1,$2,$3,$4,'completed',$5::jsonb)", [networkId, context.tenantId, context.id, digest(context), JSON.stringify(result)]);
        await client.query('COMMIT');
        return result;
      } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
      finally { plain?.fill(0); client.release(); }
    }
  };
}
function canonicalAad(networkId, tenantId, rootId) { return `blackchin:tron:v1:${networkId}:${tenantId}:${rootId}:mnemonic`; }
