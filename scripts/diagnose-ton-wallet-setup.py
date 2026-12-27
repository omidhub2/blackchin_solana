#!/usr/bin/env python3
"""Inspect TON setup failures without granting, signing, cancelling or printing secrets."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys

BASE = Path('/etc/blackchin-ton/ton_mainnet')
SAFE = re.compile(r'^[A-Z0-9_]{3,80}$')


def run(*args, input=None, timeout=120):
    return subprocess.run(args, input=input, text=True, capture_output=True,
                          check=True, timeout=timeout, cwd='/')


def query(database, statement):
    result = run('/usr/sbin/runuser', '-u', 'postgres', '--', 'psql', '-X',
                 '-qAt', '-v', 'ON_ERROR_STOP=1', '-d', database,
                 input='BEGIN READ ONLY;\n' + statement + ';\nROLLBACK;')
    return json.loads(result.stdout.strip() or 'null')


NODE_PROBE = r"""
import {pathToFileURL} from 'node:url';
const root=process.argv[1];
const {protectedJson,secret,pool,rpcFor}=await import(pathToFileURL(root+'/services/ton/config.mjs'));
const {privateClient}=await import(pathToFileURL(root+'/services/ton/transport.mjs'));
const {createWalletSetupProof}=await import(pathToFileURL(root+'/services/tron/security.mjs'));
const {digest}=await import(pathToFileURL(root+'/src/core/networks/canonical.js'));
const safe=e=>/^[A-Z0-9_]{3,80}$/.test(e?.code??'')?e.code:'PROBE_FAILED';
const emit=value=>console.log(JSON.stringify(value));
let db,authority;
try{
 const entry=protectedJson('/etc/blackchin-ton/ton_mainnet/review.json').networks.find(n=>n.networkId==='ton-mainnet');
 if(!entry)throw Error();
 db=pool(entry.businessDatabase,'business');authority=pool(entry.database,'authority');
 await db.query('BEGIN READ ONLY');await authority.query('BEGIN READ ONLY');
 const rows=(await db.query("SELECT id,tenant_id,kind,status,context,context_hash,expires_at FROM ton_operations WHERE tenant_id='2' AND kind='create' ORDER BY created_at DESC LIMIT 3")).rows;
 const call=privateClient({key:secret(entry.authorizationKeyFile),audience:'authorization',url:'http://127.0.0.1:3000/'});
 const proof=createWalletSetupProof(secret(entry.setupProofKeyFile));
 for(const row of rows){
  const c=row.context;
  const report={check:'setup_authorization',operationId:row.id,status:row.status,expired:new Date(row.expires_at).getTime()<=Date.now(),
   requesterKind:c.requester?.kind??null,credentialId:c.requester?.credentialId??null,purpose:c.requester?.purpose??null,
   contextHashMatches:digest(c)===row.context_hash,setupProofPresent:typeof c.setupProof==='string'};
  try{proof.verify(c);report.setupProofValid=true;}catch(e){report.setupProofValid=false;report.proofError=safe(e);}
  try{const response=await call('/api/v1/internal/ton/ton-mainnet/authorize',{requester:c.requester,tenantId:c.tenantId,operation:c.operation});report.liveCredentialAllowed=response.allowed===true;}
  catch(e){report.authorizationError=safe(e);}
  const saved=(await authority.query('SELECT context_hash,status,expires_at FROM ton_authority_requests WHERE network_id=$1 AND tenant_id=$2 AND id=$3',[c.networkId,c.tenantId,c.id])).rows[0];
  report.authorityStatus=saved?.status??'not_found';report.authorityHashMatches=!!saved&&saved.context_hash===row.context_hash;
  emit(report);
 }
 await db.query('ROLLBACK');await authority.query('ROLLBACK');
 try{await rpcFor(entry).verifyNetworkIdentity();emit({check:'authority_rpc_identity',ok:true});}
 catch(e){emit({check:'authority_rpc_identity',ok:false,error:safe(e)});}
}catch(e){emit({check:'private_setup_probe',ok:false,error:safe(e)});process.exitCode=1;}
finally{await db?.end();await authority?.end();}
"""


def main():
    if os.geteuid() != 0:
        raise RuntimeError('SUDO_REQUIRED')
    phase = 'worker_health'
    try:
        health = query('blackchin_ton_mainnet', """SELECT coalesce(json_agg(r),'[]') FROM (
          SELECT name,status,last_error,last_success FROM ton_worker_health ORDER BY name) r""")
        print(json.dumps({'check': phase, 'items': health}), flush=True)
        phase = 'setup_history'
        operations = query('blackchin_ton_mainnet', """SELECT coalesce(json_agg(r),'[]') FROM (
          SELECT id,status,created_at,expires_at,context->>'rootId' AS root_id,
                 result->>'errorCode' AS error_code
          FROM ton_operations WHERE tenant_id='2' AND kind='create'
          ORDER BY created_at DESC LIMIT 3) r""")
        print(json.dumps({'check': phase, 'items': operations}), flush=True)
        phase = 'setup_key_consistency'
        api = json.loads((BASE / 'api.json').read_text())
        review = next(n for n in json.loads((BASE / 'review.json').read_text())['networks']
                      if n['networkId'] == 'ton-mainnet')
        matches = (Path(api['setupProofKeyFile']).read_bytes().strip() ==
                   Path(review['setupProofKeyFile']).read_bytes().strip())
        print(json.dumps({'check': phase, 'ok': matches}), flush=True)
        phase = 'historical_worker_errors'
        since = min((o['created_at'] for o in operations), default='1 hour ago')
        logs = run('journalctl', '-u', 'blackchin-ton-worker', '--since', since,
                   '--no-pager', '-o', 'cat', '-n', '10000').stdout
        errors = {}
        for line in logs.splitlines():
            try:
                row = json.loads(line)
            except (ValueError, TypeError):
                continue
            code = row.get('error')
            if (row.get('networkId') == 'ton-mainnet' and row.get('worker') == 'custody'
                    and isinstance(code, str) and SAFE.fullmatch(code)):
                errors[code] = errors.get(code, 0) + 1
        print(json.dumps({'check': phase, 'custodyErrors': errors,
                          'journalEntriesLimitedTo': 10000}), flush=True)
        phase = 'private_setup_probe'
        root = Path(run('systemctl', 'show', 'blackchin-dashboard-authority-review',
                        '-p', 'WorkingDirectory', '--value').stdout.strip()).resolve(strict=True)
        if not root.is_relative_to('/opt/blackchin-production/releases'):
            raise RuntimeError('UNEXPECTED_REVIEW_RUNTIME')
        result = subprocess.run(['/usr/sbin/runuser', '-u', 'blackchin-authority-review',
                                 '--', '/usr/bin/node', '--input-type=module', '-e', NODE_PROBE,
                                 str(root)], cwd='/', text=True, capture_output=True, timeout=120)
        for line in result.stdout.splitlines():
            # Only the probe's structured reports are forwarded; never process errors.
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if row.get('check') in ('setup_authorization', 'authority_rpc_identity', 'private_setup_probe'):
                print(json.dumps(row), flush=True)
        if result.returncode:
            raise RuntimeError('PRIVATE_PROBE_FAILED')
        print('Inspection finished. No grant, cancellation, wallet or payment submitted.')
    except Exception:
        print(json.dumps({'check': phase, 'ok': False, 'error': 'DIAGNOSTIC_CHECK_FAILED'}), flush=True)
        return 1
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception:
        print('Diagnostic requires sudo on the VPS. No private output printed.')
        sys.exit(1)
