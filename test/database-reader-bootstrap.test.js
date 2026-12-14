import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {initializeReaderPassword,READER_PASSWORD_SQL} from '../src/infrastructure/security/database-reader-bootstrap.js';
const secret='ab'.repeat(32);
const settings=[{name:'pg_stat_statements.track',setting:'top'},{name:'log_statement',setting:'none'},{name:'log_min_duration_statement',setting:'-1'},{name:'log_parameter_max_length_on_error',setting:'0'}];
function client(pg,queries){return {async query(sql,params){queries.push(sql);if(sql.includes('FROM pg_settings'))return {rows:settings};return pg.query(sql,params);}};}
test('Neon-compatible reader bootstrap uses bound plaintext, encrypts server-side and remains transactional',async()=>{
 const pg=new PGlite(),queries=[];
 try{
  await pg.exec('CREATE ROLE blackchin_dashboard_review_reader NOLOGIN');
  await pg.exec('BEGIN');
  await initializeReaderPassword(client(pg,queries),secret);
  assert.equal((await pg.query("SELECT rolcanlogin FROM pg_roles WHERE rolname='blackchin_dashboard_review_reader'")).rows[0].rolcanlogin,true);
  const stored=(await pg.query("SELECT rolpassword FROM pg_authid WHERE rolname='blackchin_dashboard_review_reader'")).rows[0].rolpassword;
  assert.notEqual(stored,secret);assert.match(stored,/^(SCRAM-SHA-256|md5)/);
  assert.equal(queries.some(sql=>sql.includes(secret)),false);
  assert.equal(READER_PASSWORD_SQL.includes('SCRAM-SHA-256'),false);
  await pg.exec('ROLLBACK');
  assert.equal((await pg.query("SELECT rolcanlogin FROM pg_roles WHERE rolname='blackchin_dashboard_review_reader'")).rows[0].rolcanlogin,false);
 }finally{await pg.close();}
});
test('reader bootstrap refuses unsafe logging and invalid credentials before binding the secret',async()=>{
 const queries=[];
 const db={async query(sql){queries.push(sql);return {rows:settings.map(row=>row.name==='pg_stat_statements.track'?{...row,setting:'all'}:row)};}};
 await assert.rejects(()=>initializeReaderPassword(db,secret),/statement logging/);
 assert.equal(queries.some(sql=>sql.includes('set_config')),false);
 await assert.rejects(()=>initializeReaderPassword(db,"quote'"),/Generated reader/);
});
test('password initialization error context does not expose the bound password',async()=>{
 const pg=new PGlite(),queries=[];
 try{
  await pg.exec('BEGIN');
  await assert.rejects(()=>initializeReaderPassword(client(pg,queries),secret),error=>{
   assert.equal(error.message,'Private reader password initialization failed');assert.equal(JSON.stringify(error).includes(secret),false);return true;
  });
  await pg.exec('ROLLBACK');
 }finally{await pg.close();}
});
