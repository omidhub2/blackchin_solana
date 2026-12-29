'use client';
import {useI18n} from './i18n';
import {useCallback,useEffect,useState,type FormEvent,type ReactNode} from 'react';
import {ArrowUpRight,ArrowRight,Plus,ShieldCheck,Wallet,ScanLine,Lock,LoaderCircle,ArrowLeft,AlertCircle} from 'lucide-react';
import {QRCodeSVG} from 'qrcode.react';
import {ThemePicker} from './theme';
import {WalletWorkspace} from './wallet-workspace';
import {SplashScreen} from './splash';
type User={id:string;email:string;name:string;status:string;mfaEnabled:boolean};
function Brand({ light = false }: {
    light?: boolean;
}) {
 const {t}=useI18n();
 return <span className={'brand ' + (light ? 'brand-light' : '')}><span className="brand-symbol"><img src="/brand/symbol.png" alt=""/></span><span className="brand-wordmark"><img src="/brand/wordmark.png" alt="Walwel"/></span></span>; }
function Spinner() {
 const {t}=useI18n();
 return <LoaderCircle size={18} className="spin" aria-label={t("Loading")}/>; }
function Field({ label, children }: {
    label: string;
    children: ReactNode;
}) {
 const {t}=useI18n();
 return <label className="field"><span>{t(label)}</span>{children}</label>; }
function Totp({ value, onChange }: {
    value: string;
    onChange: (s: string) => void;
}) {
 const {t}=useI18n();
 return <Field label={t("Authenticator code")}><input autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required value={value} onChange={e => onChange(e.target.value.replace(/\D/g, ''))} placeholder={t("000 000")} className="totp"/></Field>; }
export default function Home(){
 const {t}=useI18n();

 const [splashElapsed,setSplashElapsed]=useState(false);
 const [user,setUser]=useState<User|null>(null),[csrf,setCsrf]=useState(''),[loading,setLoading]=useState(true),[signup,setSignup]=useState(false);
 const [mode,setMode]=useState<'login'|'register'|'recover'>('login'),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [recovery,setRecovery]=useState<{words:string[];activationCode:string}|null>(null),[backed,setBacked]=useState(false),[enrollment,setEnrollment]=useState<{secret:string;uri:string}|null>(null),[totp,setTotp]=useState('');
 const request=useCallback(async(path:string,body?:unknown)=>{
  const response=await fetch('/api/walwel'+path,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json',...(body===undefined?{}:{'Content-Type':'application/json','X-CSRF-Token':csrf})},body:body===undefined?undefined:JSON.stringify(body)});
  let result;try{result=await response.json();}catch{throw Error('The server is unavailable. Check pending requests before retrying.');}
  if(!response.ok){if(response.status===401&&result.error==='UNAUTHENTICATED')setUser(null);throw Error(result.message??'The request could not be completed.');}return result;
 },[csrf]);
 async function session(){const result=await request('/auth/session');setUser(result.user);setCsrf(result.csrf??'');setSignup(result.signupEnabled===true);return result.user as User|null;}
 useEffect(()=>{session().catch(e=>setError(e.message)).finally(()=>setLoading(false));},[]);
 useEffect(() => {
  const timer = window.setTimeout(() => setSplashElapsed(true), 3000);
  return () => window.clearTimeout(timer);
 }, []);

 const run=async(fn:()=>Promise<void>)=>{if(busy)return;setBusy(true);setError('');try{await fn();}catch(e){setError(e instanceof Error?e.message:'Request failed.');}finally{setBusy(false);}};
 const applyAuth=(result:{user:User;csrf:string;recoveryPhrase?:string[];activationCode?:string})=>{setUser(result.user);setCsrf(result.csrf);if(result.recoveryPhrase&&result.activationCode)setRecovery({words:result.recoveryPhrase,activationCode:result.activationCode});};
 async function authenticate(event:FormEvent<HTMLFormElement>){event.preventDefault();const form=Object.fromEntries(new FormData(event.currentTarget));await run(async()=>{applyAuth(await request('/auth/'+mode,form));setTotp('');});}
 const logout=()=>run(async()=>{await request('/auth/logout',{});setUser(null);setRecovery(null);setEnrollment(null);setCsrf('');setMode('login');});
 useEffect(()=>{
 const params=new URLSearchParams(window.location.search);
 if(params.get('mode')==='register')setMode('register');
 if(user?.status==='active'&&user.mfaEnabled&&params.get('next')==='/exchange')window.location.replace('/exchange');
 },[user?.status,user?.mfaEnabled]);
 const showSplash=loading||!splashElapsed;
 const launch=(content:ReactNode)=><>
  <div className="wallet-launch-content" inert={showSplash} aria-hidden={showSplash?true:undefined}>{content}</div>
  {showSplash&&<div className="wallet-launch-splash"><SplashScreen/></div>}
 </>;
    if (loading)
        return launch(null);
    if (!user)
        return launch(<main className="auth-shell"><section className="auth-story"><Brand light/><div className="story-copy"><span className="eyebrow light">{t("A LITTLE SIMPLER. A LOT MORE YOU.")}</span><h1>{t("Your crypto.")}<br />{t("A clearer")}<br /><em>{t("perspective.")}</em></h1><p>{t("A calm place to send, receive and make your next move.")}</p><div className="story-coins" aria-hidden="true"><div className="orbit orbit-one"/><div className="orbit orbit-two"/><div className="coin-big"><span className="sol-mark">≋</span></div><div className="coin-small"><ArrowUpRight size={35}/></div><span className="float-tag"><ShieldCheck size={15}/> {t("Built around your security")}</span></div></div><span className="story-footer">{t("THE WALWEL WAY")}{" "}<span>{t("Simple by design.")}</span></span></section><section className="auth-panel"><ThemePicker floating/><div className="mobile-brand"><Brand /></div><div className="auth-card"><span className="eyebrow">{t("YOUR EVERYDAY WALLET")}</span><h2>{mode === 'login' ? t('Welcome back.') : mode === 'register' ? t('Make yourself at home.') : t('A fresh start.')}</h2><p className="muted">{mode === 'login' ? t('Your next move starts here.') : mode === 'register' ? t('Create your account, save your recovery words, then secure your wallet.') : t('Recover your account with your 12 recovery words. Your old sessions will be revoked.')}</p><form onSubmit={authenticate} key={mode}>{mode === 'register' && <Field label={t("Your name")}><input name="name" autoComplete="name" required maxLength={80} placeholder={t("How should we call you?")}/></Field>}<Field label={t("Email address")}><input type="email" name="email" autoComplete="username" required placeholder={t("you@example.com")}/></Field>{mode === 'recover' && <Field label={t("12 account recovery words")}><textarea name="recoveryPhrase" required autoComplete="off" spellCheck={false} rows={3} placeholder={t("Enter all 12 words in order")}/></Field>}<Field label={mode === 'recover' ? t('New password') : t('Password')}><input type="password" name="password" minLength={12} maxLength={256} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required placeholder={mode === 'login' ? t('Enter your password') : t('At least 12 characters')}/></Field>{mode === 'login' && <Field label={t("Authenticator code")}><input name="totp" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" required placeholder={t("6-digit verification code")}/></Field>}{error && <div role="alert" className="alert"><AlertCircle size={18}/>{t(error)}</div>}<button disabled={busy} className="primary wide">{busy ? <Spinner /> : null}{mode === 'login' ? t('Open my wallet') : mode === 'register' ? t('Create account') : t('Recover account')}<ArrowRight size={18}/></button></form><div className="auth-links">{mode === 'login' ? <><button onClick={() => { setMode('recover'); setError(''); }}>{t("Recover your account")}</button>{signup && <p>{t("New around here?")}{" "}<button onClick={() => { setMode('register'); setError(''); }}>{t("Create a wallet")}{" "}<ArrowUpRight size={14}/></button></p>}</> : <button onClick={() => { setMode('login'); setError(''); }}><ArrowLeft size={14}/> {t("Back to sign in")}</button>}</div><div className="security-note"><Lock size={15}/><span>{t("Server-custodied wallets · Password + Authenticator")}</span></div></div><span className="auth-foot">{t("Walwel Wallet")}{" "}<span>{t("Made for your next move.")}</span></span></section></main>);
    if (user.status !== 'active')
        return launch(<main className="onboarding"><ThemePicker floating/><Brand /><section className="onboarding-card"><div className="step-dots"><span className="done"/><span className={user.status === 'pending_mfa' ? 'done' : ''}/><span /></div><span className="eyebrow">{user.status === 'pending_backup' ? t('01 / YOUR RECOVERY KIT') : t('02 / ONE MORE LAYER')}</span><h1>{user.status === 'pending_backup' ? t('Keep your way back.') : t('Make it yours. Securely.')}</h1><p className="muted">{user.status === 'pending_backup' ? t('These 12 words recover your Walwel account. They are not your blockchain wallet seed. Keep them offline and private.') : t('Add Walwel to your Authenticator app, then enter a fresh six-digit code.')}</p>{user.status === 'pending_backup' ? (recovery ? <><div className="recovery-grid">{recovery.words.map((word, i) => <div key={i}><span>{i + 1}</span>{word}</div>)}</div><div className="activation-code"><small>{t("ONE-TIME ACTIVATION CODE")}</small><code>{recovery.activationCode}</code></div><label className="checkbox"><input type="checkbox" checked={backed} onChange={e => setBacked(e.target.checked)}/> {t("I saved these words somewhere private.")}</label><button className="primary wide" disabled={!backed || busy} onClick={() => run(async () => { await request('/auth/activate', { activationCode: recovery.activationCode, backupConfirmed: true }); setRecovery(null); setBacked(false); await session(); })}>{t("I saved my recovery kit")}{" "}<ArrowRight size={18}/></button></> : <div className="alert">{t("This recovery kit was only displayed once. Sign out and use your saved recovery words to recover the account if activation was interrupted.")}</div>) : <>{!enrollment ? <button className="primary wide" disabled={busy} onClick={() => run(async () => setEnrollment(await request('/auth/mfa/setup', {})))}>{t("Set up Authenticator")}{" "}<ScanLine size={18}/></button> : <><div className="qr-box"><QRCodeSVG value={enrollment.uri} size={180} level="M"/></div><details className="manual-key"><summary>{t("Can&apos;t scan? Use the setup key")}</summary><code>{enrollment.secret}</code></details><form onSubmit={e => { e.preventDefault(); run(async () => { applyAuth(await request('/auth/mfa/verify', { totp })); setEnrollment(null); setTotp(''); }); }}><Totp value={totp} onChange={setTotp}/><button className="primary wide" disabled={busy}>{busy ? <Spinner /> : <ShieldCheck size={18}/>}{t("Activate my account")}</button></form></>}</>}{error && <div className="alert" role="alert">{t(error)}</div>}<button className="text-button" onClick={logout}>{t("Sign out")}</button></section></main>);
    return launch(<WalletWorkspace key={user.id} user={user} request={request} onLogout={logout}/>);
}
