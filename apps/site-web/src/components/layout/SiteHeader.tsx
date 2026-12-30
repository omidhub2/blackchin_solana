/* Markup and artwork faithfully ported from the supplied Walwel reference. */
export function SiteHeader() {
  return (
    <header className="header">
      <div className="wrap nav">
        <button
          className="icon-btn menu-toggle"
          aria-label="باز کردن منو"
          aria-controls="navLinks"
          aria-expanded="false"
          id="menuToggle"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path d="M4 7h16M4 12h16M4 17h16"></path>
          </svg>
        </button>
        <a className="brand" href="#top" aria-label="وال‌ول، صفحه اصلی">
          <img
            className="official-logo"
            src="/assets/f2271accb667737b.svg"
            alt="وال‌ول"
            width="156"
            height="38"
          />
        </a>
        <nav className="nav-links" id="navLinks" aria-label="منوی اصلی">
          <a href="#top" className="is-current" aria-current="page">
            {"خانه"}
          </a>
          <a href="https://walwel.net/blog/">{"مقالات"}</a>
          <a href="https://walwel.net/news/">{"اخبار"}</a>
          <a href="https://walwel.net/analysis/">{"تحلیل‌ها"}</a>
          <a href="#market">{"قیمت ارز دیجیتال"}</a>
          <a href={(process.env.NEXT_PUBLIC_EXCHANGE_URL || "http://localhost:3110/")+"#wallet"}>{"کیف پول"}</a>
          <a href="#about">{"درباره ما"}</a>
        </nav>
        <div className="nav-actions">
          <button className="icon-btn" aria-label="جستجو" id="searchJump">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <circle cx="11" cy="11" r="7"></circle>
              <path d="m20 20-4-4"></path>
            </svg>
          </button>
          <div className="header-auth" role="group" aria-label="حساب کاربری">
            <a
              className="btn header-auth-btn header-login"
              href={process.env.NEXT_PUBLIC_EXCHANGE_URL || "http://localhost:3110/"}
              aria-label="ورود به حساب کاربری"
              data-auth-dialog="true"
              aria-haspopup="dialog"
              aria-controls="walwelAuthDialog"
              
              
            >
              {"ورود"}
            </a>
            <a
              className="btn header-auth-btn header-register"
              href={(process.env.NEXT_PUBLIC_EXCHANGE_URL || "http://localhost:3110/")+"?mode=register"}
              aria-label="شروع ثبت‌نام در وال‌ول"
              data-auth-dialog="true"
              aria-haspopup="dialog"
              aria-controls="walwelAuthDialog"
              
              
            >
              {"ثبت‌نام"}
            </a>
          </div>
          <button
            className="icon-btn header-support"
            type="button"
            aria-label="پشتیبانی"
            title="پشتیبانی"
            
            aria-controls="headerSupportDialog"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M4 13v-2a8 8 0 0 1 16 0v2M4 12H3v7h4v-7H4m16 0h1v7h-4v-7h3M19 19c0 3-3 3-6 3"></path>
            </svg>
          </button>
          <button
            className="icon-btn header-theme"
            type="button"
            aria-label="فعال کردن تم روشن"
            title="فعال کردن تم روشن"
            aria-pressed="false"
          >
            <svg
              className="theme-sun"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            >
              <circle cx="12" cy="12" r="4"></circle>
              <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5"></path>
            </svg>
            <svg
              className="theme-moon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M20.5 14A8.8 8.8 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z"></path>
            </svg>
          </button>
        </div>
      </div>
    </header>
  );
}
