import { tonBridge, tonBridgeCatalog } from '../../infrastructure/security/ton-bridge.js';
import { badRequest } from '../../core/errors.js';

export function registerDashboardTonRoutes(app,{auth,operator,limiter}) {
  app.get('/ton-networks',{preHandler:auth},async()=>({items:tonBridgeCatalog().map(row=>({networkId:row.networkId,configured:true}))}));
  app.post('/ton/:networkId/query',{preHandler:auth},async request=>{
    const {operation,input={}}=request.body??{};
    if(!['health','assets','overview','roots','accounts','balance','withdrawal','list','webhooks','estimate'].includes(operation))throw badRequest('Invalid TON read operation');
    return tonBridge(request.params.networkId,{kind:'dashboard',role:request.dashboard.user.role,userId:String(request.dashboard.user.id)},operation,input);
  });
  app.post('/ton/:networkId/execute',{preHandler:[auth,operator,limiter]},async request=>{
    const {operation,input={}}=request.body??{};
    if(!['createRoot','derive','submit','tagHot','createWebhook','disableWebhook'].includes(operation))throw badRequest('Invalid TON mutation');
    return tonBridge(request.params.networkId,{kind:'dashboard',role:request.dashboard.user.role,userId:String(request.dashboard.user.id)},operation,input);
  });
}
