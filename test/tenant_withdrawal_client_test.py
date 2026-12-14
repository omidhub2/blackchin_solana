import copy
from datetime import datetime, timedelta, timezone
import importlib.util
from pathlib import Path
import unittest
import requests

path=Path(__file__).resolve().parent.parent/'scripts/tenant-withdrawal-client.py'
spec=importlib.util.spec_from_file_location('withdrawal_client',path)
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
FROM='11111111111111111111111111111111'
TO='Stake11111111111111111111111111111111111111'
KEY='withdrawal-fixture-key-001'
ENV={'BLACKCHIN_TENANT_API':'https://fixture.example/api/v1/tenant','BLACKCHIN_TENANT_API_KEY':'fixture-only-key',
     'FROM_PUBLIC_KEY':FROM,'TO_PUBLIC_KEY':TO,'AMOUNT_SOL':'0.0001','APPROVAL_REFERENCE':KEY,
     'APPROVAL_REQUEST_KEY':'approval-fixture-key-001','WITHDRAWAL_IDEMPOTENCY_KEY':KEY}

class Clock:
 def __init__(self): self.elapsed=0;self.start=datetime(2026,12,13,tzinfo=timezone.utc)
 def now(self): return self.start+timedelta(seconds=self.elapsed)
 def monotonic(self): return self.elapsed
 def sleep(self,seconds): self.elapsed+=seconds

class Response:
 def __init__(self,status,data): self.status_code=status;self.data=data
 def json(self): return self.data

class Session:
 def __init__(self,clock,states,submissions,expiry=900):
  self.headers={};self.clock=clock;self.states=list(states);self.submissions=list(submissions);self.calls=[];self.expiry=expiry
 def request(self,method,url,**kwargs):
  self.calls.append((method,url,copy.deepcopy(kwargs)))
  if method=='GET':
   item=self.states.pop(0)
   return Response(404,{'error':'NOT_FOUND'}) if item is None else Response(200,item)
  if url.endswith('/estimate'): return Response(200,{'network':'mainnet-beta','from':FROM,'to':TO,'sufficientBalance':True})
  if url.endswith('/withdrawal-approvals'):
   return Response(201,{'approval':{'walletPublicKey':FROM,'destinationPublicKey':TO,'approvalReference':KEY,'network':'mainnet-beta','asset':'SOL','amountLamports':'100000','status':'approved','expiresAt':(self.clock.start+timedelta(seconds=self.expiry)).isoformat()}})
  item=self.submissions.pop(0)
  if isinstance(item,Exception): raise item
  if isinstance(item,Response): return item
  return Response(201,item)

def state(stage='awaiting_authority',status='processing',signature=None):
 return {'idempotencyKey':KEY,'network':'mainnet-beta','fromPublicKey':FROM,'toPublicKey':TO,'amountLamports':'100000','approvalReference':KEY,'status':status,'workflowStage':stage,'signature':signature}
PENDING={'idempotencyKey':KEY,'status':'processing','workflowStage':'awaiting_authority','signature':None,'requiresAuthorityApproval':True,'serverManaged':True}
SENT={'sent':True,'signature':'synthetic-signature','network':'mainnet-beta'}

def run(session,clock,**kwargs):
 return m.run_client(ENV,session,confirm=kwargs.get('confirm',lambda _: 'SEND'),now=clock.now,output=lambda _:None)
def posts(session): return [call for call in session.calls if call[0]=='POST' and call[1].endswith('/withdrawals')]

class WithdrawalClientTest(unittest.TestCase):
 def test_fifteen_minutes_and_single_submission_then_exit(self):
  clock=Clock();session=Session(clock,[None],[PENDING])
  self.assertEqual(run(session,clock)['workflowStage'],'awaiting_authority')
  approval=next(call for call in session.calls if call[1].endswith('/withdrawal-approvals'))
  self.assertEqual(approval[2]['json']['expiresInSeconds'],900)
  self.assertEqual(len(posts(session)),1)
  self.assertEqual(clock.elapsed,0)
  self.assertEqual(len(session.calls),4)
  self.assertTrue(all(call[2]['allow_redirects'] is False for call in session.calls))
 def test_timeout_does_not_automatically_resubmit(self):
  clock=Clock();session=Session(clock,[None],[requests.Timeout('synthetic')])
  with self.assertRaises(m.ClientError): run(session,clock)
  self.assertEqual(len(posts(session)),1);self.assertEqual(clock.elapsed,0)
 def test_http_503_does_not_automatically_resubmit(self):
  clock=Clock();session=Session(clock,[None],[Response(503,{'error':'WITHDRAWAL_RECONCILIATION_REQUIRED'})])
  with self.assertRaises(m.ClientError): run(session,clock)
  self.assertEqual(len(posts(session)),1)
 def test_existing_pending_or_ambiguous_request_is_read_only(self):
  for stage in ['awaiting_authority','signer_invoked','reconciliation_required']:
   clock=Clock();session=Session(clock,[state(stage)],[])
   with self.assertRaises(m.ClientError): run(session,clock)
   self.assertEqual(len(session.calls),1)
   self.assertEqual(len(posts(session)),0)
 def test_failed_or_already_signed_existing_request_never_submits(self):
  for value in [state('authority_review_expired','failed'),state('completed','completed','synthetic-signature')]:
   clock=Clock();session=Session(clock,[value],[])
   if value['status']=='failed':
    with self.assertRaises(m.ClientError): run(session,clock)
   else: self.assertEqual(run(session,clock)['signature'],'synthetic-signature')
   self.assertEqual(len(session.calls),1)
 def test_replayed_expired_approval_does_not_submit(self):
  clock=Clock();session=Session(clock,[None],[],expiry=-1)
  with self.assertRaises(m.ClientError): run(session,clock)
  self.assertEqual(len(posts(session)),0)
 def test_immediate_signature_returns_without_second_submission(self):
  clock=Clock();session=Session(clock,[None],[SENT])
  self.assertEqual(run(session,clock)['signature'],'synthetic-signature')
  self.assertEqual(len(posts(session)),1)
 def test_legacy_server_does_not_claim_automatic_execution(self):
  clock=Clock();response=dict(PENDING);response.pop('serverManaged')
  session=Session(clock,[None],[response])
  with self.assertRaises(m.ClientError): run(session,clock)
  self.assertEqual(len(posts(session)),1)
 def test_cancellation_prevents_approval_and_withdrawal(self):
  clock=Clock();session=Session(clock,[None],[])
  self.assertIsNone(run(session,clock,confirm=lambda _: 'NO'))
  self.assertFalse(any(call[1].endswith('/withdrawal-approvals') for call in session.calls))
  self.assertEqual(len(posts(session)),0)

if __name__=='__main__': unittest.main()
