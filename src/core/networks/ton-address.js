import {Address} from '@ton/core/dist/address/Address.js';
import {Buffer} from 'buffer';
// TON's maintained address codec uses Buffer, including in browser bundles.
if(typeof globalThis.Buffer==='undefined')globalThis.Buffer=Buffer;
export function normalizeTonAddress(value){
  if(typeof value!=='string'||value.length>128)throw Error('Invalid TON address');
  const parsed=Address.isRaw(value)?Address.parseRaw(value):Address.parseFriendly(value),result=parsed.address??parsed;
  if(parsed.isTestOnly||result.workChain!==0||result.hash.equals(Buffer.alloc(32)))throw Error('TON Mainnet address required');
  return result.toRawString();
}
export function friendlyTonAddress(value){return Address.parseRaw(normalizeTonAddress(value)).toString({bounceable:false,testOnly:false,urlSafe:true});}
