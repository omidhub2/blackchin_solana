import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import pg from 'pg';
// Invoke using a one-time owner connection, not the Walwel runtime identity.
let url;
try {
    url = new URL(process.env.WALWEL_DATABASE_URL ?? '');
}
catch {
    throw new Error('Invalid Walwel database URL');
}
if (!/^\/walwel[a-z0-9_]*$/.test(url.pathname) || !['postgres:', 'postgresql:'].includes(url.protocol))
    throw new Error('A dedicated Walwel database is required');
if (!['127.0.0.1', 'localhost'].includes(url.hostname) && url.searchParams.get('sslmode') !== 'verify-full')
    throw new Error('Remote database requires sslmode=verify-full');
const sql = await readFile(new URL('../apps/walwel/server/schema.sql', import.meta.url), 'utf8');
const checksum = createHash('sha256').update(sql).digest('hex');
const client = new pg.Client({ connectionString: url.toString(), connectionTimeoutMillis: 10000 });
try {
    await client.connect();
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('walwel-schema-v1'))");
    const identity = (await client.query('SELECT current_database() AS database')).rows[0];
    if (!/^walwel[a-z0-9_]*$/.test(identity.database))
        throw new Error('Connected database identity mismatch');
    await client.query('CREATE TABLE IF NOT EXISTS walwel_schema_migrations(version integer PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
    const applied = (await client.query('SELECT checksum FROM walwel_schema_migrations WHERE version=1')).rows[0];
    if (applied) {
        if (applied.checksum !== checksum)
            throw new Error('Walwel schema checksum mismatch; write a new migration');
    }
    else {
        await client.query(sql);
        await client.query('INSERT INTO walwel_schema_migrations(version,checksum) VALUES(1,$1)', [checksum]);
    }
    await client.query('COMMIT');
    console.log('Walwel schema: verified. No core or signer tables changed.');
}
catch (error) {
    await client.query('ROLLBACK').catch(() => { });
    console.error('Walwel migration failed:', error.code ?? error.message);
    process.exitCode = 1;
}
finally {
    await client.end();
}
