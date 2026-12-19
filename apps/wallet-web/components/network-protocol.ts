// Presentation and route selection only. This never grants execution capability.
export const isTron=(id:string)=>id==='tron-mainnet';
export const networkApi=(id:string,review=false)=>`/${isTron(id)?'tron':'evm'}${review?'-review':''}/${id}`;
export const nativeDecimals=(id:string)=>isTron(id)?6:18;
export const accountPath=(id:string,index:string)=>`m/44'/${isTron(id)?195:60}'/0'/0/${index}`;
export const addressPattern=(id:string)=>isTron(id)?'T[1-9A-HJ-NP-Za-km-z]{33}':'0x[a-fA-F0-9]{40}';
export const addressShape=(id:string,value:string)=>new RegExp('^'+addressPattern(id)+'$').test(value);
export const sameAddress=(id:string,left:string,right:string)=>isTron(id)?left===right:left.toLowerCase()===right.toLowerCase();
export const transactionShape=(id:string,value:string)=>isTron(id)?/^[a-f0-9]{64}$/i.test(value):/^0x[a-f0-9]{64}$/i.test(value);
export function transactionUrl(id:string,hash:string){
 if(!transactionShape(id,hash))return null;
 if(isTron(id))return 'https://tronscan.org/#/transaction/'+hash;
 const base:Record<string,string>={'bsc-mainnet':'https://bscscan.com','bsc-testnet':'https://testnet.bscscan.com','ethereum-mainnet':'https://etherscan.io','ethereum-sepolia':'https://sepolia.etherscan.io'};
 return base[id]?base[id]+'/tx/'+hash:null;
}
