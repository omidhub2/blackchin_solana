/** Public signer registry only: never read envelopes, secrets or signing results. */
export function createCollectionPolicy(registry) {
  if (!registry || typeof registry.query !== 'function') throw new TypeError('Independent signer registry required');
  return async context => {
    if (context.operation !== 'sign' || !Number.isSafeInteger(context.accountIndex) || context.accountIndex <= 0) return false;
    const result = await registry.query(`SELECT source.public_key
      FROM signer_children source
      JOIN signer_roots root ON root.tenant_id=source.tenant_id AND root.wallet_id=source.wallet_id
      JOIN signer_children mother ON mother.tenant_id=source.tenant_id AND mother.wallet_id=source.wallet_id
      WHERE source.tenant_id=$1 AND source.wallet_id=$2 AND source.account_index=$3
        AND source.public_key=$4 AND source.active AND root.active AND root.network=$5
        AND mother.account_index=0 AND mother.public_key=$6 AND mother.active`,
      [context.tenantId,context.hdWalletId,context.accountIndex,context.publicKey,context.network,context.toPublicKey]);
    return result.rowCount === 1;
  };
}
