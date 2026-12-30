import {randomUUID} from 'node:crypto';
import {fail} from '../../apps/walwel/server/auth.mjs';
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const bad=()=>fail('Check the support form fields.','SUPPORT_INVALID_INPUT',400);
function text(value,min,max){if(typeof value!=='string')throw bad();const clean=value.trim();if(clean.length<min||clean.length>max||clean.includes('\0')||Buffer.byteLength(clean)>6000)throw bad();return clean}
function key(value){if(!uuid(value))throw bad();return value}
const missing=()=>fail('Ticket not found.','NOT_FOUND',404);
const conflict=()=>fail('The request changed. Refresh this ticket before continuing.','SUPPORT_CONFLICT',409);
const mapTicket=row=>({id:row.id,subject:row.subject,department:row.department,priority:row.priority,status:row.status,version:row.version,createdAt:row.created_at,updatedAt:row.updated_at});
const mapMessage=row=>({id:row.id,author:row.author,body:row.body,createdAt:row.created_at});

export function createExchangeSupport({db}){
 async function transaction(fn){const client=await db.connect();try{await client.query('BEGIN');const value=await fn(client);await client.query('COMMIT');return value}catch(e){await client.query('ROLLBACK');throw e}finally{client.release()}}
 async function own(client,user,id,lock=false){key(id);const row=(await client.query('SELECT * FROM exchange_support_tickets WHERE id=$1 AND user_id=$2'+(lock?' FOR UPDATE':''),[id,user.id])).rows[0];if(!row)throw missing();return row}
 return {
  async list(user,input={}){
   const status=input.status??'all',query=text(input.search??'',0,120),before=input.before??null;
   if(!['all','open','answered','closed'].includes(status)||before!==null&&!uuid(before))throw bad();
   const values=[user.id,status,query,before];
   const rows=(await db.query(`SELECT * FROM exchange_support_tickets t WHERE user_id=$1
    AND ($2='all' OR status=$2) AND ($3='' OR strpos(lower(subject||' '||id::text),lower($3))>0)
    AND ($4::uuid IS NULL OR (updated_at,id)<(SELECT updated_at,id FROM exchange_support_tickets WHERE id=$4 AND user_id=$1))
    ORDER BY updated_at DESC,id DESC LIMIT 31`,values)).rows;
   const counts=(await db.query('SELECT status,count(*)::integer AS count FROM exchange_support_tickets WHERE user_id=$1 GROUP BY status',[user.id])).rows;
   return {items:rows.slice(0,30).map(mapTicket),hasMore:rows.length>30,counts:Object.fromEntries(['open','answered','closed'].map(status=>[status,counts.find(row=>row.status===status)?.count??0]))};
  },
  async thread(user,id,input={}){
   const ticket=await own(db,user,id),before=input.before??null;
   if(before!==null&&(typeof before!=='string'||!/^\d{1,19}$/.test(before)||BigInt(before)>9223372036854775807n))throw bad();
   const rows=(await db.query('SELECT id,author,body,created_at FROM exchange_support_messages WHERE ticket_id=$1 AND ($2::bigint IS NULL OR id<$2) ORDER BY id DESC LIMIT 51',[id,before])).rows;
   return {ticket:mapTicket(ticket),messages:rows.slice(0,50).reverse().map(mapMessage),hasOlder:rows.length>50};
  },
  async create(user,input){
   const requestKey=key(input.requestKey),subject=text(input.subject,3,120),body=text(input.body,10,2000),department=input.department,priority=input.priority;
   if(!['account','deposit','withdrawal','trading','banking','other'].includes(department)||!['low','normal','high'].includes(priority))throw bad();
   return transaction(async client=>{
    const row=(await client.query(`INSERT INTO exchange_support_tickets(id,user_id,request_key,subject,department,priority) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(user_id,request_key) DO NOTHING RETURNING *`,[randomUUID(),user.id,requestKey,subject,department,priority])).rows[0];
    if(row){await client.query('INSERT INTO exchange_support_messages(ticket_id,request_key,body) VALUES($1,$2,$3)',[row.id,requestKey,body]);return {ticket:mapTicket(row)}}
    const original=(await client.query('SELECT * FROM exchange_support_tickets WHERE user_id=$1 AND request_key=$2',[user.id,requestKey])).rows[0];
    const first=(await client.query('SELECT body FROM exchange_support_messages WHERE ticket_id=$1 ORDER BY id LIMIT 1',[original.id])).rows[0];
    if(original.subject!==subject||original.department!==department||original.priority!==priority||first?.body!==body)throw conflict();
    return {ticket:mapTicket(original),replayed:true};
   });
  },
  async reply(user,id,input){
   const requestKey=key(input.requestKey),body=text(input.body,1,2000);
   return transaction(async client=>{
    const ticket=await own(client,user,id,true);
    const original=(await client.query('SELECT * FROM exchange_support_messages WHERE ticket_id=$1 AND request_key=$2',[id,requestKey])).rows[0];
    if(original){if(original.author!=='customer'||original.body!==body)throw conflict();return {ticket:mapTicket(ticket),message:mapMessage(original),replayed:true}}
    if(ticket.status==='closed')throw fail('Reopen the ticket before replying.','SUPPORT_TICKET_CLOSED',409);
    if(ticket.version!==input.expectedVersion)throw conflict();
    const message=(await client.query('INSERT INTO exchange_support_messages(ticket_id,request_key,body) VALUES($1,$2,$3) RETURNING *',[id,requestKey,body])).rows[0];
    const updated=(await client.query("UPDATE exchange_support_tickets SET status='open',version=version+1,updated_at=now() WHERE id=$1 RETURNING *",[id])).rows[0];
    return {ticket:mapTicket(updated),message:mapMessage(message)};
   });
  },
  async setStatus(user,id,input){
   if(!['open','closed'].includes(input.status)||!Number.isSafeInteger(input.expectedVersion))throw bad();
   return transaction(async client=>{
    const ticket=await own(client,user,id,true);
    if(ticket.status===input.status)return {ticket:mapTicket(ticket)};
    if(ticket.version!==input.expectedVersion)throw conflict();
    return {ticket:mapTicket((await client.query('UPDATE exchange_support_tickets SET status=$2,version=version+1,updated_at=now() WHERE id=$1 RETURNING *',[id,input.status])).rows[0])};
   });
  }
 };
}
