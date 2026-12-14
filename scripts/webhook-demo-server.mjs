import { createDemoReceiptStore, createWebhookDemoReceiver } from '../src/infrastructure/webhooks/demo-receiver.js';
const store = await createDemoReceiptStore('/var/lib/blackchin-webhook-demo/receipts.jsonl');
const server = createWebhookDemoReceiver({ secret: process.env.DEMO_WEBHOOK_SECRET, readToken: process.env.DEMO_READ_TOKEN, store });
server.listen(3044, '127.0.0.1');
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.close());
