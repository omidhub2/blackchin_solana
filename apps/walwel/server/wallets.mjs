import {assertWalletDestination} from './child-destination.mjs';
import { randomUUID } from 'node:crypto';
import { fail } from './auth.mjs';
import { solana } from './core.mjs';
import { assertLegacyNetworkSelection, networkCatalog } from '../../../src/core/networks/catalog.js';
import { createMultichainWallets } from './multichain.mjs';
export function createWalwelWallets(options) {
    const legacy=createLegacyWalwelWallets(options);
    return options.multiNetworkEnabled?createMultichainWallets({...options,legacy}):legacy;
}
function createLegacyWalwelWallets({ db, core, auth, proofCodec, tenantId, network, executionEnabled = false }) {
    const ready = () => { if (!executionEnabled)
        throw fail('Wallet execution is not activated on this server yet.', 'EXECUTION_DISABLED', 503); };
    async function account(user, id) { const result = await db.query("SELECT a.*,r.core_hd_id,r.label AS root_label FROM walwel_accounts a JOIN walwel_roots r ON r.id=a.root_id WHERE a.id=$1 AND a.user_id=$2 AND a.chain='solana' AND a.network=$3", [id, user.id,network]); if (!result.rows[0])
        throw fail('Wallet not found.', 'NOT_FOUND', 404); return result.rows[0]; }
    function proof(user, action, context, reference) { return proofCodec.issue({ ...context, tenantId, network }, { userId: user.id, actionId: action.id, reference }); }
    async function freshAction(user, code, kind, request) {
        ready();
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            await client.query('SELECT id FROM walwel_users WHERE id=$1 FOR UPDATE', [user.id]);
            const pending = await client.query("SELECT id FROM walwel_actions WHERE user_id=$1 AND kind IN ('create_wallet','create_account') AND state IN ('executing','under_review')", [user.id]);
            if (pending.rowCount)
                throw fail('An account setup request needs review before another can start.', 'SETUP_IN_PROGRESS', 409);
            if (kind === 'create_wallet') {
                const existing = await client.query(
                    "SELECT r.id FROM walwel_roots r WHERE r.user_id=$1 AND r.chain='solana' AND r.network=$2 AND NOT EXISTS (SELECT 1 FROM walwel_accounts a WHERE a.root_id=r.id AND a.kind='hot') LIMIT 1",
                    [user.id, network]
                );
                if (existing.rows.length)
                    throw fail('This network already has an HD wallet. Add a Child account instead.', 'HD_WALLET_EXISTS', 409);
            }
            const step = await auth.consumeMfa(client, user, code);
            const id = randomUUID();
            await client.query('INSERT INTO walwel_actions(id,user_id,kind,request,mfa_step,auth_version,state) VALUES($1,$2,$3,$4::jsonb,$5,$6,\'executing\')', [id, user.id, kind, JSON.stringify(request), step, user.auth_version]);
            await client.query('COMMIT');
            return { id, request };
        }
        catch (error) {
            await client.query('ROLLBACK').catch(() => { });
            throw error;
        }
        finally {
            client.release();
        }
    }
    async function storeResult(action, state, result) { await db.query('UPDATE walwel_actions SET state=$2,result=$3::jsonb,updated_at=now() WHERE id=$1', [action.id, state, JSON.stringify(result)]); }
    async function derive(user, action, root, index, kind = 'hd_child') {
        const ref = `hd-wallet-derive:${tenantId}:${root.core_hd_id}:${index}`;
        const ticket = proof(user, action, { operation: 'derive', hdWalletId: root.core_hd_id, accountIndex: index }, ref);
        const existing = await core.request('GET', `/hd-wallets/${root.core_hd_id}/accounts?limit=500`);
        let child = (existing.accounts ?? existing.items ?? []).find(row => row.accountIndex === index);
        if (!child) {
            const result = await core.request('POST', `/hd-wallets/${root.core_hd_id}/accounts`, { body: { count: 1 }, proof: ticket });
            child = result.accounts?.find(row => row.accountIndex === index);
        }
        if (!child || !solana.validateAddress(child.publicKey) || child.network !== network)
            throw fail('Account identity could not be verified.', 'CORE_IDENTITY_MISMATCH', 503);
        let registeredKind = 'hd_child';
        if (kind === 'hot') {
            try {
                await core.request('POST', '/hot-wallets', { body: { publicKey: child.publicKey, label: root.label, maxSingleLamports: '1000000000' }, proof: ticket });
            }
            catch (error) {
                if (error.code !== 'HOT_WALLET_EXISTS')
                    throw error;
            }
            // Registration is an operational designation, not custody-key creation.
            registeredKind = 'hot';
        }
        const result = await db.query(`INSERT INTO walwel_accounts(id,root_id,user_id,chain,network,public_key,account_index,kind)
      VALUES($1,$2,$3,'solana',$4,$5,$6,$7) ON CONFLICT(root_id,account_index) DO UPDATE SET kind=EXCLUDED.kind
      WHERE walwel_accounts.user_id=EXCLUDED.user_id AND walwel_accounts.public_key=EXCLUDED.public_key RETURNING *`, [randomUUID(), root.id, user.id, network, child.publicKey, index, registeredKind]);
        if (result.rowCount !== 1)
            throw fail('Account identity conflicts with the saved address.', 'CORE_IDENTITY_MISMATCH', 503);
        return result.rows[0];
    }
    return {
        networkCatalog() { return networkCatalog(network); },
        assertNetworkSelection(id) { return assertLegacyNetworkSelection(id, network); },
        async overview(user) {
            const roots = (await db.query("SELECT id,label,chain,network,state,created_at FROM walwel_roots WHERE user_id=$1 AND chain='solana' AND network=$2 ORDER BY created_at", [user.id,network])).rows;
            const rows = (await db.query("SELECT a.*,r.label AS root_label FROM walwel_accounts a JOIN walwel_roots r ON r.id=a.root_id WHERE a.user_id=$1 AND a.chain='solana' AND a.network=$2 ORDER BY a.created_at", [user.id,network])).rows;
            const accounts = new Array(rows.length), deadline = Date.now() + 8000;
            let cursor = 0;
            await Promise.all(Array.from({ length: Math.min(4, rows.length) }, async () => {
                while (cursor < rows.length) {
                    const position = cursor++, row = rows[position];
                    let balance = null, error = null;
                    try {
                        if (Date.now() > deadline)
                            throw new Error();
                        const result = await core.request('GET', `/wallets/${row.public_key}/balance`, { timeoutMs: 4000 });
                        if (result.network !== network || result.publicKey !== row.public_key || !/^\d+$/.test(String(result.lamports)))
                            throw new Error();
                        balance = String(result.lamports);
                    }
                    catch {
                        error = 'Balance unavailable';
                    }
                    accounts[position] = { id: row.id, rootId: row.root_id, label: row.root_label, chain: row.chain, network: row.network, address: row.public_key, index: row.account_index, kind: row.kind, balanceLamports: balance, error };
                }
            }));
            return { roots, accounts, networks: [{ id: 'solana', name: 'Solana', symbol: 'SOL', network, enabled: true }], executionEnabled };
        },
        async createRoot(user, { label, totp, kind = 'hd_child' }) {
            if (typeof label !== 'string' || !label.trim() || label.length > 40 || !['hd_child', 'hot'].includes(kind))
                throw fail('Enter a wallet name of up to 40 characters.');
            const count = await db.query("SELECT count(*)::int AS n FROM walwel_roots WHERE user_id=$1 AND chain='solana' AND network=$2", [user.id,network]);
            if (count.rows[0].n >= 5)
                throw fail('This account has reached its HD wallet limit.', 'WALLET_LIMIT', 409);
            const action = await freshAction(user, totp, 'create_wallet', { label: label.trim(), kind });
            const id = randomUUID();
            await db.query("INSERT INTO walwel_roots(id,user_id,label,chain,network) VALUES($1,$2,$3,'solana',$4)", [id, user.id, label.trim(), network]);
            await db.query("UPDATE walwel_actions SET request=request||$2::jsonb WHERE id=$1", [action.id, JSON.stringify({ rootId: id })]);
            try {
                const created = await core.request('POST', '/hd-wallets', { body: { label: label.trim(), ownerId: id } });
                if (!created.wallet?.id || created.wallet.network !== network || created.wallet.custodyProvider !== 'rust-remote')
                    throw fail('Remote custody is required for Walwel.', 'CORE_IDENTITY_MISMATCH', 503);
                const root = { id, label: label.trim(), core_hd_id: String(created.wallet.id) };
                await db.query("UPDATE walwel_roots SET core_hd_id=$2,state='provisioning' WHERE id=$1", [id, root.core_hd_id]);
                const reference = `hd-wallet-create:${tenantId}:${root.core_hd_id}`;
                await core.request('POST', `/hd-wallets/${root.core_hd_id}/provision`, { body: { recoverExisting: false }, proof: proof(user, action, { operation: 'create', hdWalletId: root.core_hd_id, accountIndex: 0 }, reference) });
                const child = await derive(user, action, root, 0, kind);
                await db.query("UPDATE walwel_roots SET state='active' WHERE id=$1", [id]);
                await storeResult(action, 'completed', { rootId: id, accountId: child.id });
                return { rootId: id, accountId: child.id };
            }
            catch (error) {
                await db.query("UPDATE walwel_roots SET state='under_review' WHERE id=$1", [id]);
                await storeResult(action, 'under_review', { code: error.code ?? 'CORE_OUTCOME_UNKNOWN', rootId: id });
                throw error;
            }
        },
        async createAccount(user, rootId, { totp, kind = 'hd_child' }) {
            if (!['hd_child', 'hot'].includes(kind))
                throw fail('Unsupported account kind.');
            const root = (await db.query("SELECT * FROM walwel_roots WHERE id=$1 AND user_id=$2 AND state='active' AND chain='solana' AND network=$3", [rootId, user.id,network])).rows[0];
            if (!root)
                throw fail('Active HD wallet not found.', 'NOT_FOUND', 404);
            const hot = await db.query("SELECT id FROM walwel_accounts WHERE root_id=$1 AND user_id=$2 AND kind='hot' AND account_index=0", [rootId, user.id]);
            if (hot.rowCount)
                throw fail('This hot wallet uses its own single-account root.', 'HOT_WALLET_SINGLE_ACCOUNT', 409);
            const current = await core.request('GET', `/hd-wallets/${root.core_hd_id}`);
            const index = current.wallet?.nextAccountIndex ?? current.nextAccountIndex;
            if (!Number.isSafeInteger(index) || index < 0 || index >= 50)
                throw fail('Account limit reached or root metadata unavailable.');
            const action = await freshAction(user, totp, 'create_account', { rootId, index, kind });
            try {
                const child = await derive(user, action, root, index, kind);
                await storeResult(action, 'completed', { accountId: child.id });
                return { accountId: child.id };
            }
            catch (error) {
                await storeResult(action, 'under_review', { code: error.code ?? 'CORE_OUTCOME_UNKNOWN' });
                throw error;
            }
        },
        async activity(user, id) { const owned = await account(user, id); const result = await core.request('GET', `/wallets/${owned.public_key}/activity?limit=40`); return { items: result.items ?? [] }; },
        async resumeSetup(user, id, totp) {
            ready();
            const client = await db.connect();
            let action;
            try {
                await client.query('BEGIN');
                action = (await client.query("SELECT * FROM walwel_actions WHERE id=$1 AND user_id=$2 AND kind IN ('create_wallet','create_account') FOR UPDATE", [id, user.id])).rows[0];
                if (!action)
                    throw fail('Setup request not found.', 'NOT_FOUND', 404);
                if (action.state === 'completed') {
                    await client.query('COMMIT');
                    return { id, state: 'completed', ...action.result };
                }
                if (action.state === 'executing' && Date.now() - new Date(action.updated_at).getTime() < 120000)
                    throw fail('Setup is still running. Check again shortly.', 'SETUP_IN_PROGRESS', 409);
                await auth.consumeMfa(client, user, totp);
                await client.query("UPDATE walwel_actions SET state='executing',auth_version=$2,updated_at=now() WHERE id=$1", [id, user.auth_version]);
                await client.query('COMMIT');
            }
            catch (error) {
                await client.query('ROLLBACK').catch(() => { });
                throw error;
            }
            finally {
                client.release();
            }
            try {
                const root = (await db.query('SELECT * FROM walwel_roots WHERE id=$1 AND user_id=$2', [action.request.rootId, user.id])).rows[0];
                if (!root)
                    throw fail('Saved wallet identity needs operator review.', 'ROOT_REVIEW_REQUIRED', 409);
                if (!root.core_hd_id) {
                    const found = await core.request('GET', '/hd-wallets?ownerId=' + root.id);
                    if (found.items?.length !== 1 || found.items[0].network !== network)
                        throw fail('The original create outcome needs operator review. No replacement root was created.', 'ROOT_REVIEW_REQUIRED', 409);
                    root.core_hd_id = String(found.items[0].id);
                    await db.query('UPDATE walwel_roots SET core_hd_id=$2 WHERE id=$1', [root.id, root.core_hd_id]);
                }
                if (action.kind === 'create_wallet') {
                    const ref = `hd-wallet-recover:${tenantId}:${root.core_hd_id}`;
                    await core.request('POST', `/hd-wallets/${root.core_hd_id}/provision`, { body: { recoverExisting: true }, proof: proof(user, action, { operation: 'derive', hdWalletId: root.core_hd_id, accountIndex: 0 }, ref) });
                }
                const child = await derive(user, action, root, action.kind === 'create_wallet' ? 0 : action.request.index, action.request.kind);
                await db.query("UPDATE walwel_roots SET state='active' WHERE id=$1", [root.id]);
                await storeResult(action, 'completed', { rootId: root.id, accountId: child.id });
                return { id, state: 'completed', accountId: child.id };
            }
            catch (error) {
                await storeResult(action, 'under_review', { code: error.code ?? 'CORE_OUTCOME_UNKNOWN' });
                throw error;
            }
        },
        async prepare(user, { accountId, to, amountSol }) {
            ready();
            const owned = await account(user, accountId);
            if (!solana.validateAddress(to) || to === owned.public_key)
                throw fail('Enter a different valid Solana destination.');
            await assertWalletDestination(db,user,owned,to);
            const lamports = solana.lamports(amountSol);
            const estimate = await core.request('POST', '/withdrawals/estimate', { body: { fromPublicKey: owned.public_key, toPublicKey: to, amountSol } });
            if (estimate.network !== network || estimate.from !== owned.public_key || estimate.to !== to || String(estimate.amountLamports) !== lamports || estimate.sufficientBalance !== true)
                throw fail('Estimate mismatch or insufficient balance.', 'ESTIMATE_REJECTED', 409);
            const id = randomUUID(), request = { accountId, to, amountSol, lamports, from: owned.public_key, coreHdId: owned.core_hd_id, index: owned.account_index, network, estimate };
            await db.query("INSERT INTO walwel_actions(id,user_id,kind,request,mfa_step,auth_version,state) VALUES($1,$2,'send',$3::jsonb,0,$4,'prepared')", [id, user.id, JSON.stringify(request), user.auth_version]);
            return { id, estimate, expiresInSeconds: 600 };
        },
        async confirm(user, id, totp) {
            ready();
            const client = await db.connect();
            let action;
            try {
                await client.query('BEGIN');
                const found = await client.query("SELECT * FROM walwel_actions WHERE id=$1 AND user_id=$2 AND kind='send' FOR UPDATE", [id, user.id]);
                action = found.rows[0];
                if (!action)
                    throw fail('Transfer not found.', 'NOT_FOUND', 404);
                if (action.state !== 'prepared') {
                    await client.query('COMMIT');
                    return { id, state: action.state, ...action.result };
                }
                if (new Date(action.expires_at).getTime() <= Date.now() || String(action.auth_version) !== String(user.auth_version))
                    throw fail('Transfer confirmation expired. Prepare a new request.', 'CHALLENGE_EXPIRED', 409);
                const step = await auth.consumeMfa(client, user, totp);
                await client.query("UPDATE walwel_actions SET state='executing',mfa_step=$2,updated_at=now() WHERE id=$1", [id, step]);
                await client.query('COMMIT');
            }
            catch (error) {
                await client.query('ROLLBACK').catch(() => { });
                if (error.code === '23505')
                    throw fail('A transfer from this account is already processing.', 'TRANSFER_IN_PROGRESS', 409);
                throw error;
            }
            finally {
                client.release();
            }
            const r = action.request;
            const intentId = `walwel-withdrawal:${id}`, approvalReference = `walwel-approval:${id}`;
            const ticket = proof(user, action, { operation: 'sign', hdWalletId: r.coreHdId, accountIndex: r.index, publicKey: r.from, toPublicKey: r.to, lamports: Number(r.lamports), intentId }, approvalReference);
            const body = { fromPublicKey: r.from, toPublicKey: r.to, amountSol: r.amountSol, approvalReference };
            let submitted = false;
            try {
                const owned = await account(user, r.accountId);
                if (owned.public_key !== r.from || owned.core_hd_id !== r.coreHdId || owned.account_index !== r.index)
                    throw fail('Wallet binding changed.', 'IDENTITY_MISMATCH', 409);
                await assertWalletDestination(db,user,owned,r.to);
                const active = await db.query("SELECT id FROM walwel_users WHERE id=$1 AND auth_version=$2 AND status='active'", [user.id, user.auth_version]);
                if (active.rowCount !== 1)
                    throw fail('Account authentication changed.', 'AUTH_CHANGED', 409);
                await core.request('POST', '/withdrawal-approvals', { body: { ...body, expiresInSeconds: 300 }, proof: ticket, idempotencyKey: `walwel-approval-request:${id}` });
                submitted = true;
                const result = await core.request('POST', '/withdrawals', { body, proof: ticket, idempotencyKey: intentId });
                const state = result.sent === true && typeof result.signature === 'string' ? 'completed' : 'under_review';
                await storeResult(action, state, { ...result, idempotencyKey: intentId });
                return { id, state, ...result };
            }
            catch (error) {
                const state = submitted && !['AUTHORITY_REJECTED', 'AUTHORITY_UNAVAILABLE', 'WITHDRAWAL_NOT_AUTHORIZED', 'INVALID_MFA', 'WALLET_NOT_ACTIVE',
                    'WALLET_WITHDRAWAL_IN_PROGRESS','WALLET_OPERATION_IN_PROGRESS','SIGNING_PREPARATION_FAILED','RECIPIENT_INITIAL_FUNDING_REQUIRED'].includes(error.code) ? 'under_review' : 'failed';
                await storeResult(action, state, { code: error.code ?? 'CORE_OUTCOME_UNKNOWN', idempotencyKey: intentId });
                return { id, state, code: error.code ?? 'CORE_OUTCOME_UNKNOWN', idempotencyKey: intentId };
            }
        },
        async action(user, id) {
            const row = (await db.query('SELECT id,kind,state,result,created_at,request FROM walwel_actions WHERE id=$1 AND user_id=$2', [id, user.id])).rows[0];
            if (!row)
                throw fail('Request not found.', 'NOT_FOUND', 404);
            if (row.kind === 'send' && ['executing', 'under_review'].includes(row.state)) {
                try {
                    const result = await core.request('GET', `/withdrawals/${encodeURIComponent('walwel-withdrawal:' + id)}`);
                    if (['completed', 'failed'].includes(result.status)) {
                        row.state = result.status;
                        row.result = result;
                        await storeResult(row, result.status, result);
                    }
                }
                catch { /* An unreadable or missing outcome is not permission to resend. */ }
            }
            return { id: row.id, kind: row.kind, state: row.state, result: row.result, createdAt: row.created_at };
        }
    };
}
