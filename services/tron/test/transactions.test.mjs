import test from 'node:test';
import assert from 'node:assert/strict';
import {TronWeb} from 'tronweb';
import {GENESIS,buildTransfer,validateTransaction,signTransfer,feeBudget} from '../transactions.mjs';
const now=1800000000000,key='1'.repeat(64),from=TronWeb.address.fromPrivateKey(key),to=TronWeb.address.fromPrivateKey('2'.repeat(64)),token=TronWeb.address.fromPrivateKey('3'.repeat(64));
const block={blockID:'0000000000000064'+'a'.repeat(48),block_header:{raw_data:{number:100,timestamp:now-3000}}};
for(const kind of ['native','trc20'])test(kind+': official SDK signs exactly one approved transfer and rejects changed destination, amount and serialized bytes',async()=>{
 const asset={kind,contract_address:token},amountAtomic='1000000';
 const tx=buildTransfer({from,to,asset,amountAtomic,block,expiresAt:now+900000,feeLimitSun:'10000000',now});
 const context={networkId:'tron-mainnet',genesisBlockId:GENESIS,from,to,asset,amountAtomic,maxFeeSun:'20000000',energyFeeLimitSun:'10000000',transactionExpiresAt:now+900000,txId:tx.txID};
 assert.equal(validateTransaction(tx,context,{now}),tx);
 const signed=await signTransfer(tx,context,key,{now});assert.equal(signed.txID,tx.txID);assert.equal(signed.signature.length,1);
 assert.throws(()=>validateTransaction(signed,{...context,to:token},{now,signed:true}),{code:'TRON_INTENT_MISMATCH'});
 assert.throws(()=>validateTransaction(signed,{...context,amountAtomic:'2000000'},{now,signed:true}),{code:'TRON_INTENT_MISMATCH'});
 assert.throws(()=>validateTransaction({...tx,raw_data_hex:'00'},context,{now}),{code:'TRON_SERIALIZATION_MISMATCH'});
 const permission=structuredClone(tx);permission.raw_data.contract[0].Permission_id=2;assert.throws(()=>validateTransaction(permission,context,{now}),{code:'TRON_INTENT_MISMATCH'});
 assert.throws(()=>validateTransaction(signed,context,{now:now+900000,signed:true}),{code:'TRON_TRANSACTION_EXPIRED'});
});
test('resource budget includes bandwidth, energy margin and new-account costs, enforcing the TRX ceiling before signing',()=>{
 const tx=buildTransfer({from,to,asset:{kind:'native'},amountAtomic:'1',block,expiresAt:now+60000,now});
 const prices={getTransactionFee:'1000',getEnergyFee:'100',getCreateAccountFee:'100000',getCreateNewAccountFeeInSystemContract:'1000000'};
 const budget=feeBudget({tx,energyRequired:'100',prices,recipientActivated:false,maxFeeSun:'10000000'});
 assert.equal(budget.energyFeeSun,'12000');assert.equal(budget.activationFeeSun,'1100000');assert.ok(BigInt(budget.maxFeeSun)>1100000n);
 assert.throws(()=>feeBudget({tx,energyRequired:'100',prices,recipientActivated:false,maxFeeSun:'1000'}),{code:'TRON_FEE_CEILING_EXCEEDED'});
});
