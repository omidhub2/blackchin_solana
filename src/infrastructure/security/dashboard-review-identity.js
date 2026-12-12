import {createHash,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {decodeTotpSecret,verifyTotp} from './totp.js';
import {verifyPassword,hashPassword} from '../../core/dashboard/dashboard-auth.service.js';
const hash=value=>createHash('sha256').update(value).digest();
function equal(a,b){return a instanceof Uint8Array&&b instanceof Uint8Array&&a.length===b.length&&timingSafeEqual(a,b);}
function sessionToken(cookie){
  if(typeof cookie!=='string'||cookie.length>8192)return null;
  const tokens=cookie.split(';').map(part=>part.trim()).filter(part=>part.startsWith('bc_dashboard_session='));
  if(tokens.length!==1)return null;
  const token=tokens[0].slice('bc_dashboard_session='.length);
  return /^[A-Za-z0-9_-]{32,512}$/.test(token)?token:null;
}
export function createDashboardReviewIdentity({identityDb,authorityDb,cipher,secondApproverEmail,now=()=>Date.now()}){
  const designated=secondApproverEmail?.trim().toLowerCase();
  if(!designated||!designated.includes('@')||!cipher?.decrypt)throw new Error('Existing second administrator and private MFA cipher required');
  const dummy=hashPassword(randomBytes(32).toString('hex'));
  async function live(user){
    const source=(await identityDb.query('SELECT user_id,email,role,status,display_name FROM dashboard_authority_users WHERE user_id=$1',[user.id])).rows[0];
    if(!source||source.status!=='active'||source.email!==user.email||source.role!==user.role)return null;
    return {...user,user_id:user.id,canApprove:user.role==='admin'&&user.email.toLowerCase()===designated};
  }
  async function consumeMfa(user,code){
    const e=user.totp_envelope;
    const secret=decodeTotpSecret(cipher.decrypt(e.ciphertext,e.iv,e.authTag,{aad:`dashboard_identity:${user.id}:totp:v1`,keyVersion:e.keyVersion}));
    let step;try{step=verifyTotp(secret,code,now());}finally{secret.fill(0);}
    if(step===null)throw new Error('Fresh verification code required');
    const consumed=await authorityDb.query(`UPDATE dashboard_identity_users SET totp_last_step=$2
      WHERE id=$1 AND (totp_last_step IS NULL OR totp_last_step<$2) RETURNING id`,[user.id,step]);
    if(consumed.rowCount!==1)throw new Error('Verification code already used');
  }
  return {
    consumeMfa,
    async health(){
      const users=(await authorityDb.query('SELECT * FROM dashboard_identity_users ORDER BY id LIMIT 501')).rows;
      if(users.length>500)throw new Error('Identity limit exceeded');
      let admins=0,second=false;
      for(const row of users){
        const user=await live(row);if(!user)continue;
        const e=row.totp_envelope;
        const secret=decodeTotpSecret(cipher.decrypt(e.ciphertext,e.iv,e.authTag,{aad:`dashboard_identity:${row.id}:totp:v1`,keyVersion:e.keyVersion}));secret.fill(0);
        if(!row.password_hash.startsWith('scrypt$'))throw new Error('Private identity enrollment required');
        if(row.role==='admin')admins++;if(user.canApprove)second=true;
      }
      if(admins<2||!second)throw new Error('Two active administrators required');
      return {ready:true};
    },
    async login({email,password,totp}){
      if(typeof email!=='string'||email.length>320||typeof password!=='string'||password.length>256)throw new Error('Invalid login');
      const row=(await authorityDb.query('SELECT * FROM dashboard_identity_users WHERE email=$1',[email.trim().toLowerCase()])).rows[0];
      const valid=await verifyPassword(password,row?.password_hash??await dummy);
      if(!valid||!row)throw new Error('Invalid login');
      const user=await live(row);if(!user)throw new Error('Invalid login');
      await consumeMfa(user,totp);
      const token=randomBytes(32).toString('base64url'),csrfToken=randomBytes(32).toString('base64url'),expiresAt=new Date(now()+8*3600000);
      await authorityDb.query('INSERT INTO dashboard_identity_sessions(id,token_hash,csrf_token_hash,user_id,expires_at) VALUES($1,$2,$3,$4,$5)',[randomUUID(),hash(token),hash(csrfToken),row.id,expiresAt]);
      return {token,csrfToken,expiresAt,user:{id:row.id,email:row.email,displayName:row.display_name,role:row.role,status:'active'}};
    },
    async authenticate(cookie){
      const token=sessionToken(cookie);if(!token)return null;
      const row=(await authorityDb.query(`SELECT u.*,s.id AS session_id,s.csrf_token_hash,s.expires_at FROM dashboard_identity_sessions s
        JOIN dashboard_identity_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()`,[hash(token)])).rows[0];
      if(!row||new Date(row.expires_at).getTime()<=now())return null;
      return live(row);
    },
    csrf(user,token){return typeof token==='string'&&token.length>=32&&token.length<=512&&equal(user.csrf_token_hash,hash(token));},
    async logout(user){await authorityDb.query('UPDATE dashboard_identity_sessions SET revoked_at=now() WHERE id=$1',[user.session_id]);},
    publicSession(user){return {sessionId:user.session_id,expiresAt:user.expires_at,csrfTokenHash:Buffer.from(user.csrf_token_hash).toString('hex'),user:{id:user.id,email:user.email,displayName:user.display_name,role:user.role,status:'active'},canSecondApprove:user.canApprove};}
  };
}
