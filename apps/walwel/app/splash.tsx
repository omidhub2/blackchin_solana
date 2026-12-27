'use client';
import {ThemePicker} from './theme';
import {useI18n} from './i18n';

export function SplashScreen() {
  const {t} = useI18n();
  return <main className="wallet-splash" aria-busy="true">
    <ThemePicker floating/>
    <div className="splash-identity">
      <div className="splash-halo" aria-hidden="true"/>
      <span className="brand-symbol splash-symbol"><img src="/brand/symbol.png" alt=""/></span>
      <span className="brand-wordmark splash-wordmark"><img src="/brand/wordmark.png" alt="Walwel"/></span>
      <p role="status">{t('Opening your wallet…')}</p>
      <span className="splash-progress" aria-hidden="true"><span/></span>
    </div>
    <span className="splash-caption">{t('Your networks and assets, clearly connected.')}</span>
  </main>;
}
