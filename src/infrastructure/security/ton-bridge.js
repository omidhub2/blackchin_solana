import { readFileSync, statSync } from 'node:fs';
import { createBridgeCodec } from '../../../services/tron/security.mjs';
import { AppError } from '../../core/errors.js';

const IDS = new Set(['ton-mainnet']);
export function tonBridgeCatalog() {
  if (!process.env.TON_BRIDGE_CONFIG_FILE) return [];
  const stat=statSync(process.env.TON_BRIDGE_CONFIG_FILE);
  if(!stat.isFile()||stat.size>65536||(process.platform!=='win32'&&(stat.mode&0o007)))throw Error('Restricted TON bridge configuration required');
  let config;try{config=JSON.parse(readFileSync(process.env.TON_BRIDGE_CONFIG_FILE,'utf8'));}catch{throw Error('Invalid protected TON bridge configuration');}
  if(!Array.isArray(config.networks)||config.networks.some(item=>!IDS.has(item.networkId))||new Set(config.networks.map(item=>item.networkId)).size!==config.networks.length)throw Error('Invalid TON bridge catalog');
  return config.networks;
}
export async function tonBridge(networkId,actor,operation,input={}) {
  const config=tonBridgeCatalog().find(item=>item.networkId===networkId);
  if(!config)throw new AppError('This TON network has not been configured. Solana remains available.',503,'TON_NETWORK_NOT_CONFIGURED');
  const url=new URL(config.url);
  if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||url.pathname!=='/'||url.username||url.password||url.search||url.hash)throw Error('Exact TON loopback origin required');
  const stat=statSync(config.keyFile);
  if(!stat.isFile()||stat.size>512||(process.platform!=='win32'&&(stat.mode&0o007)))throw Error('Restricted TON bridge key required');
  const codec=createBridgeCodec(readFileSync(config.keyFile,'utf8').trim(),'ton:business',networkId),body={operation,input};
  let response;
  try {response=await fetch(new URL('/execute',url),{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),headers:{'Content-Type':'application/json','X-TON-Proof':codec.issue(actor,'POST','/execute',body)},body:JSON.stringify(body)});}
  catch {throw new AppError('The selected network service is unavailable',503,'TON_SERVICE_UNAVAILABLE');}
  let result;try{result=await response.json();}catch{throw new AppError('TON service response unavailable',503,'TON_SERVICE_UNAVAILABLE');}
  if(!response.ok)throw new AppError(result.message??'TON operation failed',response.status,result.error??'TON_OPERATION_FAILED');
  return result;
}

export function registerTonAuthorization(app) {
  app.post('/api/v1/internal/ton/:networkId/authorize',async request=>{
    const config=tonBridgeCatalog().find(row=>row.networkId===request.params.networkId);
    if(!config?.authorizationKeyFile)throw new AppError('TON authorization unavailable',503,'TON_AUTHORIZATION_UNAVAILABLE');
    const stat=statSync(config.authorizationKeyFile);
    if(!stat.isFile()||stat.size>512||(process.platform!=='win32'&&(stat.mode&0o007)))throw Error('Restricted TON authorization key required');
    const codec=createBridgeCodec(readFileSync(config.authorizationKeyFile,'utf8').trim(),'ton:authorization',config.networkId);
    // Read-only freshness check: replaying a proof never authorizes or signs a transfer.
    await codec.verify(request.headers['x-ton-proof'],request.method,request.url,request.body,async()=>{});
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
