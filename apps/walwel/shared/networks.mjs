export const walletNetworks = Object.freeze([
  {id:'solana-mainnet',name:'Solana',symbol:'SOL',family:'solana',decimals:9,chainId:null,explorer:'https://explorer.solana.com'},
  {id:'bsc-mainnet',name:'BNB Smart Chain',symbol:'BNB',family:'evm',decimals:18,chainId:'56',explorer:'https://bscscan.com'},
  {id:'ethereum-mainnet',name:'Ethereum',symbol:'ETH',family:'evm',decimals:18,chainId:'1',explorer:'https://etherscan.io'},
  {id:'tron-mainnet',name:'TRON',symbol:'TRX',family:'tron',decimals:6,chainId:'tron-mainnet',explorer:'https://tronscan.org/#'},
  {id:'polygon-mainnet',name:'Polygon',symbol:'POL',family:'evm',decimals:18,chainId:'137',explorer:'https://polygonscan.com'},
  {id:'ton-mainnet',name:'TON',symbol:'GRAM',family:'ton',decimals:9,chainId:'-239',explorer:'https://tonviewer.com'}
].map(row=>Object.freeze(row)));

export function transactionLink(networkId, hash) {
  if(typeof hash!=='string')return null;
  const n=walletNetworks.find(row=>row.id===networkId);if(!n)return null;
  if(n.family==='solana')return /^[1-9A-HJ-NP-Za-km-z]{64,100}$/.test(hash)?n.explorer+'/tx/'+hash:null;
  if(n.family==='tron')return /^[a-f0-9]{64}$/i.test(hash)?n.explorer+'/transaction/'+hash:null;
  if(n.family==='ton')return /^[a-f0-9]{64}$/i.test(hash)?n.explorer+'/transaction/'+hash:null;
  return /^0x[a-f0-9]{64}$/i.test(hash)?n.explorer+'/tx/'+hash:null;
}
