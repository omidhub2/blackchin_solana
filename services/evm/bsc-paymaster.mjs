import { address, digest, fail } from './domain.mjs';

export function createBscPaymaster({ apiKey, policyId, childZeroAddress }, fetchImpl) {
  if (!/^[a-zA-Z0-9_-]{16,128}$/.test(apiKey ?? '') ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(policyId ?? '')) {
    throw Error('A private MegaFuel API key and policy UUID are required');
  }
  const payer = address(childZeroAddress);
  const url = new URL('https://open-platform-ap.nodereal.io/' + apiKey + '/megafuel/56');
  const sponsorship = Object.freeze({ provider: 'megafuel', policyBinding: digest(policyId), payer });
  let sequence = 0;
  async function call(method, params) {
    const id = ++sequence;
    try {
      const response = await fetchImpl(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: {
          'Content-Type': 'application/json', 'User-Agent': 'Walwel/1',
          'X-MegaFuel-Policy-Uuid': policyId
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params })
      });
      if (response.ok) {
        const body = await response.json();
        if (body?.jsonrpc === '2.0' && body.id === id && !body.error && Object.hasOwn(body, 'result')) return body.result;
      }
    } catch { /* Do not propagate provider errors that might contain the API key. */ }
    throw fail('BSC_PAYMASTER_UNAVAILABLE', 'BNB fee sponsor is unavailable', 503);
  }
  return {
    sponsorship,
    async nonce(transaction) {
      const result = await call('pm_isSponsorable', [transaction]);
      if (result?.Sponsorable !== true) throw fail('INSUFFICIENT_BALANCE', 'This token transfer is not eligible for BNB fee sponsorship', 409);
      return call('eth_getTransactionCount', [transaction.from, 'pending']);
    },
    async broadcast(raw, intent) {
      if (intent?.provider !== sponsorship.provider || intent.policyBinding !== sponsorship.policyBinding || intent.payer !== payer) {
        throw fail('BSC_PAYMASTER_POLICY_MISMATCH');
      }
      return call('eth_sendRawTransaction', [raw]);
    }
  };
}
