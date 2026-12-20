import { readFileSync, statSync } from 'node:fs';
import { createBridgeCodec } from '../../../services/evm/security.mjs';
import { AppError } from '../../core/errors.js';

const IDS = new Set(['ethereum-mainnet','bsc-mainnet','polygon-mainnet']);
export function evmBridgeCatalog() {
  if (!process.env.EVM_BRIDGE_CONFIG_FILE) return [];
  const stat=statSync(process.env.EVM_BRIDGE_CONFIG_FILE);
  if(!stat.isFile()||stat.size>65536||(process.platform!=='win32'&&(stat.mode&0o007)))throw Error('Restricted EVM bridge configuration required');
  let config;try{config=JSON.parse(readFileSync(process.env.EVM_BRIDGE_CONFIG_FILE,'utf8'));}catch{throw Error('Invalid protected EVM bridge configuration');}
  if(!Array.isArray(config.networks)||config.networks.some(item=>!IDS.has(item.networkId))||new Set(config.networks.map(item=>item.networkId)).size!==config.networks.length)throw Error('Invalid EVM bridge catalog');
  return config.networks;
}
export async function evmBridge(networkId,actor,operation,input={}) {
  const config=evmBridgeCatalog().find(item=>item.networkId===networkId);
  if(!config)throw new AppError('This EVM network has not been configured. Solana remains available.',503,'EVM_NETWORK_NOT_CONFIGURED');
  const url=new URL(config.url);
  if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||url.pathname!=='/'||url.username||url.password||url.search||url.hash)throw Error('Exact EVM loopback origin required');
  const stat=statSync(config.keyFile);
  if(!stat.isFile()||stat.size>512||(process.platform!=='win32'&&(stat.mode&0o007)))throw Error('Restricted EVM bridge key required');
  const codec=createBridgeCodec(readFileSync(config.keyFile,'utf8').trim(),'business',networkId),body={operation,input};
  let response;
  try {response=await fetch(new URL('/execute',url),{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),headers:{'Content-Type':'application/json','X-EVM-Proof':codec.issue(actor,'POST','/execute',body)},body:JSON.stringify(body)});}
  catch {throw new AppError('The selected network service is unavailable',503,'EVM_SERVICE_UNAVAILABLE');}
  let result;try{result=await response.json();}catch{throw new AppError('EVM service response unavailable',503,'EVM_SERVICE_UNAVAILABLE');}
  if(!response.ok)throw new AppError(result.message??'EVM operation failed',response.status,result.error??'EVM_OPERATION_FAILED');
  return result;
}

export function registerEvmAuthorization(app) {
  app.post('/api/v1/internal/evm/:networkId/authorize',async request=>{
    const config=evmBridgeCatalog().find(row=>row.networkId===request.params.networkId);
    if(!config?.authorizationKeyFile)throw new AppError('EVM authorization unavailable',503,'EVM_AUTHORIZATION_UNAVAILABLE');
    const stat=statSync(config.authorizationKeyFile);
    if(!stat.isFile()||stat.size>512||(process.platform!=='win32'&&(stat.mode&0o007)))throw Error('Restricted EVM authorization key required');
    const codec=createBridgeCodec(readFileSync(config.authorizationKeyFile,'utf8').trim(),'authorization',config.networkId);
    // Read-only freshness check: replaying a proof never authorizes or signs a transfer.
    await codec.verify(request.headers['x-evm-proof'],request.method,request.url,request.body,async()=>{});
    const {requester,tenantId,operation}=request.body??{},db=app.services?.deps?.db;
    if(!db||!requester||!['create','derive','sign'].includes(operation))return {allowed:false};
    const tenant=(await db.query("SELECT id,metadata FROM tenants WHERE id=$1 AND status='active'",[tenantId])).rows;
    if(!tenant.length||(requester.purpose==='walwel'&&tenant[0].metadata?.application!=='walwel'))return {allowed:false};
    if(requester.kind==='tenant') {
      if(String(requester.tenantId)!==String(tenantId))return {allowed:false};
      const row=(await db.query("SELECT id FROM tenant_api_credentials WHERE id=$1 AND tenant_id=$2 AND status='active' AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>now()) AND $3=ANY(scopes)",[requester.credentialId,tenantId,operation==='sign'?'withdrawals:submit':'wallets:write'])).rows;
      return {allowed:row.length===1};
    }
    if(requester.kind==='dashboard')return {allowed:(await db.query("SELECT id FROM dashboard_users WHERE id=$1 AND status='active' AND role IN('admin','operator')",[requester.userId])).rows.length===1};
    return {allowed:false};
  });
}
