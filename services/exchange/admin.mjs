import {fail} from '../../apps/walwel/server/auth.mjs';
const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const bad=()=>fail('Check the submitted fields.','ADMIN_INVALID_INPUT',400);
const missing=()=>fail('Record not found.','NOT_FOUND',404);
const text=(v,min,max)=>{if(typeof v!=='string'||v.trim().length<min||v.trim().length>max||v.includes('\0'))throw bad();return v.trim()};
export async function authorizeAdmin(db,user,write=false){
 const row=(await db.query('SELECT role FROM exchange_admins WHERE user_id=$1 AND active=true',[user.id])).rows[0];
 if(!row||!['administrator','support','auditor'].includes(row.role)||write&&row.role==='auditor')throw fail('Administrative access required.','ADMIN_FORBIDDEN',403);
 return {...user,adminRole:row.role};
}
export function registerExchangeAdmin({app,session,rate,db,wallets,cipher,customerRoutes=true,adminRoutes=true,prefix='/api/exchange/admin',authorize=authorizeAdmin,staffAudit=false}){
 if(customerRoutes){
 app.get('/api/exchange/verification',async req=>{const user=await session(req,false);return {record:(await db.query('SELECT status,version,reason,updated_at FROM exchange_verifications WHERE user_id=$1',[user.id])).rows[0]??null}});
 app.route({method:'POST',url:'/api/exchange/verification',bodyLimit:1600000,handler:async req=>{
  const user=await session(req);await rate('verification:'+user.id,5);
  const fullName=text(req.body?.fullName,3,120),documentNumber=text(req.body?.documentNumber,5,40),birthDate=text(req.body?.birthDate,10,10),image=req.body?.image;
  if(!/^\d{4}-\d{2}-\d{2}$/.test(birthDate)||!Number.isFinite(Date.parse(birthDate))||Date.parse(birthDate)>=Date.now()||typeof image!=='string'||!/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(image))throw bad();
  const bytes=Buffer.from(image.split(',')[1],'base64');
  if(bytes.length<50||bytes.length>1000000||!(image.startsWith('data:image/png')&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||image.startsWith('data:image/jpeg')&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255))throw bad();
  const envelope=cipher.encrypt(JSON.stringify({fullName,documentNumber,birthDate,image}),{aad:'exchange-verification:'+user.id});
  return transaction(async c=>{
   await c.query('SELECT id FROM walwel_users WHERE id=$1 FOR UPDATE',[user.id]);
   const existing=(await c.query('SELECT status FROM exchange_verifications WHERE user_id=$1 FOR UPDATE',[user.id])).rows[0];
   if(existing&&existing.status!=='rejected')throw fail('This identity file is already submitted or approved.','VERIFICATION_EXISTS',409);
   await c.query("INSERT INTO exchange_verifications(user_id,status,evidence) VALUES($1,'submitted',$2) ON CONFLICT(user_id) DO UPDATE SET status='submitted',evidence=$2,reason='',version=exchange_verifications.version+1,updated_at=now()",[user.id,JSON.stringify(envelope)]);
   await audit(c,user,'verification.submitted',user.id);return {ok:true};
  });
 }});
 }
 async function transaction(fn){const c=await db.connect();try{await c.query('BEGIN');const out=await fn(c);await c.query('COMMIT');return out}catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}}
 const audit=(c,user,event,target,details={})=>c.query('INSERT INTO exchange_admin_audit('+ (staffAudit?'staff_actor':'actor_id') +',event,target,details) VALUES($1,$2,$3,$4)',[user.id,event,target,JSON.stringify(details)]);
 if(!adminRoutes)return;
 const route=(method,path,handler)=>app.route({method,url:prefix+path,handler:async req=>{
  const user=await authorize(db,await session(req),method!=='GET');
  await rate('admin:'+user.id,method==='GET'?300:40);
  return handler(req,user);
 }});
 const limitOffset=req=>{const p=Number(req.query?.page??1);if(!Number.isSafeInteger(p)||p<1||p>10000)throw bad();return (p-1)*30};
 route('GET','/session',async(req,user)=>({user:{id:user.id,email:user.email,role:user.adminRole},capabilities:{withdrawals:false,trading:false,documentUploads:true}}));
 route('GET','/overview',async()=>({summary:(await db.query(`SELECT
  (SELECT count(*)::int FROM walwel_users) AS users,
  (SELECT count(*)::int FROM exchange_child_accounts) AS addresses,
  (SELECT count(*)::int FROM exchange_support_tickets WHERE status='open') AS tickets,
  (SELECT count(*)::int FROM exchange_child_requests WHERE state IN('uncertain','failed')) AS requests,
  (SELECT count(*)::int FROM exchange_verifications WHERE status='submitted') AS verifications`)).rows[0],networks:await wallets.networkCatalog()}));
 route('GET','/users',async req=>{
  const search=text(req.query?.search??'',0,120),offset=limitOffset(req);
  const result=await db.query(`SELECT u.id,u.email,u.display_name,u.status,u.created_at,
   (SELECT count(*)::int FROM exchange_child_accounts a WHERE a.user_id=u.id) AS addresses,
   coalesce(v.status,'unverified') AS verification,
   EXISTS(SELECT 1 FROM exchange_admins a WHERE a.user_id=u.id AND a.active) AS staff
   FROM walwel_users u LEFT JOIN exchange_verifications v ON v.user_id=u.id
   WHERE $1='' OR strpos(lower(u.email||' '||u.display_name),lower($1))>0 ORDER BY u.created_at DESC,u.id LIMIT 31 OFFSET $2`,[search,offset]);
  return {items:result.rows.slice(0,30),hasMore:result.rows.length>30};
 });
 route('GET','/users/:id/assets',async(req,user)=>{
  if(!uuid(req.params.id))throw bad();
  const owner=(await db.query('SELECT id FROM walwel_users WHERE id=$1',[req.params.id])).rows[0];if(!owner)throw missing();
  const accounts=(await db.query('SELECT * FROM exchange_child_accounts WHERE user_id=$1 ORDER BY network_id',[owner.id])).rows;
  const items=[];
  for(const account of accounts){try{items.push({networkId:account.network_id,address:account.address,accountIndex:String(account.account_index),...(await wallets.accountAssets(owner,account.id,account.network_id))})}catch{items.push({networkId:account.network_id,address:account.address,unavailable:true})}}
  await audit(db,user,'customer.assets.read',owner.id);
  return {items,source:'core',custodyScope:'exchange-customer-addresses',ledgerAvailable:false};
 });
 route('POST','/users/:id/revoke-sessions',async(req,user)=>{
  if(user.adminRole!=='administrator'||!uuid(req.params.id)||req.params.id===user.id)throw fail('Administrator access required.','ADMIN_FORBIDDEN',403);
  return transaction(async c=>{const target=(await c.query('SELECT id FROM walwel_users WHERE id=$1 FOR UPDATE',[req.params.id])).rows[0];if(!target)throw missing();
   await c.query('UPDATE walwel_users SET auth_version=auth_version+1 WHERE id=$1',[target.id]);await c.query('DELETE FROM walwel_sessions WHERE user_id=$1',[target.id]);await audit(c,user,'customer.sessions.revoked',target.id);return {ok:true};});
 });
 route('GET','/requests',async req=>({items:(await db.query(`SELECT r.id,r.user_id,u.email,r.network_id,r.state,r.account_index,r.operation_id,r.created_at,r.updated_at FROM exchange_child_requests r JOIN walwel_users u ON u.id=r.user_id ORDER BY r.updated_at DESC,r.id LIMIT 30 OFFSET $1`,[limitOffset(req)])).rows}));
 route('GET','/tickets',async req=>({items:(await db.query(`SELECT t.id,t.user_id,u.email,t.subject,t.priority,t.department,t.status,t.version,t.updated_at FROM exchange_support_tickets t JOIN walwel_users u ON u.id=t.user_id ORDER BY t.updated_at DESC,t.id LIMIT 30 OFFSET $1`,[limitOffset(req)])).rows}));
 route('GET','/tickets/:id',async req=>{
  if(!uuid(req.params.id))throw bad();const ticket=(await db.query('SELECT id,subject,status,version FROM exchange_support_tickets WHERE id=$1',[req.params.id])).rows[0];if(!ticket)throw missing();
  return {ticket,messages:(await db.query('SELECT id,author,body,created_at FROM exchange_support_messages WHERE ticket_id=$1 ORDER BY id DESC LIMIT 100',[ticket.id])).rows.reverse()};
 });
 route('POST','/tickets/:id/reply',async(req,user)=>{
  if(!uuid(req.params.id)||!uuid(req.body?.requestKey)||!Number.isSafeInteger(req.body?.expectedVersion))throw bad();const body=text(req.body.body,1,2000),status=req.body.status??'answered';if(!['answered','closed'].includes(status))throw bad();
  return transaction(async c=>{
   const t=(await c.query('SELECT id,version FROM exchange_support_tickets WHERE id=$1 FOR UPDATE',[req.params.id])).rows[0];if(!t)throw missing();
   const old=(await c.query('SELECT author,body FROM exchange_support_messages WHERE ticket_id=$1 AND request_key=$2',[t.id,req.body.requestKey])).rows[0];
   if(old){if(old.author!=='support'||old.body!==body)throw fail('Request conflict.','CONFLICT',409);return {ok:true,replayed:true}}
   if(t.version!==req.body.expectedVersion)throw fail('Refresh this ticket.','CONFLICT',409);
   await c.query("INSERT INTO exchange_support_messages(ticket_id,request_key,author,body) VALUES($1,$2,'support',$3)",[t.id,req.body.requestKey,body]);
   await c.query('UPDATE exchange_support_tickets SET status=$2,version=version+1,updated_at=now() WHERE id=$1',[t.id,status]);await audit(c,user,'ticket.replied',t.id,{status});return {ok:true};
  });
 });
 route('GET','/verifications',async req=>({items:(await db.query('SELECT v.user_id,u.email,u.display_name,v.status,v.version,v.reason,v.updated_at FROM exchange_verifications v JOIN walwel_users u ON u.id=v.user_id ORDER BY v.updated_at DESC LIMIT 30 OFFSET $1',[limitOffset(req)])).rows,documentWorkflowAvailable:true}));
 route('GET','/verifications/:id',async(req,user)=>{
  if(user.adminRole!=='administrator')throw fail('Administrator access required.','ADMIN_FORBIDDEN',403);
  if(!uuid(req.params.id))throw bad();
  const row=(await db.query('SELECT user_id,status,version,evidence FROM exchange_verifications WHERE user_id=$1',[req.params.id])).rows[0];if(!row?.evidence)throw missing();
  const e=row.evidence,data=JSON.parse(cipher.decrypt(e.ciphertext,e.iv,e.authTag,{aad:'exchange-verification:'+row.user_id,keyVersion:e.keyVersion}));
  await audit(db,user,'verification.evidence.read',row.user_id);return {record:{userId:row.user_id,status:row.status,version:row.version},evidence:data};
 });
 route('POST','/verifications/:id/decision',async(req,user)=>{
  if(user.adminRole!=='administrator')throw fail('Administrator access required.','ADMIN_FORBIDDEN',403);
  if(!uuid(req.params.id)||!['approved','rejected'].includes(req.body?.status)||!Number.isSafeInteger(req.body?.expectedVersion))throw bad();const reason=text(req.body.reason,5,500);
  return transaction(async c=>{const row=(await c.query('UPDATE exchange_verifications SET status=$2,reason=$3,version=version+1,updated_at=now() WHERE user_id=$1 AND status=\'submitted\' AND version=$4 AND evidence IS NOT NULL RETURNING user_id',[req.params.id,req.body.status,reason,req.body.expectedVersion])).rows[0];if(!row)throw fail('Refresh verification queue.','CONFLICT',409);await audit(c,user,'verification.reviewed',row.user_id,{status:req.body.status});return {ok:true}});
 });
 route('GET','/audit',async(req,user)=>{if(user.adminRole==='support')throw fail('Audit access required.','ADMIN_FORBIDDEN',403);return {items:(await db.query('SELECT id,'+(staffAudit?'staff_actor':'actor_id')+' AS actor_id,event,target,details,created_at FROM exchange_admin_audit ORDER BY id DESC LIMIT 30 OFFSET $1',[limitOffset(req)])).rows}});
}
