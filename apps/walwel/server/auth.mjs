import { randomBytes, randomUUID, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { hashPassword, verifyPassword } from '../../../src/core/dashboard/dashboard-auth.service.js';
import { verifyTotp, decodeTotpSecret } from '../../../src/infrastructure/security/totp.js';
export const hash = value => createHash('sha256').update(value).digest('hex');
export function fail(message, code = 'INVALID_REQUEST', status = 400) { const error = new Error(message); error.code = code; error.statusCode = status; return error; }
const safe = (a, b) => { const x = Buffer.from(a ?? ''), y = Buffer.from(b ?? ''); return x.length === y.length && timingSafeEqual(x, y); };
export function emailOf(value) { if (typeof value !== 'string' || value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()))
    throw fail('Enter a valid email address.'); return value.trim().toLowerCase(); }
export function publicUser(row) { return { id: row.id, email: row.email, name: row.display_name, status: row.status, mfaEnabled: row.status === 'active' }; }
export function createWalwelAuth({ db, cipher, pepper, allowPasswordLoginWithoutMfa = false, now = () => Date.now() }) {
    if (typeof pepper !== 'string' || pepper.length < 32)
        throw new Error('Dedicated recovery pepper required');
    const recoveryHash = (id, phrase) => createHmac('sha256', pepper).update(id + ':' + String(phrase).trim().toLowerCase().split(/\s+/).join(' ')).digest('hex');
    const seal = (id, secret) => { const result = cipher.encrypt(secret, { aad: `walwel:${id}:totp`, keyVersion: cipher.currentVersion }); return { ...result, keyVersion: cipher.currentVersion }; };
    const open = (row) => { const e = row.totp_envelope; return cipher.decrypt(e.ciphertext, e.iv, e.authTag, { aad: `walwel:${row.id}:totp`, keyVersion: e.keyVersion }); };
    async function audit(id, event, details = {}) { await db.query('INSERT INTO walwel_audit(user_id,event,details) VALUES($1,$2,$3::jsonb)', [id, event, JSON.stringify(details)]); }
    async function issue(row, mfaVerified) {
        const token = randomBytes(32).toString('base64url'), csrf = randomBytes(32).toString('base64url');
        await db.query(`INSERT INTO walwel_sessions(token_hash,user_id,csrf_hash,auth_version,mfa_verified,expires_at)
      VALUES($1,$2,$3,$4,$5,$6)`, [hash(token), row.id, hash(csrf), row.auth_version, mfaVerified, new Date(now() + (mfaVerified ? 8 * 3600000 : 20 * 60000))]);
        return { token, csrf, user: publicUser(row) };
    }
    async function consumeMfa(executor, row, code) {
        if (!row.totp_envelope)
            throw fail('Set up two-step verification first.', 'MFA_REQUIRED', 403);
        const secret = decodeTotpSecret(open(row));
        let step;
        try {
            step = verifyTotp(secret, code, now());
        }
        finally {
            secret.fill(0);
        }
        if (step === null)
            throw fail('Invalid verification code.', 'INVALID_MFA', 401);
        const used = await executor.query(`UPDATE walwel_users SET totp_last_step=$2 WHERE id=$1 AND auth_version=$3
      AND (totp_last_step IS NULL OR totp_last_step<$2) RETURNING id`, [row.id, step, row.auth_version]);
        if (used.rowCount !== 1)
            throw fail('Use a new Authenticator code.', 'MFA_REPLAY', 401);
        return step;
    }
    return {
        consumeMfa, audit,
        async register({ email, name, password }) {
            email = emailOf(email);
            if (typeof name !== 'string' || !name.trim() || name.length > 80)
                throw fail('Enter your name.');
            const passwordHash = await hashPassword(password), id = randomUUID(), phrase = generateMnemonic(wordlist, 128), activationCode = randomBytes(18).toString('base64url');
            try {
                await db.query(`INSERT INTO walwel_users(id,email,display_name,password_hash,recovery_hash,activation_hash,status)
        VALUES($1,$2,$3,$4,$5,$6,'pending_backup')`, [id, email, name.trim(), passwordHash, recoveryHash(id, phrase), hash(activationCode)]);
            }
            catch (error) {
                if (error.code === '23505')
                    throw fail('Unable to create this account. Try signing in.', 'REGISTRATION_FAILED', 409);
                throw error;
            }
            const row = (await db.query('SELECT * FROM walwel_users WHERE id=$1', [id])).rows[0];
            await audit(id, 'account.created');
            return { ...await issue(row, false), recoveryPhrase: phrase.split(' '), activationCode };
        },
        async authenticate(token) {
            if (typeof token !== 'string' || token.length > 128)
                return null;
            const result = await db.query(`SELECT u.*,s.mfa_verified,s.csrf_hash FROM walwel_sessions s JOIN walwel_users u ON u.id=s.user_id
        WHERE s.token_hash=$1 AND s.auth_version=u.auth_version AND s.expires_at>clock_timestamp()`, [hash(token)]);
            return result.rows[0] ?? null;
        },
        csrf(row, value) { return typeof value === 'string' && value.length <= 128 && safe(row.csrf_hash, hash(value)); },
        async activate(row, { activationCode, backupConfirmed }) {
            if (row.status !== 'pending_backup' || backupConfirmed !== true || typeof activationCode !== 'string' || activationCode.length > 128 || !safe(row.activation_hash, hash(activationCode)))
                throw fail('Account activation could not be verified.');
            await db.query("UPDATE walwel_users SET status='pending_mfa',activation_hash=NULL,updated_at=now() WHERE id=$1 AND status='pending_backup'", [row.id]);
            return { ok: true };
        },
        async setupMfa(row) {
            if (row.status !== 'pending_mfa')
                throw fail('MFA enrollment is not available.', 'INVALID_STATE', 409);
            const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', bytes = randomBytes(20);
            let bits = '', secret = '';
            for (const byte of bytes)
                bits += byte.toString(2).padStart(8, '0');
            for (let i = 0; i < bits.length; i += 5)
                secret += alphabet[parseInt(bits.slice(i, i + 5), 2)];
            bytes.fill(0);
            await db.query("UPDATE walwel_users SET totp_envelope=$2::jsonb,totp_last_step=NULL WHERE id=$1 AND status='pending_mfa'", [row.id, JSON.stringify(seal(row.id, secret))]);
            return { secret, uri: `otpauth://totp/${encodeURIComponent('Walwel:' + row.email)}?secret=${secret}&issuer=Walwel&algorithm=SHA1&digits=6&period=30` };
        },
        async verifyEnrollment(row, code) {
            if (row.status !== 'pending_mfa')
                throw fail('Invalid enrollment state.');
            const current = (await db.query('SELECT * FROM walwel_users WHERE id=$1', [row.id])).rows[0];
            await consumeMfa(db, current, code);
            const active = await db.query("UPDATE walwel_users SET status='active',auth_version=auth_version+1,updated_at=now() WHERE id=$1 AND status='pending_mfa' RETURNING *", [row.id]);
            if (active.rowCount !== 1)
                throw fail('Enrollment state changed.', 'INVALID_STATE', 409);
            await db.query('DELETE FROM walwel_sessions WHERE user_id=$1', [row.id]);
            await audit(row.id, 'mfa.enrolled');
            return issue(active.rows[0], true);
        },
        async login({ email, password, totp }) {
            email = emailOf(email);
            const row = (await db.query('SELECT * FROM walwel_users WHERE email=$1', [email])).rows[0];
            const valid = await verifyPassword(typeof password === 'string' && password.length <= 256 ? password : '', row?.password_hash ?? await hashPassword('walwel-invalid-login-placeholder'));
            if (!row || !valid || !(['active',...(allowPasswordLoginWithoutMfa?['pending_backup','pending_mfa']:[])].includes(row.status)))
                throw fail('Invalid sign-in details or account not activated.', 'INVALID_LOGIN', 401);
            if(allowPasswordLoginWithoutMfa&&['pending_backup','pending_mfa'].includes(row.status)){
                await audit(row.id,'account.login',{mfaEnrollmentPending:true});return issue(row,false);
            }
            if(allowPasswordLoginWithoutMfa&&!totp)throw fail('Enter your Authenticator code.','MFA_REQUIRED',401);
            await consumeMfa(db, row, totp);
            await audit(row.id, 'account.login');
            return issue(row, true);
        },
        async recover({ email, recoveryPhrase, password }) {
            email = emailOf(email);
            if (typeof recoveryPhrase !== 'string' || recoveryPhrase.length > 256)
                throw fail('Invalid recovery details.', 'RECOVERY_FAILED', 401);
            const passwordHash = await hashPassword(password), client = await db.connect();
            try {
                await client.query('BEGIN');
                const row = (await client.query('SELECT * FROM walwel_users WHERE email=$1 FOR UPDATE', [email])).rows[0];
                if (!row || !safe(row.recovery_hash, recoveryHash(row.id, recoveryPhrase)))
                    throw fail('Invalid recovery details.', 'RECOVERY_FAILED', 401);
                const phrase = generateMnemonic(wordlist, 128), activationCode = randomBytes(18).toString('base64url');
                const updated = await client.query(`UPDATE walwel_users SET password_hash=$2,recovery_hash=$3,activation_hash=$4,
          status='pending_backup',totp_envelope=NULL,totp_last_step=NULL,auth_version=auth_version+1,updated_at=now() WHERE id=$1 RETURNING *`, [row.id, passwordHash, recoveryHash(row.id, phrase), hash(activationCode)]);
                await client.query('DELETE FROM walwel_sessions WHERE user_id=$1', [row.id]);
                await client.query("INSERT INTO walwel_audit(user_id,event) VALUES($1,'account.recovered')", [row.id]);
                await client.query('COMMIT');
                return { ...await issue(updated.rows[0], false), recoveryPhrase: phrase.split(' '), activationCode };
            }
            catch (error) {
                await client.query('ROLLBACK').catch(() => { });
                throw error;
            }
            finally {
                client.release();
            }
        },
        async logout(token) { await db.query('DELETE FROM walwel_sessions WHERE token_hash=$1', [hash(token)]); }
    };
}
