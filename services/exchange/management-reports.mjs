import {fail} from '../../apps/walwel/server/auth.mjs';
export function registerManagementReports({app,session,rate,db,core,authorize,config={},staffDb}){
 const route=(method,path,fn)=>app.route({method,url:'/api/management/admin/'+path,handler:async req=>{const staff=await authorize(db,await session(req),method!=='GET');await rate('reports:'+staff.id,100);return fn(req,staff)}});
 route('GET','staff',async(req,user)=>{
  if(user.adminRole!=='administrator')throw fail('Administrator access required.','ADMIN_FORBIDDEN',403);
  return {items:(await staffDb.query('SELECT u.id,u.email,u.status,s.role,s.active FROM walwel_users u JOIN management_staff s ON s.user_id=u.id ORDER BY u.created_at DESC LIMIT 100')).rows};
 });
 route('GET','reconciliation',async()=>({items:[],available:false,message:'دفترکل معاملاتی اکسچنج هنوز متصل نیست؛ تطبیق بدهی مشتریان با دارایی حضانتی قابل محاسبه نیست. موجودی مستقیم شبکه در بخش خزانه قابل مشاهده است.'}));
 route('GET','analytics',async()=>({items:(await db.query(`SELECT d::date AS day,
  (SELECT count(*)::int FROM walwel_users WHERE created_at>=d AND created_at<d+interval '1 day') AS customers,
  (SELECT count(*)::int FROM exchange_child_accounts WHERE created_at>=d AND created_at<d+interval '1 day') AS addresses,
  (SELECT count(*)::int FROM exchange_support_tickets WHERE created_at>=d AND created_at<d+interval '1 day') AS tickets
  FROM generate_series(current_date-13,current_date,interval '1 day') d ORDER BY d`)).rows}));
 route('GET','referrals',async()=>({items:(await db.query('SELECT r.invited_user,u.email AS invited_email,r.referrer_user,p.email AS referrer_email,r.created_at FROM exchange_referrals r JOIN walwel_users u ON u.id=r.invited_user JOIN walwel_users p ON p.id=r.referrer_user ORDER BY r.created_at DESC LIMIT 100')).rows,rules:(await db.query('SELECT commission_bps,enabled,updated_at FROM exchange_referral_rules WHERE id=1')).rows[0],attributionConnected:false}));
 route('GET','commissions',async()=>({items:(await db.query('SELECT id,referrer_user,trade_reference,asset_symbol,trading_fee_atomic::text,commission_bps,amount_atomic::text,created_at FROM exchange_commissions ORDER BY id DESC LIMIT 100')).rows,settlementEnabled:false,sourceConnected:false}));
 route('POST','referrals/rules',async(req,user)=>{
  const bps=req.body?.commissionBps;
  if(user.adminRole!=='administrator')throw fail('Administrator access required.','ADMIN_FORBIDDEN',403);
  if(!Number.isInteger(bps)||bps<0||bps>10000||typeof req.body.enabled!=='boolean')throw fail('Use integer basis points between 0 and 10000.','INVALID_INPUT',400);
  const c=await db.connect();try{await c.query('BEGIN');await c.query('UPDATE exchange_referral_rules SET commission_bps=$1,enabled=$2,updated_at=now() WHERE id=1',[bps,req.body.enabled]);await c.query("INSERT INTO exchange_admin_audit(staff_actor,event,target,details) VALUES($1,'referral.rule.updated','1',$2)",[user.id,JSON.stringify({bps,enabled:req.body.enabled})]);await c.query('COMMIT');return {ok:true}}catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}
 });
 for(const section of ['orders','trades','banking'])route('GET',section,async()=>({items:[],available:false,message:'سرویس اجرای '+({orders:'سفارش‌ها',trades:'معاملات',banking:'تسویه بانکی'}[section])+' هنوز به اکسچنج متصل نیست؛ دادهٔ ساختگی نمایش داده نمی‌شود.'}));
 route('GET','transfers',async req=>{
  const userId=req.query?.userId,networkId=req.query?.networkId;
  if(typeof userId!=='string'||!/^[0-9a-f-]{36}$/.test(userId)||typeof networkId!=='string')return {items:[],requiresCustomer:true,message:'برای خواندن گردش واقعی ولت، مشتری و شبکه را انتخاب کنید.'};
  const row=(await db.query('SELECT * FROM exchange_child_accounts WHERE user_id=$1 AND network_id=$2',[userId,networkId])).rows[0];if(!row)throw fail('Customer address not found.','NOT_FOUND',404);
  if(networkId==='solana-mainnet')return {source:'core',...(await core.request('GET','/wallets/'+encodeURIComponent(row.address)+'/activity?limit=40'))};
  const base='/networks/'+encodeURIComponent(networkId);
  const results=await Promise.all(['deposits','withdrawals'].map(async kind=>{const d=await core.request('GET',base+'/'+kind);return (d.items??[]).filter(item=>String(item.account_id)===String(row.core_account_id)).map(item=>({...item,resource:kind}))}));
  return {source:'core',items:results.flat(),boundedHistory:true,message:'گردش این آدرس از آخرین رکوردهای قابل دریافت هسته خوانده می‌شود؛ گزارش کامل حسابداری نیست.'};
 });
 route('GET','wallet-assets',async(req,user)=>{
  if(user.adminRole==='support')throw fail('Treasury access required.','ADMIN_FORBIDDEN',403);
  const id=req.query?.networkId??'bsc-mainnet',root=config.roots?.[id];if(!root)throw fail('Select a configured network.','INVALID_NETWORK',400);
  const base=id==='solana-mainnet'?'':'/networks/'+encodeURIComponent(id);
  const result=await core.request('GET',id==='solana-mainnet'?'/hd-wallets/'+encodeURIComponent(root)+'/accounts':base+'/accounts?rootId='+encodeURIComponent(root));
  const rows=result.items??result.accounts??[],items=[];
  for(const row of rows.slice(0,20)){
   const address=row.address??row.publicKey;let amount=null;
   try{const balance=await core.request('GET',id==='solana-mainnet'?'/wallets/'+encodeURIComponent(address)+'/balance':base+'/accounts/'+encodeURIComponent(row.id)+'/balance?assetId='+encodeURIComponent(id+':native'),{timeoutMs:3000});amount=balance.amountAtomic??balance.lamports??null}catch{}
   items.push({network:id,root,child:String(row.account_index??row.accountIndex),address,nativeAtomic:amount});
  }
  return {items,bounded:true,message:'موجودی بومی حداکثر ۲۰ آدرس HD اصلی، به واحد اتمی؛ دارایی خزانه با اعتبار معاملاتی کاربران یکی نیست.'};
 });
 route('GET','system',async()=>{
  const items=[];
  for(const network of Object.keys(config.roots??{})){
   try{if(network==='solana-mainnet'){const identity=await core.request('GET','/identity',{timeoutMs:4000});items.push({service:network,status:'identity reachable',tenant:String(identity.tenantId),execution:'not probed'})}
   else{const h=await core.request('GET','/networks/'+encodeURIComponent(network)+'/health',{timeoutMs:4000});items.push({service:network,ready:h.ready===true,executionReady:h.executionReady===true})}}
   catch{items.push({service:network,status:'unavailable'})}
  }
  return {items:[...items,{service:'matching',status:'not connected'},{service:'banking',status:'not connected'},{service:'referral-attribution',status:'not connected'}]};
 });
}
