import Fastify from 'fastify';
import { randomBytes } from 'node:crypto';
import { fail, hash, publicUser } from './auth.mjs';
export function createWalwelApp({ db, auth, wallets, origin, signupEnabled = false, development = false, application = "walwel", support = null, admin = null }) {
    if(!['walwel','exchange','management'].includes(application))throw new Error('Unknown account application');
    const apiPrefix='/api/'+application;
    const parsed = new URL(origin);
    if (parsed.origin !== origin || (!development && parsed.protocol !== 'https:'))
        throw new Error('Exact HTTPS Walwel origin required');
    const app = Fastify({ logger: false, bodyLimit: 8192, requestTimeout: 90000, trustProxy: address => address === '127.0.0.1' || address === '::1' });
    const cookie = development ? application+'_dev_session' : '__Host-'+application+'-session';
    function token(req) { const value = (req.headers.cookie ?? '').split(';').map(x => x.trim()).find(x => x.startsWith(cookie + '=')); return value?.slice(cookie.length + 1); }
    async function rate(key, max = 12) {
        const result = await db.query(`INSERT INTO walwel_rate_limits(key,count,expires_at) VALUES($1,1,now()+interval '10 minutes')
    ON CONFLICT(key) DO UPDATE SET count=CASE WHEN walwel_rate_limits.expires_at<now() THEN 1 ELSE walwel_rate_limits.count+1 END,
    expires_at=CASE WHEN walwel_rate_limits.expires_at<now() THEN now()+interval '10 minutes' ELSE walwel_rate_limits.expires_at END RETURNING count`, [hash(key)]);
        if (result.rows[0].count > max)
            throw fail('Too many attempts. Try again in ten minutes.', 'RATE_LIMITED', 429);
    }
    const session = async (req, active = true) => {
        const user = await auth.authenticate(token(req));
        if (!user)
            throw fail('Please sign in.', 'UNAUTHENTICATED', 401);
        if (active && (user.status !== 'active' || !user.mfa_verified))
            throw fail('Finish account activation first.', 'ACTIVATION_REQUIRED', 403);
        if (req.method !== 'GET' && !auth.csrf(user, req.headers['x-csrf-token']))
            throw fail('Refresh your session and try again.', 'CSRF_REJECTED', 403);
        return user;
    };
    const loginResult = (reply, result) => { const { token: secret, ...body } = result; reply.header('Set-Cookie', `${cookie}=${secret}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${result.user.status === 'active' ? 28800 : 1200}${development ? '' : '; Secure'}`); return body; };
    app.addHook('onRequest', async (req, reply) => {
        reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff');
        if (!['GET', 'HEAD'].includes(req.method)) {
            if (req.headers.origin !== origin)
                throw fail('Untrusted request origin.', 'ORIGIN_REJECTED', 403);
            if (!req.headers['content-type']?.startsWith('application/json'))
                throw fail('JSON content required.', 'INVALID_CONTENT_TYPE', 415);
            await rate('write:' + req.ip, 120);
        }
    });
    app.setErrorHandler((error, req, reply) => {
        const known = Number.isInteger(error.statusCode) && error.statusCode >= 400 && error.statusCode < 500;
        reply.code(known ? error.statusCode : 503).send({ error: known ? error.code : 'SERVICE_UNAVAILABLE', message: known ? error.message : 'This service is temporarily unavailable. Check pending requests before retrying.' });
    });
    const route = (method, url, handler) => app.route({ method, url: apiPrefix + url, handler: async (req, reply) => {
        if (!url.startsWith('/auth/') && url !== '/health') {
            // Legacy requests without a network keep their original configured runtime.
            // Explicit selections are never silently routed to Solana.
            const queryId = req.query?.networkId;
            const bodyId = req.body?.networkId;
            if(queryId!==undefined&&bodyId!==undefined&&queryId!==bodyId)throw fail('Select one network for this request.','NETWORK_MISMATCH',409);
            if (queryId !== undefined || bodyId !== undefined) await session(req);
            if (queryId !== undefined) wallets.assertNetworkSelection(queryId);
            if (bodyId !== undefined) wallets.assertNetworkSelection(bodyId);
        }
        return handler(req, reply);
    } });
    route('GET', '/health', async () => { await db.query('SELECT 1'); return { ok: true, service: application,multichainEnabled:typeof wallets.accountAssets==='function' }; });
    route('GET', '/auth/session', async (req) => {
        const user = await auth.authenticate(token(req));
        if (!user)
            return { user: null, signupEnabled };
        // A readable CSRF token is freshly rotated; the opaque session stays HttpOnly.
        const csrf = randomBytes(32).toString('base64url');
        await db.query('UPDATE walwel_sessions SET csrf_hash=$2 WHERE token_hash=$1', [hash(token(req)), hash(csrf)]);
        return { user: publicUser(user), csrf, signupEnabled };
    });
    route('POST', '/auth/register', async (req, reply) => { if (!signupEnabled)
        throw fail('Registration is currently by invitation.', 'SIGNUP_DISABLED', 403); await rate('register:' + req.ip, 5); return loginResult(reply, await auth.register(req.body ?? {})); });
    route('POST', '/auth/login', async (req, reply) => { await rate('login-ip:' + req.ip, 30); await rate('login-email:' + String(req.body?.email).toLowerCase(), 10); return loginResult(reply, await auth.login(req.body ?? {})); });
    route('POST', '/auth/recover', async (req, reply) => { await rate('recover-ip:' + req.ip, 10); await rate('recover-email:' + String(req.body?.email).toLowerCase(), 5); return loginResult(reply, await auth.recover(req.body ?? {})); });
    route('POST', '/auth/activate', async (req) => auth.activate(await session(req, false), req.body ?? {}));
    route('POST', '/auth/mfa/setup', async (req) => auth.setupMfa(await session(req, false)));
    route('POST', '/auth/mfa/verify', async (req, reply) => { const user = await session(req, false); await rate('enroll:' + user.id, 8); return loginResult(reply, await auth.verifyEnrollment(user, req.body?.totp)); });
    route('POST', '/auth/logout', async (req, reply) => { await session(req, false); await auth.logout(token(req)); reply.header('Set-Cookie', `${cookie}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${development ? '' : '; Secure'}`); return { ok: true }; });
    if(application==='management'&&admin)admin({app,session,rate});
    if(application==='exchange'){
        if(admin)admin({app,session,rate});
        route('GET','/orders',async req=>{await session(req,false);return {executionEnabled:false,historyAvailable:false,items:[]};});
        route('GET','/support/status',async req=>{await session(req,false);return {enabled:!!support,attachmentsEnabled:false,staffReplyEnabled:false};});
        if(support){
            route('GET','/support/tickets',async req=>support.list(await session(req,false),req.query??{}));
            route('GET','/support/tickets/:id',async req=>support.thread(await session(req,false),req.params.id,req.query??{}));
            route('POST','/support/tickets',async req=>{const user=await session(req,false);await rate('support-create:'+user.id,10);return support.create(user,req.body??{});});
            route('POST','/support/tickets/:id/messages',async req=>{const user=await session(req,false);await rate('support-reply:'+user.id,30);return support.reply(user,req.params.id,req.body??{});});
            route('POST','/support/tickets/:id/status',async req=>{const user=await session(req,false);await rate('support-status:'+user.id,30);return support.setStatus(user,req.params.id,req.body??{});});
        }
    }
    route('GET', '/wallets', async (req) => wallets.overview(await session(req),req.query?.networkId));
    route('GET', '/networks', async (req) => { await session(req); return wallets.networkCatalog(); });
    route('GET', '/assets', async req=>{const user=await session(req);if(!wallets.assets)throw fail('Asset selection is not activated.','NETWORK_EXECUTION_UNAVAILABLE',409);return wallets.assets(user,req.query?.networkId);});
    route('POST', '/assets/visibility', async req=>{const user=await session(req);if(!wallets.setAssetVisibility)throw fail('Asset selection is not activated.','NETWORK_EXECUTION_UNAVAILABLE',409);return wallets.setAssetVisibility(user,req.body??{});});
    route('GET', '/accounts/:id/assets', async req=>{const user=await session(req);if(!wallets.accountAssets)throw fail('Asset selection is not activated.','NETWORK_EXECUTION_UNAVAILABLE',409);return wallets.accountAssets(user,req.params.id,req.query?.networkId);});
    if(application==='exchange')route('POST','/deposits/address',async req=>{const user=await session(req);await rate('deposit-address:'+user.id,30);return wallets.depositAddress(user,req.body??{});});
    route('POST', '/wallets', async (req) => { const user = await session(req); await rate('mfa:' + user.id, 10); return wallets.createRoot(user, req.body ?? {}); });
    route('POST', '/wallets/:id/accounts', async (req) => { const user = await session(req); await rate('mfa:' + user.id, 10); return wallets.createAccount(user, req.params.id, req.body ?? {}); });
    route('GET', '/accounts/:id/activity', async (req) => wallets.activity(await session(req), req.params.id,req.query?.networkId));
    route('POST', '/transfers/prepare', async (req) => wallets.prepare(await session(req), req.body ?? {}));
    route('POST', '/transfers/:id/confirm', async (req) => { const user = await session(req); await rate('mfa:' + user.id, 10); return wallets.confirm(user, req.params.id, req.body?.totp,req.body?.networkId); });
    route('GET', '/actions/:id', async (req) => wallets.action(await session(req), req.params.id,req.query?.networkId));
    route('POST', '/actions/:id/resume-setup', async (req) => { const user = await session(req); await rate('mfa:' + user.id, 10); return wallets.resumeSetup(user, req.params.id, req.body?.totp,req.body?.networkId); });
    route('GET', '/actions', async (req) => { const user = await session(req); const rows=(await db.query("SELECT id,kind,state,result,created_at,COALESCE(request->>'networkId','solana-mainnet') AS network_id FROM walwel_actions WHERE user_id=$1 AND state<>'prepared' AND ($2::text IS NULL OR COALESCE(request->>'networkId','solana-mainnet')=$2) ORDER BY created_at DESC LIMIT 30", [user.id,req.query?.networkId??null])).rows;return {items:rows}; });
    return app;
}
