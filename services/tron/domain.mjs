import {TronWeb} from 'tronweb';
import {parseAtomic,formatAtomic} from '../../src/core/networks/amounts.js';
import {protocolError} from '../../src/core/networks/canonical.js';
export {digest,canonical} from '../../src/core/networks/canonical.js';
export {randomUUID} from 'node:crypto';
export {assertSignedIntent} from './transactions.mjs';
export {parseAtomic,formatAtomic};
export const TRON=Object.freeze({id:'tron-mainnet',family:'tron',symbol:'TRX',decimals:6,coinType:195,tokenStandard:'TRC20'});
export const fail=protocolError;
export function id(value){if(typeof value!=='string'||!/^[A-Za-z0-9._:-]{1,128}$/.test(value))throw fail('INVALID_IDENTIFIER');return value;}
export function amount(value){sun(value);if(BigInt(value)<=0n||BigInt(value)>=2n**256n)throw fail('INVALID_ATOMIC_AMOUNT');return value;}
export function network(value){if(value!==TRON.id)throw fail('TRON_NETWORK_REQUIRED');return {...TRON,chainId:'tron-mainnet',genesisBlockId:'00000000000000001ebf88508a03865c71d452e25f4d51194196a1d22b6653dc'};}
export function address(value){
 if(typeof value!=='string'||!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(value)||!TronWeb.isAddress(value))throw fail('INVALID_TRON_ADDRESS');
 return value;
}
export function hexAddress(value){return TronWeb.address.toHex(address(value)).toLowerCase();}
export function assetId(networkOrContract=null,contract=null){if(networkOrContract!==TRON.id)contract=networkOrContract;return TRON.id+(contract?':trc20:'+address(contract):':native');}
export function derivationPath(index){if(!Number.isSafeInteger(index)||index<0||index>=2147483648)throw fail('INVALID_ACCOUNT_INDEX');return "m/44'/195'/0'/0/"+index;}
export function sun(value){if(typeof value==='number'){if(!Number.isSafeInteger(value)||value<0)throw fail('UNSAFE_TRON_INTEGER');return String(value);}if(typeof value!=='string'||! /^(0|[1-9]\d{0,77})$/.test(value))throw fail('INVALID_TRON_INTEGER');return value;}
export function transactionId(value){if(typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value))throw fail('INVALID_TRON_TRANSACTION_ID');return value;}
