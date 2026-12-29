import type { Translate } from './trade';

export function SplashScreen({t}:{t:Translate}) {
 return <div className="exchange-splash" role="status" aria-live="polite" aria-busy="true">
  <div className="splash-identity">
   <div className="splash-halo" aria-hidden="true"/>
   <span className="brand-symbol splash-symbol"><img src="/brand/symbol.png" alt=""/></span>
   <span className="brand-wordmark splash-wordmark"><img src="/brand/wordmark.png" alt="WALWEL"/></span>
   <span className="splash-exchange">EXCHANGE</span>
   <p>{t('در حال آماده‌سازی بازار شما…','Preparing your market…')}</p>
   <span className="splash-progress" aria-hidden="true"><span/></span>
  </div>
  <span className="splash-caption">{t('دارایی‌ها و بازارهای شما، یکپارچه و در دسترس.','Your assets and markets, seamlessly connected.')}</span>
 </div>;
}
