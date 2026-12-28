import test from 'node:test';
import assert from 'node:assert/strict';
import { Transaction, Wallet, keccak256 } from 'ethers';
import { createEvmRpc } from '../rpc.mjs';
import { createEvmEngine } from '../engine.mjs';
import { ERC20, assertSignedIntent } from '../domain.mjs';

test('only an underfunded Child can sweep to its own Child 0 through the configured BSC sponsor', async () => {
  const wallet = Wallet.createRandom();
  const from = wallet.address.toLowerCase(), payer = '0x' + '22'.repeat(20);
  const contract = '0x' + '33'.repeat(20), genesis = '0x' + '44'.repeat(32);
  const policyId = 'c0d421aa-1023-49ac-b011-320a10012211';
  const asset = { id: 'bsc-mainnet:erc20:' + contract, kind: 'erc20', contract_address: contract, decimals: 18, code_hash: keccak256('0x1234') };
  let nativeBalance = '0x0', sameRoot = true, accountIndex = 1, allow = true, sponsoredCalls = 0, submissions = 0;
  const rpc = createEvmRpc({
    networkId: 'bsc-mainnet', url: 'https://rpc.example/', expectedGenesisHash: genesis,
    bscFeeSponsorship: { apiKey: 'fixture-key-unused-in-production', policyId, childZeroAddress: payer },
    fetchImpl: async (target, options) => {
      const { id, method, params } = JSON.parse(options.body);
      const sponsored = target.hostname === 'open-platform-ap.nodereal.io';
      if (sponsored) {
        sponsoredCalls++;
        assert.equal(options.headers['X-MegaFuel-Policy-Uuid'], policyId);
      }
      let result;
      switch (method) {
        case 'eth_chainId': result = '0x38'; break;
        case 'eth_getBlockByNumber': result = { hash: genesis }; break;
        case 'eth_getCode': result = '0x1234'; break;
        case 'eth_call': {
          const method = ERC20.getFunction(params[0].data.slice(0, 10)).name;
          result = ERC20.encodeFunctionResult(method, [method === 'decimals' ? 18n : 10n ** 18n]);
          break;
        }
        case 'eth_estimateGas': result = '0xc350'; break;
        case 'eth_gasPrice': result = '0x1'; break;
        case 'eth_getBalance': result = nativeBalance; break;
        case 'eth_getTransactionCount': result = sponsored ? '0x2' : '0x0'; break;
        case 'pm_isSponsorable':
          assert.ok(sponsored);
          assert.equal(params[0].from, from);
          assert.equal(ERC20.decodeFunctionData('transfer', params[0].data)[0].toLowerCase(), payer);
          result = { Sponsorable: allow };
          break;
        case 'eth_sendRawTransaction':
          assert.ok(sponsored);
          submissions++;
          result = Transaction.from(params[0]).hash;
          break;
        default: assert.fail(method);
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }));
    }
  });
  const db = { async query(sql, params) {
    if (sql.includes('evm_assets')) return { rows: [asset] };
    if (sql.includes('account_index=0') && sql.includes('SELECT address')) {
      assert.deepEqual(params, ['bsc-mainnet','2','root-a']);
      return {rows: sameRoot ? [{address:payer}] : []};
    }
    if (sql.includes('account_index=0')) {
      assert.deepEqual(params, ['bsc-mainnet', '2', 'root-a', payer]);
      return { rows: sameRoot ? [{ id: 'child0' }] : [] };
    }
    return { rows: [{ address: from, root_id: 'root-a', account_index: accountIndex, status: 'active', root_status: 'active' }] };
  } };
  const engine = createEvmEngine({ db, networkId: 'bsc-mainnet', rpc });
  const estimate = (to = payer) => engine.estimate('2', { assetId: asset.id, accountId: 'child', to, amount: '1' });
  assert.equal((await estimate()).feePayer, payer);
  const tx = await rpc.estimate({ from, to: payer, asset, amountAtomic: (10n ** 18n).toString(), sponsorEligible: true });
  assert.equal(tx.nonce, 2);
  const context = { ...tx, asset, to: payer, from, accountIndex: 1, chainId: '56', networkId: 'bsc-mainnet' };
  const signed = await wallet.signTransaction(assertSignedIntent(tx.unsigned, context));
  assert.throws(() => assertSignedIntent(signed, { ...context, accountIndex: 0 }));
  assert.throws(() => assertSignedIntent(signed, { ...context, sponsorship: undefined }));
  await assert.rejects(rpc.broadcast(signed), { code: 'BSC_PAYMASTER_POLICY_MISMATCH' });
  await rpc.broadcast(signed, tx.sponsorship);
  assert.equal(submissions, 1);
  allow = false;
  await assert.rejects(estimate(), { code: 'INSUFFICIENT_BALANCE' });
  const before = sponsoredCalls;
  await assert.rejects(estimate(contract), { code: 'CHILD_DESTINATION_RESTRICTED' });
  sameRoot = false;
  await assert.rejects(estimate(), { code: 'CHILD_DESTINATION_RESTRICTED' });
  sameRoot = true;
  accountIndex = 0;
  await assert.rejects(estimate(), { code: 'INSUFFICIENT_BALANCE' });
  accountIndex = 1;
  nativeBalance = '0xf4240';
  const normal = await estimate();
  assert.equal(normal.feeSponsored, undefined);
  assert.equal(Transaction.from(normal.unsigned).gasPrice, 1n);
  assert.equal(sponsoredCalls, before);
});
