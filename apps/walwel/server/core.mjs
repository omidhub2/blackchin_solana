import { PublicKey } from '@solana/web3.js';
import { fail } from './auth.mjs';
export const solana = { id: 'solana', name: 'Solana', symbol: 'SOL', decimals: 9,
    validateAddress(value) { try {
        const key = new PublicKey(value);
        return key.toBase58() === value && !key.equals(PublicKey.default);
    }
    catch {
        return false;
    } },
    lamports(value) { if (typeof value !== 'string' || !/^(?:0|[1-9]\d*)(?:\.\d{1,9})?$/.test(value))
        throw fail('Enter a plain SOL amount with up to 9 decimal places.'); const [whole, fraction = ''] = value.split('.'); const number = BigInt(whole) * 1000000000n + BigInt(fraction.padEnd(9, '0')); if (number <= 0n || number > BigInt(Number.MAX_SAFE_INTEGER))
        throw fail('Amount is outside the supported range.'); return number.toString(); }
};
// Every future chain implements this adapter contract; account and recovery
// identities remain chain-independent. Unsupported chains cannot execute.
export function createCoreClient({ baseUrl, apiKey, fetchImpl = fetch }) {
    if (!/^http:\/\/127\.0\.0\.1:\d+\/api\/v1\/tenant$/.test(baseUrl) || typeof apiKey !== 'string' || apiKey.length < 20)
        throw new Error('Dedicated private core endpoint and tenant key required');
    return { async request(method, path, { body, proof, idempotencyKey, timeoutMs = 35000 } = {}) {
            if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 35000)
                throw new Error('Invalid core request timeout');
            let response;
            try {
                response = await fetchImpl(baseUrl + path, { method, headers: { 'X-API-Key': apiKey, 'Accept': 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(proof ? { 'X-Walwel-Proof': proof } : {}), ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
            }
            catch {
                throw fail('The core response is uncertain. Check this request before trying another transfer.', 'CORE_OUTCOME_UNKNOWN', 503);
            }
            let data;
            try {
                data = await response.json();
            }
            catch {
                throw fail('The core returned an unreadable result.', 'CORE_OUTCOME_UNKNOWN', 503);
            }
            if (!response.ok) {
                const code = typeof data.error === 'string' && /^[A-Z_]{1,80}$/.test(data.error) ? data.error : 'CORE_ERROR';
                if(code==='RECIPIENT_INITIAL_FUNDING_REQUIRED'&&typeof data.details?.minimumTransferSol==='string'&&/^\d+(?:\.\d{1,9})?$/.test(data.details.minimumTransferSol))
                    throw fail(`This recipient needs an initial transfer of at least ${data.details.minimumTransferSol} SOL.`,code,400);
                throw fail(response.status >= 500 ? 'The wallet engine could not complete this request.' : 'The wallet engine rejected this request.', code, response.status);
            }
            return data;
        } };
}
