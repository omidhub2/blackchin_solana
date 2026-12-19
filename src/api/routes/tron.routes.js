import { tronBridge, tronBridgeCatalog } from '../../infrastructure/security/tron-bridge.js';
import { badRequest } from '../../core/errors.js';

export function registerDashboardTronRoutes(app,{auth,operator,limiter}) {
  app.get('/tron-networks',{preHandler:auth},async()=>({items:tronBridgeCatalog().map(row=>({networkId:row.networkId,configured:true}))}));
  app.post('/tron/:networkId/query',{preHandler:auth},async request=>{
    const {operation,input={}}=request.body??{};
    if(!['health','assets','overview','roots','accounts','balance','withdrawal','list','webhooks','estimate'].includes(operation))throw badRequest('Invalid TRON read operation');
    return tronBridge(request.params.networkId,{kind:'dashboard',role:request.dashboard.user.role,userId:String(request.dashboard.user.id)},operation,input);
  });
  app.post('/tron/:networkId/execute',{preHandler:[auth,operator,limiter]},async request=>{
    const {operation,input={}}=request.body??{};
    if(!['createRoot','derive','submit','tagHot','createWebhook','disableWebhook'].includes(operation))throw badRequest('Invalid TRON mutation');
    return tronBridge(request.params.networkId,{kind:'dashboard',role:request.dashboard.user.role,userId:String(request.dashboard.user.id)},operation,input);
  });
}
