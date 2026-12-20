import {createWalwelTransferProof} from '../../src/infrastructure/security/walwel-transfer-proof.js';
import { createTronAuthority } from './authority.mjs';
import { createNetworkPolicy } from './network-policy.mjs';
import { createTronSettings } from './settings.mjs';
import { createPrivateServer, privateClient } from './transport.mjs';
import { protectedJson, secret, pool, rpcFor, roleFor, assertDatabase } from './config.mjs';
import { network } from './domain.mjs';
import { createWalletSetupProof } from './security.mjs';

export async function loadTronReview(path) {
  const configs = protectedJson(path).networks, services = new Map(), cleanups=[];
  if(!Array.isArray(configs)) throw Error('TRON review network list required');
  for(const entry of configs) {
    const config={...entry,chainId:network(entry.networkId).chainId};
    const db=pool(config.database,roleFor(config.networkId,'authority')),
      business=pool(config.businessDatabase,roleFor(config.networkId,'reviewer')),rpc=rpcFor(config);
    try {
      if(config.policyMode!==undefined&&!['per-asset','network-usd'].includes(config.policyMode))throw Error('Unknown network policy mode');
      await assertDatabase(db,'authority',config);await assertDatabase(business,'business',config);
      const authorizeCall=config.autoTenantSetup===true?privateClient({networkId:config.networkId,key:secret(config.authorizationKeyFile),audience:'authorization',url:'http://127.0.0.1:3000/'}):null;
      const authorizeSetup=authorizeCall?async context=>(await authorizeCall('/api/v1/internal/tron/'+config.networkId+'/authorize',{requester:context.requester,tenantId:context.tenantId,operation:context.operation})).allowed===true:null;
      const verifySetup=authorizeCall?createWalletSetupProof(secret(config.setupProofKeyFile)).verify:null;
      const walwelTransferCodec=config.walwelTransferTenantId&&config.walwelTransferProofKeyFile?createWalwelTransferProof({key:Buffer.from(secret(config.walwelTransferProofKeyFile),'hex'),tenantId:String(config.walwelTransferTenantId)}):null;
      const authority=createTronAuthority({db,networkId:config.networkId,privateKey:secret(config.privateKeyFile),rpc,business,authorizeSetup,verifySetup,walwelTransferCodec});
      const settings=createTronSettings({db:business,networkId:config.networkId,rpc,networkPolicy:config.policyMode==='network-usd'?createNetworkPolicy({db:business,networkId:config.networkId}):null});
      const internal=createPrivateServer({db,networkId:config.networkId,key:secret(config.transportKeyFile),audience:'authority',methods:{
        '/enqueue':body=>authority.enqueue(body.context),'/grant':body=>authority.grant(body.context),'/health':()=>authority.health()
      }});
      await internal.listen({host:'127.0.0.1',port:config.port});
      services.set(config.networkId,{authority,settings});
      cleanups.push(async()=>{await internal.close();await db.end();await business.end();});
    } catch {await db.end();await business.end();console.error(JSON.stringify({networkId:config.networkId,error:'TRON_REVIEW_UNAVAILABLE'}));}
  }
  return {services,close:async()=>{for(const cleanup of cleanups)await cleanup();}};
}
export function registerTronReviewRoutes(app,{identity,services,now=()=>Date.now()}) {
  const attempts=new Map();
  const selected=request=>{
    const entry=services.get(request.params.networkId);
    if(!entry)throw Object.assign(Error(),{statusCode:503,code:'TRON_NETWORK_NOT_CONFIGURED'});
    return entry;
  };
  const prefix='/api/v1/dashboard/tron-review/:networkId';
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
