import {createWalwelTransferProof} from '../../src/infrastructure/security/walwel-transfer-proof.js';
import {createTonAuthority} from './authority.mjs';
import {createTonSettings} from './settings.mjs';
import {createPrivateServer,privateClient} from './transport.mjs';
import {protectedJson,secret,pool,rpcFor,assertDatabase} from './config.mjs';
import {createNetworkPolicy} from './network-policy.mjs';
import {createExecution} from './execution.mjs';
import {createUsdPrices} from './usd-prices.mjs';
import {createWalletSetupProof} from '../tron/security.mjs';
export async function loadTonReview(path){
 const config=protectedJson(path),services=new Map(),cleanups=[];
 for(const entry of config.networks??[]){
  if(entry.networkId!=='ton-mainnet'||entry.chainId!=='-239')throw Error('Explicit TON Mainnet required');
  const db=pool(entry.database,'authority'),business=pool(entry.businessDatabase,'business'),rpc=rpcFor(entry);
  try{
   await assertDatabase(db,'authority',entry);await assertDatabase(business,'business',entry);await rpc.verifyNetworkIdentity();
   const call=privateClient({key:secret(entry.authorizationKeyFile),audience:'authorization',url:'http://127.0.0.1:3000/'});
   const authorizeSetup=async context=>(await call('/api/v1/internal/ton/ton-mainnet/authorize',{requester:context.requester,tenantId:context.tenantId,operation:context.operation})).allowed===true;
   const policy=createNetworkPolicy({}),execution=createExecution({db:business,rpc,policy,quotePrice:createUsdPrices({apiKey:entry.pricingKeyFile?secret(entry.pricingKeyFile):null})});
   const codec=entry.walwelTransferTenantId&&entry.walwelTransferProofKeyFile?createWalwelTransferProof({key:Buffer.from(secret(entry.walwelTransferProofKeyFile),'hex'),tenantId:String(entry.walwelTransferTenantId)}):null;
   const authority=createTonAuthority({db,business,networkId:'ton-mainnet',privateKey:secret(entry.privateKeyFile),rpc,authorizeSetup,verifySetup:createWalletSetupProof(secret(entry.setupProofKeyFile)).verify,walwelTransferCodec:codec,preflight:execution.preflight});
   const app=createPrivateServer({db,key:secret(entry.transportKeyFile),audience:'authority',methods:{'/enqueue':body=>authority.enqueue(body.context),'/grant':body=>authority.grant(body.context),'/health':()=>authority.health()}});
   await app.listen({host:'127.0.0.1',port:entry.port});services.set(entry.networkId,{authority,settings:createTonSettings({db:business,rpc})});cleanups.push(async()=>{await app.close();await db.end();await business.end();});
  }catch{await db.end();await business.end();throw Error('TON_PRIVATE_REVIEW_UNAVAILABLE');}
 }
 return {services,close:async()=>{for(const cleanup of cleanups)await cleanup();}};
}
export function registerTonReviewRoutes(app,{identity,services,now=()=>Date.now()}) {
  const attempts=new Map();
  const selected=request=>{
    const entry=services.get(request.params.networkId);
    if(!entry)throw Object.assign(Error(),{statusCode:503,code:'TON_NETWORK_NOT_CONFIGURED'});
    return entry;
  };
  const prefix='/api/v1/dashboard/ton-review/:networkId';
  app.get(prefix+'/requests',async request=>({...(await selected(request).authority.list()),canApprove:request.reviewIdentity.canApprove}));
  app.post(prefix+'/:operation',async(request,reply)=>{
    const user=request.reviewIdentity,{operation}=request.params,{totp,...input}=request.body??{};
    if(operation==='token-preview'){
      if(!user.canApprove)return reply.code(403).send({error:'SECOND_APPROVER_REQUIRED'});
      const stamp=now(),key='preview:'+user.user_id;
      for(const [id,row]of attempts)if(row.until<=stamp)attempts.delete(id);
      const row=attempts.get(key)??{count:0,until:stamp+60000};
      if(row.count>=30||attempts.size>=1000)return reply.code(429).send({error:'REVIEW_RATE_LIMITED'});
      row.count++;attempts.set(key,row);
      return selected(request).settings.previewToken(input);
    }
    if(!['review','token','policy','destination'].includes(operation))return reply.code(404).send({error:'NOT_FOUND'});
    const destinationRequest=operation==='destination'&&['request','reactivate'].includes(input.action);
    if(destinationRequest&&!['admin','operator'].includes(user.role))return reply.code(403).send({error:'OPERATOR_REQUIRED'});
    if(!destinationRequest&&!user.canApprove)return reply.code(403).send({error:'SECOND_APPROVER_REQUIRED'});
    const key=String(user.user_id),stamp=now();
    for(const [id,row]of attempts)if(row.until<=stamp)attempts.delete(id);
    const row=attempts.get(key)??{count:0,until:stamp+60000};
    if(row.count>=5||attempts.size>=1000)return reply.code(429).send({error:'REVIEW_RATE_LIMITED'});
    row.count++;attempts.set(key,row);
    try {await identity.consumeMfa(user,totp);}catch{return reply.code(401).send({error:'FRESH_MFA_REQUIRED'});}
    const service=selected(request);
    if(operation==='review')return service.authority.review({...input,reviewer:user.email});
    return service.settings[operation](user.email,input);
  });
}
