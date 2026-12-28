import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createWalwelWallets} from '../apps/walwel/server/wallets.mjs';

for (const networkId of ['solana-mainnet','bsc-mainnet','ethereum-mainnet','polygon-mainnet','ton-mainnet','tron-mainnet']) {
  test(networkId+' execution stop prevents previously prepared transfers from reaching MFA or dispatch', async () => {
    const user={id:randomUUID()}, id=randomUUID();
    const action={id,kind:'send',state:'prepared',request:networkId==='solana-mainnet'?{}:{networkId}};
    const db={async query(sql,args){
      assert.match(sql,/FROM walwel_actions/);
      assert.deepEqual(args,[id,user.id]);
      return {rows:[action]};
    }};
    const wallets=createWalwelWallets({db,network:'mainnet-beta',multiNetworkEnabled:true,executionEnabled:false});
    await assert.rejects(wallets.confirm(user,id,'000000',networkId),{code:'EXECUTION_DISABLED'});
  });
}
