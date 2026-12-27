#!/usr/bin/env python3
"""Patch only the TON internal auth boundary; optionally retire one proven empty failed setup."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import urllib.request

UNIT = 'blackchin-api'
AUTH_PATH = '/api/v1/internal/ton/ton-mainnet/authorize'
OLD = '    return requireApiKey(request, reply);'
INSERT = ("    // This exact POST authenticates its own network/audience/body-bound proof.\n"
          "    if (request.method === 'POST' && request.url === '" + AUTH_PATH + "') return;\n")
DROP = Path('/etc/systemd/system/blackchin-api.service.d/zzzzzzzzzzzzz-ton-setup-auth.conf')


def run(*args, input=None, timeout=120):
    return subprocess.run(args, input=input, text=True, capture_output=True,
                          check=True, timeout=timeout, cwd='/')


def patch_source(source):
    if source.count(OLD) != 1 or 'registerTonAuthorization(app);' not in source:
        raise RuntimeError('Unexpected API source')
    if INSERT not in source:
        source = source.replace(OLD, INSERT + OLD)
    redaction = '              \'req.headers["x-ton-proof"]\',\n'
    if redaction not in source:
        anchor = '              \'req.headers["x-evm-proof"]\',\n'
        if source.count(anchor) != 1:
            raise RuntimeError('Unexpected API logger source')
        source = source.replace(anchor, anchor + redaction)
    return source


def query(database, statement):
    output = run('/usr/sbin/runuser', '-u', 'postgres', '--', 'psql', '-X', '-qAt',
                 '-v', 'ON_ERROR_STOP=1', '-d', database,
                 input='BEGIN READ ONLY;\n' + statement + ';\nROLLBACK;').stdout.strip()
    return json.loads(output or 'null')


def cleanup_failed(operation_id):
    if not re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', operation_id):
        raise RuntimeError('Exact operation UUID required')
    operations = query('blackchin_ton_mainnet', """SELECT coalesce(json_agg(r),'[]') FROM (
      SELECT o.id,o.tenant_id,o.status,o.kind,o.context->>'rootId' AS root_id,
             o.context->'requester'->>'purpose' AS purpose,r.status AS root_status,
             (SELECT count(*) FROM ton_accounts a WHERE a.network_id=o.network_id
               AND a.tenant_id=o.tenant_id AND a.root_id=r.id) AS accounts,
             (SELECT count(*) FROM ton_operations x WHERE x.network_id=o.network_id
               AND x.tenant_id=o.tenant_id AND x.context->>'rootId'=r.id::text) AS operations
      FROM ton_operations o JOIN ton_roots r ON r.network_id=o.network_id
        AND r.tenant_id=o.tenant_id AND r.id=(o.context->>'rootId')::uuid
      WHERE o.id='""" + operation_id + "' AND o.tenant_id='2') r")
    if len(operations) != 1:
        raise RuntimeError('Setup identity missing')
    row = operations[0]
    root_id = row['root_id']
    if (row['kind'] != 'create' or row['status'] != 'failed' or row['root_status'] != 'failed'
            or row['purpose'] != 'walwel' or row['accounts'] != 0 or row['operations'] != 1
            or not re.fullmatch(r'[a-f0-9-]{36}', root_id)):
        raise RuntimeError('Setup is not an isolated failed empty root')
    evidence = query('blackchin_ton_mainnet_signer', """SELECT json_build_object(
      'roots',(SELECT count(*) FROM ton_signer_roots WHERE tenant_id='2' AND id='""" + root_id + """'),
      'intents',(SELECT count(*) FROM ton_signer_intents WHERE tenant_id='2' AND id='""" + operation_id + """'
        AND cancelled=true AND cancelled_reason='expired' AND result IS NULL))""")
    if evidence != {'roots': 0, 'intents': 1}:
        raise RuntimeError('Private cancellation evidence missing; custody preserved')
    active = subprocess.run(['systemctl', 'is-active', '--quiet', 'walwel-api']).returncode == 0
    try:
        run('systemctl', 'stop', 'walwel-api')
        run('/usr/sbin/runuser', '-u', 'postgres', '--', 'psql', '-X', '-q',
            '-v', 'ON_ERROR_STOP=1', '-d', 'walwel', input="""
BEGIN;
SET LOCAL lock_timeout='10s';
LOCK TABLE walwel_roots,walwel_actions,walwel_accounts IN ACCESS EXCLUSIVE MODE;
DO $$
DECLARE target walwel_roots%ROWTYPE;
BEGIN
 SELECT * INTO target FROM walwel_roots
 WHERE network='ton-mainnet' AND core_hd_id='""" + root_id + """';
 IF NOT FOUND THEN RETURN; END IF;
 IF target.state NOT IN ('creating','provisioning','under_review') OR EXISTS(
   SELECT 1 FROM walwel_accounts WHERE root_id=target.id) THEN
   RAISE EXCEPTION 'Wallet has account or active state; preserved';
 END IF;
 IF EXISTS(SELECT 1 FROM walwel_actions WHERE request->>'rootId'=target.id::text
   AND (user_id<>target.user_id OR kind NOT IN ('create_wallet','create_account')
     OR state NOT IN ('prepared','executing','under_review','failed','expired'))) THEN
   RAISE EXCEPTION 'Unexpected setup action; preserved';
 END IF;
 INSERT INTO walwel_audit(user_id,event,details) VALUES(target.user_id,
   'wallet.setup.expired_placeholder_removed',jsonb_build_object('root',to_jsonb(target),
     'operationId','""" + operation_id + """','reason','signer_cancelled_expired_no_custody_root'));
 UPDATE walwel_actions SET state='failed',updated_at=now(),result=coalesce(result,'{}'::jsonb)
   || '{"code":"UNSIGNED_AUTHORITY_EXPIRED"}'::jsonb
 WHERE user_id=target.user_id AND request->>'rootId'=target.id::text
   AND kind IN ('create_wallet','create_account') AND state IN ('prepared','executing','under_review');
 DELETE FROM walwel_roots WHERE id=target.id;
END $$;
COMMIT;
""")
        print('Exact expired Walwel placeholder retired. Core/signer history and audit preserved.', flush=True)
    finally:
        if active:
            run('systemctl', 'start', 'walwel-api')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--activate', action='store_true')
    parser.add_argument('--release-failed-setup')
    args = parser.parse_args()
    if args.release_failed_setup and not args.activate:
        parser.error('Cleanup requires --activate.')
    if args.activate and os.geteuid() != 0:
        parser.error('Activate with sudo.')
    root = Path(run('systemctl', 'show', UNIT, '-p', 'WorkingDirectory', '--value').stdout.strip()).resolve(strict=True)
    if root.parent != Path('/opt/blackchin-production/releases'):
        raise RuntimeError('Unexpected effective API release')
    original = root / 'src/api/server.js'
    if original.is_symlink():
        raise RuntimeError('Unexpected source symlink')
    source = patch_source(original.read_text())
    with tempfile.NamedTemporaryFile('w', suffix='.mjs', delete=False) as file:
        file.write(source)
        check = Path(file.name)
    try:
        run('/usr/bin/node', '--check', str(check))
    finally:
        check.unlink()
    print('Exact TON POST boundary and API syntax verified. Other auth routes preserved.', flush=True)
    if not args.activate:
        print('Check only. No service or database changed.')
        return
    if root.stat().st_uid != 0 or DROP.is_symlink():
        raise RuntimeError('Unexpected runtime ownership or override')
    target = root.parent / ('ton-setup-auth-' + hashlib.sha256(source.encode()).hexdigest()[:16])
    if not target.exists():
        with tempfile.TemporaryDirectory(prefix='.ton-auth-', dir=root.parent) as stage:
            app = Path(stage) / 'release'
            shutil.copytree(root, app, symlinks=True, copy_function=os.link)
            destination = app / 'src/api/server.js'
            destination.unlink()
            destination.write_text(source)
            destination.chmod(0o644)
            app.rename(target)
    elif (target.is_symlink() or target.stat().st_uid != 0 or root != target
          or (target / 'src/api/server.js').read_text() != source):
        raise RuntimeError('Existing runtime differs from the effective release')
    previous = DROP.read_bytes() if DROP.exists() else None
    try:
        DROP.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile('w', dir=DROP.parent, delete=False) as file:
            file.write('[Service]\nWorkingDirectory=' + str(target) + '\n')
            replacement = Path(file.name)
        replacement.chmod(0o644)
        replacement.replace(DROP)
        run('systemctl', 'daemon-reload')
        run('systemctl', 'restart', UNIT)
        for _ in range(40):
            try:
                with urllib.request.urlopen('http://127.0.0.1:3000/health/ready', timeout=3) as response:
                    if json.load(response).get('ready'):
                        break
            except OSError:
                pass
            time.sleep(1)
        else:
            raise RuntimeError('API readiness failed')
        diagnostic = Path(__file__).with_name('diagnose-ton-wallet-setup.py')
        result = run('/usr/bin/python3', str(diagnostic))
        reports = [json.loads(line) for line in result.stdout.splitlines() if line.startswith('{')]
        authorizations = [r for r in reports if r.get('check') == 'setup_authorization']
        if not authorizations or any(not r.get('liveCredentialAllowed') or not r.get('setupProofValid') for r in authorizations):
            raise RuntimeError('Authenticated TON freshness probe failed')
        print('TON authenticated freshness check passed; no platform key shared with workers.', flush=True)
    except BaseException:
        if previous is None:
            DROP.unlink(missing_ok=True)
        else:
            DROP.write_bytes(previous)
            DROP.chmod(0o644)
        run('systemctl', 'daemon-reload')
        run('systemctl', 'restart', UNIT)
        raise
    if args.release_failed_setup:
        cleanup_failed(args.release_failed_setup)
    print('TON internal authorization active. No key created or payment submitted.', flush=True)


if __name__ == '__main__':
    try:
        main()
    except Exception:
        raise SystemExit('TON auth update stopped by a validation check. No private output printed.')
