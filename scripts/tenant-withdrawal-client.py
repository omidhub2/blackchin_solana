"""Interactive Mainnet client. Rerun with unchanged .env to resume an approved request."""
import json
import os
from pathlib import Path
import re
from urllib.parse import urlparse, quote
import requests
from dotenv import load_dotenv

load_dotenv(Path.cwd() / '.env', override=False)
def required(name):
    value = os.environ.get(name, '').strip()
    if not value:
        raise SystemExit('Missing environment variable: ' + name)
    return value

base = required('BLACKCHIN_TENANT_API').rstrip('/')
url = urlparse(base)
if url.scheme != 'https' or url.username or url.password or url.query or url.fragment or url.path != '/api/v1/tenant':
    raise SystemExit('Use an HTTPS tenant API URL ending with /api/v1/tenant.')
body = {'fromPublicKey': required('FROM_PUBLIC_KEY'), 'toPublicKey': required('TO_PUBLIC_KEY'),
        'amountSol': required('AMOUNT_SOL'), 'approvalReference': required('APPROVAL_REFERENCE')}
for field in ['fromPublicKey', 'toPublicKey']:
    if not re.fullmatch(r'[1-9A-HJ-NP-Za-km-z]{32,44}', body[field]):
        raise SystemExit('Invalid address: ' + field)
if body['fromPublicKey'] == body['toPublicKey'] or not re.fullmatch(r'(?:0|[1-9]\d*)(?:\.\d{1,9})?', body['amountSol']):
    raise SystemExit('Use different addresses and a plain positive SOL decimal amount.')
key, approval_key = required('WITHDRAWAL_IDEMPOTENCY_KEY'), required('APPROVAL_REQUEST_KEY')
for value in [key, approval_key]:
    if not re.fullmatch(r'[A-Za-z0-9._:-]{16,128}', value):
        raise SystemExit('Invalid idempotency key.')
if not re.fullmatch(r'[A-Za-z0-9._:-]{8,128}', body['approvalReference']):
    raise SystemExit('Invalid approval reference.')
session = requests.Session()
session.headers.update({'X-API-Key': required('BLACKCHIN_TENANT_API_KEY'), 'Accept': 'application/json'})

def call(method, path, **kwargs):
    try:
        response = session.request(method, base + path, timeout=45, **kwargs)
        result = response.json()
    except (requests.RequestException, ValueError) as error:
        raise SystemExit(f'Request outcome could not be read: {error}. Keep the same keys and check withdrawal status before any new send.')
    if not response.ok:
        print(json.dumps(result, indent=2))
        raise SystemExit(f'HTTP {response.status_code}. Preserve the original keys. Withdrawal key: {key}')
    return result

estimate = call('POST', '/withdrawals/estimate', json={k: v for k, v in body.items() if k != 'approvalReference'})
print(json.dumps(estimate, indent=2))
if estimate.get('network') != 'mainnet-beta' or estimate.get('from') != body['fromPublicKey'] or estimate.get('to') != body['toPublicKey'] or estimate.get('sufficientBalance') is not True:
    raise SystemExit('Estimate mismatch or insufficient balance.')
print('Source:', body['fromPublicKey'], '\nDestination:', body['toPublicKey'], '\nSOL:', body['amountSol'], '\nWithdrawal key:', key)
if input('Type SEND to request or resume this Mainnet withdrawal: ').strip() != 'SEND':
    raise SystemExit('Cancelled.')
approval = call('POST', '/withdrawal-approvals', headers={'Idempotency-Key': approval_key}, json={**body, 'expiresInSeconds': 900}).get('approval', {})
from decimal import Decimal
if (approval.get('walletPublicKey') != body['fromPublicKey'] or approval.get('destinationPublicKey') != body['toPublicKey']
        or approval.get('approvalReference') != body['approvalReference'] or approval.get('network') != 'mainnet-beta'
        or str(approval.get('amountLamports')) != str(int(Decimal(body['amountSol']) * 1_000_000_000))
        or approval.get('status') not in ['approved', 'consumed']):
    raise SystemExit('Approval does not match this transfer. No withdrawal was submitted.')
result = call('POST', '/withdrawals', headers={'Idempotency-Key': key}, json=body)
print(json.dumps(result, indent=2))
if result.get('requiresAuthorityApproval'):
    print('WAITING FOR AUTHORITY: no new signature or broadcast was requested in this attempt.')
    print('Two administrators must review in the independent panel. Then rerun with the SAME .env and keys.')
else:
    print('Check the returned signature and confirmation status. Do not create new keys to repeat this payment.')
