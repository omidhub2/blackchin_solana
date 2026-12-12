import {readFileSync,statSync} from 'node:fs';
import {createHash,timingSafeEqual} from 'node:crypto';
export function createUnifiedDashboardAuth(env=process.env,{fetchImpl=fetch,statFile=statSync}={}){
  const url=env.DASHBOARD_IDENTITY_URL??'http://127.0.0.1:3002';
  if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(url))throw new Error('Private dashboard identity endpoint required');
  const path=env.DASHBOARD_IDENTITY_READ_TOKEN_FILE,stat=statFile(path);
  if(!stat.isFile()||(stat.mode&0o007)!==0||stat.size>512)throw new Error('Restricted session bridge token required');
  const token=readFileSync(path,'utf8').trim();if(token.length<32)throw new Error('Invalid session bridge token');
  const unavailable=()=>{const error=new Error('Dashboard identity service unavailable');error.statusCode=503;error.code='DASHBOARD_IDENTITY_UNAVAILABLE';return error;};
  return {
    async authenticate(sessionToken){
      if(typeof sessionToken!=='string'||!/^[-_A-Za-z0-9]{32,512}$/.test(sessionToken))return null;
      let response;try{response=await fetchImpl(url+'/internal/session',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({token:sessionToken}),signal:AbortSignal.timeout(5000),redirect:'error'});}catch{throw unavailable();}
      if(response.status===401)return null;if(!response.ok)throw unavailable();
      let result;try{result=await response.json();}catch{throw unavailable();}
      if(!result||!Number.isFinite(Date.parse(result.expiresAt))||!result.user||!['admin','operator','viewer'].includes(result.user.role)||!/^[a-f0-9]{64}$/.test(result.csrfTokenHash)||Date.parse(result.expiresAt)<=Date.now())throw unavailable();
      return {...result,csrfTokenHash:Buffer.from(result.csrfTokenHash,'hex')};
    },
    verifyCsrf(session,csrf){if(typeof csrf!=='string'||csrf.length<32||csrf.length>512||!Buffer.isBuffer(session?.csrfTokenHash))return false;const hash=createHash('sha256').update(csrf).digest();return hash.length===session.csrfTokenHash.length&&timingSafeEqual(hash,session.csrfTokenHash);},
    async login(){throw unavailable();},async logout(){throw unavailable();},async getUser(){return null;}
  };
}
