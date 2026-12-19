import {createTronReader} from './rpc.mjs';
import {GENESIS} from './transactions.mjs';
// Official Tether TRON contract: https://tether.to/en/supported-protocols/
const usdt='TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const reader=createTronReader({url:'https://api.trongrid.io/',genesisBlockId:GENESIS});
await reader.verifyNetworkIdentity();
const height=await reader.finalizedHeight();
const prices=await reader.resourcePrices();
if(await reader.tokenDecimals(usdt)!==6)throw Error('Official USDT decimals do not match');
console.log(JSON.stringify({networkId:'tron-mainnet',genesisVerified:true,solidifiedHeight:height,resourcePrices:prices,usdtContract:usdt,usdtDecimals:6,executionEnabled:false,noPaymentSent:true}));
