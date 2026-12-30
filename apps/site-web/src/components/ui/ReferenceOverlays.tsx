export function ReferenceOverlays() {
  return (
    <>
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width="0"
        height="0"
        aria-hidden="true"
        style={{ position: "absolute", pointerEvents: "none" }}
      >
        <defs>
          <filter id="wwShopLogoTint" colorInterpolationFilters="sRGB">
            <feFlood floodColor="#0fd296"></feFlood>
            <feComposite in2="SourceAlpha" operator="in"></feComposite>
          </filter>
          <filter id="wwShopGlobeTint" colorInterpolationFilters="sRGB">
            <feColorMatrix type="saturate" values="0"></feColorMatrix>
            <feComponentTransfer>
              <feFuncR
                type="gamma"
                amplitude="1"
                exponent="0.65"
                offset="0"
              ></feFuncR>
              <feFuncG
                type="gamma"
                amplitude="1"
                exponent="0.65"
                offset="0"
              ></feFuncG>
              <feFuncB
                type="gamma"
                amplitude="1"
                exponent="0.65"
                offset="0"
              ></feFuncB>
            </feComponentTransfer>
            <feColorMatrix
              type="matrix"
              values="0.05882353 0 0 0 0 0 0.82352941 0 0 0 0 0 0.58823529 0 0 0 0 0 1 0"
            ></feColorMatrix>
          </filter>
        </defs>
      </svg>
      <div className="toast" id="toast" role="status" aria-live="polite"></div>
      <dialog
        className="header-support-dialog"
        id="headerSupportDialog"
        aria-labelledby="headerSupportTitle"
      >
        <div className="header-support-head">
          <h2 id="headerSupportTitle">{"پشتیبانی وال‌ول"}</h2>
          <button
            type="button"
            data-close-header-support=""
            aria-label="بستن پنجره پشتیبانی"
          >
            {"×"}
          </button>
        </div>
        <p>{"برای دریافت راهنمایی، از راه‌های ارتباطی وال‌ول استفاده کنید."}</p>
        <a href="#footer" data-support-contact="">
          {"مشاهدهٔ اطلاعات تماس"}
        </a>
        <a href="mailto:info@walwel.ir">{"ارسال ایمیل به پشتیبانی"}</a>
      </dialog>
      <dialog
        id="walwelAuthDialog"
        className="walwel-auth-dialog"
        aria-labelledby="walwelAuthTitle"
        aria-describedby="walwelAuthDescription"
        dir="rtl"
      >
        <div className="wa-content">
          <button
            className="wa-close"
            type="button"
            aria-label="بستن پنجره"
            data-auth-close=""
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m6 6 12 12M6 18 18 6"></path>
            </svg>
          </button>
          <div className="wa-brand">
            <img
              src="/assets/f2271accb667737b.svg"
              alt="وال‌ول"
              width="140"
              height="40"
            />
          </div>
          <div className="wa-welcome">
            <h2 id="walwelAuthTitle">
              {"به "}
              <span>{"وال‌ول"}</span>
              {" خوش آمدید!"}
            </h2>
            <p id="walwelAuthDescription">
              {"وارد حساب خود شوید؛ همراه شما در هر قدم."}
            </p>
          </div>
          <div className="wa-tabs" role="tablist" aria-label="ورود یا ثبت‌نام">
            <button
              type="button"
              id="waLoginTab"
              className="wa-tab"
              role="tab"
              aria-selected="true"
              aria-controls="waAuthPanel"
              data-auth-tab="login"
            >
              {"ورود"}
            </button>
            <button
              type="button"
              id="waRegisterTab"
              className="wa-tab"
              role="tab"
              aria-selected="false"
              aria-controls="waAuthPanel"
              tabIndex={-1}
              data-auth-tab="register"
            >
              {"ثبت‌نام"}
            </button>
          </div>
          <div
            id="waAuthPanel"
            className="wa-panel"
            role="tabpanel"
            aria-labelledby="waLoginTab"
          >
            <form id="waAuthForm" noValidate>
              <div className="wa-field" data-register-only="" hidden><label htmlFor="waName">نام و نام خانوادگی</label><div className="wa-input-wrap"><input id="waName" autoComplete="name" maxLength={80}/></div></div>
              <div className="wa-field">
                <label htmlFor="waEmail">
                  {"آدرس ایمیل "}
                  <span aria-hidden="true">{"*"}</span>
                </label>
                <div className="wa-input-wrap">
                  <span className="wa-field-icon">
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <rect x="7" y="2" width="10" height="20" rx="3"></rect>
                      <path d="M11 18h2"></path>
                    </svg>
                  </span>
                  <input
                    id="waEmail"
                    type="email"
                    inputMode="email"
                    autoComplete="username"
                    placeholder="name@example.com"
                    maxLength={254}
                    required
                    aria-describedby="waEmailError"
                  />
                </div>
                <span
                  id="waEmailError"
                  className="wa-error"
                  aria-live="polite"
                ></span>
              </div>
              <p data-register-only="" hidden className="wa-password-hint">رمز عبور باید حداقل ۱۲ کاراکتر داشته باشد.</p>
              <div className="wa-field" data-password-field="">
                <label htmlFor="waPassword">
                  {"رمز عبور "}
                  <span aria-hidden="true">{"*"}</span>
                </label>
                <div className="wa-input-wrap">
                  <span className="wa-field-icon">
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <rect x="5" y="10" width="14" height="11" rx="3"></rect>
                      <path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"></path>
                    </svg>
                  </span>
                  <input
                    id="waPassword"
                    maxLength={256}
                    type="password"
                    autoComplete="current-password"
                    placeholder="رمز عبور خود را وارد کنید"
                    required
                    aria-describedby="waPasswordError"
                  />
                  <button
                    className="wa-eye"
                    type="button"
                    data-password-toggle="waPassword"
                    aria-label="نمایش رمز عبور"
                    aria-pressed="false"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"></path>
                      <circle cx="12" cy="12" r="3"></circle>
                    </svg>
                  </button>
                </div>
                <span
                  id="waPasswordError"
                  className="wa-error"
                  aria-live="polite"
                ></span>
              </div>
              <div className="wa-field" data-register-only="" hidden>
                <label htmlFor="waPasswordConfirm">
                  {"تکرار رمز عبور "}
                  <span aria-hidden="true">{"*"}</span>
                </label>
                <div className="wa-input-wrap">
                  <span className="wa-field-icon">
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <rect x="5" y="10" width="14" height="11" rx="3"></rect>
                      <path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"></path>
                    </svg>
                  </span>
                  <input
                    id="waPasswordConfirm"
                    type="password"
                    autoComplete="new-password"
                    placeholder="رمز عبور را دوباره وارد کنید"
                    disabled
                    aria-describedby="waConfirmError"
                  />
                  <button
                    className="wa-eye"
                    type="button"
                    data-password-toggle="waPasswordConfirm"
                    aria-label="نمایش تکرار رمز عبور"
                    aria-pressed="false"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"></path>
                      <circle cx="12" cy="12" r="3"></circle>
                    </svg>
                  </button>
                </div>
                <span
                  id="waConfirmError"
                  className="wa-error"
                  aria-live="polite"
                ></span>
              </div>
              <div className="wa-field" data-login-mfa=""><label htmlFor="waTotp">کد Authenticator (اگر فعال کرده‌اید)</label><div className="wa-input-wrap"><input id="waTotp" inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="[0-9]{6}"/></div></div>
              <div className="wa-options">
                <button
                  className="wa-text-button"
                  type="button"
                  data-auth-recovery=""
                >
                  {"رمز عبور خود را فراموش کرده‌اید؟"}
                </button>
                <button
                  className="wa-text-button"
                  type="button"
                  data-auth-back=""
                  hidden
                >
                  {"بازگشت به ورود"}
                </button>
              </div>
              <label className="wa-consent" data-register-only="" hidden>
                <input id="waTerms" type="checkbox" disabled />
                <span>
                  <a
                    href="https://walwel.net/privacy-policy/"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {"قوانین و حریم خصوصی"}
                  </a>
                  {" وال‌ول را می‌پذیرم."}
                </span>
              </label>
              <button className="wa-submit" type="submit">
                <span data-auth-action="">{"ورود"}</span>
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M19 12H5m6-6-6 6 6 6"></path>
                </svg>
              </button>
              <p className="wa-form-status" role="status" hidden></p>
              <section data-recovery-kit="" hidden><p>این عبارت بازیابی فقط یک‌بار نمایش داده می‌شود. آن را امن ذخیره کنید.</p><p data-recovery-words="" dir="ltr"></p><button type="button" className="wa-submit" data-backup-confirm="">عبارت بازیابی را ذخیره کردم؛ ادامه</button></section>
            </form>
            <p className="wa-switch">
              <span data-switch-copy="">{"حساب کاربری ندارید؟"}</span>
              <button type="button" data-auth-switch="">
                {"ثبت‌نام در وال‌ول"}
              </button>
            </p>
          </div>
          <div className="wa-bottom">
            <span>
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="5" y="10" width="14" height="11" rx="3"></rect>
                <path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"></path>
              </svg>
              {"وال‌ول، همراه هر قدم"}
            </span>
            <button type="button" data-auth-support="">
              {"ارتباط با پشتیبانی"}
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
}
