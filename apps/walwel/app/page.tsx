'use client';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowUpRight, ArrowDownLeft, ArrowRight, Plus, Copy, Check, ChevronRight, ShieldCheck, Wallet, LayoutGrid, Activity, LogOut, ScanLine, X, RefreshCw, Eye, EyeOff, KeyRound, Globe, Lock, LoaderCircle, ExternalLink, ArrowLeft, CheckCircle2, AlertCircle } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { ThemePicker } from './theme';
type NetworkCatalog = {
    currentNetworkId: string | null;
    items: { id: string; name: string; family: string; environment: string; symbol: string; runtimeAvailable: boolean }[];
};
type User = {
    id: string;
    email: string;
    name: string;
    status: string;
    mfaEnabled: boolean;
};
type Account = {
    id: string;
    rootId: string;
    label: string;
    chain: string;
    network: string;
    address: string;
    index: number;
    kind: string;
    balanceLamports: string | null;
    error: string | null;
};
type Root = {
    id: string;
    label: string;
    state: string;
};
type Overview = {
    roots: Root[];
    accounts: Account[];
    executionEnabled: boolean;
};
type EventItem = {
    signature?: string;
    direction?: string;
    amountLamports?: string;
    status?: string;
    createdAt?: string;
    counterparty?: string;
};
type Action = {
    id: string;
    kind: string;
    state: string;
    created_at?: string;
    result?: {
        signature?: string;
        code?: string;
    };
};
type Estimate = {
    from: string;
    to: string;
    amountSol: string;
    estimatedFeeSol: string;
    totalRequiredSol: string;
};
type Transfer = {
    id: string;
    state: string;
    signature?: string;
    code?: string;
    estimate?: Estimate;
};
const short = (s: string) => s.length > 16 ? s.slice(0, 7) + '…' + s.slice(-6) : s;
const childName = (a: Account) => `Child ${a.index}`;
const sol = (s: string | null) => { if (s === null)
    return 'Unavailable'; const value = BigInt(s), whole = value / 1000000000n, fraction = (value % 1000000000n).toString().padStart(9, '0').replace(/0+$/, ''); return new Intl.NumberFormat('en-US').format(whole) + (fraction ? '.' + fraction : ''); };
function Brand({ light = false }: {
    light?: boolean;
}) { return <span className={'brand ' + (light ? 'brand-light' : '')}><span className="brand-symbol"><img src="/brand/symbol.png" alt=""/></span><span className="brand-wordmark"><img src="/brand/wordmark.png" alt="Walwel"/></span></span>; }
function Spinner() { return <LoaderCircle size={18} className="spin" aria-label="Loading"/>; }
function Modal({ title, children, onClose }: {
    title: string;
    children: ReactNode;
    onClose: () => void;
}) {
    const ref = useRef<HTMLDialogElement>(null);
    useEffect(() => { const el = ref.current; const previous = document.activeElement as HTMLElement; el?.showModal(); return () => { el?.close(); previous?.focus(); }; }, []);
    return <dialog ref={ref} className="dialog" aria-labelledby="walwel-dialog-title" onCancel={e => { e.preventDefault(); onClose(); }} onClick={e => { if (e.target === ref.current)
        onClose(); }}><div className="dialog-head"><h2 id="walwel-dialog-title">{title}</h2><button className="icon-button" onClick={onClose} aria-label="Close dialog"><X size={20}/></button></div>{children}</dialog>;
}
function CopyButton({ value }: {
    value: string;
}) { const [copied, setCopied] = useState(false); return <button className="icon-button" aria-label="Copy address" onClick={async () => { try {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
}
catch {
    setCopied(false);
} }}>{copied ? <Check size={17}/> : <Copy size={17}/>}</button>; }
function Field({ label, children }: {
    label: string;
    children: ReactNode;
}) { return <label className="field"><span>{label}</span>{children}</label>; }
function Totp({ value, onChange }: {
    value: string;
    onChange: (s: string) => void;
}) { return <Field label="Authenticator code"><input autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required value={value} onChange={e => onChange(e.target.value.replace(/\D/g, ''))} placeholder="000 000" className="totp"/></Field>; }
export default function Home() {
    const [user, setUser] = useState<User | null>(null), [csrf, setCsrf] = useState(''), [loading, setLoading] = useState(true), [signup, setSignup] = useState(false);
    const [mode, setMode] = useState<'login' | 'register' | 'recover'>('login'), [page, setPage] = useState('Overview'), [allData, setData] = useState<Overview | null>(null), [selected, setSelected] = useState(''), [activity, setActivity] = useState<EventItem[]>([]), [actions, setActions] = useState<Action[]>([]);
    const [balanceScope, setBalanceScope] = useState('all');
    const [networks, setNetworks] = useState<NetworkCatalog | null>(null), [networkId, setNetworkId] = useState('');
    const chosenNetwork = networks?.items.find(network => network.id === networkId);
    const networkUnavailable = Boolean(networks && !chosenNetwork?.runtimeAvailable);
    const data = networkUnavailable ? null : allData;
    const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState(''), [hide, setHide] = useState(false);
    const [recovery, setRecovery] = useState<{
        words: string[];
        activationCode: string;
    } | null>(null), [backed, setBacked] = useState(false), [enrollment, setEnrollment] = useState<{
        secret: string;
        uri: string;
    } | null>(null), [totp, setTotp] = useState('');
    const [modal, setModal] = useState<null | 'send' | 'receive' | 'create' | 'account' | 'resume'>(null), [rootId, setRootId] = useState(''), [transfer, setTransfer] = useState<Transfer | null>(null), [destination, setDestination] = useState(''), [amount, setAmount] = useState(''), [walletName, setWalletName] = useState('My wallet'), [walletKind, setWalletKind] = useState('hd_child');
    const request = useCallback(async (path: string, body?: unknown) => {
        const response = await fetch('/api/walwel' + path, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }) }, body: body === undefined ? undefined : JSON.stringify(body) });
        let result;
        try {
            result = await response.json();
        }
        catch {
            throw new Error('The server is unavailable. Check pending requests before retrying.');
        }
        if (!response.ok) {
            if (response.status === 401 && result.error === 'UNAUTHENTICATED') {
                setUser(null);
                setData(null);
            }
            throw new Error(result.message ?? 'The request could not be completed.');
        }
        return result;
    }, [csrf]);
    async function session() { const result = await request('/auth/session'); setUser(result.user); setCsrf(result.csrf ?? ''); setSignup(result.signupEnabled === true); return result.user as User | null; }
    useEffect(() => { session().catch(e => setError(e.message)).finally(() => setLoading(false)); }, []); // Initial session only; credentials never enter browser storage.
    const refresh = useCallback(async () => { if (user?.status !== 'active')
        return; const [overview, pending, catalog] = await Promise.all([request('/wallets'), request('/actions'), request('/networks')]); setNetworks(catalog); setNetworkId(current => catalog.items.some((n: { id: string }) => n.id === current) ? current : catalog.currentNetworkId ?? ''); overview.accounts = [...overview.accounts].sort((a: Account, b: Account) => overview.roots.findIndex((r: Root) => r.id === a.rootId) - overview.roots.findIndex((r: Root) => r.id === b.rootId) || a.index - b.index); setData(overview); setActions(pending.items); setSelected(current => overview.accounts.some((a: Account) => a.id === current) ? current : overview.accounts[0]?.id ?? ''); }, [request, user?.status]);
    useEffect(() => { refresh().catch(e => setError(e.message)); }, [refresh]);
    useEffect(() => { if (!selected || user?.status !== 'active')
        return; let cancelled = false; setActivity([]); request('/accounts/' + selected + '/activity').then(r => { if (!cancelled)
        setActivity(r.items); }).catch(e => { if (!cancelled)
        setError(e.message); }); return () => { cancelled = true; }; }, [selected, request, user?.status]);
    useEffect(() => { if (!transfer || !['executing', 'under_review'].includes(transfer.state))
        return; let stopped = false; const timer = setInterval(() => request('/actions/' + transfer.id).then(result => { if (!stopped) {
        setTransfer(t => t ? { ...t, state: result.state, ...result.result } : null);
        if (result.state === 'completed')
            refresh().catch(() => { });
    } }).catch(() => { }), 5000); return () => { stopped = true; clearInterval(timer); }; }, [transfer?.id, transfer?.state, request, refresh]);
    const run = async (fn: () => Promise<void>) => { if (busy)
        return; setBusy(true); setError(''); try {
        await fn();
    }
    catch (e) {
        setError(e instanceof Error ? e.message : 'Request failed.');
    }
    finally {
        setBusy(false);
    } };
    const account = data?.accounts.find(a => a.id === selected);
    const balanceAccounts = data?.accounts.filter(a => balanceScope === 'all' || balanceScope === 'root:' + a.rootId || balanceScope === 'account:' + a.id) ?? [];
    const total = balanceAccounts.length && balanceAccounts.every(a => a.balanceLamports !== null) ? balanceAccounts.reduce((n, a) => n + BigInt(a.balanceLamports!), 0n).toString() : null;
    const balanceTitle = balanceScope === 'all' ? 'TOTAL BALANCE' : balanceScope.startsWith('root:') ? 'WALLET BALANCE' : 'CHILD BALANCE';
    const balanceDescription = balanceScope === 'all' ? 'Across all your Solana accounts' : balanceScope.startsWith('root:') ? `${data?.roots.find(r => 'root:' + r.id === balanceScope)?.label ?? 'HD wallet'} / All children` : `${balanceAccounts[0]?.label ?? ''} / ${balanceAccounts[0] ? childName(balanceAccounts[0]) : ''}`;
    const chooseAccount = (id: string) => { setSelected(id); setBalanceScope('account:' + id); };
    const chooseBalance = (value: string) => {
        setBalanceScope(value);
        if (value.startsWith('account:')) setSelected(value.slice(8));
        if (value.startsWith('root:')) setSelected(current => data?.accounts.some(a => a.id === current && a.rootId === value.slice(5)) ? current : data?.accounts.find(a => a.rootId === value.slice(5))?.id ?? '');
    };
    useEffect(() => {
        if (!data || balanceScope === 'all') return;
        if (!data.roots.some(r => balanceScope === 'root:' + r.id) && !data.accounts.some(a => balanceScope === 'account:' + a.id)) setBalanceScope('all');
    }, [data, balanceScope]);
    const chooseNetwork = (id: string) => {
        if (busy) return;
        setNetworkId(id); setModal(null); setTransfer(null); setTotp(''); setError(''); setNotice('');
        setBalanceScope('all');
    };
    const open = (name: typeof modal) => { setError(''); setTotp(''); setTransfer(null); setModal(name); };
    const applyAuth = (result: {
        user: User;
        csrf: string;
        recoveryPhrase?: string[];
        activationCode?: string;
    }) => { setUser(result.user); setCsrf(result.csrf); if (result.recoveryPhrase && result.activationCode)
        setRecovery({ words: result.recoveryPhrase, activationCode: result.activationCode }); };
    async function authenticate(event: FormEvent<HTMLFormElement>) { event.preventDefault(); const form = Object.fromEntries(new FormData(event.currentTarget)); await run(async () => { const result = await request('/auth/' + mode, form); applyAuth(result); setTotp(''); }); }
    const logout = () => run(async () => { await request('/auth/logout', {}); setUser(null); setData(null); setRecovery(null); setEnrollment(null); setActivity([]); setActions([]); setCsrf(''); setMode('login'); });
    if (loading)
        return <main className="loading-screen"><ThemePicker floating/><Brand /><Spinner /><p>Opening your wallet…</p></main>;
    if (!user)
        return <main className="auth-shell"><section className="auth-story"><Brand light/><div className="story-copy"><span className="eyebrow light">A LITTLE SIMPLER. A LOT MORE YOU.</span><h1>Your crypto.<br />A clearer<br /><em>perspective.</em></h1><p>A calm place to send, receive and make your next move.</p><div className="story-coins" aria-hidden="true"><div className="orbit orbit-one"/><div className="orbit orbit-two"/><div className="coin-big"><span className="sol-mark">≋</span></div><div className="coin-small"><ArrowUpRight size={35}/></div><span className="float-tag"><ShieldCheck size={15}/> Built around your security</span></div></div><span className="story-footer">THE WALWEL WAY <span>Simple by design.</span></span></section><section className="auth-panel"><ThemePicker floating/><div className="mobile-brand"><Brand /></div><div className="auth-card"><span className="eyebrow">YOUR EVERYDAY WALLET</span><h2>{mode === 'login' ? 'Welcome back.' : mode === 'register' ? 'Make yourself at home.' : 'A fresh start.'}</h2><p className="muted">{mode === 'login' ? 'Your next move starts here.' : mode === 'register' ? 'Create your account, save your recovery words, then secure your wallet.' : 'Recover your account with your 12 recovery words. Your old sessions will be revoked.'}</p><form onSubmit={authenticate} key={mode}>{mode === 'register' && <Field label="Your name"><input name="name" autoComplete="name" required maxLength={80} placeholder="How should we call you?"/></Field>}<Field label="Email address"><input type="email" name="email" autoComplete="username" required placeholder="you@example.com"/></Field>{mode === 'recover' && <Field label="12 account recovery words"><textarea name="recoveryPhrase" required autoComplete="off" spellCheck={false} rows={3} placeholder="Enter all 12 words in order"/></Field>}<Field label={mode === 'recover' ? 'New password' : 'Password'}><input type="password" name="password" minLength={12} maxLength={256} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required placeholder={mode === 'login' ? 'Enter your password' : 'At least 12 characters'}/></Field>{mode === 'login' && <Field label="Authenticator code"><input name="totp" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" required placeholder="6-digit verification code"/></Field>}{error && <div role="alert" className="alert"><AlertCircle size={18}/>{error}</div>}<button disabled={busy} className="primary wide">{busy ? <Spinner /> : null}{mode === 'login' ? 'Open my wallet' : mode === 'register' ? 'Create account' : 'Recover account'}<ArrowRight size={18}/></button></form><div className="auth-links">{mode === 'login' ? <><button onClick={() => { setMode('recover'); setError(''); }}>Recover your account</button>{signup && <p>New around here? <button onClick={() => { setMode('register'); setError(''); }}>Create a wallet <ArrowUpRight size={14}/></button></p>}</> : <button onClick={() => { setMode('login'); setError(''); }}><ArrowLeft size={14}/> Back to sign in</button>}</div><div className="security-note"><Lock size={15}/><span>Server-custodied wallets · Password + Authenticator</span></div></div><span className="auth-foot">Walwel Wallet <span>Made for your next move.</span></span></section></main>;
    if (user.status !== 'active')
        return <main className="onboarding"><ThemePicker floating/><Brand /><section className="onboarding-card"><div className="step-dots"><span className="done"/><span className={user.status === 'pending_mfa' ? 'done' : ''}/><span /></div><span className="eyebrow">{user.status === 'pending_backup' ? '01 / YOUR RECOVERY KIT' : '02 / ONE MORE LAYER'}</span><h1>{user.status === 'pending_backup' ? 'Keep your way back.' : 'Make it yours. Securely.'}</h1><p className="muted">{user.status === 'pending_backup' ? 'These 12 words recover your Walwel account. They are not your blockchain wallet seed. Keep them offline and private.' : 'Add Walwel to your Authenticator app, then enter a fresh six-digit code.'}</p>{user.status === 'pending_backup' ? (recovery ? <><div className="recovery-grid">{recovery.words.map((word, i) => <div key={i}><span>{i + 1}</span>{word}</div>)}</div><div className="activation-code"><small>ONE-TIME ACTIVATION CODE</small><code>{recovery.activationCode}</code></div><label className="checkbox"><input type="checkbox" checked={backed} onChange={e => setBacked(e.target.checked)}/> I saved these words somewhere private.</label><button className="primary wide" disabled={!backed || busy} onClick={() => run(async () => { await request('/auth/activate', { activationCode: recovery.activationCode, backupConfirmed: true }); setRecovery(null); setBacked(false); await session(); })}>I saved my recovery kit <ArrowRight size={18}/></button></> : <div className="alert">This recovery kit was only displayed once. Sign out and use your saved recovery words to recover the account if activation was interrupted.</div>) : <>{!enrollment ? <button className="primary wide" disabled={busy} onClick={() => run(async () => setEnrollment(await request('/auth/mfa/setup', {})))}>Set up Authenticator <ScanLine size={18}/></button> : <><div className="qr-box"><QRCodeSVG value={enrollment.uri} size={180} level="M"/></div><details className="manual-key"><summary>Can&apos;t scan? Use the setup key</summary><code>{enrollment.secret}</code></details><form onSubmit={e => { e.preventDefault(); run(async () => { applyAuth(await request('/auth/mfa/verify', { totp })); setEnrollment(null); setTotp(''); }); }}><Totp value={totp} onChange={setTotp}/><button className="primary wide" disabled={busy}>{busy ? <Spinner /> : <ShieldCheck size={18}/>}Activate my account</button></form></>}</>}{error && <div className="alert" role="alert">{error}</div>}<button className="text-button" onClick={logout}>Sign out</button></section></main>;
    return <div className="app-shell"><a className="skip-link" href="#wallet-content">Skip to wallet content</a><aside className="sidebar"><Brand /><div className="workspace-chip"><span className="avatar tiny">{user.name.slice(0, 1).toUpperCase()}</span><div><strong>Personal space</strong><small>Your Walwel account</small></div><Lock size={13}/></div><nav aria-label="Main navigation">{[{ name: 'Overview', icon: LayoutGrid }, { name: 'My wallets', icon: Wallet }, { name: 'Activity', icon: Activity }, { name: 'Security', icon: ShieldCheck }].map(item => <button key={item.name} className={page === item.name ? 'nav-item active' : 'nav-item'} onClick={() => { setPage(item.name); setError(''); }}><item.icon size={20}/><span>{item.name}</span>{page === item.name && <span className="nav-dot"/>}</button>)}</nav><div className="sidebar-bottom"><div className="protection-card"><span className="shield-orb"><ShieldCheck size={22}/></span><strong>A little peace of mind.</strong><p>Two-step verification is on. Your keys stay in protected server custody.</p><button onClick={() => setPage('Security')}>Your security <ArrowUpRight size={15}/></button></div><button className="nav-item" onClick={logout} disabled={busy}><LogOut size={18}/> Sign out</button><span className="sidebar-caption">WALWEL · MAKE YOUR MOVE</span></div></aside><div className="main-shell"><header className="topbar"><div className="breadcrumb">Personal space <ChevronRight size={14}/><strong>{page}</strong></div><div className="topbar-right"><ThemePicker/><label className="network-picker"><span className="sr-only">Wallet network</span><select aria-label="Wallet network" value={networkId} disabled={busy || !networks} onChange={event => chooseNetwork(event.target.value)}>{!networks && <option value="">Loading networks</option>}{networks?.items.map(network => <option key={network.id} value={network.id}>{network.name}{network.runtimeAvailable ? '' : ' / Coming soon'}</option>)}</select></label><button className="avatar" onClick={() => setPage('Security')} aria-label="Account settings">{user.name.slice(0, 1).toUpperCase()}</button></div></header><main className="content" id="wallet-content"><div className="page-heading"><div><span className="eyebrow">YOUR SPACE, YOUR PACE</span><h1>{page === 'Overview' ? `Good to see you, ${user.name.split(' ')[0]}.` : page === 'My wallets' ? 'A home for every wallet.' : page === 'Activity' ? 'Every move, in view.' : 'A little peace of mind.'}</h1><p className="muted">{page === 'Overview' ? 'A clear view of what’s yours.' : page === 'My wallets' ? 'Your HD wallets and accounts, neatly together.' : page === 'Activity' ? 'Real transfers and the requests behind them.' : 'Your account. Your recovery. Your control.'}</p></div><button className="icon-button refresh" aria-label="Refresh wallet balances" disabled={busy || networkUnavailable} onClick={() => run(refresh)}>{busy ? <Spinner /> : <RefreshCw size={18}/>}</button></div>{error && <div role="alert" className="alert"><AlertCircle size={18}/>{error}<button className="icon-button" aria-label="Dismiss error" onClick={() => setError('')}><X size={16}/></button></div>}{notice && <div className="notice" role="status">{notice}</div>}{data && !data.executionEnabled && <div className="notice"><Lock size={16}/> Wallet execution is awaiting server activation. Sending and wallet creation are unavailable.</div>}
    {networkUnavailable && page !== 'Security' && <section className="network-unavailable"><Globe size={32}/><span className="badge">{chosenNetwork?.family.toUpperCase()} / {chosenNetwork?.environment.toUpperCase()}</span><h2>{chosenNetwork?.name}</h2><p>This network is coming soon. Wallet creation, balances, receive addresses and transfers are not available yet.</p><p className="muted">Your Solana wallets remain on their own network. Selecting a network does not move funds.</p><button className="secondary" onClick={() => chooseNetwork(networks?.currentNetworkId ?? '')}>Back to your active network</button></section>}
    {!networkUnavailable && page === 'Overview' && <><div className="overview-grid"><section className="balance-card"><div className="balance-orbits" aria-hidden="true"/><div className="balance-head"><span><span className="live-dot"/> {balanceTitle}</span><button className="icon-button" onClick={() => setHide(!hide)} aria-label={hide ? 'Show balance' : 'Hide balance'}>{hide ? <EyeOff size={18}/> : <Eye size={18}/>}</button></div><label className="balance-selector"><span>Display balance</span><select aria-label="Display balance" value={balanceScope} onChange={e => chooseBalance(e.target.value)} disabled={!data?.accounts.length}><option value="all">All wallets / All children</option>{data?.roots.map(root => <optgroup key={root.id} label={root.label + ' / ' + short(root.id)}><option value={'root:' + root.id}>{root.label} / All children</option>{data.accounts.filter(a => a.rootId === root.id).map(a => <option key={a.id} value={'account:' + a.id}>{root.label} / {childName(a)} / {short(a.address)}</option>)}</optgroup>)}</select></label><div className="balance-amount">{hide ? '••••••' : balanceAccounts.length ? sol(total) : '0'}<span>SOL</span></div><p className="balance-caption">{data === null ? 'Fetching your live balances…' : !data.accounts.length ? 'Your next chapter starts with a wallet.' : !balanceAccounts.length ? 'No accounts in this selection yet.' : total === null ? 'Some balances could not be loaded.' : balanceDescription}</p><div className="balance-actions"><button onClick={() => open('send')} disabled={!account || !data?.executionEnabled}><ArrowUpRight size={19}/> Send</button><button onClick={() => open('receive')} disabled={!account}><ArrowDownLeft size={19}/> Receive</button><button className="balance-more" onClick={() => open('create')} disabled={!data?.executionEnabled} aria-label="Create wallet"><Plus size={19}/></button></div></section><section className="welcome-card"><span className="eyebrow">MORE ROOM FOR YOUR NEXT MOVE</span><h2>One wallet.<br />Your possibilities.</h2><p>Create an HD wallet. Keep your accounts together. Move SOL in a few clear steps.</p><button onClick={() => open('create')} disabled={!data?.executionEnabled}>Create a wallet <ArrowUpRight size={18}/></button><span className="welcome-decoration" aria-hidden="true"><Wallet size={63} strokeWidth={1}/></span></section></div><section className="section"><div className="section-heading"><h2>Your accounts <span>{data?.accounts.length ?? 0}</span></h2><button className="text-button" onClick={() => setPage('My wallets')}>View all <ArrowRight size={16}/></button></div>{data === null ? <div className="empty compact"><Spinner /><p>Loading your wallets…</p></div> : data.accounts.length ? <div className="account-list">{data.accounts.slice(0, 3).map(a => <button className={'account-row ' + (selected === a.id ? 'selected' : '')} key={a.id} onClick={() => chooseAccount(a.id)}><span className="asset-icon"><span className="solana-bars"><i /><i /><i /></span></span><span className="account-name"><strong>{a.label} <span>{childName(a)}</span></strong><small>{short(a.address)} · {a.kind === 'hot' ? 'Hot account' : 'HD account'}</small></span><span className="account-value"><strong>{hide ? '••••' : sol(a.balanceLamports)} <small>SOL</small></strong><small>{a.error ?? 'Solana'}</small></span><ChevronRight size={17}/></button>)}</div> : <EmptyWallet onCreate={() => open('create')} disabled={!data.executionEnabled}/>}</section><section className="section"><div className="section-heading"><h2>Recent activity</h2><button className="text-button" onClick={() => setPage('Activity')}>View all <ArrowRight size={16}/></button></div><ActivityList items={activity.slice(0, 4)} network={account?.network}/></section></>}
    {!networkUnavailable && page === 'My wallets' && <><div className="section-heading"><h2>Your wallets <span>{data?.roots.length ?? 0}</span></h2><button className="primary" disabled={!data?.executionEnabled} onClick={() => open('create')}><Plus size={17}/> New wallet</button></div>{data?.roots.length ? data.roots.map(root => <section className="wallet-group" key={root.id}><div className="wallet-group-head"><span className="root-icon"><Wallet size={24}/></span><div><h2>{root.label}</h2><small>HD wallet · {root.state === 'active' ? 'Ready' : 'Provisioning needs review'}</small></div><button className="secondary" disabled={root.state !== 'active' || !data.executionEnabled || data.accounts.some(a => a.rootId === root.id && a.index === 0 && a.kind === 'hot')} onClick={() => { setRootId(root.id); open('account'); }}><Plus size={16}/> Add account</button></div>{data.accounts.filter(a => a.rootId === root.id).sort((a, b) => a.index - b.index).map(a => <div className="wallet-account" key={a.id}><span className="asset-icon small"><span className="solana-bars"><i /><i /><i /></span></span><div><strong>{childName(a)} <span className="subtle">{a.kind === 'hot' ? '· Hot account' : ''}</span></strong><div className="address-line"><code>{short(a.address)}</code><CopyButton value={a.address}/></div></div><strong className="wallet-account-balance">{sol(a.balanceLamports)} SOL</strong><button className="icon-button" aria-label={'Show balance for ' + a.label + ' ' + childName(a)} title="View this child's balance" onClick={() => { chooseAccount(a.id); setPage('Overview'); }}><Eye size={18}/></button><button className="icon-button" aria-label={'Receive to ' + childName(a)} onClick={() => { chooseAccount(a.id); open('receive'); }}><ScanLine size={19}/></button></div>)}</section>) : <EmptyWallet disabled={!data?.executionEnabled} onCreate={() => open('create')}/>}<div className="chain-note"><Globe size={19}/><div><strong>Solana today. Room to grow.</strong><p>Additional networks will appear here when they are supported.</p></div><span className="badge">SOLANA</span></div></>}
    {!networkUnavailable && page === 'Activity' && <><div className="section-heading"><h2>On-chain activity</h2>{data?.accounts.length ? <select aria-label="Activity account" value={selected} onChange={e => chooseAccount(e.target.value)}>{data.accounts.map(a => <option key={a.id} value={a.id}>{a.label} · {childName(a)}</option>)}</select> : null}</div><ActivityList items={activity} network={account?.network}/><div className="section-heading spaced"><h2>Request status</h2></div><div className="request-list">{actions.length ? actions.map(a => <button key={a.id} className="request-row" onClick={() => run(async () => { const result = await request('/actions/' + a.id); setTransfer({ id: a.id, state: result.state, ...result.result }); setModal(a.kind === 'send' ? 'send' : 'resume'); })}><span className="request-icon"><Activity size={18}/></span><span><strong>{a.kind === 'send' ? 'Transfer' : a.kind === 'create_wallet' ? 'Create wallet' : 'Create account'}</strong><small>{a.created_at ? new Date(a.created_at).toLocaleString() : short(a.id)}</small></span><span className={'status ' + a.state}>{a.state.replaceAll('_', ' ')}</span><ChevronRight size={16}/></button>) : <div className="empty compact"><p>No wallet requests yet.</p></div>}</div></>}
    {page === 'Security' && <div className="security-grid"><section className="security-hero"><span className="shield-large"><ShieldCheck size={34}/></span><span className="eyebrow">LOOKING AFTER WHAT MATTERS</span><h2>Security, built in.</h2><p>Password and two-step verification protect your account. Each transfer needs a fresh Authenticator code.</p><span className="badge"><Check size={13}/> TWO-STEP VERIFICATION ON</span></section><section className="settings-card"><h2>Your account</h2><div className="setting-row"><span className="setting-icon"><Wallet size={19}/></span><div><strong>{user.name}</strong><small>{user.email}</small></div><span className="badge">ACTIVE</span></div><div className="setting-row"><span className="setting-icon"><KeyRound size={19}/></span><div><strong>12-word account recovery</strong><small>Keep your saved recovery kit private. Recovery replaces your password and Authenticator.</small></div></div><div className="setting-row"><span className="setting-icon"><Lock size={19}/></span><div><strong>Protected server custody</strong><small>Blockchain keys are held by the signing service. Your recovery words restore account access.</small></div></div><div className="setting-row"><span className="setting-icon"><Globe size={19}/></span><div><strong>Web wallet</strong><small>Installation as a PWA is planned. Use only your trusted Walwel address.</small></div></div></section></div>}
    <footer className="content-footer"><span><span className="live-dot"/> Walwel Wallet</span><span>Less friction. More possibility.</span></footer></main></div><nav className="mobile-nav" aria-label="Mobile navigation">{[{ name: 'Overview', icon: LayoutGrid }, { name: 'My wallets', icon: Wallet }, { name: 'Activity', icon: Activity }, { name: 'Security', icon: ShieldCheck }].map(i => <button key={i.name} onClick={() => setPage(i.name)} className={page === i.name ? 'active' : ''}><i.icon size={21}/><span>{i.name === 'My wallets' ? 'Wallets' : i.name}</span></button>)}</nav>
    {modal && <Modal title={modal === 'receive' ? 'A place to receive.' : modal === 'create' ? 'Your next wallet.' : modal === 'account' ? 'A new account.' : modal === 'resume' ? 'Continue wallet setup.' : transfer?.state === 'completed' ? 'Your transfer is submitted.' : 'Make your next move.'} onClose={() => { setModal(null); setTotp(''); setError(''); }}>{modal === 'receive' && account ? <div className="receive"><span className="badge">SOLANA · {account.network === 'devnet' ? 'DEVNET' : 'MAINNET'}</span><p className="muted">{account.label} · {childName(account)}</p><div className="qr-box"><QRCodeSVG value={account.address} size={210} level="M"/></div><p className="receive-address">{account.address}</p><button className="secondary wide" onClick={() => navigator.clipboard.writeText(account.address).then(() => { setNotice('Address copied.'); setTimeout(() => setNotice(''), 2500); }).catch(() => setError('Copy failed. Select and copy the address manually.'))}><Copy size={17}/> Copy address</button><p className="small-note">Send SOL on {account.network === 'devnet' ? 'Solana Devnet' : 'Solana Mainnet'} to this address.</p></div> : null}
    {(modal === 'create' || modal === 'account') && <form onSubmit={e => { e.preventDefault(); run(async () => { if (modal === 'create')
            await request('/wallets', { label: walletName, totp, kind: walletKind, networkId });
        else
            await request('/wallets/' + rootId + '/accounts', { totp, networkId }); setModal(null); setTotp(''); await refresh(); }); }}><p className="muted">{modal === 'create' ? 'Create an HD wallet with its first Solana account. The signing service keeps your blockchain keys.' : 'Add another child account to this HD wallet. Each account has its own address.'}</p>{modal === 'create' && <Field label="Wallet name"><input value={walletName} onChange={e => setWalletName(e.target.value)} maxLength={40} required/></Field>}<>{modal === 'create' && <Field label="Wallet type"><select value={walletKind} onChange={e => setWalletKind(e.target.value)}><option value="hd_child">HD wallet / multiple child accounts</option><option value="hot">Hot wallet / dedicated single account</option></select></Field>}</><Totp value={totp} onChange={setTotp}/><p className="small-note">Use a new code if you just signed in. Codes cannot be used twice.</p><button className="primary wide" disabled={busy}>{busy ? <Spinner /> : <Plus size={18}/>} {modal === 'create' ? 'Create wallet' : 'Add account'}</button></form>}
    {modal === 'resume' && transfer && <form onSubmit={e => { e.preventDefault(); run(async () => { await request('/actions/' + transfer.id + '/resume-setup', { totp, networkId }); setModal(null); setTotp(''); await refresh(); }); }}><p className="muted">Recover the original setup request using its saved wallet identity. This does not create a replacement wallet or submit a transfer.</p><code className="request-id">{transfer.id}</code><Totp value={totp} onChange={setTotp}/><button className="primary wide" disabled={busy || transfer.state === 'completed'}>{busy ? <Spinner /> : <RefreshCw size={17}/>}Continue setup</button></form>}
    {modal === 'send' && !transfer && <form onSubmit={e => { e.preventDefault(); run(async () => { const result = await request('/transfers/prepare', { accountId: selected, to: destination.trim(), amountSol: amount, networkId }); setTransfer({ id: result.id, state: 'prepared', estimate: result.estimate }); }); }}><Field label="From account"><select value={selected} onChange={e => chooseAccount(e.target.value)} required>{data?.accounts.map(a => <option key={a.id} value={a.id}>{a.label} · {childName(a)} · {sol(a.balanceLamports)} SOL</option>)}</select></Field><Field label="Recipient Solana address"><textarea rows={2} value={destination} onChange={e => setDestination(e.target.value)} placeholder="Paste a Solana address" autoComplete="off" spellCheck={false} required/></Field><Field label="Amount in SOL"><div className="amount-input"><input inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} placeholder="0.00" required/><span>SOL</span></div></Field><p className="small-note">The network fee is shown in the next step. This transfers real funds.</p><button className="primary wide" disabled={busy || !account || !data?.executionEnabled}>{busy ? <Spinner /> : null}Review transfer <ArrowRight size={18}/></button></form>}
    {modal === 'send' && transfer?.state === 'prepared' && transfer.estimate && <form onSubmit={e => { e.preventDefault(); run(async () => { const result = await request('/transfers/' + transfer.id + '/confirm', { totp, networkId }); setTransfer(t => ({ ...t, ...result })); setTotp(''); await refresh(); }); }}><div className="transfer-amount">{transfer.estimate.amountSol} <span>SOL</span></div><div className="review-lines"><div><span>From</span><code>{short(transfer.estimate.from)}</code></div><div><span>To</span><code title={transfer.estimate.to}>{transfer.estimate.to}</code></div><div><span>Network fee estimate</span><strong>{transfer.estimate.estimatedFeeSol} SOL</strong></div><div><span>Total required</span><strong>{transfer.estimate.totalRequiredSol} SOL</strong></div></div><Totp value={totp} onChange={setTotp}/><p className="small-note">Check the full recipient address. A submitted blockchain transaction cannot be reversed.</p><button className="primary wide" disabled={busy}>{busy ? <Spinner /> : <ArrowUpRight size={18}/>} Confirm &amp; send</button></form>}
    {modal === 'send' && transfer && transfer.state !== 'prepared' && <div className="transfer-result"><span className={'result-icon ' + transfer.state}>{transfer.state === 'completed' ? <CheckCircle2 size={36}/> : transfer.state === 'failed' ? <AlertCircle size={36}/> : <Activity size={36}/>}</span><h3>{transfer.state === 'completed' ? 'Submitted to the network.' : transfer.state === 'failed' ? 'This request did not complete.' : 'We’re checking this transfer.'}</h3><p className="muted">{transfer.state === 'completed' ? 'Track the on-chain confirmation below.' : transfer.state === 'failed' ? 'Check the request status before starting another transfer.' : 'The outcome is not confirmed. Do not start a replacement transfer; this request is tracked with the same unique ID.'}</p><code className="request-id">{transfer.id}</code>{transfer.code && <p className="small-note">{transfer.code}</p>}{transfer.signature && <a className="secondary wide" target="_blank" rel="noopener noreferrer" href={'https://explorer.solana.com/tx/' + transfer.signature + (account?.network === 'devnet' ? '?cluster=devnet' : '')}>View on Solana Explorer <ExternalLink size={16}/></a>}<button className="primary wide" onClick={() => { setModal(null); setPage('Activity'); refresh().catch(() => { }); }}>View activity <ArrowRight size={18}/></button></div>}
    {error && <div className="alert" role="alert">{error}</div>}</Modal>}
  </div>;
}
function EmptyWallet({ onCreate, disabled }: {
    onCreate: () => void;
    disabled: boolean;
}) { return <div className="empty wallet-empty"><span className="empty-art"><Wallet size={32} strokeWidth={1.4}/><Plus size={16}/></span><h3>A fresh start, all yours.</h3><p>Create your first wallet to start receiving SOL.</p><button className="secondary" onClick={onCreate} disabled={disabled}>Create a wallet <ArrowUpRight size={16}/></button></div>; }
function ActivityList({ items, network }: {
    items: EventItem[];
    network?: string;
}) { return <div className="activity-list">{items.length ? items.map((item, i) => <a key={item.signature ?? i} className="activity-row" target="_blank" rel="noopener noreferrer" href={item.signature ? 'https://explorer.solana.com/tx/' + item.signature + (network === 'devnet' ? '?cluster=devnet' : '') : '#'}><span className={'activity-icon ' + (item.direction === 'deposit' ? 'incoming' : 'outgoing')}>{item.direction === 'deposit' ? <ArrowDownLeft size={20}/> : <ArrowUpRight size={20}/>}</span><span className="activity-name"><strong>{item.direction === 'deposit' ? 'Received' : 'Sent'} SOL</strong><small>{item.counterparty ? short(item.counterparty) : 'Solana transfer'}{item.createdAt ? ' · ' + new Date(item.createdAt).toLocaleDateString() : ''}</small></span><span className="activity-value"><strong>{item.direction === 'deposit' ? '+' : '−'}{sol(item.amountLamports ?? null)} SOL</strong><small>{item.status ?? 'On-chain'}</small></span><ArrowUpRight size={16}/></a>) : <div className="empty compact"><span className="empty-activity"><Activity size={24} strokeWidth={1.5}/></span><h3>Your story starts here.</h3><p>Transfers will appear here as you use your wallet.</p></div>}</div>; }
