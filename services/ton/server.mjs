import {createPrivateServer} from './transport.mjs';
import {fail} from './domain.mjs';

export function createTonApi({db,key,engine,webhooks=null}){
  const reads=new Set(['health','assets','overview','roots','accounts','balance','withdrawal','list','estimate','webhooks']);
  const mutations=new Set(['createRoot','derive','submit','tagHot','createWebhook','disableWebhook']);
  const permissions={createRoot:'wallets:write',derive:'wallets:write',tagHot:'hot-wallets:manage',estimate:'withdrawals:estimate',submit:'withdrawals:submit',withdrawal:'withdrawals:read',webhooks:'webhooks:read',createWebhook:'webhooks:write',disableWebhook:'webhooks:write'};
  return createPrivateServer({db,key,audience:'business',methods:{'/execute':async({operation,input={}},actor)=>{
    if(!reads.has(operation)&&!mutations.has(operation)||!actor||!['tenant','dashboard'].includes(actor.kind)||!input||typeof input!=='object'||Array.isArray(input))throw fail('TON_FORBIDDEN','Forbidden',403);
    if(actor.kind==='tenant'){
      const required=permissions[operation]??(operation==='list'?{deposits:'deposits:read',withdrawals:'withdrawals:read',transactions:'transactions:read'}[input.resource]??'wallets:read':'wallets:read');
      if(typeof actor.tenantId!=='string'||! /^[1-9][0-9]{0,18}$/.test(actor.tenantId)||!Array.isArray(actor.scopes)||!actor.scopes.includes(required))throw fail('TON_SCOPE_REQUIRED','Forbidden',403);
      if(operation==='list'&&!['deposits','withdrawals','transactions','operations'].includes(input.resource))throw fail('TON_FORBIDDEN','Forbidden',403);
    }else if(!['viewer','operator','admin'].includes(actor.role)||mutations.has(operation)&&!['operator','admin'].includes(actor.role))throw fail('TON_FORBIDDEN','Forbidden',403);
    const tenantId=actor.kind==='tenant'?actor.tenantId:input.tenantId==null?null:String(input.tenantId);
    if(!['health','assets','overview','roots','accounts','list'].includes(operation)&&!tenantId)throw fail('TENANT_REQUIRED');
    switch(operation){
      case 'health':return engine.health();
      case 'assets':return engine.assets();
      case 'overview':return engine.overview(tenantId);
      case 'roots':return engine.roots(tenantId);
      case 'accounts':return engine.accounts(tenantId,input.rootId??null);
      case 'createRoot':return engine.createRoot(tenantId,input,actor);
      case 'derive':return engine.derive(tenantId,input.rootId,input.count,actor);
      case 'balance':return engine.balance(tenantId,input.accountId,input.assetId);
      case 'estimate':return engine.estimate(tenantId,input);
      case 'submit':return engine.submit(tenantId,input.idempotencyKey,input,actor);
      case 'withdrawal':return engine.withdrawal(tenantId,input.idempotencyKey);
      case 'list':return engine.list(tenantId,input.resource);
      case 'tagHot':return engine.tagHot(tenantId,input.accountId,input.enabled);
      default:if(!webhooks)throw fail('TON_WEBHOOKS_NOT_CONFIGURED','TON webhooks unavailable',503);
        if(operation==='webhooks')return webhooks.list(tenantId);
        if(operation==='createWebhook')return webhooks.create(tenantId,input.url);
        return webhooks.disable(tenantId,input.endpointId);
    }
  }}});
}
