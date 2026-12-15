#!/usr/bin/env python3
"""Inspect/remove ONLY the user's original unused BSC Mainnet HD placeholder."""
import argparse
import fcntl
import json
import os
import subprocess

ROOT='34949378-076f-45c4-ae4c-742a98739a00'
OP='dd66f6d1-8e00-498a-8f0b-7965ac19cf8f'
DB='blackchin_evm_bsc_mainnet'
SCOPE="network_id='bsc-mainnet' AND tenant_id='1'"
WORKER='blackchin-evm-worker@bsc_mainnet.service'


def sql(database,statement):
    result=subprocess.run(['runuser','-u','postgres','--','psql','-X','-w','-v','ON_ERROR_STOP=1','-At','-d',database,'-c',statement],cwd='/',capture_output=True,text=True)
    if result.returncode:raise RuntimeError('Database check/mutation failed; records preserved unless an earlier cancellation committed. Inspect before retrying.')
    return result.stdout.strip()


def inspect():
    rows=json.loads(sql(DB,f"SELECT coalesce(json_agg(t),'[]') FROM (SELECT id,status,next_index FROM evm_roots WHERE {SCOPE} AND id='{ROOT}') t"))
    operations=json.loads(sql(DB,f"SELECT coalesce(json_agg(t),'[]') FROM (SELECT id,kind,status,expires_at,context->>'rootId' AS root_id,result IS NOT NULL AS has_result,expires_at+interval '120 seconds'<now() AS safely_expired FROM evm_operations WHERE {SCOPE} AND context->>'rootId'='{ROOT}') t"))
    accounts=int(sql(DB,f"SELECT count(*) FROM evm_accounts WHERE {SCOPE} AND root_id='{ROOT}'"))
    custody=int(sql(DB+'_signer',f"SELECT count(*) FROM evm_signer_roots WHERE {SCOPE} AND id='{ROOT}'"))
    signed=int(sql(DB+'_signer',f"SELECT count(*) FROM evm_signer_intents WHERE {SCOPE} AND id='{OP}' AND status='completed'"))
    financial=int(sql(DB,f"SELECT count(*) FROM evm_withdrawals WHERE {SCOPE} AND signing_context->>'rootId'='{ROOT}'"))
    report={'rootId':ROOT,'roots':rows,'operations':operations,'accounts':accounts,'custodyRoots':custody,'completedSignerIntents':signed,'withdrawals':financial}
    print(json.dumps(report,indent=2),flush=True)
    if not rows:return False
    if len(rows)!=1 or rows[0]['status'] not in ('provisioning','failed') or int(rows[0]['next_index'])!=0 or accounts or custody or signed or financial:
        raise RuntimeError('HD has active or custody/account/financial state. Refusing deletion.')
    if len(operations)!=1 or operations[0]['id']!=OP or operations[0]['kind']!='create' or operations[0]['has_result'] or operations[0]['status'] not in ('awaiting_authority','under_review','failed','rejected'):
        raise RuntimeError('Unexpected operation state. Refusing deletion.')
    if not operations[0]['safely_expired']:
        raise RuntimeError('Original authorization deadline plus safety interval has not elapsed. No records changed; wait before retrying.')
    return True


def main(remove):
    if os.geteuid()!=0:raise SystemExit('Run with sudo. No database URL, API key or Vault token required.')
    lock=os.open('/run/lock/blackchin-remove-original-bsc-hd.lock',os.O_CREAT|os.O_WRONLY|os.O_NOFOLLOW,0o600)
    if os.fstat(lock).st_uid!=0 or os.fstat(lock).st_mode&0o077:raise RuntimeError('Unsafe maintenance lock.')
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    if not inspect():
        print('Original HD placeholder is already absent. No changes made.');return
    if not remove:
        print('Unused, unsigned and safely expired. Use --remove-unused to remove this exact placeholder.');return
    state=subprocess.run(['systemctl','is-active',WORKER],capture_output=True,text=True).stdout.strip()
    if state!='active':raise RuntimeError('Expected healthy Mainnet worker before maintenance.')
    try:
        subprocess.run(['systemctl','stop',WORKER],check=True,timeout=60)
        if not inspect():return
        # Preserve private review and business operation history. No private key rows
        # are deleted. Expired contexts can no longer execute at the signer.
        sql(DB+'_authority',f"""BEGIN;
SET LOCAL lock_timeout='5s';
INSERT INTO evm_authority_audit(network_id,tenant_id,request_id,reviewer,action,context_hash)
SELECT network_id,tenant_id,id,'operator:explicit-user-request','cancel_unused_wallet_setup',context_hash
FROM evm_authority_requests WHERE {SCOPE} AND id='{OP}' AND status IN('pending','approved');
UPDATE evm_authority_requests SET status='expired' WHERE {SCOPE} AND id='{OP}' AND status IN('pending','approved');
COMMIT;""")
        sql(DB,f"""BEGIN;
SET LOCAL lock_timeout='5s';
DO $guard$ BEGIN
PERFORM 1 FROM evm_roots WHERE {SCOPE} AND id='{ROOT}' AND status IN('provisioning','failed') AND next_index=0 FOR UPDATE;
IF NOT FOUND THEN RAISE EXCEPTION 'Root state changed'; END IF;
IF EXISTS(SELECT 1 FROM evm_accounts WHERE {SCOPE} AND root_id='{ROOT}') THEN RAISE EXCEPTION 'Accounts exist'; END IF;
IF NOT EXISTS(SELECT 1 FROM evm_operations WHERE {SCOPE} AND id='{OP}' AND context->>'rootId'='{ROOT}' AND result IS NULL AND expires_at+interval '120 seconds'<now() AND status IN('awaiting_authority','under_review','failed','rejected')) THEN RAISE EXCEPTION 'Operation changed'; END IF;
END $guard$;
UPDATE evm_operations SET status='failed' WHERE {SCOPE} AND id='{OP}';
INSERT INTO evm_audit(network_id,tenant_id,actor,event,details) VALUES('bsc-mainnet','1','operator:explicit-user-request','unused_hd_placeholder_removed','{{"rootId":"{ROOT}","operationId":"{OP}","reason":"replace legacy manual setup with authenticated automatic Tenant API setup"}}');
DELETE FROM evm_roots WHERE {SCOPE} AND id='{ROOT}' AND status IN('provisioning','failed') AND next_index=0;
COMMIT;""")
        print('Original unused HD placeholder removed. Old operation failed/review expired; audit history preserved.')
        print('No custody key, account, deposit, transaction or other wallet was deleted. No new wallet created.')
    finally:
        subprocess.run(['systemctl','start',WORKER],check=True,timeout=60)
        subprocess.run(['systemctl','is-active','--quiet',WORKER],check=True)
        print('BSC Mainnet worker active again.')


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--remove-unused',action='store_true');args=parser.parse_args()
    try:main(args.remove_unused)
    except Exception as error:raise SystemExit('Cleanup stopped: '+str(error)) from None
