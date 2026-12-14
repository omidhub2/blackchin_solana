import { readFile } from 'node:fs/promises';
import { serviceUnavailable } from '../../core/errors.js';

export async function readDemoReceipts(env = process.env) {
  try {
    if (env.WEBHOOK_DEMO_READ_URL !== 'http://127.0.0.1:3044/receipts' ||
        env.WEBHOOK_DEMO_READ_TOKEN_FILE !== '/etc/blackchin-webhook-demo/read-token') throw new Error();
    const token = (await readFile(env.WEBHOOK_DEMO_READ_TOKEN_FILE, 'utf8')).trim();
    if (!/^[a-f0-9]{64}$/.test(token)) throw new Error();
    const response = await fetch(env.WEBHOOK_DEMO_READ_URL, { headers: { Authorization: 'Bearer ' + token },
      redirect: 'error', signal: AbortSignal.timeout(3000) });
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (!Array.isArray(data.items)) throw new Error();
    return { items: data.items.slice(0, 50), receiverUrl: 'https://91.239.211.189/webhooks/demo/withdrawals' };
  } catch { throw serviceUnavailable('Webhook demo receiver is not available.', 'WEBHOOK_DEMO_UNAVAILABLE'); }
}
