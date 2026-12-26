import {tronBridge} from '../../infrastructure/security/tron-bridge.js';
import {tonBridge} from '../../infrastructure/security/ton-bridge.js';
import { evmBridge, evmBridgeCatalog } from '../../infrastructure/security/evm-bridge.js';
import { badRequest } from '../../core/errors.js';

export function registerDashboardEvmRoutes(app,{auth,operator,limiter}) {
  app.get('/evm-networks',{preHandler:auth},async()=>({items:evmBridgeCatalog().map(row=>({networkId:row.networkId,configured:true}))}));
  app.post('/evm/:networkId/query',{preHandler:auth},async request=>{
    const {operation,input={}}=request.body??{};
    if(!['health','assets','overview','roots','accounts','balance','withdrawal','list','webhooks','estimate'].includes(operation))throw badRequest('Invalid EVM read operation');
    return evmBridge(request.params.networkId,{kind:'dashboard',role:request.dashboard.user.role,userId:String(request.dashboard.user.id)},operation,input);
  });
  app.post('/evm/:networkId/execute',{preHandler:[auth,operator,limiter]},async request=>{
    const {operation,input={}}=request.body??{};
    if(!['createRoot','derive','submit','tagHot','createWebhook','disableWebhook'].includes(operation))throw badRequest('Invalid EVM mutation');
    return evmBridge(request.params.networkId,{kind:'dashboard',role:request.dashboard.user.role,userId:String(request.dashboard.user.id)},operation,input);
  });
}
export function registerTenantEvmRoutes(app,{scope,limiter}) {
  const actor=request=>({kind:'tenant',tenantId:String(request.tenant.id),credentialId:String(request.tenant.credentialId),scopes:[...request.tenant.scopes],...(request.tenant.purpose==='walwel'?{purpose:'walwel',walwelProof:request.headers['x-walwel-proof']??null}: {})});
  const call=(request,operation,input={})=>(request.params.networkId==='ton-mainnet'?tonBridge:request.params.networkId==='tron-mainnet'?tronBridge:evmBridge)(request.params.networkId,actor(request),operation,input);
  const base='/networks/:networkId';
  for(const [path,operation,permission]of [['assets','assets','wallets:read'],['hd-wallets','roots','wallets:read'],['accounts','accounts','wallets:read'],['health','health','wallets:read'],['webhooks','webhooks','webhooks:read']]) {
    app.get(base+'/'+path,{preHandler:scope(permission)},request=>call(request,operation,request.query));
  }
  for(const [path,resource,permission]of [['withdrawals','withdrawals','withdrawals:read'],['deposits','deposits','deposits:read'],['transactions','transactions','transactions:read'],['operations','operations','wallets:read']]) {
    app.get(base+'/'+path,{preHandler:scope(permission)},request=>call(request,'list',{resource}));
  }
  app.get(base+'/withdrawals/:key',{preHandler:scope('withdrawals:read')},request=>call(request,'withdrawal',{idempotencyKey:request.params.key}));
  app.get(base+'/accounts/:accountId/balance',{preHandler:scope('wallets:read')},request=>call(request,'balance',{accountId:request.params.accountId,assetId:request.query.assetId}));
  for(const [path,operation,permission]of [['hd-wallets','createRoot','wallets:write'],['withdrawals/estimate','estimate','withdrawals:estimate'],['withdrawals','submit','withdrawals:submit'],['webhooks','createWebhook','webhooks:write']]) {
    app.post(base+'/'+path,{preHandler:[scope(permission),limiter]},request=>call(request,operation,{...request.body,...(operation==='submit'?{idempotencyKey:request.headers['idempotency-key']}: {})}));
  }
  app.post(base+'/hd-wallets/:rootId/accounts',{preHandler:[scope('wallets:write'),limiter]},request=>call(request,'derive',{rootId:request.params.rootId,count:request.body?.count??1}));
  app.delete(base+'/webhooks/:endpointId',{preHandler:[scope('webhooks:write'),limiter]},request=>call(request,'disableWebhook',{endpointId:request.params.endpointId}));
}
