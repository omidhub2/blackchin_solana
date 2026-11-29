import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';

export async function exerciseAuthorityRotation({ client, requestAuthorization, approve, identity, rotate, issueGrant, db }) {
  const { message, ...publicIdentity } = identity;
  const signed = { ...publicIdentity, intentId: 'rotation-committed-intent-0001' };
  const signedReference = 'rotation-committed-approval-0001';
  await approve(signedReference, signed);
  const oldSigned = await requestAuthorization({ ...signed, message, approvalReference: signedReference });
  const committed = await client.execute(oldSigned);
  const pending = { ...publicIdentity, intentId: 'rotation-pending-intent-0001' };
  const pendingReference = 'rotation-pending-approval-0001';
  await approve(pendingReference, pending);
  const oldPending = await requestAuthorization({ ...pending, message, approvalReference: pendingReference });
  const derive = { operation:'derive', tenantId:identity.tenantId, hdWalletId:identity.hdWalletId, network:'devnet', accountIndex:0 };
  const deriveReference = 'rotation-derive-approval-0001';
  await approve(deriveReference, derive);
  const oldDerive = await requestAuthorization({ ...derive, approvalReference:deriveReference });
  // Quiesce both services; replace the authority key and trusted signer key
  // together. The same databases and encrypted wallet material are retained.
  await rotate(generateKeyPairSync('ed25519'));
  await assert.rejects(() => client.execute(oldSigned));
  await assert.rejects(() => client.execute(oldPending));
  await assert.rejects(() => client.execute(oldDerive));
  await assert.rejects(() => requestAuthorization({ ...signed, message, approvalReference:signedReference }));
  await assert.rejects(() => requestAuthorization({ ...pending, message, approvalReference:pendingReference }));
  const newDerive = await requestAuthorization({ ...derive, approvalReference:deriveReference });
  assert.notEqual(newDerive.payload,oldDerive.payload);
  assert.equal((await client.execute(newDerive)).publicKey,identity.publicKey);
  await assert.rejects(() => client.execute(issueGrant({ ...signed, message })));
  const recovery = { ...signed, operation:'lookup-intent' };
  const recoveryReference = 'rotation-recover-approval-0001';
  await approve(recoveryReference,recovery);
  const recovered = await client.execute(await requestAuthorization({ ...recovery,message,approvalReference:recoveryReference }));
  assert.deepEqual(recovered,committed);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM signer_authority_approvals WHERE reference=$1 AND request_hash IS NOT NULL",[pendingReference])).rows[0].n,1);
  console.log(JSON.stringify({ authorityRotation:'passed', oldGrantsRejected:true, staleFinancialCapabilitiesRejected:true,
    readOnlyDeriveReissued:true, walletIdentityPreserved:true, committedSignatureRecovered:true, repeatedIntentRejected:true, broadcasts:0 }));
}
