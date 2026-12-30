/* Markup and artwork faithfully ported from the supplied Walwel reference. */
export function SiteFooter() {
  return (
    <footer className="walwel-source-footer" id="footer" dir="rtl">
      <div className="wrap wf-inner">
        <div className="wf-top">
          <div className="wf-brand">
            <a href="https://walwel.net/" aria-label="صفحه اصلی وال‌ول">
              <img
                className="wf-logo"
                src="/assets/fd0929a9ae3986e3.svg"
                alt="وال‌ول"
                loading="lazy"
                decoding="async"
              />
            </a>
            <p className="wf-tagline">{"نرخ لحظه‌ای ارز،‌ طلا و سکه"}</p>
            <p className="wf-description">
              {
                "وال‌ول، سامانه‌ای متعلق به تجارت الکترونیک وب پویا اسپادانا، قیمت دلار، یورو، طلا، سکه و ارزهای دیجیتال را از منابع مختلف جمع‌آوری کرده و بدون تغییر منتشر می‌کند. قیمت‌ها با هدف ارائه اطلاعات دقیق و مطابق با شرایط بازار، به‌صورت منظم به‌روزرسانی می‌شوند."
              }
            </p>
          </div>
          <div className="wf-contact">
            <h3>{"راه‌های ارتباطی"}</h3>
            <div className="wf-contact-links">
              <a href="mailto:info@walwel.ir">
                <span className="wf-contact-icon">
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    aria-hidden="true"
                  >
                    <rect x="3" y="5" width="18" height="14" rx="4"></rect>
                    <path
                      d="m4 7 6 5a3 3 0 0 0 4 0l6-5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    ></path>
                  </svg>
                </span>
                <span className="wf-contact-copy">
                  <span className="wf-contact-label">{"ایمیل"}</span>
                  <span dir="ltr">{"info@walwel.ir"}</span>
                </span>
                <svg
                  className="wf-contact-arrow"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  aria-hidden="true"
                >
                  <path
                    d="M18 12H6m5-5-5 5 5 5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  ></path>
                </svg>
              </a>
              <a href="tel:0313340">
                <span className="wf-contact-icon">
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    aria-hidden="true"
                  >
                    <path
                      d="M7 3H4a1 1 0 0 0-1 1c0 9.4 7.6 17 17 17a1 1 0 0 0 1-1v-3l-5-2-2 2a15 15 0 0 1-7-7l2-2-2-5Z"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    ></path>
                  </svg>
                </span>
                <span className="wf-contact-copy">
                  <span className="wf-contact-label">{"تلفن تماس"}</span>
                  <span dir="ltr">{"۰۳۱–۳۳۴۰"}</span>
                </span>
                <svg
                  className="wf-contact-arrow"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  aria-hidden="true"
                >
                  <path
                    d="M18 12H6m5-5-5 5 5 5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  ></path>
                </svg>
              </a>
            </div>
          </div>
        </div>
        <div className="wf-columns">
          <div className="wf-link-column">
            <h3>{"درباره ما"}</h3>
            <nav aria-label="درباره وال‌ول">
              <a href="https://walwel.net/about">{"معرفی مجموعه"}</a>
              <a href="https://walwel.net/contact/">{"تماس با ما"}</a>
              <a href="https://walwel.net/privacy-policy/">
                {"امنیت و حریم خصوصی"}
              </a>
            </nav>
          </div>
          <div className="wf-link-column">
            <h3>{"قیمت‌های لحظه‌ای"}</h3>
            <nav aria-label="قیمت رمزارزها">
              <a href="https://walwel.net/coin/">{"خرید و فروش ارز دیجیتال"}</a>
              <a href="https://walwel.net/btc/">{"قیمت لحظه‌ای بیت کوین"}</a>
              <a href="https://walwel.net/eth/">{"قیمت اتریوم"}</a>
              <a href="https://walwel.net/usdt/">{"قیمت تتر"}</a>
              <a href="https://walwel.net/ton/">{"قیمت تون کوین"}</a>
              <a href="https://walwel.net/doge/">{"قیمت دوج کوین"}</a>
            </nav>
          </div>
          <div className="wf-resources">
            <div>
              <h3>{"مجوزها"}</h3>
              <div className="wf-badges">
                <a
                  className="wf-badge"
                  href="https://walwel.net/walwel-joins-blockchain-self-regulation/"
                  aria-label="عضویت وال‌ول در تشکل خودتنظیم‌گر بلاکچین"
                >
                  <img
                    className=""
                    src="/assets/57f7dbaaff56b229.png"
                    alt="عضویت وال‌ول در تشکل خودتنظیم‌گر بلاکچین"
                    loading="lazy"
                    decoding="async"
                  />
                </a>
                <a
                  className="wf-badge"
                  href="https://walwel.net/walwel-joins-nasr-organization/"
                  aria-label="عضویت وال‌ول در سازمان نظام صنفی رایانه‌ای"
                >
                  <img
                    className=""
                    src="/assets/ba269588b7b2f487.png"
                    alt="عضویت وال‌ول در سازمان نظام صنفی رایانه‌ای"
                    loading="lazy"
                    decoding="async"
                  />
                </a>
              </div>
            </div>
            <div className="wf-app">
              <h3>{"دانلود اپلیکیشن وال‌ول"}</h3>
              <div className="wf-badges">
                <span className="wf-badge wf-store">
                  <img
                    className=""
                    src="/assets/1b1be7456ee5b0b7.png"
                    alt="نشان فروشگاه اپلیکیشن"
                    loading="lazy"
                    decoding="async"
                  />
                </span>
                <span className="wf-badge wf-store">
                  <img
                    className=""
                    src="/assets/d578355268a1b838.png"
                    alt="نشان فروشگاه اپلیکیشن"
                    loading="lazy"
                    decoding="async"
                  />
                </span>
              </div>
            </div>
          </div>
        </div>
        <div className="wf-social-row">
          <span className="wf-social-line" aria-hidden="true"></span>
          <nav className="wf-socials" aria-label="شبکه‌های اجتماعی وال‌ول">
            <a
              href="https://t.me/walwel_exchange"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="تلگرام"
            >
              <svg aria-hidden="true" viewBox="0 0 32 32" fill="currentColor">
                <path d="M 26.070313 3.996094 C 25.734375 4.011719 25.417969 4.109375 25.136719 4.21875 L 25.132813 4.21875 C 24.847656 4.332031 23.492188 4.902344 21.433594 5.765625 C 19.375 6.632813 16.703125 7.757813 14.050781 8.875 C 8.753906 11.105469 3.546875 13.300781 3.546875 13.300781 L 3.609375 13.277344 C 3.609375 13.277344 3.25 13.394531 2.875 13.652344 C 2.683594 13.777344 2.472656 13.949219 2.289063 14.21875 C 2.105469 14.488281 1.957031 14.902344 2.011719 15.328125 C 2.101563 16.050781 2.570313 16.484375 2.90625 16.722656 C 3.246094 16.964844 3.570313 17.078125 3.570313 17.078125 L 3.578125 17.078125 L 8.460938 18.722656 C 8.679688 19.425781 9.949219 23.597656 10.253906 24.558594 C 10.433594 25.132813 10.609375 25.492188 10.828125 25.765625 C 10.933594 25.90625 11.058594 26.023438 11.207031 26.117188 C 11.265625 26.152344 11.328125 26.179688 11.390625 26.203125 C 11.410156 26.214844 11.429688 26.21875 11.453125 26.222656 L 11.402344 26.210938 C 11.417969 26.214844 11.429688 26.226563 11.441406 26.230469 C 11.480469 26.242188 11.507813 26.246094 11.558594 26.253906 C 12.332031 26.488281 12.953125 26.007813 12.953125 26.007813 L 12.988281 25.980469 L 15.871094 23.355469 L 20.703125 27.0625 L 20.8125 27.109375 C 21.820313 27.550781 22.839844 27.304688 23.378906 26.871094 C 23.921875 26.433594 24.132813 25.875 24.132813 25.875 L 24.167969 25.785156 L 27.902344 6.65625 C 28.007813 6.183594 28.035156 5.742188 27.917969 5.3125 C 27.800781 4.882813 27.5 4.480469 27.136719 4.265625 C 26.769531 4.046875 26.40625 3.980469 26.070313 3.996094 Z M 25.96875 6.046875 C 25.964844 6.109375 25.976563 6.101563 25.949219 6.222656 L 25.949219 6.234375 L 22.25 25.164063 C 22.234375 25.191406 22.207031 25.25 22.132813 25.308594 C 22.054688 25.371094 21.992188 25.410156 21.667969 25.28125 L 15.757813 20.75 L 12.1875 24.003906 L 12.9375 19.214844 C 12.9375 19.214844 22.195313 10.585938 22.59375 10.214844 C 22.992188 9.84375 22.859375 9.765625 22.859375 9.765625 C 22.886719 9.3125 22.257813 9.632813 22.257813 9.632813 L 10.082031 17.175781 L 10.078125 17.15625 L 4.242188 15.191406 L 4.242188 15.1875 C 4.238281 15.1875 4.230469 15.183594 4.226563 15.183594 C 4.230469 15.183594 4.257813 15.171875 4.257813 15.171875 L 4.289063 15.15625 L 4.320313 15.144531 C 4.320313 15.144531 9.53125 12.949219 14.828125 10.71875 C 17.480469 9.601563 20.152344 8.476563 22.207031 7.609375 C 24.261719 6.746094 25.78125 6.113281 25.867188 6.078125 C 25.949219 6.046875 25.910156 6.046875 25.96875 6.046875 Z"></path>
              </svg>
            </a>
            <a
              href="https://x.com/walwelexchange"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="ایکس"
            >
              <svg viewBox="0 0 640 640" fill="currentColor">
                <path d="M453.2 112L523.8 112L369.6 288.2L551 528L409 528L297.7 382.6L170.5 528L99.8 528L264.7 339.5L90.8 112L236.4 112L336.9 244.9L453.2 112zM428.4 485.8L467.5 485.8L215.1 152L173.1 152L428.4 485.8z"></path>
              </svg>
            </a>
            <a
              href="https://www.youtube.com/@walwel.exchange"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="یوتیوب"
            >
              <svg aria-hidden="true" viewBox="0 0 32 32" fill="currentColor">
                <path d="M 16 6 C 12.234375 6 8.90625 6.390625 6.875 6.6875 C 5.195313 6.933594 3.839844 8.199219 3.53125 9.875 C 3.269531 11.300781 3 13.386719 3 16 C 3 18.613281 3.269531 20.699219 3.53125 22.125 C 3.839844 23.800781 5.195313 25.070313 6.875 25.3125 C 8.914063 25.609375 12.253906 26 16 26 C 19.746094 26 23.085938 25.609375 25.125 25.3125 C 26.804688 25.070313 28.160156 23.800781 28.46875 22.125 C 28.730469 20.695313 29 18.605469 29 16 C 29 13.394531 28.734375 11.304688 28.46875 9.875 C 28.160156 8.199219 26.804688 6.933594 25.125 6.6875 C 23.09375 6.390625 19.765625 6 16 6 Z M 16 8 C 19.632813 8 22.878906 8.371094 24.84375 8.65625 C 25.6875 8.78125 26.347656 9.417969 26.5 10.25 C 26.742188 11.570313 27 13.527344 27 16 C 27 18.46875 26.742188 20.429688 26.5 21.75 C 26.347656 22.582031 25.691406 23.222656 24.84375 23.34375 C 22.871094 23.628906 19.609375 24 16 24 C 12.390625 24 9.125 23.628906 7.15625 23.34375 C 6.3125 23.222656 5.652344 22.582031 5.5 21.75 C 5.257813 20.429688 5 18.476563 5 16 C 5 13.519531 5.257813 11.570313 5.5 10.25 C 5.652344 9.417969 6.308594 8.78125 7.15625 8.65625 C 9.117188 8.371094 12.367188 8 16 8 Z M 13 10.28125 L 13 21.71875 L 14.5 20.875 L 21.5 16.875 L 23 16 L 21.5 15.125 L 14.5 11.125 Z M 15 13.71875 L 18.96875 16 L 15 18.28125 Z"></path>
              </svg>
            </a>
            <a
              href="https://www.instagram.com/walwel.exchange"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="اینستاگرام"
            >
              <svg aria-hidden="true" viewBox="0 0 32 32" fill="currentColor">
                <path d="M 11.46875 5 C 7.917969 5 5 7.914063 5 11.46875 L 5 20.53125 C 5 24.082031 7.914063 27 11.46875 27 L 20.53125 27 C 24.082031 27 27 24.085938 27 20.53125 L 27 11.46875 C 27 7.917969 24.085938 5 20.53125 5 Z M 11.46875 7 L 20.53125 7 C 23.003906 7 25 8.996094 25 11.46875 L 25 20.53125 C 25 23.003906 23.003906 25 20.53125 25 L 11.46875 25 C 8.996094 25 7 23.003906 7 20.53125 L 7 11.46875 C 7 8.996094 8.996094 7 11.46875 7 Z M 21.90625 9.1875 C 21.402344 9.1875 21 9.589844 21 10.09375 C 21 10.597656 21.402344 11 21.90625 11 C 22.410156 11 22.8125 10.597656 22.8125 10.09375 C 22.8125 9.589844 22.410156 9.1875 21.90625 9.1875 Z M 16 10 C 12.699219 10 10 12.699219 10 16 C 10 19.300781 12.699219 22 16 22 C 19.300781 22 22 19.300781 22 16 C 22 12.699219 19.300781 10 16 10 Z M 16 12 C 18.222656 12 20 13.777344 20 16 C 20 18.222656 18.222656 20 16 20 C 13.777344 20 12 18.222656 12 16 C 12 13.777344 13.777344 12 16 12 Z"></path>
              </svg>
            </a>
          </nav>
          <span className="wf-social-line" aria-hidden="true"></span>
        </div>
        <p className="wf-copyright">
          {"کلیه حقوق مادی و معنوی متعلق به وال‌ول می‌باشد."}
        </p>
      </div>
    </footer>
  );
}
