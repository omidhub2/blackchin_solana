import {TronWeb} from 'tronweb';
import {parseAtomic,formatAtomic} from '../../src/core/networks/amounts.js';
export {parseAtomic,formatAtomic};
export const TRON=Object.freeze({id:'tron-mainnet',family:'tron',symbol:'TRX',decimals:6,coinType:195,tokenStandard:'TRC20'});
export function fail(code){return Object.assign(new Error(code),{code});}
export function address(value){
 if(typeof value!=='string'||!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(value)||!TronWeb.isAddress(value))throw fail('INVALID_TRON_ADDRESS');
 return value;
}
export function hexAddress(value){return TronWeb.address.toHex(address(value)).toLowerCase();}
export function assetId(contract=null){return TRON.id+(contract?':trc20:'+address(contract):':native');}
export function derivationPath(index){if(!Number.isSafeInteger(index)||index<0||index>=2147483648)throw fail('INVALID_ACCOUNT_INDEX');return "m/44'/195'/0'/0/"+index;}
export function sun(value){if(typeof value==='number'){if(!Number.isSafeInteger(value)||value<0)throw fail('UNSAFE_TRON_INTEGER');return String(value);}if(typeof value!=='string'||! /^(0|[1-9]\d{0,77})$/.test(value))throw fail('INVALID_TRON_INTEGER');return value;}
export function transactionId(value){if(typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value))throw fail('INVALID_TRON_TRANSACTION_ID');return value;}
