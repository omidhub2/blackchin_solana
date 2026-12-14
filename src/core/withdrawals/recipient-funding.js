import { badRequest, serviceUnavailable } from '../errors.js';

// Product funding floor for native SOL accounts, not the network's rent rate.
export const MINIMUM_RECIPIENT_BALANCE_LAMPORTS = 1_000_000n;

function sol(lamports) {
  const whole = lamports / 1_000_000_000n;
  const fraction = String(lamports % 1_000_000_000n).padStart(9, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : String(whole);
}

/** Read-only check. Never signs, queues an approval or creates a reservation. */
export async function assertRecipientFunding({ rpc, network, toPublicKey, amountLamports }) {
  let balance;
  try {
    if (typeof rpc?.getBalance !== 'function') throw new Error('Balance RPC required');
    const result = await rpc.getBalance(toPublicKey, 'confirmed');
    const value = typeof result === 'number' ? result : result?.lamports;
    if (result?.network !== undefined && result.network !== network) throw new Error('Network mismatch');
    if ((typeof value === 'number' && !Number.isSafeInteger(value)) ||
        !/^(0|[1-9][0-9]*)$/.test(String(value))) throw new Error('Invalid balance');
    balance = BigInt(value);
  } catch {
    throw serviceUnavailable('Unable to verify recipient balance. No new approval or transfer was submitted.',
      'RECIPIENT_BALANCE_UNAVAILABLE');
  }
  const shortfall = balance >= MINIMUM_RECIPIENT_BALANCE_LAMPORTS
    ? 0n : MINIMUM_RECIPIENT_BALANCE_LAMPORTS - balance;
  const details = {
    destinationPublicKey: toPublicKey,
    recipientBalanceLamports: String(balance), recipientBalanceSol: sol(balance),
    minimumRecipientBalanceLamports: String(MINIMUM_RECIPIENT_BALANCE_LAMPORTS),
    minimumRecipientBalanceSol: '0.001',
    minimumTransferLamports: String(shortfall), minimumTransferSol: sol(shortfall)
  };
  if (BigInt(amountLamports) < shortfall) {
    throw badRequest(`Recipient must hold at least 0.001 SOL after initial funding. Minimum transfer to this recipient is ${sol(shortfall)} SOL.`,
      'RECIPIENT_INITIAL_FUNDING_REQUIRED', details);
  }
  return details;
}
