import { address, assetId, ERC20, fail } from './domain.mjs';
import { transaction, emit } from './engine.mjs';
import {createRangeScanner} from './scanner-range.mjs';

export function createEvmScanner({ db, networkId, rpc, startHeight, nativeTraceMode = 'parity' }) {
  if (typeof startHeight !== 'string' || !/^(0|[1-9]\d*)$/.test(startHeight) || !['parity', 'direct-only'].includes(nativeTraceMode)) throw Error('Explicit scanner start height and trace mode required');
  if(nativeTraceMode==='direct-only'&&typeof rpc.scanTransferLogsRange==='function')return createRangeScanner({db,networkId,rpc,startHeight});
  return {
    async run(limit = 10) {
      await rpc.verifyNetworkIdentity();
      const client = await db.connect();
      let locked = false;
      try {
        locked = (await client.query('SELECT pg_try_advisory_lock(hashtext($1)::bigint) AS locked', [networkId + ':scanner'])).rows[0].locked;
        if (!locked) return;
        const accounts = (await client.query("SELECT * FROM evm_accounts WHERE network_id=$1 AND status='active'", [networkId])).rows;
        const byAddress = new Map(accounts.map(row => [row.address, row]));
        const assets = (await client.query('SELECT * FROM evm_assets WHERE network_id=$1 AND enabled=true', [networkId])).rows;
        const tokens = assets.filter(row => row.kind === 'erc20'), native = assets.find(row => row.kind === 'native');
        let cursor = (await client.query('SELECT * FROM evm_scanner_cursor WHERE network_id=$1', [networkId])).rows[0];
        const finalHeight = await rpc.finalizedHeight();
        let height = cursor ? BigInt(cursor.height) + 1n : BigInt(startHeight);
        for (let scanned = 0; height <= finalHeight && scanned < limit; height++, scanned++) {
          const blockTag = '0x' + height.toString(16), block = await rpc.call('eth_getBlockByNumber', [blockTag, true]);
          if (!block || BigInt(block.number) !== height || !/^0x[0-9a-f]{64}$/i.test(block.hash)) throw fail('INVALID_SCANNER_BLOCK');
          if (cursor && block.parentHash?.toLowerCase() !== cursor.block_hash.toLowerCase()) {
            await client.query("UPDATE evm_scanner_cursor SET status='quarantined',last_error='FINALIZED_REORG_DETECTED',updated_at=now() WHERE network_id=$1", [networkId]);
            throw fail('FINALIZED_REORG_DETECTED');
          }
          if (cursor?.status === 'quarantined') throw fail('SCANNER_QUARANTINED');
          const found = [], receipts = new Map();
          async function receipt(hash) {
            if (!receipts.has(hash)) receipts.set(hash, await rpc.receipt(hash));
            const value = receipts.get(hash);
            if (!value || value.blockHash?.toLowerCase() !== block.hash.toLowerCase() || value.transactionHash?.toLowerCase() !== hash.toLowerCase()) throw fail('SCANNER_RECEIPT_MISMATCH');
            return value;
          }
          const add = (to, from, asset, value, hash, eventIndex) => {
            const owned = byAddress.get(to.toLowerCase());
            if (owned && BigInt(value) > 0n) found.push({ owned, from: from.toLowerCase() === '0x0000000000000000000000000000000000000000' ? from.toLowerCase() : address(from), asset, value: BigInt(value).toString(), hash, eventIndex });
          };
          if (native) {
            for (const tx of block.transactions) {
              if (!tx.to || !byAddress.has(tx.to.toLowerCase()) || BigInt(tx.value) === 0n) continue;
              if ((await receipt(tx.hash)).status === '0x1') add(tx.to, tx.from, native, tx.value, tx.hash, 'native:root');
            }
            if (nativeTraceMode === 'parity') {
              const traces = await rpc.call('trace_block', [blockTag]);
              if (!Array.isArray(traces)) throw fail('NATIVE_TRACE_SUPPORT_REQUIRED');
              const failures = traces.filter(trace => trace.error).map(trace => ({ hash: trace.transactionHash, path: trace.traceAddress }));
              for (const trace of traces) {
                if (!trace.transactionHash || !Array.isArray(trace.traceAddress) || !trace.traceAddress.length || trace.error ||
                    failures.some(f => f.hash === trace.transactionHash && Array.isArray(f.path) && f.path.every((part, index) => trace.traceAddress[index] === part))) continue;
                let to, from, value;
                if (trace.type === 'call' && trace.action?.callType === 'call') ({ to, from, value } = trace.action);
                else if (trace.type === 'suicide') { to = trace.action?.refundAddress; from = trace.action?.address; value = trace.action?.balance; }
                if (!to || !value || !byAddress.has(to.toLowerCase())) continue;
                if ((await receipt(trace.transactionHash)).status === '0x1') add(to, from, native, value, trace.transactionHash, 'trace:' + trace.traceAddress.join('.'));
              }
            }
          }
          if (tokens.length && accounts.length) {
            for (let index = 0; index < accounts.length; index += 100) {
              const toTopics = accounts.slice(index, index + 100).map(row => '0x' + row.address.slice(2).padStart(64, '0'));
              const logs = await rpc.call('eth_getLogs', [{ fromBlock: blockTag, toBlock: blockTag, address: tokens.map(row => row.contract_address), topics: [ERC20.getEvent('Transfer').topicHash, null, toTopics] }]);
              if (!Array.isArray(logs)) throw fail('INVALID_TRANSFER_LOGS');
              for (const log of logs) {
                if (log.removed || log.blockHash?.toLowerCase() !== block.hash.toLowerCase()) throw fail('TOKEN_REORG_EVIDENCE');
                const asset = tokens.find(row => row.contract_address === log.address?.toLowerCase());
                if (!asset) throw fail('UNKNOWN_TOKEN_LOG');
                const verifiedReceipt = await receipt(log.transactionHash);
                if (verifiedReceipt.status !== '0x1' || !verifiedReceipt.logs?.some(item => item.logIndex === log.logIndex && item.address?.toLowerCase() === log.address.toLowerCase() && item.data === log.data && JSON.stringify(item.topics) === JSON.stringify(log.topics))) throw fail('UNVERIFIED_TOKEN_LOG');
                const decoded = ERC20.decodeEventLog('Transfer', log.data, log.topics);
                add(decoded.to, decoded.from, asset, decoded.value, log.transactionHash, 'log:' + BigInt(log.logIndex));
              }
            }
          }
          await transaction(db, async tx => {
            for (const event of found) {
              const inserted = await tx.query("INSERT INTO evm_chain_events(network_id,tenant_id,account_id,asset_id,tx_hash,event_index,direction,counterparty,amount_atomic,block_number,block_hash,status) VALUES($1,$2,$3,$4,$5,$6,'deposit',$7,$8,$9,$10,'confirmed') ON CONFLICT DO NOTHING RETURNING tx_hash", [networkId, event.owned.tenant_id, event.owned.id, event.asset.id, event.hash, event.eventIndex, event.from, event.value, height.toString(), block.hash]);
              if (inserted.rows.length) await emit(tx, networkId, event.owned.tenant_id, 'deposit.confirmed', { accountId: event.owned.id, address: event.owned.address, assetId: event.asset.id, amountAtomic: event.value, hash: event.hash, eventIndex: event.eventIndex });
            }
            await tx.query("INSERT INTO evm_scanner_cursor(network_id,height,block_hash) VALUES($1,$2,$3) ON CONFLICT(network_id) DO UPDATE SET height=EXCLUDED.height,block_hash=EXCLUDED.block_hash,updated_at=now()", [networkId, height.toString(), block.hash]);
          });
          cursor = { height: height.toString(), block_hash: block.hash, status: 'running' };
        }
      } finally {
        if (locked) await client.query('SELECT pg_advisory_unlock(hashtext($1)::bigint)', [networkId + ':scanner']).catch(() => {});
        client.release();
      }
    }
  };
}
