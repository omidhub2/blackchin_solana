import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

// Linux/WSL only; Docker runs solely disposable fixtures. Source is read-only.
const duration = Number(process.env.CUSTODY_LOAD_SECONDS ?? 0);
if (!Number.isInteger(duration) || duration < 0 || duration > 900) throw new Error('CUSTODY_LOAD_SECONDS must be between 0 and 900');
const root = process.cwd();
const directory = mkdtempSync(join(tmpdir(), 'blackchin-constrained-'));
const name = `blackchin-constrained-${randomUUID()}`;
const cli = realpathSync(execFileSync('which', ['docker'], { encoding: 'utf8' }).trim());
const socket = '/var/run/docker.sock';
const args = ['run', '--name', name, '--network', 'host', '--cpus', '1', '--memory', '1g', '--pids-limit', '256',
  '--user', `${process.getuid()}:${process.getgid()}`, '--group-add', String(statSync(socket).gid),
  '--mount', `type=bind,src=${root},dst=${root},readonly`, '--mount', `type=bind,src=${directory},dst=${directory}`,
  '--mount', `type=bind,src=${cli},dst=/usr/local/bin/docker,readonly`, '--mount', `type=bind,src=${socket},dst=${socket}`,
  '-w', root, '-e', `TMPDIR=${directory}`, '-e', 'CUSTODY_TEST_LIMITS=1', '-e', 'RUN_SIGNER_LOAD=1', '-e', `CUSTODY_LOAD_SECONDS=${duration}`,
  '-e', `CUSTODY_TEST_RUN_ID=${name}`, '-e', 'RUN_SIGNER_INTEGRATION=1', '-e', 'SOLANA_NETWORK=devnet', '-e', 'SOLANA_RPC_URL=https://api.devnet.solana.com',
  '-e', 'DATABASE_URL=postgresql://unused:unused@127.0.0.1:1/unused', '-e', `ENCRYPTION_KEY=${'a'.repeat(64)}`,
  'node:24-trixie-slim', 'node', '--test', 'test/signer-integration.test.js'];
let exitCode = 1;
try {
  const child = spawn('docker', args, { stdio: 'inherit' });
  exitCode = await new Promise((resolve, reject) => { child.on('exit', (code) => resolve(code ?? 1)); child.on('error', reject); });
} finally {
  if (exitCode !== 0) {
    try { console.error(execFileSync('docker', ['inspect', '--format', '{{json .State}}', name], { encoding: 'utf8' })); } catch {}
  }
  const fixtures = execFileSync('docker', ['ps', '-aq', '--filter', `label=blackchin.test.run=${name}`], { encoding: 'utf8' }).trim().split(/\s+/).filter(Boolean);
  for (const fixture of fixtures) { try { execFileSync('docker', ['rm', '-f', '-v', fixture], { stdio: 'ignore' }); } catch {} }
  try { execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore' }); } catch {}
  rmSync(directory, { recursive: true, force: true });
}
process.exitCode = exitCode;
