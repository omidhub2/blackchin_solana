"""Interactive Mainnet client: explicit SEND, 15-minute approval, safe same-key resume."""
import json
import os
from pathlib import Path
import re
import time
from datetime import datetime, timezone
from decimal import Decimal
from urllib.parse import urlparse, quote
import requests
from dotenv import load_dotenv

APPROVAL_TTL_SECONDS = 900
POLL_SECONDS = 10

class ClientError(Exception):
    pass

def required(env, name):
    value = env.get(name, '').strip()
    if not value:
        raise ClientError('Missing environment variable: ' + name)
    return value

def pending(data):
    return data.get('status') == 'processing' and data.get('workflowStage') == 'awaiting_authority' and data.get('signature') is None

def run_client(env, session, confirm=input, sleep=time.sleep, monotonic=time.monotonic,
               now=lambda: datetime.now(timezone.utc), output=print):
    base = required(env, 'BLACKCHIN_TENANT_API').rstrip('/')
    url = urlparse(base)
    if url.scheme != 'https' or url.username or url.password or url.query or url.fragment or url.path != '/api/v1/tenant':
        raise ClientError('Use an HTTPS tenant API URL ending with /api/v1/tenant.')
    body = {'fromPublicKey': required(env,'FROM_PUBLIC_KEY'), 'toPublicKey': required(env,'TO_PUBLIC_KEY'),
            'amountSol': required(env,'AMOUNT_SOL'), 'approvalReference': required(env,'APPROVAL_REFERENCE')}
    for field in ('fromPublicKey','toPublicKey'):
        if not re.fullmatch(r'[1-9A-HJ-NP-Za-km-z]{32,44}', body[field]):
            raise ClientError('Invalid address: ' + field)
    if body['fromPublicKey'] == body['toPublicKey'] or not re.fullmatch(r'(?:0|[1-9]\d*)(?:\.\d{1,9})?',body['amountSol']):
        raise ClientError('Use distinct addresses and a plain positive SOL amount.')
    lamports = int(Decimal(body['amountSol']) * 1_000_000_000)
    if not 0 < lamports <= 9007199254740991:
        raise ClientError('Amount is outside the supported range.')
    key, approval_key = required(env,'WITHDRAWAL_IDEMPOTENCY_KEY'), required(env,'APPROVAL_REQUEST_KEY')
    if any(not re.fullmatch(r'[A-Za-z0-9._:-]{16,128}', value) for value in (key,approval_key)) or not re.fullmatch(r'[A-Za-z0-9._:-]{8,128}',body['approvalReference']):
        raise ClientError('Invalid request keys or approval reference.')
    session.headers.update({'X-API-Key':required(env,'BLACKCHIN_TENANT_API_KEY'),'Accept':'application/json'})

    def call(method, path, allow_missing=False, **kwargs):
        try:
            response = session.request(method,base+path,timeout=45,allow_redirects=False,**kwargs)
            if allow_missing and response.status_code == 404:
                return None
            data = response.json()
        except (requests.RequestException,ValueError):
            raise ClientError('Request outcome could not be read. No automatic retry. Preserve keys and check withdrawal status: ' + key) from None
        if not isinstance(data,dict):
            raise ClientError('Unexpected response. No automatic retry; preserve keys: ' + key)
        if not 200 <= response.status_code < 300:
            output(json.dumps(data,indent=2))
            raise ClientError('HTTP '+str(response.status_code)+'. No automatic retry. Preserve keys: '+key)
        return data

    def status():
        data=call('GET','/withdrawals/'+quote(key,safe=''),allow_missing=True)
        if data is not None:
            expected={'idempotencyKey':key,'network':'mainnet-beta','fromPublicKey':body['fromPublicKey'],
                      'toPublicKey':body['toPublicKey'],'amountLamports':str(lamports),'approvalReference':body['approvalReference']}
            if any(str(data.get(field))!=str(value) for field,value in expected.items()):
                raise ClientError('Existing withdrawal does not match this payment. No submission made.')
        return data

    existing=status()
    if existing and (existing.get('signature') or existing.get('status')=='completed'):
        output(json.dumps(existing,indent=2));output('Existing payment already has signing/completion evidence. No new submission made.')
        return existing
    if existing and existing.get('status')=='failed':
        output(json.dumps(existing,indent=2))
        raise ClientError('This key belongs to a failed request. Keep its history; configure fresh keys for a deliberate new payment.')
    if existing and not pending(existing):
        output(json.dumps(existing,indent=2))
        raise ClientError('Existing payment is processing or needs reconciliation. Status only; no submission made.')
    estimate=call('POST','/withdrawals/estimate',json={field:value for field,value in body.items() if field!='approvalReference'})
    output('Withdrawal estimate:');output(json.dumps(estimate,indent=2))
    if estimate.get('network')!='mainnet-beta' or estimate.get('from')!=body['fromPublicKey'] or estimate.get('to')!=body['toPublicKey'] or estimate.get('sufficientBalance') is not True:
        raise ClientError('Estimate mismatch or insufficient balance.')
    output('From: '+body['fromPublicKey']+'\nTo: '+body['toPublicKey']+'\nAmount: '+body['amountSol']+' SOL\nApproval reference: '+body['approvalReference']+'\nWithdrawal key: '+key)
    output('Approval validity: 15 minutes. Keep this program open while the second administrator approves.')
    if confirm('Type SEND to request/resume this real Mainnet withdrawal: ').strip()!='SEND':
        output('Cancelled. No approval or withdrawal submitted.');return None
    approval=call('POST','/withdrawal-approvals',headers={'Idempotency-Key':approval_key},json={**body,'expiresInSeconds':APPROVAL_TTL_SECONDS}).get('approval',{})
    if (approval.get('walletPublicKey')!=body['fromPublicKey'] or approval.get('destinationPublicKey')!=body['toPublicKey']
        or approval.get('approvalReference')!=body['approvalReference'] or approval.get('network')!='mainnet-beta'
        or str(approval.get('amountLamports'))!=str(lamports) or approval.get('asset')!='SOL' or approval.get('status') not in ('approved','consumed')):
        raise ClientError('Approval binding mismatch. No withdrawal submitted.')
    if approval.get('status')=='consumed' and existing is None:
        raise ClientError('Approval is already consumed but this withdrawal key has no record. Inspect the original request; no submission made.')
    try:
        expiry=datetime.fromisoformat(approval['expiresAt'].replace('Z','+00:00'))
        if expiry.tzinfo is None: raise ValueError()
    except (KeyError,ValueError,AttributeError,TypeError):
        raise ClientError('Approval expiry is invalid. No withdrawal submitted.') from None
    remaining=(expiry-now()).total_seconds()
    if remaining<=0:
        raise ClientError('Original approval has expired. Replaying its key does not extend it. No withdrawal submitted.')
    deadline=monotonic()+min(remaining,APPROVAL_TTL_SECONDS)
    output('Actual approval expires at: '+expiry.astimezone(timezone.utc).isoformat()+' (UTC)')

    def submit():
        result=call('POST','/withdrawals',headers={'Idempotency-Key':key},json=dict(body))
        output('Withdrawal response:');output(json.dumps(result,indent=2))
        return result

    result=submit()
    while pending(result) and result.get('requiresAuthorityApproval') is True:
        output('WAITING FOR SECOND ADMIN: approve this reference in Independent approvals. Same-key resume checks every 10 seconds.')
        while True:
            remaining=deadline-monotonic()
            if remaining<=0:
                raise ClientError('Approval deadline reached. No further submission. Check the same key before any new payment.')
            sleep(min(POLL_SECONDS,remaining))
            if monotonic()>=deadline:
                raise ClientError('Approval deadline reached. Preserve the original keys and check status.')
            state=status()
            if state is None:
                raise ClientError('Existing withdrawal disappeared. No automatic resubmission; preserve keys.')
            if state.get('signature') or state.get('status')=='completed':
                output(json.dumps(state,indent=2));return state
            if state.get('status')=='failed':
                output(json.dumps(state,indent=2));raise ClientError('Withdrawal reached failed status. No further submission.')
            if pending(state):
                # Only this explicit pre-signer stage is resumable. Same body,
                # credential and idempotency key; server CAS prevents duplicates.
                result=submit()
                break
            output('Processing/reconciliation in progress; checking status only.')
    if result.get('signature') or result.get('sent') is True or result.get('status')=='completed':
        output('Signing/broadcast result received. Preserve the key and verify final confirmation.');return result
    output('No automatic retry for this response. Preserve keys and inspect status.');return result

def main():
    env_path=Path(__file__).with_name('.env')
    load_dotenv(env_path if env_path.exists() else Path.cwd()/'.env',override=False,encoding='utf-8-sig')
    try:
        with requests.Session() as session:
            run_client(os.environ,session)
    except ClientError as error:
        raise SystemExit(str(error))
    except KeyboardInterrupt:
        raise SystemExit('Stopped. Preserve all request keys and check the existing status before restarting.')

if __name__=='__main__':
    main()
