import Fastify from 'fastify';
import {reviewAuthorityRequest,safeEqual,digest} from './authority-review.js';
import {buildSessionCookie,buildCsrfCookie,buildClearSessionCookies,parseCookies} from '../../core/dashboard/dashboard-auth.service.js';
const PREFIX='/api/v1/dashboard/independent-approvals';

export function createUnifiedAuthorityReviewServer({db,identity,origin,readToken,now=()=>Date.now(),registerEvmReview=null}){
  const url=new URL(origin);if(url.protocol!=='https:'||url.origin!==origin)throw new Error('Exact dashboard HTTPS origin required');
  if(typeof readToken!=='string'||readToken.length<32)throw new Error('Private session bridge token required');
  const app=Fastify({logger:false,bodyLimit:4096,trustProxy:false});
  const attempts=new Map();
  app.addHook('onRequest',async(request,reply)=>{
    reply.header('Cache-Control','no-store').header('X-Content-Type-Options','nosniff');
    const path=request.url.split('?')[0];
    if(['/internal/session','/internal/health'].includes(path)){
      if(!safeEqual(digest(request.headers.authorization??''),digest('Bearer '+readToken)))return reply.code(401).send({error:'UNAUTHORIZED'});
      return;
    }
    if(!['GET','POST'].includes(request.method))return reply.code(405).send({error:'METHOD_NOT_ALLOWED'});
    if(request.method==='POST'&&request.headers.origin!==origin)return reply.code(403).send({error:'ORIGIN_REJECTED'});
    if(path==='/api/v1/dashboard/auth/login')return;
    request.reviewIdentity=await identity.authenticate(request.headers.cookie);
    if(!request.reviewIdentity)return reply.code(401).send({error:'DASHBOARD_SESSION_REQUIRED',message:'Sign in to the dashboard with MFA.'});
    if(request.method==='POST'&&!identity.csrf(request.reviewIdentity,request.headers['x-csrf-token']))return reply.code(403).send({error:'CSRF_REJECTED'});
  });
  app.post('/internal/health',async()=>identity.health());
  app.post('/internal/session',async(request,reply)=>{
    const token=request.body?.token;if(typeof token!=='string'||!/^[-_A-Za-z0-9]{32,512}$/.test(token))return reply.code(401).send({error:'UNAUTHORIZED'});
    const user=await identity.authenticate('bc_dashboard_session='+token);
    if(!user)return reply.code(401).send({error:'UNAUTHORIZED'});
    return identity.publicSession(user);
  });
  app.post('/api/v1/dashboard/auth/login',async(request,reply)=>{
    const body=request.body;if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!['email','password','totp'].includes(key)))return reply.code(400).send({error:'INVALID_LOGIN'});
    const key='login:'+digest(String(body.email??'').toLowerCase());
    for(const [name,value]of attempts)if(value.until<=now())attempts.delete(name);
    const attempt=attempts.get(key)??{count:0,until:now()+60000};
    if(attempt.count>=5||attempts.size>=1000)return reply.code(429).send({error:'LOGIN_RATE_LIMITED'});
    attempt.count++;attempts.set(key,attempt);
    try{
      const result=await identity.login(body);
      reply.header('Set-Cookie',[buildSessionCookie(result.token,{maxAgeSeconds:28800,secure:true}),buildCsrfCookie(result.csrfToken,{maxAgeSeconds:28800,secure:true})]);
      return {user:result.user,csrfToken:result.csrfToken,expiresAt:result.expiresAt};
    }catch{return reply.code(401).send({error:'INVALID_LOGIN',message:'Invalid email, password or verification code.'});}
  });
  app.get('/api/v1/dashboard/auth/session',async request=>{
    const user=request.reviewIdentity,session=identity.publicSession(user),csrf=parseCookies(request.headers.cookie).bc_dashboard_csrf;
    return {...session,csrfToken:identity.csrf(user,csrf)?csrf:null,csrfTokenHash:undefined};
  });
  app.post('/api/v1/dashboard/auth/logout',async(request,reply)=>{await identity.logout(request.reviewIdentity);reply.header('Set-Cookie',buildClearSessionCookies().map(value=>value+'; Secure'));return {loggedOut:true};});
  app.get(PREFIX+'/session',async request=>({email:request.reviewIdentity.email,canApprove:request.reviewIdentity.canApprove,authentication:'dashboard'}));
  app.get(PREFIX+'/requests',async()=>({items:(await db.query(`SELECT reference,context,status,max_fee_lamports,
    created_at,expires_at,grant_expires_at,reviewers FROM authority_review_requests
    ORDER BY CASE WHEN status='pending' AND expires_at>clock_timestamp() THEN 0 ELSE 1 END,created_at DESC LIMIT 100`)).rows}));
  app.get(PREFIX+'/notifications',async request=>{
    const result=await db.query(`WITH pending AS (
      SELECT reference,context,created_at,expires_at FROM authority_review_requests
      WHERE status='pending' AND expires_at>clock_timestamp()
    ) SELECT (SELECT count(*)::int FROM pending) AS count,
      COALESCE((SELECT jsonb_agg(row_to_json(item)) FROM (
        SELECT * FROM pending ORDER BY created_at ASC,reference LIMIT 50
      ) item),'[]'::jsonb) AS items`);
    return {...result.rows[0],canApprove:request.reviewIdentity.canApprove};
  });
  app.post(PREFIX+'/requests/:reference/:action',async(request,reply)=>{
    const user=request.reviewIdentity;
    if(!user.canApprove)return reply.code(403).send({error:'SECOND_APPROVER_REQUIRED'});
    const {reference,action}=request.params;
    const body=request.body;
    if(!/^[A-Za-z0-9._:-]{16,128}$/.test(reference)||!['approve','reject'].includes(action)||
      !body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!['totp','expiresAt'].includes(key))||
      (action==='approve'&&(typeof body.expiresAt!=='string'||!Number.isFinite(Date.parse(body.expiresAt)))))return reply.code(400).send({error:'INVALID_REVIEW_REQUEST'});
    for(const [key,value]of attempts)if(value.until<=now())attempts.delete(key);
    const key=String(user.user_id),attempt=attempts.get(key)??{count:0,until:now()+60000};
    if(attempt.count>=5||attempts.size>=1000)return reply.code(429).send({error:'REVIEW_RATE_LIMITED'});
    attempt.count++;attempts.set(key,attempt);
    try{await identity.consumeMfa(user,body.totp);}catch{return reply.code(401).send({error:'FRESH_MFA_REQUIRED',message:'Use a new code from your existing dashboard Authenticator.'});}
    try{
      return await reviewAuthorityRequest(db,{reference,reviewer:user.email,isSecondApprover:true,action,expiresAt:body.expiresAt});
    }catch{return reply.code(409).send({error:'REVIEW_CONFLICT',message:'The request expired or was already decided; refresh the list.'});}
  });
  if(registerEvmReview)registerEvmReview(app,{identity,now});
  app.setErrorHandler((_error,_request,reply)=>reply.code(503).send({error:'AUTHORITY_REVIEW_UNAVAILABLE',message:'Authority review is unavailable; no approval was issued.'}));
  return app;
}
