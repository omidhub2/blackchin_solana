import {OrdersPage} from './orders-page';
import {Verification} from './verification';
import {SupportPage} from './support-page';
import {AccountPage,ReferralPage} from './customer-pages';
import {useEffect,useState} from 'react';
import {assets,networks} from './model';
import {Snapshot} from './feed';
export const sections=[['home','نمای کلی'],['markets','بازارها'],['trade','معامله آنلاین'],['convert','خرید و فروش سریع'],['wallet','دارایی‌ها'],['deposit','واریز'],['withdraw','برداشت'],['orders','سفارش‌های من'],['profile','پروفایل و احراز هویت'],['security','امنیت'],['invite','دعوت دوستان'],['help','تیکت و پشتیبانی']] as const;
export function ExchangePanel({view,user,prices,network,choose,logout,request}:{view:string;user:{id:string;name:string;email:string;mfaEnabled:boolean};prices?:Snapshot;network:string;choose:(symbol:string)=>void;logout:()=>void;request:(path:string,body?:unknown)=>Promise<unknown>}){
 if(view==='markets')return <section className="card exchange-market-list"><h2>بازارهای {networks[network]}</h2><p className="small">قیمت‌های بازار والکس</p>{assets.filter(a=>a.chains.includes(network)).map(a=>{const stat=prices?.[a.id+'TMN'];return <button key={a.id} onClick={()=>choose(a.id)}><span className="row"><img src={a.icon} width={32} height={32} alt=""/>{a.id}</span><bdi>{stat?stat.last.toLocaleString('en-US'):'—'} تومان</bdi><bdi className={(stat?.change??0)<0?'down':'up'}>{stat?stat.change+'%':'—'}</bdi></button>})}</section>;
 if(view==='profile')return <><section className="card cp-form-card"><h2>پروفایل مشتری</h2><div className="cp-fields-grid"><label>نام<input readOnly value={user.name}/></label><label>ایمیل<input readOnly dir="ltr" value={user.email}/></label><label>شناسه مشتری<input readOnly dir="ltr" value={user.id}/></label></div></section><Verification request={request}/></>;
 if(view==='security')return <AccountPage key={view} user={user} initial={view} logout={logout}/>;
 if(view==='invite')return <ReferralPage/>;
 if(view==='help')return <SupportPage request={request}/>;
 if(view==='orders')return <OrdersPage request={request}/>;
 const text:Record<string,string>={orders:'سرویس ثبت و اجرای سفارش‌های خریدوفروش هنوز متصل نشده است. سفارش واقعی در این بخش ثبت نمی‌شود.',invite:'سرویس محاسبه و پرداخت پاداش دعوت هنوز فعال نشده است.',help:'سرویس ثبت و پیگیری تیکت هنوز متصل نشده است.'};
 return <section className="card live-login"><h2>{sections.find(s=>s[0]===view)?.[1]}</h2><p className="small">{text[view]}</p></section>;
}
