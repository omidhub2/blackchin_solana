// Presentation and route selection only. This never grants execution capability.
import {normalizeTonAddress} from '../../../src/core/networks/ton-address.js';
export const isTon=(id:string)=>id==='ton-mainnet';
export const isTron=(id:string)=>id==='tron-mainnet';
export const networkApi=(id:string,review=false)=>`/${isTon(id)?'ton':isTron(id)?'tron':'evm'}${review?'-review':''}/${id}`;
export const nativeDecimals=(id:string)=>isTon(id)?9:isTron(id)?6:18;
export const accountPath=(id:string,index:string)=>isTon(id)?`m/44'/607'/0'/0'/${index}'`:`m/44'/${isTron(id)?195:60}'/0'/0/${index}`;
export const addressPattern=(id:string)=>isTon(id)?'(?:0:[a-fA-F0-9]{64}|[A-Za-z0-9_+/\\-]{48})':isTron(id)?'T[1-9A-HJ-NP-Za-km-z]{33}':'0x[a-fA-F0-9]{40}';
export const addressShape=(id:string,value:string)=>{if(isTon(id)){try{normalizeTonAddress(value);return true;}catch{return false;}}return new RegExp('^'+addressPattern(id)+'$').test(value);};
export const sameAddress=(id:string,left:string,right:string)=>{if(isTon(id)){try{return normalizeTonAddress(left)===normalizeTonAddress(right);}catch{return false;}}return isTron(id)?left===right:left.toLowerCase()===right.toLowerCase();};
export const transactionShape=(id:string,value:string)=>isTon(id)||isTron(id)?/^[a-f0-9]{64}$/i.test(value):/^0x[a-f0-9]{64}$/i.test(value);
export function transactionUrl(id:string,hash:string){
 if(!transactionShape(id,hash))return null;
 if(isTon(id))return 'https://tonviewer.com/transaction/'+hash;
 if(isTron(id))return 'https://tronscan.org/#/transaction/'+hash;
 const base:Record<string,string>={'polygon-mainnet':'https://polygonscan.com','bsc-mainnet':'https://bscscan.com','ethereum-mainnet':'https://etherscan.io'};
 return base[id]?base[id]+'/tx/'+hash:null;
}
