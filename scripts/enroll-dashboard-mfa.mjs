/** Offline operator enrollment. Input is a mode-0600 JSON file containing
 * { email, secret: <32 uppercase base32 chars>, code: <current 6 digits> }.
 * Never accept an MFA seed on argv or print it in logs. */
import { readFileSync, lstatSync } from 'node:fs';
import { getDefaultCipher } from '../src/infrastructure/security/hd-envelope.js';
import { decodeTotpSecret, verifyTotp } from '../src/infrastructure/security/totp.js';
import { pool } from '../PostgreSQL/walletStorage.js';
let bytes;
try {
  const input = process.argv[2];
  const stat = lstatSync(input);
  if (!stat.isFile() || stat.size > 4096 || (stat.mode & 0o077) !== 0) throw new Error('Invalid enrollment file');
  const { email, secret, code } = JSON.parse(readFileSync(input, 'utf8'));
  bytes = decodeTotpSecret(secret);
  const step = verifyTotp(bytes, code);
  if (step === null) throw new Error('Verification code did not match');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query('SELECT id FROM dashboard_users WHERE email=lower(btrim($1)) AND status=\'active\' FOR UPDATE', [email]);
    if (found.rowCount !== 1) throw new Error('Active operator was not found');
    const id = String(found.rows[0].id);
    const envelope = getDefaultCipher().encrypt(secret, { aad: `dashboard_users:${id}:totp:v1` });
    await client.query('UPDATE dashboard_users SET totp_envelope=$2::jsonb, totp_last_step=$3 WHERE id=$1', [id, JSON.stringify(envelope), step]);
    await client.query('UPDATE dashboard_sessions SET revoked_at=NOW() WHERE user_id=$1 AND revoked_at IS NULL', [id]);
    await client.query('COMMIT');
    console.info('Operator MFA enrolled; existing sessions revoked. Remove the enrollment file securely.');
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
} catch { console.error('MFA enrollment failed'); process.exitCode = 1; }
finally { bytes?.fill(0); await pool.end(); }
