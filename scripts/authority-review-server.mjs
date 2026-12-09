import { readFileSync, statSync } from 'node:fs';
import pg from 'pg';
import { createAuthorityReviewServer } from '../src/infrastructure/security/authority-review-server.js';
function restrictedJson(name){const path=process.env[name],stat=statSync(path);if(!stat.isFile()||(stat.mode&0o077)!==0||stat.size>65536)throw new Error('Invalid review configuration');return JSON.parse(readFileSync(path,'utf8'));}
const config=restrictedJson('AUTHORITY_REVIEW_DATABASE_CONFIG_FILE');
if(typeof config.host!=='string'||!config.host.startsWith('/'))throw new Error('Local peer database required');
const db=new pg.Pool({...config,max:4,connectionTimeoutMillis:3000});
db.on('error',()=>console.error('Authority review database unavailable'));
const app=createAuthorityReviewServer({db,users:restrictedJson('AUTHORITY_REVIEW_USERS_FILE'),origin:process.env.AUTHORITY_REVIEW_ORIGIN});
await app.listen({host:'127.0.0.1',port:3002});
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>app.close().then(()=>db.end()));
