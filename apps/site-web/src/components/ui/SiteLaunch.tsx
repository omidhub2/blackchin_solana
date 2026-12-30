"use client";

import {useEffect,useState,type ReactNode} from 'react';

export function SiteLaunch({children}:{children:ReactNode}) {
  const [opening,setOpening]=useState(true);
  const [hydrated,setHydrated]=useState(false);
  useEffect(()=>{
    setHydrated(true);
    const timer=window.setTimeout(()=>setOpening(false),1000);
    return ()=>window.clearTimeout(timer);
  },[]);
  return <>
    <noscript><style>{".site-launch{display:none}html:has(.site-launch){overflow:auto}"}</style></noscript>
    <div className="site-launch-content" inert={opening&&hydrated} aria-hidden={opening&&hydrated||undefined}>{children}</div>
    {opening&&<div className="site-launch" role="status" aria-live="polite" aria-label="در حال آماده‌سازی وال‌ول">
      <div className="site-launch-identity">
        <span className="site-launch-halo" aria-hidden="true"/>
        <img className="official-logo" src="/assets/f2271accb667737b.svg" alt="وال‌ول" width={192} height={48} fetchPriority="high"/>
        <span className="site-launch-caption">بازار شما، آمادهٔ حرکت</span>
        <span className="site-launch-progress" aria-hidden="true"><span/></span>
      </div>
    </div>}
  </>;
}
