import Fastify from 'fastify';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { verifyPassword } from '../../core/dashboard/dashboard-auth.service.js';
import { decodeTotpSecret, verifyTotp } from './totp.js';
import { digest, safeEqual, reviewAuthorityRequest } from './authority-review.js';

const COOKIE = '__Secure-bc_authority_review';
const PREFIX = '/authority-review';
const MAX_SESSIONS = 100;
export function createAuthorityReviewServer({ db, users, origin, now = () => Date.now() }) {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.origin !== origin || users.length < 2 ||
      new Set(users.map(user => user.username)).size !== users.length ||
      users.filter(user=>user.role==='second_approver').length!==1 || users.some(user=>!['viewer','second_approver'].includes(user.role))) throw new Error('Independent HTTPS origin, distinct users and exactly one designated second approver required');
  for (const user of users) decodeTotpSecret(user.totpSecret);
  const app = Fastify({ logger: false, bodyLimit: 4096, trustProxy: false });
  const sessions = new Map(), attempts = new Map();
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('Cache-Control','no-store').header('X-Content-Type-Options','nosniff')
      .header('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'");
    return payload;
  });
  app.addHook('preHandler', async (request, reply) => {
    if (request.method !== 'GET' && request.headers.origin !== origin) return reply.code(403).send({ error: 'Origin rejected' });
    for (const [key,value] of sessions) if (value.expires <= now()) sessions.delete(key);
    if ([`${PREFIX}/`,`${PREFIX}/panel.js`,`${PREFIX}/panel.css`,`${PREFIX}/login`].includes(request.url.split('?')[0])) return;
    const token = request.headers.cookie?.split(';').map(v => v.trim()).find(v => v.startsWith(COOKIE+'='))?.slice(COOKIE.length+1);
    const session = token ? sessions.get(digest(token)) : null;
    if (!session || session.expires <= now()) return reply.code(401).send({ error: 'Independent login required' });
    if (request.method !== 'GET' && !safeEqual(request.headers['x-csrf-token'],session.csrf)) return reply.code(403).send({ error: 'CSRF rejected' });
    request.reviewer = session.username;
    request.canApprove = session.role === 'second_approver';
  });
  app.get(`${PREFIX}/`, async (_request, reply) => reply.type('text/html').send(await readFile(new URL('./authority-review-panel.html',import.meta.url),'utf8')));
  app.get(`${PREFIX}/panel.js`, async (_request, reply) => reply.type('application/javascript').send(await readFile(new URL('./authority-review-panel.js',import.meta.url),'utf8')));
  app.get(`${PREFIX}/panel.css`, async (_request, reply) => reply.type('text/css').send(await readFile(new URL('./authority-review-panel.css',import.meta.url),'utf8')));
  app.post(`${PREFIX}/login`, async (request, reply) => {
    for (const [key,value] of attempts) if (value.until <= now()) attempts.delete(key);
    const username = typeof request.body?.username === 'string' ? request.body.username : '';
    const key = digest(username);
    const current = attempts.get(key) ?? { count: 0, until: now()+60000 };
    if (current.count >= 5 || attempts.size >= 1000 || sessions.size >= MAX_SESSIONS) return reply.code(429).send({ error:'Too many attempts; wait one minute' });
    current.count++; attempts.set(key,current);
    const user = users.find(value => value.username === username);
    if (!user || typeof request.body?.password !== 'string' || request.body.password.length>256 ||
        !await verifyPassword(request.body.password,user.passwordHash)) return reply.code(401).send({ error:'Invalid credentials or MFA' });
    const step = verifyTotp(decodeTotpSecret(user.totpSecret),request.body.totp,now());
    if (step === null) return reply.code(401).send({ error:'Invalid credentials or MFA' });
    const consumed = await db.query(`INSERT INTO authority_reviewer_totp(username,last_step) VALUES($1,$2)
      ON CONFLICT(username) DO UPDATE SET last_step=EXCLUDED.last_step
      WHERE authority_reviewer_totp.last_step<EXCLUDED.last_step RETURNING username`, [username,step]);
    if (consumed.rowCount !== 1) return reply.code(401).send({ error:'MFA code already used; wait for a new code' });
    const token = randomBytes(32).toString('base64url'), csrf=randomBytes(32).toString('base64url');
    sessions.set(digest(token),{ username,role:user.role,csrf,expires:now()+15*60000 });
    reply.header('Set-Cookie',`${COOKIE}=${token}; Path=${PREFIX}/; Secure; HttpOnly; SameSite=Strict; Max-Age=900`);
    return { username,csrf,canApprove:user.role==='second_approver' };
  });
  app.get(`${PREFIX}/requests`, async () => ({ items:(await db.query(`SELECT reference,context,status,reviewers,
    max_fee_lamports,created_at,expires_at,grant_expires_at FROM authority_review_requests ORDER BY created_at DESC LIMIT 100`)).rows }));
  app.post(`${PREFIX}/requests/:reference/:action`, async (request,reply) => {
    if (!request.canApprove) return reply.code(403).send({error:'Only the designated second administrator may decide'});
    try {
      return await reviewAuthorityRequest(db,{ reference:request.params.reference,reviewer:request.reviewer,action:request.params.action,isSecondApprover:request.canApprove,expiresAt:request.body?.expiresAt });
    } catch { return reply.code(409).send({ error:'Expired, conflicting, or already reviewed by this administrator' }); }
  });
  app.post(`${PREFIX}/logout`, async (request,reply) => {
    for (const [key,value] of sessions) if (value.username===request.reviewer) sessions.delete(key);
    reply.header('Set-Cookie',`${COOKIE}=; Path=${PREFIX}/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`);
    return { ok:true };
  });
  app.setErrorHandler((_error,_request,reply) => reply.code(500).send({error:'Authority review unavailable'}));
  return app;
}
