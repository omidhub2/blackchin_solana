import test from 'node:test';
import assert from 'node:assert/strict';
import { validateMigrationTargets } from '../scripts/multi-core-migration.mjs';

test('deployment migrator cannot target another host, database, runtime role or weaker SSL mode', () => {
  const migrator = 'postgresql://blackchin_mainnet_migrator:fixture@ep-fixture.neon.tech/blackchin_mainnet_v2?sslmode=verify-full';
  const runtime = 'postgres://blackchin_mainnet_control:fixture@ep-fixture-pooler.neon.tech/blackchin_mainnet_v2?sslmode=verify-full';
  validateMigrationTargets(migrator, runtime);
  for (const changed of [migrator.replace('v2', 'old'), migrator.replace('ep-fixture', 'other-host'),
    migrator.replace('migrator', 'control'), migrator.replace('verify-full', 'require')]) {
    assert.throws(() => validateMigrationTargets(changed, runtime));
  }
});
