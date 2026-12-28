import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomBytes, randomUUID, generateKeyPairSync, createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { Keypair, Transaction, SystemProgram } from '@solana/web3.js';
import { createWalwelProofCodec } from '../src/infrastructure/security/walwel-proof.js';
import { createIndependentAuthority } from '../src/infrastructure/security/authority-service.js';
import { createWalwelAuth } from '../apps/walwel/server/auth.mjs';
import { createWalwelWallets } from '../apps/walwel/server/wallets.mjs';
import { createWalwelApp } from '../apps/walwel/server/app.mjs';
import { createCipher, createEnvKeyProvider } from '../src/infrastructure/security/hd-envelope.js';
import { totpCode, decodeTotpSecret } from '../src/infrastructure/security/totp.js';
import { solana } from '../apps/walwel/server/core.mjs';
async function database() { const pg = new PGlite(); const query = async (sql, params) => { const r = !params && sql.includes(';') ? (await pg.exec(sql)).at(-1) : await pg.query(sql, params); return { ...r, rowCount: r.rows.length || r.affectedRows || 0 }; }; return { pg, db: { query, async connect() { return { query, release() { } }; } } }; }
test('Walwel capabilities bind exact tenant, root, source, destination, amount, intent and expiry', () => {
    let now = Date.now();
    const codec = createWalwelProofCodec({ key: randomBytes(32), tenantId: '2', network: 'devnet', now: () => now });
    const context = { operation: 'sign', tenantId: '2', hdWalletId: '3', network: 'devnet', accountIndex: 0, publicKey: 'source', toPublicKey: 'destination', lamports: 100000, intentId: 'walwel-intent-001' };
    const token = codec.issue(context, { userId: randomUUID(), actionId: randomUUID(), reference: 'walwel-reference-001' });
    assert.equal(codec.verify(token, context, 'walwel-reference-001'), true);
    for (const changed of [{ tenantId: '1' }, { network: 'mainnet-beta' }, { hdWalletId: '4' }, { publicKey: 'other' }, { toPublicKey: 'other' }, { lamports: 1 }, { intentId: 'walwel-intent-002' }, { operation: 'lookup-intent' }, { accountIndex: 1 }])
        assert.equal(codec.verify(token, { ...context, ...changed }, 'walwel-reference-001'), false);
    assert.equal(codec.verify(token, context, 'different-reference'), false);
    assert.equal(codec.verify(token + 'x', context, 'walwel-reference-001'), false);
    now += 91000;
    assert.equal(codec.verify(token, context, 'walwel-reference-001'), false);
    assert.equal(solana.lamports('0.000000001'), '1');
    for (const value of ['1e-3', '0', '-1', '0.0000000001', 1])
        assert.throws(() => solana.lamports(value));
});
test('account activation, MFA replay protection, recovery revocation and object ownership use actual PostgreSQL', async () => {
    const { pg, db } = await database();
    let now = Date.now();
    try {
        await pg.exec(await readFile(new URL('../apps/walwel/server/schema.sql', import.meta.url), 'utf8'));
        const auth = createWalwelAuth({ db, cipher: createCipher(createEnvKeyProvider({ ENCRYPTION_KEY: randomBytes(32).toString('hex') })), pepper: randomBytes(32).toString('hex'), now: () => now });
        const result = await auth.register({ email: 'one@example.com', name: 'One', password: 'a-long-test-password-2026' });
        assert.equal(result.recoveryPhrase.length, 12);
        let row = await auth.authenticate(result.token);
        assert.equal(row.mfa_verified, false);
        assert.equal(JSON.stringify((await db.query('SELECT * FROM walwel_users')).rows).includes(result.recoveryPhrase.join(' ')), false);
        await assert.rejects(() => auth.activate(row, { activationCode: 'wrong', backupConfirmed: true }));
        await auth.activate(row, { activationCode: result.activationCode, backupConfirmed: true });
        row = await auth.authenticate(result.token);
        const setup = await auth.setupMfa(row);
        const code = totpCode(decodeTotpSecret(setup.secret), Math.floor(now / 30000));
        const active = await auth.verifyEnrollment(row, code);
        assert.equal(active.user.status, 'active');
        assert.equal(await auth.authenticate(result.token), null);
        await assert.rejects(() => auth.login({ email: 'one@example.com', password: 'a-long-test-password-2026', totp: code }), e => e.code === 'MFA_REPLAY');
        now += 30000;
        const signedIn = await auth.login({ email: 'one@example.com', password: 'a-long-test-password-2026', totp: totpCode(decodeTotpSecret(setup.secret), Math.floor(now / 30000)) });
        const user = await auth.authenticate(signedIn.token);
        assert.equal(user.mfa_verified, true);
        const wallets = createWalwelWallets({ db, auth, core: { request() { throw new Error('must never contact core for another user'); } }, executionEnabled: true });
        await assert.rejects(() => wallets.activity(user, randomUUID()), e => e.statusCode === 404);
        await assert.rejects(() => wallets.confirm(user, randomUUID(), '000000'), e => e.statusCode === 404);
        const app = createWalwelApp({ db, auth, wallets, origin: 'https://wallet.example.com', signupEnabled: false });
        assert.equal((await app.inject({ method: 'POST', url: '/api/walwel/auth/login', headers: { origin: 'https://evil.example.com' }, payload: {} })).statusCode, 403);
        assert.equal((await app.inject({ method: 'POST', url: '/api/walwel/wallets', headers: { origin: 'https://wallet.example.com', cookie: '__Host-walwel-session=' + signedIn.token }, payload: { label: 'bad' } })).statusCode, 403);
        assert.equal((await app.inject({ url: '/api/walwel/wallets' })).statusCode, 401);
        await app.close();
        const recovered = await auth.recover({ email: 'one@example.com', recoveryPhrase: result.recoveryPhrase.join(' '), password: 'a-new-test-password-2026' });
        assert.equal(await auth.authenticate(signedIn.token), null);
        assert.equal(await auth.authenticate(active.token), null);
        assert.equal(recovered.user.status, 'pending_backup');
        await assert.rejects(() => auth.recover({ email: 'one@example.com', recoveryPhrase: result.recoveryPhrase.join(' '), password: 'another-long-password' }), e => e.code === 'RECOVERY_FAILED');
        assert.notDeepEqual(recovered.recoveryPhrase, result.recoveryPhrase);
    }
    finally {
        await pg.close();
    }
});
test('Walwel Authority grants require a valid proof; corporate transfers still queue; recovery cannot re-sign', async () => {
    const { pg, db } = await database();
    try {
        await pg.exec('CREATE ROLE "blackchin-authority" LOGIN');
        for (const file of ['authority-schema.sql', 'authority-review-schema.sql', 'authority-collection-schema.sql']) {
            let sql = await readFile(new URL('../nitro/signer-server/' + file, import.meta.url), 'utf8');
            const name = (await pg.query('SELECT current_database() AS name')).rows[0].name;
            await pg.exec(sql.replace('ON DATABASE blackchin_authority_mainnet', 'ON DATABASE "' + name + '"'));
        }
        await pg.exec(await readFile(new URL('../apps/walwel/server/authority-schema.sql', import.meta.url), 'utf8'));
        const codec = createWalwelProofCodec({ key: randomBytes(32), tenantId: '2', network: 'devnet' });
        const privateKey = generateKeyPairSync('ed25519').privateKey;
        const rpc = { async getGenesisHash() { return 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'; }, async isBlockhashValid() { return { value: true }; }, async getFeeForMessage() { return { value: 5000 }; } };
        const authority = createIndependentAuthority({ db, privateKey, rpc, reviewEnabled: true, walwelProofCodec: codec });
        const from = Keypair.generate().publicKey, to = Keypair.generate().publicKey;
        const context = { operation: 'sign', tenantId: '2', hdWalletId: '3', network: 'devnet', accountIndex: 0, publicKey: from.toBase58(), toPublicKey: to.toBase58(), lamports: 100000, intentId: 'walwel-intent-0001' };
        context.message = new Transaction({ feePayer: from, recentBlockhash: Keypair.generate().publicKey.toBase58() }).add(SystemProgram.transfer({ fromPubkey: from, toPubkey: to, lamports: 100000 })).serializeMessage().toString('base64');
        const reference = 'walwel-reference-0001';
        const proof = codec.issue(context, { userId: randomUUID(), actionId: randomUUID(), reference });
        const grant = await authority({ approvalReference: reference, context: { ...context, walwelProof: proof } });
        assert.equal(typeof grant.signature, 'string');
        assert.equal((await db.query('SELECT * FROM authority_review_requests')).rows.length, 0);
        await assert.rejects(() => authority({ approvalReference: reference, context }));
        await assert.rejects(() => authority({ approvalReference: reference, context: { ...context, lamports: 200000, walwelProof: proof } }));
        await assert.rejects(() => authority({ approvalReference: 'walwel-mfa-missing-001',
            context: { ...context, intentId: 'walwel-withdrawal:' + randomUUID() } }));
        assert.equal((await db.query('SELECT * FROM authority_review_requests')).rows.length, 0,
            'A wallet request without user proof must not become a second-administrator request');
        await assert.rejects(() => authority({ approvalReference: 'corporate-reference-001', context: { ...context, tenantId: '1' } }), e => e.code === 'AUTHORITY_APPROVAL_PENDING');
        const recovery = 'withdrawal-recovery:' + createHash('sha256').update('2:' + context.intentId).digest('hex');
        const recovered = await authority({ approvalReference: recovery, context: { ...context, operation: 'lookup-intent' } });
        assert.equal(JSON.parse(Buffer.from(recovered.payload, 'base64')).operation, 'lookup-intent');
        await assert.rejects(() => authority({ approvalReference: recovery, context }));
        const changed = Buffer.from(context.message, 'base64');
        changed[110] ^= 1;
        await assert.rejects(() => authority({ approvalReference: recovery, context: { ...context, operation: 'lookup-intent', message: changed.toString('base64') } }));
        // Merely writing an automatic-approval row is not a valid signature proof.
        await db.query('SELECT public.prepare_walwel_approval($1,$2::jsonb)', ['forged-reference-0001', JSON.stringify({ ...context, intentId: 'forged-walwel-intent' })]);
        await assert.rejects(() => authority({ approvalReference: 'forged-reference-0001', context }));
    }
    finally {
        await pg.close();
    }
});
test('ambiguous transfers keep one durable request and cannot be submitted twice; MFA failure never reaches core', async () => {
    const { pg, db } = await database();
    try {
        await pg.exec(await readFile(new URL('../apps/walwel/server/schema.sql', import.meta.url), 'utf8'));
        const user = { id: randomUUID(), auth_version: '1' }, rootId = randomUUID(), accountId = randomUUID();
        const from = Keypair.generate().publicKey.toBase58(), to = Keypair.generate().publicKey.toBase58();
        await db.query("INSERT INTO walwel_users(id,email,display_name,password_hash,recovery_hash,status) VALUES($1,'transfer@example.com','Transfer','unused','unused','active')", [user.id]);
        await db.query("INSERT INTO walwel_roots(id,user_id,label,chain,network,core_hd_id,state) VALUES($1,$2,'Mine','solana','devnet','3','active')", [rootId, user.id]);
        await db.query("INSERT INTO walwel_accounts(id,root_id,user_id,chain,network,public_key,account_index) VALUES($1,$2,$3,'solana','devnet',$4,0)", [accountId, rootId, user.id, from]);
        const calls = [];
        let outcome = 'processing', errorCode = 'CORE_OUTCOME_UNKNOWN';
        const core = { async request(method, path, options) {
                calls.push({ method, path, options });
                if (path === '/withdrawals/estimate')
                    return { network: 'devnet', from, to, amountLamports: '100000', sufficientBalance: true };
                if (path === '/withdrawal-approvals')
                    return { approval: { status: 'approved' } };
                if (method === 'POST' && path === '/withdrawals') {
                    const error = new Error('Response lost');
                    error.code = errorCode;
                    throw error;
                }
                if (method === 'GET' && path.startsWith('/withdrawals/'))
                    return { status: outcome, signature: outcome === 'completed' ? 'fixture-signature' : null };
                throw new Error('Unexpected core call');
            } };
        const auth = { async consumeMfa(_db, _user, code) { if (code !== '654321') {
                const error = new Error('Invalid code');
                error.code = 'INVALID_MFA';
                throw error;
            } return 10; } };
        const wallets = createWalwelWallets({ db, core, auth, tenantId: '2', network: 'devnet', proofCodec: createWalwelProofCodec({ key: randomBytes(32), tenantId: '2', network: 'devnet' }), executionEnabled: true });
        const prepared = await wallets.prepare(user, { accountId, to, amountSol: '0.0001' });
        await assert.rejects(() => wallets.confirm(user, prepared.id, 'wrong'), e => e.code === 'INVALID_MFA');
        assert.equal(calls.filter(c => c.path === '/withdrawals').length, 0);
        await assert.rejects(() => wallets.confirm({ ...user, id: randomUUID() }, prepared.id, '654321'), e => e.code === 'NOT_FOUND');
        const result = await wallets.confirm(user, prepared.id, '654321');
        assert.equal(result.state, 'under_review');
        await wallets.confirm(user, prepared.id, '654321');
        await wallets.action(user, prepared.id);
        assert.equal(calls.filter(c => c.method === 'POST' && c.path === '/withdrawals').length, 1);
        const another = await wallets.prepare(user, { accountId, to, amountSol: '0.0001' });
        await assert.rejects(() => wallets.confirm(user, another.id, '654321'), e => e.code === 'TRANSFER_IN_PROGRESS');
        outcome = 'completed';
        assert.equal((await wallets.action(user, prepared.id)).state, 'completed');
        await db.query('UPDATE walwel_users SET auth_version=2 WHERE id=$1', [user.id]);
        const changed = await wallets.confirm(user, another.id, '654321');
        assert.equal(changed.state, 'failed');
        assert.equal(calls.filter(c => c.method === 'POST' && c.path === '/withdrawals').length, 1);
        await db.query('UPDATE walwel_users SET auth_version=1 WHERE id=$1', [user.id]);
        for(const code of ['WALLET_WITHDRAWAL_IN_PROGRESS','WALLET_OPERATION_IN_PROGRESS','RECIPIENT_INITIAL_FUNDING_REQUIRED']){
            errorCode=code;
            const request=await wallets.prepare(user,{accountId,to,amountSol:'0.0001'});
            assert.equal((await wallets.confirm(user,request.id,'654321')).state,'failed');
            assert.equal((await wallets.action(user,request.id)).state,'failed');
        }
    }
    finally {
        await pg.close();
    }
});
