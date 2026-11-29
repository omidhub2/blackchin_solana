import assert from 'node:assert/strict';
import { createServer, createConnection } from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, unlinkSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createUnixSignerClient } from '../../src/infrastructure/security/unix-signer-client.js';

/** No fault switches are compiled into the production signer. PostgreSQL's
 * disposable trigger and a response-dropping socket proxy establish boundaries. */
export async function exerciseCrashAndConcurrency({ directory, socketDirectory, socketPath, token,
  authorize, identity, client, wait, crash, restart, environment, requestAuthorization, approve }) {
  const pool = new pg.Pool({ host: socketDirectory, user: 'postgres', database: 'signer_restored' });
  let second;
  let proxy;
  const secondSocket = join(directory, 'second-signer.sock');
  try {
    const before = authorize({ ...identity, nonce: randomUUID(), intentId: 'crash-before-commit-0001' });
    const beforeNonce = JSON.parse(Buffer.from(before.payload, 'base64')).nonce;
    assert.match(beforeNonce, /^[a-f0-9-]{36}$/);
    await pool.query(`CREATE FUNCTION test_commit_pause() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.nonce='${beforeNonce}' THEN PERFORM pg_sleep(60); END IF; RETURN NEW; END $$;
      CREATE TRIGGER test_commit_pause BEFORE UPDATE ON signer_requests FOR EACH ROW EXECUTE FUNCTION test_commit_pause()`);
    const interrupted = client.execute(before).then(() => { throw new Error('Pre-commit response escaped'); }, () => 'rejected');
    await wait(async () => (await pool.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE wait_event='PgSleep' AND query LIKE 'UPDATE signer_requests SET response%') AS paused")).rows[0].paused);
    await crash();
    assert.equal(await interrupted, 'rejected');
    await wait(async () => (await pool.query('SELECT count(*)::int AS n FROM signer_requests WHERE nonce=$1', [beforeNonce])).rows[0].n === 0);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM signer_intents WHERE intent_id='crash-before-commit-0001'")).rows[0].n, 0);
    await pool.query('DROP TRIGGER test_commit_pause ON signer_requests; DROP FUNCTION test_commit_pause()');
    await restart();
    const retried = await client.execute(before);
    assert.deepEqual(await client.execute(before), retried);

    const after = authorize({ ...identity, nonce: randomUUID(), intentId: 'crash-after-commit-0001' });
    const proxyPath = join(directory, 'lost-response.sock');
    let receivedResponse;
    const durableResponse = new Promise((resolve, reject) => {
      proxy = createServer((incoming) => {
        const upstream = createConnection(socketPath);
        incoming.on('error', () => {});
        upstream.on('error', reject);
        incoming.pipe(upstream);
        let bytes = '';
        upstream.on('data', (chunk) => {
          bytes += chunk.toString();
          if (!bytes.endsWith('\n')) return;
          try {
            receivedResponse = JSON.parse(bytes);
            assert.equal(receivedResponse.ok, true);
            // The caller never receives the committed signer response.
            incoming.destroy(); upstream.destroy(); resolve();
          } catch (error) { reject(error); }
        });
      });
      proxy.listen(proxyPath);
    });
    await once(proxy, 'listening');
    const lost = createUnixSignerClient({ socketPath: proxyPath, bearerToken: token }).execute(after)
      .then(() => { throw new Error('Dropped response reached caller'); }, () => 'rejected');
    await durableResponse;
    await crash();
    assert.equal(await lost, 'rejected');
    await restart();
    const recovered = await client.execute(after);
    assert.equal(recovered.signature.toString('base64'), receivedResponse.result.signature);
    await assert.rejects(() => client.execute(authorize({ ...identity, intentId: 'crash-after-commit-0001' })));

    second = spawn(resolve('nitro/signer-server/target/debug/blackchin-signer-server'), [], {
      env: { ...environment(), SIGNER_SOCKET_PATH: secondSocket }, stdio: ['ignore', 'pipe', 'pipe'] });
    second.stdout.resume();
    second.stderr.resume();
    await wait(() => existsSync(secondSocket) && second.exitCode === null);
    const alternate = createUnixSignerClient({ socketPath: secondSocket, bearerToken: token });
    const parallel = authorize({ ...identity, intentId: 'parallel-business-intent-0001' });
    const sameNonce = await Promise.all(Array.from({ length: 16 }, (_, i) => (i % 2 ? alternate : client).execute(parallel)));
    assert.equal(new Set(sameNonce.map((value) => value.signature.toString('hex'))).size, 1);
    const contenders = await Promise.allSettled(Array.from({ length: 12 }, (_, i) =>
      (i % 2 ? alternate : client).execute(authorize({ ...identity, intentId: 'parallel-competing-nonces-0001' }))));
    assert.equal(contenders.filter((value) => value.status === 'fulfilled').length, 1);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM signer_intents WHERE intent_id='parallel-competing-nonces-0001'")).rows[0].n, 1);
    const { message, ...approved } = identity;
    const authorityContext = { ...approved, intentId: 'parallel-authority-intent-0001' };
    await approve('parallel-authority-approval-0001', authorityContext);
    const capabilities = await Promise.all(Array.from({ length: 12 }, () => requestAuthorization({
      ...authorityContext, message, approvalReference: 'parallel-authority-approval-0001' })));
    assert.equal(new Set(capabilities.map((value) => value.payload)).size, 1);
    const authorityResults = await Promise.all(capabilities.map((capability, i) => (i % 2 ? alternate : client).execute(capability)));
    assert.equal(new Set(authorityResults.map((value) => value.signature.toString('hex'))).size, 1);
    if (process.env.RUN_SIGNER_LOAD === '1') {
      const latencies = [];
      const started = performance.now();
      const durationSeconds = Number(process.env.CUSTODY_LOAD_SECONDS ?? 0);
      const deadline = started + durationSeconds * 1000;
      let next = 0;
      let nextReport = started + 30000;
      const memorySamples = [];
      const sampleMemory = () => {
        if(process.env.CUSTODY_TEST_LIMITS !== '1')return;
        memorySamples.push(Number(readFileSync('/sys/fs/cgroup/memory.current','utf8')));
      };
      sampleMemory();
      await Promise.all(Array.from({ length: 8 }, (_, worker) => (async () => {
        while (next < 200 || performance.now() < deadline) {
          const index = next++;
          const time = performance.now();
          await (worker % 2 ? alternate : client).execute(authorize({ ...identity, intentId: `load-test-business-intent-${index}` }));
          latencies.push(performance.now() - time);
          if(performance.now()>=nextReport) {
            nextReport=performance.now()+30000;sampleMemory();
            console.log(JSON.stringify({custodyLoadProgress:true,elapsedSeconds:Math.round((performance.now()-started)/1000),completed:latencies.length}));
          }
        }
      })()));
      const elapsedMs = performance.now() - started;
      latencies.sort((a,b) => a-b);
      sampleMemory();
      assert.equal(latencies.length, next);
      assert.ok(latencies.length >= 200);
      assert.ok(elapsedMs >= durationSeconds * 1000);
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM signer_intents WHERE intent_id LIKE 'load-test-business-intent-%'")).rows[0].n, latencies.length);
      console.log(JSON.stringify({ custodyLoad: 'passed', operations: latencies.length, concurrency: 8, durationSeconds,
        elapsedMs: Math.round(elapsedMs), operationsPerSecond: Number((latencies.length*1000/elapsedMs).toFixed(2)),
        p50Ms: Math.round(latencies[Math.ceil(latencies.length*0.50)-1]), p95Ms: Math.round(latencies[Math.ceil(latencies.length*0.95)-1]), p99Ms: Math.round(latencies[Math.ceil(latencies.length*0.99)-1]),
        memorySamples, memoryGrowthBytes: memorySamples.length ? memorySamples.at(-1)-memorySamples[0] : null,
        limitsEnabled: process.env.CUSTODY_TEST_LIMITS === '1', broadcasts: 0 }));
    }
    console.log(JSON.stringify({ crashRecovery: 'passed', preCommitRolledBack: true, lostCommitResponseRecovered: true,
      signerProcesses: 2, identicalRequests: 16, competingNonces: 12, competingWinners: 1, authorityRequests: 12 }));
  } finally {
    if (second && second.exitCode === null && second.signalCode === null) { const exited = once(second, 'exit'); second.kill('SIGKILL'); await exited; }
    if (proxy) await new Promise((resolve) => proxy.close(resolve));
    if (existsSync(secondSocket)) unlinkSync(secondSocket);
    await pool.end();
  }
}

