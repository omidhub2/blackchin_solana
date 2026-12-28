'use client';
import {createContext, useCallback, useContext, useEffect, useState, type ReactNode} from 'react';
import {Languages} from 'lucide-react';

type Locale = 'en' | 'fa';
const persian: Record<string, string> = {
  'This network already has an HD wallet. Add a Child account instead.':'این شبکه از قبل کیف پول HD دارد. حساب فرزند اضافه کنید.',
  'Wait for wallet setup to complete.':'منتظر تکمیل راه‌اندازی کیف پول بمانید.',
  'Child accounts can only send to Child 0 of the same HD wallet.':'حساب‌های فرزند فقط می‌توانند به Child 0 همین کیف پول HD ارسال کنند.',
  'Select wallet':'انتخاب کیف پول',
  'Close wallet selector':'بستن انتخاب\u200cگر کیف پول',
  'Search wallets':'جست\u200cوجوی کیف پول',
  'Search wallet, Child or address':'جست\u200cوجوی ولت، فرزند یا آدرس',
  'No wallets found.':'کیف پولی پیدا نشد.',
  'Try another name or address.':'نام یا آدرس دیگری را جست\u200cوجو کنید.',
  'accounts':'حساب',
  'Review the full recipient address and network. Final network fees may change. Confirm with your Authenticator code.':'آدرس کامل گیرنده و شبکه را بررسی کنید. کارمزد نهایی ممکن است تغییر کند. با کد دومرحله\u200cای خودتان تأیید کنید.',
  'One HD wallet per network. Add Child accounts to this wallet.':'هر شبکه یک کیف پول HD دارد. حساب‌های فرزند را زیر همین کیف پول اضافه کنید.',
  'Notifications':'اعلان‌ها', 'Clear':'پاک کردن', 'Enable browser notifications':'فعال‌سازی اعلان مرورگر',
  'No new notifications.':'اعلان جدیدی ندارید.', 'Browser notifications enabled.':'اعلان مرورگر فعال شد.',
  'Browser notifications are unavailable.':'اعلان مرورگر در دسترس نیست.',
  'Allow notifications in browser site settings.':'اعلان را در تنظیمات این سایت در مرورگر مجاز کنید.',
  'Hide zero balances':'پنهان کردن موجودی‌های صفر',
  'No non-zero balances':'موجودی غیرصفر ندارید',
  'Turn off the filter to show zero balances.':'برای نمایش موجودی‌های صفر، فیلتر را خاموش کنید.',
  'Language':'زبان', 'System':'سیستم', 'Light':'روشن', 'Dark':'تیره', 'Color theme':'تم رنگی',
  'Loading':'در حال بارگذاری', 'Authenticator code':'کد برنامه احراز هویت', 'Opening your wallet…':'در حال باز کردن کیف پول…',
  'A LITTLE SIMPLER. A LOT MORE YOU.':'ساده‌تر، برای شما', 'Your crypto.':'دارایی شما.', 'A clearer':'نگاهی', 'perspective.':'روشن‌تر.',
  'A calm place to send, receive and make your next move.':'فضایی آرام برای ارسال، دریافت و مدیریت دارایی‌ها.', 'Built around your security':'با تمرکز بر امنیت شما',
  'THE WALWEL WAY':'همراه با وال‌ول', 'Simple by design.':'طراحی‌شده برای سادگی.', 'YOUR EVERYDAY WALLET':'کیف پول روزمره شما',
  'Welcome back.':'خوش آمدید.', 'Make yourself at home.':'به وال‌ول بپیوندید.', 'A fresh start.':'شروعی دوباره.', 'Your next move starts here.':'قدم بعدی شما از اینجا آغاز می‌شود.',
  'Create your account, save your recovery words, then secure your wallet.':'حساب بسازید، عبارت بازیابی را نگه دارید و کیف پولتان را ایمن کنید.',
  'Recover your account with your 12 recovery words. Your old sessions will be revoked.':'حساب را با ۱۲ کلمه بازیابی کنید. نشست‌های قبلی لغو می‌شوند.',
  'Your name':'نام شما', 'How should we call you?':'نام شما چیست؟', 'Email address':'آدرس ایمیل', '12 account recovery words':'۱۲ کلمه بازیابی حساب',
  'Enter all 12 words in order':'هر ۱۲ کلمه را به ترتیب وارد کنید', 'New password':'رمز عبور جدید', 'Password':'رمز عبور', 'Enter your password':'رمز عبور را وارد کنید',
  'At least 12 characters':'حداقل ۱۲ کاراکتر', '6-digit verification code':'کد تأیید ۶ رقمی', 'Open my wallet':'ورود به کیف پول', 'Create account':'ساخت حساب',
  'Recover account':'بازیابی حساب', 'Recover your account':'بازیابی حساب', 'New around here?':'حساب ندارید؟', 'Create a wallet':'ساخت کیف پول', 'Back to sign in':'بازگشت به ورود',
  'Server-custodied wallets · Password + Authenticator':'کیف پول امانی · رمز عبور و احراز هویت', 'Walwel Wallet':'کیف پول وال‌ول', 'Made for your next move.':'همراه قدم بعدی شما.',
  '01 / YOUR RECOVERY KIT':'۱ / اطلاعات بازیابی', '02 / ONE MORE LAYER':'۲ / احراز هویت دومرحله‌ای', 'Keep your way back.':'راه بازگشت را نگه دارید.', 'Make it yours. Securely.':'حسابتان را ایمن کنید.',
  'These 12 words recover your Walwel account. They are not your blockchain wallet seed. Keep them offline and private.':'این ۱۲ کلمه برای بازیابی حساب وال‌ول است و با عبارت بازیابی بلاکچین تفاوت دارد. آن‌ها را خصوصی و آفلاین نگه دارید.',
  'Add Walwel to your Authenticator app, then enter a fresh six-digit code.':'وال‌ول را به برنامه احراز هویت اضافه و سپس کد جدید شش‌رقمی وارد کنید.',
  'ONE-TIME ACTIVATION CODE':'کد فعال‌سازی یک‌بارمصرف', 'I saved these words somewhere private.':'این کلمات را در جای خصوصی ذخیره کردم.', 'I saved my recovery kit':'اطلاعات بازیابی را ذخیره کردم',
  'This recovery kit was only displayed once. Sign out and use your saved recovery words to recover the account if activation was interrupted.':'اطلاعات بازیابی فقط یک بار نمایش داده می‌شود. در صورت قطع فعال‌سازی، خارج شوید و با کلمات ذخیره‌شده حساب را بازیابی کنید.',
  'Set up Authenticator':'راه‌اندازی احراز هویت', "Can't scan? Use the setup key":'اسکن نمی‌شود؟ از کلید راه‌اندازی استفاده کنید', 'Activate my account':'فعال‌سازی حساب', 'Sign out':'خروج',
  'Supported networks':'شبکه‌های پشتیبانی‌شده', 'Mainnet':'شبکه اصلی', 'Unavailable':'در دسترس نیست', 'Close dialog':'بستن پنجره', 'Received':'دریافت', 'Sent':'ارسال', 'Pending':'در انتظار',
  'View transaction on explorer':'مشاهده تراکنش در مرورگر بلاکچین', 'Your deposits and transfers on':'واریزها و انتقال‌های شما در', 'will appear here.':'اینجا نمایش داده می‌شوند.',
  'Skip to wallet content':'رفتن به محتوای کیف پول', 'Personal wallet':'کیف پول شخصی', 'Main navigation':'منوی اصلی', 'One space. More possibilities.':'یک کیف پول، امکانات بیشتر.',
  'Your networks and assets, clearly connected.':'شبکه‌ها و دارایی‌های شما در کنار هم.', 'networks available':'شبکه در دسترس', 'Personal space':'فضای شخصی', 'Choose wallet network':'انتخاب شبکه کیف پول',
  'Account settings':'تنظیمات حساب', 'Overview':'نمای کلی', 'My wallets':'کیف پول‌های من', 'Activity':'فعالیت‌ها', 'Security':'امنیت', 'Wallets':'کیف پول‌ها',
  'A home for every wallet.':'جایی برای تمام کیف پول‌ها.', 'Every move, in view.':'تمام فعالیت‌ها در یک نگاه.', 'A little peace of mind.':'آرامش خاطر بیشتر.',
  'Your assets. Your networks. All in one clear view.':'دارایی‌ها و شبکه‌های شما، همه در یک نگاه.', 'HD wallets and their Child accounts, organised by network.':'کیف پول‌های HD و حساب‌های فرزند، مرتب‌شده بر اساس شبکه.',
  'Follow deposits, transfers and pending requests.':'پیگیری واریزها، انتقال‌ها و درخواست‌های در انتظار.', 'Keep your account and your way back protected.':'از حساب و اطلاعات بازیابی خود محافظت کنید.',
  'Refresh wallet balances':'به‌روزرسانی موجودی', 'Dismiss error':'بستن خطا', 'is temporarily unavailable. Balances may be delayed; check again before sending.':'موقتاً در دسترس نیست. پیش از ارسال، موجودی را دوباره بررسی کنید.',
  'YOUR BALANCE':'موجودی شما', 'Show balances':'نمایش موجودی', 'Hide balances':'پنهان کردن موجودی', 'Wallet and Child account':'کیف پول و حساب فرزند', 'No wallet selected':'کیف پول انتخاب نشده',
  'All':'همه', 'wallets':'کیف پول‌ها', '/ All children':'/ همه فرزندان', '/ Child':'/ فرزند', ' / Hot wallet':' / کیف پول گرم', 'All wallets':'همه کیف پول‌ها', 'All children':'همه فرزندان',
  'Send':'ارسال', 'Receive':'دریافت', 'New wallet':'کیف پول جدید', 'YOUR RECEIVING ADDRESS':'آدرس دریافت شما', 'Make room for your next move.':'کیف پول جدیدتان را بسازید.',
  'Copy receiving address':'کپی آدرس دریافت', 'Child':'فرزند', 'Use this address for supported assets on this network.':'این آدرس را برای دارایی‌های پشتیبانی‌شده در همین شبکه استفاده کنید.',
  'Show address & QR':'نمایش آدرس و کد QR', 'Create a wallet on':'ساخت کیف پول در', 'to receive its native currency and supported tokens.':'برای دریافت ارز اصلی و توکن‌های پشتیبانی‌شده.',
  'Create wallet':'ساخت کیف پول', 'Your assets':'دارایی‌های شما', 'Manage tokens':'مدیریت توکن‌ها', 'Loading your assets…':'در حال بارگذاری دارایی‌ها…', ' · Receive only':' · فقط دریافت',
  'Add a token':'افزودن توکن', 'Recent activity':'فعالیت‌های اخیر', 'View all':'مشاهده همه', 'Protected with two-step verification':'محافظت‌شده با احراز هویت دومرحله‌ای',
  'Your first wallet awaits.':'اولین کیف پولتان را بسازید.', 'Create an HD wallet on':'ساخت کیف پول HD در', ', then add Child accounts as you need them.':'و سپس افزودن حساب‌های فرزند به تعداد نیاز.',
  'Ready':'آماده', 'Setting up your wallet':'راه‌اندازی کیف پول', 'Add Child':'افزودن فرزند', ' · Hot wallet':' · کیف پول گرم', 'On-chain activity':'فعالیت‌های بلاکچین', 'Activity account':'حساب فعالیت‌ها',
  '· Child':'· فرزند', 'Your requests':'درخواست‌های شما', 'Transfer':'انتقال', 'Add Child account':'افزودن حساب فرزند', 'Authorizing transfer':'در حال تأیید انتقال',
  'Everything starts with a first move.':'اولین فعالیتتان را آغاز کنید.', 'Wallet setup and transfer requests will appear here.':'درخواست‌های ساخت کیف پول و انتقال در اینجا نمایش داده می‌شوند.',
  'ACCOUNT PROTECTION':'محافظت از حساب', 'Two steps. More peace of mind.':'دو مرحله، آرامش بیشتر.', 'Your password and Authenticator protect sign-in. A fresh code confirms wallet creation and transfers.':'ورود با رمز عبور و برنامه احراز هویت محافظت می‌شود. برای ساخت کیف پول و انتقال، کد جدید لازم است.',
  'Enabled':'فعال', 'YOUR RECOVERY KIT':'اطلاعات بازیابی شما', 'Keep your way back safe.':'راه بازگشتتان را ایمن نگه دارید.',
  'Your 12 recovery words restore your Walwel account. Keep them private and offline. They are separate from your blockchain keys, held in protected server custody.':'۱۲ کلمه بازیابی، حساب وال‌ول را بازیابی می‌کند. آن‌ها را خصوصی و آفلاین نگه دارید. کلیدهای بلاکچین به صورت محافظت‌شده در سرور نگهداری می‌شوند.',
  'Make your next move, clearly.':'با آگاهی قدم بعدی را بردارید.', 'Server-custodied wallet':'کیف پول با نگهداری امانی', 'Mobile navigation':'منوی موبایل', 'Choose your network':'شبکه را انتخاب کنید',
  'Manage your tokens':'توکن‌ها را مدیریت کنید', 'Add a Child account':'افزودن حساب فرزند', 'Request details':'جزئیات درخواست', 'Search tokens':'جستجوی توکن', 'Search token or contract address':'جستجوی نام توکن یا آدرس قرارداد',
  'No matching token.':'توکنی پیدا نشد.', 'Search a symbol or a contract registered on':'نماد یا قرارداد ثبت‌شده را جستجو کنید در',
  'This changes your asset list. Token contracts and decimals are verified by the wallet engine.':'این گزینه فهرست دارایی‌ها را تغییر می‌دهد. قرارداد و اعشار توکن‌ها توسط هسته بررسی می‌شوند.',
  'Copy address':'کپی آدرس', 'using':'با استفاده از', '. Check the network at the sending wallet or exchange.':'شبکه را در کیف پول یا صرافی فرستنده بررسی کنید.', 'Token contract':'قرارداد توکن',
  'Your wallet gets its own Child 0 address on this network. Add more Child accounts whenever you need them.':'کیف پول شما در این شبکه آدرس فرزند صفر خواهد داشت. می‌توانید حساب‌های فرزند بیشتری اضافه کنید.',
  'A new Child gets its own address under this HD wallet.':'حساب فرزند جدید، آدرس مستقلی زیر این کیف پول HD دارد.', 'Wallet name':'نام کیف پول', 'Wallet type':'نوع کیف پول',
  'HD wallet · multiple Child accounts':'کیف پول HD · چند حساب فرزند', 'Hot wallet · one dedicated account':'کیف پول گرم · یک حساب اختصاصی', 'Use a fresh code if you just signed in.':'اگر تازه وارد شده‌اید، از کد جدید استفاده کنید.',
  'From Child account':'حساب فرزند مبدأ', 'Asset':'دارایی', 'Recipient address':'آدرس گیرنده', 'Amount':'مبلغ', 'Available:':'موجودی قابل استفاده', '. Network fees are paid in':'کارمزد شبکه پرداخت می‌شود با',
  'Fee paid by Child 0':'پرداخت کارمزد از Child 0',
  'from this same Child account.':'از همین حساب فرزند.', 'Review transfer':'بررسی انتقال', 'Network':'شبکه', 'From':'مبدأ', 'Recipient':'گیرنده', 'Estimated network fee':'کارمزد تخمینی شبکه',
  "Review the full recipient address and network. Final network fees may change. Approval follows this network's transfer policy.":'آدرس کامل گیرنده و شبکه را بررسی کنید. کارمزد نهایی ممکن است تغییر کند. تأیید طبق سیاست انتقال شبکه انجام می‌شود.',
  'Confirm transfer':'تأیید انتقال', 'This request did not complete.':'این درخواست تکمیل نشد.', 'Authorizing your transfer.':'در حال تأیید انتقال شما.', 'Setting up your wallet…':'در حال راه‌اندازی کیف پول…',
  'Your transfer is processing.':'انتقال شما در حال پردازش است.', 'This request continues on the server. You can close this window and follow it in Activity.':'درخواست در سرور ادامه پیدا می‌کند. می‌توانید این پنجره را ببندید و نتیجه را در فعالیت‌ها دنبال کنید.',
  'Check this request before starting a replacement.':'پیش از ایجاد درخواست جایگزین، وضعیت این درخواست را بررسی کنید.', 'Your request has been saved in Activity.':'درخواست در بخش فعالیت‌ها ثبت شد.',
  'View transaction':'مشاهده تراکنش', 'View':'مشاهده', 'activity':'فعالیت‌ها', 'completed':'تکمیل‌شده', 'confirmed':'تأییدشده', 'failed':'ناموفق', 'executing':'در حال پردازش', 'under_review':'در حال بررسی',
};

function translate(text: string, locale: Locale): string {
  const decoded = text.replaceAll('&amp;', '&').replaceAll('&apos;', "'").replaceAll('&middot;', '·');
  if (locale === 'en') return decoded;
  if (persian[decoded]) return persian[decoded];
  const welcome = /^Welcome back, (.+)\.$/.exec(decoded);
  if (welcome) return `خوش آمدید، ${welcome[1]}.`;
  const child = /^Child (\d+)$/.exec(decoded);
  if (child) return `فرزند ${child[1]}`;
  return decoded;
}
const LanguageContext = createContext({locale: 'en' as Locale, setLocale: (_locale: Locale) => {}, t: (text: string) => text});
export function LanguageProvider({children}: {children: ReactNode}) {
  const [locale, update] = useState<Locale>('en');
  useEffect(() => {
    try { update(localStorage.getItem('walwel:locale') === 'fa' ? 'fa' : 'en'); } catch {}
    const sync = (event: StorageEvent) => { if (event.key === 'walwel:locale') update(event.newValue === 'fa' ? 'fa' : 'en'); };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = locale === 'fa' ? 'rtl' : 'ltr';
  }, [locale]);
  const setLocale = (value: Locale) => { update(value); try { localStorage.setItem('walwel:locale', value); } catch {} };
  const t = useCallback((text: string) => translate(text, locale), [locale]);
  return <LanguageContext.Provider value={{locale, setLocale, t}}>{children}</LanguageContext.Provider>;
}
export const useI18n = () => useContext(LanguageContext);
export function LanguagePicker() {
  const {locale, setLocale, t} = useI18n();
  return <label className="theme-picker language-picker"><Languages size={17} aria-hidden="true"/><span className="sr-only">{t('Language')}</span><select aria-label={t('Language')} value={locale} onChange={event => setLocale(event.target.value === 'fa' ? 'fa' : 'en')}><option value="en">English</option><option value="fa">فارسی</option></select></label>;
}
