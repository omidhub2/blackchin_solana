import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { assertApplicationRuntimeRole } from '../src/infrastructure/security/application-runtime-role.js';

test('Mainnet deployment grants support DML without schema ownership or migration writes', {
  skip: process.env.RUN_HARDENING_DB_TESTS !== '1'
}, async () => {
  // Disposable CI database only. This test creates a unique temporary login.
  const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const login = `mainnet_test_${process.pid}`;
  const elevated = `${login}_elevated`;
  let runtime;
  try {
    await admin.query(`CREATE ROLE ${login} LOGIN INHERIT BYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD 'disposable-ci-only'`);
    const source = await readFile(new URL('../infra/vps/mainnet-application-grants.sql', import.meta.url), 'utf8');
    await admin.query(source.replace(/:'control_login'/g, `'${login}'`));
    const url = new URL(process.env.DATABASE_URL);
    url.username = login; url.password = 'disposable-ci-only';
    runtime = new pg.Pool({ connectionString: url.toString() });
    await assertApplicationRuntimeRole(runtime);
    await runtime.query('SELECT * FROM dashboard_users LIMIT 0');
    await runtime.query('SELECT * FROM custody_operations LIMIT 0');
    for (const sql of [
      'CREATE TABLE public.forbidden_mainnet_test (id int)',
      'UPDATE schema_migrations SET checksum=checksum WHERE false',
      'TRUNCATE webhook_outbox',
      'DELETE FROM blockchain_transactions WHERE false',
      'UPDATE private.tenant_context_secrets SET secret_key=secret_key WHERE false'
    ]) await assert.rejects(runtime.query(sql), error => error.code === '42501');
    await assert.rejects(assertApplicationRuntimeRole(admin), /DML-only/);
    await admin.query(`CREATE ROLE ${elevated} NOLOGIN CREATEDB`);
    await admin.query(`ALTER ROLE ${login} NOINHERIT`);
    await admin.query(`GRANT ${elevated} TO ${login}`);
    await assert.rejects(assertApplicationRuntimeRole(runtime), /DML-only/);
  } finally {
    await runtime?.end();
    await admin.query(`DROP OWNED BY ${login}`).catch(() => {});
    await admin.query(`DROP ROLE IF EXISTS ${login}`).catch(() => {});
    await admin.query(`DROP ROLE IF EXISTS ${elevated}`).catch(() => {});
    await admin.end();
  }
});
