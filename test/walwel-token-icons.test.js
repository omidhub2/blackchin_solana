import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {assetIconSource} from '../apps/walwel/app/token-icons.ts';
import {tokenIconCatalog} from '../apps/walwel/shared/token-icon-catalog.mjs';
import {ETHEREUM_TOKENS} from '../services/evm/ethereum-token-catalog.mjs';
import {POLYGON_TOKENS} from '../services/evm/polygon-token-catalog.mjs';
import {TRON_TOKENS} from '../services/tron/token-catalog.mjs';

test('all registered Ethereum, Polygon and TRON catalog tokens resolve to local logo files',async()=>{
 for(const [network,rows]of [['ethereum-mainnet',ETHEREUM_TOKENS],['polygon-mainnet',POLYGON_TOKENS],['tron-mainnet',TRON_TOKENS]]){
  assert.equal(rows.length,20);
  for(const row of rows){const path=assetIconSource(network,{kind:'token',contract:row.contract});assert.ok(path,row.symbol);assert.equal(path,tokenIconCatalog[network][row.contract]);}
 }
 let count=0;
 for(const [network,rows]of Object.entries(tokenIconCatalog))for(const [contract,path]of Object.entries(rows)){
  assert.equal(assetIconSource(network,{kind:'token',contract}),path);assert.match(path,/^\/networks\/tokens\/[a-z]+\/[A-Za-z0-9_]+\.(png|jpg|webp)$/);
  const data=await readFile(new URL('../apps/walwel/public'+path,import.meta.url));assert.ok(data.length>100&&data.length<=1000000);
  if(path.endsWith('.png'))assert.equal(data.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  else if(path.endsWith('.jpg'))assert.equal(data.subarray(0,3).toString('hex'),'ffd8ff');
  else {assert.equal(data.toString('ascii',0,4),'RIFF');assert.equal(data.toString('ascii',8,12),'WEBP');}
  count++;
 }
 assert.equal(count,82);
});

test('TON friendly/raw identities and EVM casing resolve without symbol-based or cross-network fallback',()=>{
 const raw='0:b113a994b5024a16719f69139328eb759596c38a25f59028b146fecdc3621dfe';
 const friendly='EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs';
 assert.ok(assetIconSource('ton-mainnet',{kind:'jetton',contract:raw}));
 assert.equal(assetIconSource('ton-mainnet',{kind:'jetton',contract:friendly}),assetIconSource('ton-mainnet',{kind:'jetton',contract:raw}));
 const eth=ETHEREUM_TOKENS[0].contract;
 assert.equal(assetIconSource('ethereum-mainnet',{kind:'erc20',contract:'0x'+eth.slice(2).toUpperCase()}),tokenIconCatalog['ethereum-mainnet'][eth]);
 for(const network of Object.keys(tokenIconCatalog)){
  assert.equal(assetIconSource(network,{kind:'native',contract:null}),'/networks/'+network+'.png');
  assert.equal(assetIconSource(network,{kind:'token',contract:'fake-USDT',symbol:'USDT'}),null);
 }
 assert.equal(assetIconSource('polygon-mainnet',{kind:'erc20',contract:eth}),null);
 const sol=Object.keys(tokenIconCatalog['solana-mainnet'])[0];
 assert.equal(assetIconSource('solana-mainnet',{kind:'spl',contract:sol.toLowerCase()}),null);
});

test('download provenance matches every additional local logo byte-for-byte',async()=>{
 const rows=JSON.parse(await readFile(new URL('../docs/walwel-token-logo-sources.json',import.meta.url),'utf8'));assert.equal(rows.length,62);
 for(const row of rows){const data=await readFile(new URL('../apps/walwel/public'+row.path,import.meta.url));assert.equal(createHash('sha256').update(data).digest('hex'),row.sha256);assert.match(row.source,/^https:\/\//);}
});
