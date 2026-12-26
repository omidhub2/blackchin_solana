import Fastify from 'fastify';
import { createBridgeCodec } from '../tron/security.mjs';
import { TON, fail } from './domain.mjs';

const audiences=new Set(['business','signer','authority','review','authorization']);
function codec(key,audience){if(!audiences.has(audience))throw fail('TON_TRANSPORT_AUDIENCE_INVALID');return createBridgeCodec(key,'ton:'+audience,TON.id);}
export function privateClient({key,audience,url,fetchImpl=fetch}) {
  const target=new URL(url);
  if(target.protocol!=='http:'||target.hostname!=='127.0.0.1'||target.pathname!=='/'||target.username||target.password||target.search||target.hash)throw fail('TON_LOOPBACK_REQUIRED');
  const proof=codec(key,audience);
  return async(path,body={},actor={service:'worker'})=>{
    if(!['/execute','/lookup','/health','/grant','/enqueue','/api/v1/internal/ton/ton-mainnet/authorize'].includes(path))throw fail('TON_PRIVATE_PATH_INVALID');
    let response,result;
    try {response=await fetchImpl(new URL(path,target),{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),headers:{'Content-Type':'application/json','X-TON-Proof':proof.issue(actor,'POST',path,body)},body:JSON.stringify(body)});result=await response.json();}
    catch{throw fail('TON_SERVICE_UNAVAILABLE','TON service unavailable',503);}
    if(!response.ok)throw fail(/^[A-Z][A-Z_]{2,80}$/.test(result?.error??'')?result.error:'TON_SERVICE_UNAVAILABLE','TON operation unavailable',response.status);
    return result;
  };
}
export function createPrivateServer({db,key,audience,methods}) {
  const proof=codec(key,audience),app=Fastify({logger:false,bodyLimit:65536,trustProxy:false});
  app.decorateRequest('tonActor',null);
  app.addHook('preHandler',async request=>{
    request.tonActor=await proof.verify(request.headers['x-ton-proof'],request.method,request.url,request.body,async(nonce,expiresAt)=>{
      try{await db.query('INSERT INTO ton_transport_nonces(nonce,expires_at) VALUES($1,$2)',[nonce,new Date(expiresAt)]);}
      catch(error){if(error.code==='23505')throw fail('TON_TRANSPORT_REPLAY','Unauthorized',401);throw error;}
    });
  });
  for(const [path,handler]of Object.entries(methods))app.post(path,request=>handler(request.body,request.tonActor));
  app.setErrorHandler((error,_request,reply)=>reply.code(error.statusCode>=400&&error.statusCode<=599?error.statusCode:503)
    .send({error:/^[A-Z][A-Z_]{2,80}$/.test(error.code??'')?error.code:'TON_SERVICE_UNAVAILABLE',message:'The TON operation could not be completed.'}));
  app.addHook('onResponse',async()=>{if(Math.random()<0.05)await db.query('DELETE FROM ton_transport_nonces WHERE nonce IN(SELECT nonce FROM ton_transport_nonces WHERE expires_at<now() LIMIT 1000)').catch(()=>{});});
  return app;
}
