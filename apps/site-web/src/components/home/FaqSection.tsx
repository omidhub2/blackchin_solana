/* Markup and artwork faithfully ported from the supplied Walwel reference. */
export function FaqSection() {
  return (
    <section
      id="walwelFaq"
      className="wrap"
      dir="rtl"
      aria-labelledby="walwelFaqTitle"
    >
      <svg
        width="0"
        height="0"
        aria-hidden="true"
        style={{ position: "absolute", pointerEvents: "none" }}
      >
        <defs>
          <linearGradient id="wwFaqFront" x1="0" y1="0" x2="1" y2="1">
            <stop stopColor="#6ee7b7"></stop>
            <stop offset=".48" stopColor="#0fd296"></stop>
            <stop offset="1" stopColor="#057a55"></stop>
          </linearGradient>
          <linearGradient id="wwFaqEdge" x1="0" x2="1">
            <stop stopColor="#057a55"></stop>
            <stop offset="1" stopColor="#0b8d67"></stop>
          </linearGradient>
          <linearGradient id="wwFaqHandle" x1="0" y1="0" x2="1" y2="1">
            <stop stopColor="#4d635b"></stop>
            <stop offset="1" stopColor="#24332d"></stop>
          </linearGradient>
          <radialGradient id="wwFaqLens">
            <stop stopColor="#0fd296" stopOpacity=".04"></stop>
            <stop offset="1" stopColor="#0fd296" stopOpacity=".15"></stop>
          </radialGradient>
          <symbol id="wwFaqObject" viewBox="0 0 500 500">
            <ellipse
              cx="264"
              cy="368"
              rx="172"
              ry="79"
              fill="#0fd296"
              opacity=".035"
            ></ellipse>
            <path
              d="M113 234C85 306 162 391 307 369S424 210 345 176"
              fill="none"
              stroke="#0fd296"
              strokeOpacity=".2"
              strokeWidth="1"
              strokeDasharray="3 6"
            ></path>
            <g>
              <path
                d="M152 159 307 76 320 84 320 211 266 239 248 273 238 254 163 293 151 285Z"
                fill="url(#wwFaqEdge)"
              ></path>
              <path
                d="M141 157 307 76 307 206 258 230 239 266 230 244 141 287Z"
                fill="url(#wwFaqFront)"
              ></path>
              <path
                d="m148 160 153-75"
                stroke="#a7f3d0"
                strokeOpacity=".55"
                strokeWidth="2"
              ></path>
              <g transform="matrix(1,-.48,0,1,157,184)" fill="#f1fff8">
                <text
                  x="0"
                  y="53"
                  fontFamily="Arial,sans-serif"
                  fontSize="62"
                  fontWeight="900"
                  letterSpacing="-4"
                >
                  {"FAQ"}
                </text>
              </g>
            </g>
            <g>
              <path
                d="m322 352 21-10 72 49c14 10 5 29-9 25l-76-49Z"
                fill="#1c2e26"
              ></path>
              <path
                d="m321 343 20-7 73 49c14 10 5 29-10 24l-75-49Z"
                fill="url(#wwFaqHandle)"
              ></path>
              <path d="m324 344 17-8 12 8-16 13Z" fill="#0fd296"></path>
              <ellipse
                cx="250"
                cy="327"
                rx="103"
                ry="61"
                fill="#057a55"
              ></ellipse>
              <ellipse
                cx="250"
                cy="316"
                rx="103"
                ry="61"
                fill="url(#wwFaqFront)"
              ></ellipse>
              <ellipse
                cx="250"
                cy="316"
                rx="82"
                ry="43"
                fill="#17231e"
              ></ellipse>
              <ellipse
                cx="250"
                cy="316"
                rx="78"
                ry="39"
                fill="url(#wwFaqLens)"
              ></ellipse>
              <path
                d="M178 327c27 31 98 37 146-3-31 22-103 29-146 3"
                fill="#e4fff3"
              ></path>
              <path
                d="M163 299c24-30 101-48 159-9"
                fill="none"
                stroke="#a7f3d0"
                strokeOpacity=".7"
                strokeWidth="3"
              ></path>
            </g>
            <g fill="#0fd296">
              <path d="m358 113 55 0-22 20-8-7-13 3 6-10Z"></path>
              <path d="m100 385 56-9 11 28-28-13-25 1 11-7Z"></path>
              <path
                d="M110 252c-4-10-12-9-12-2v20l-5-7c-5-6-12-1-8 5l15 23c7 11 21 7 24-2l5-25c2-9-9-11-12-4Z"
                opacity=".85"
              ></path>
            </g>
            <path
              d="m363 113 20 13 30-13M383 126l8 7"
              fill="none"
              stroke="#a7f3d0"
              strokeOpacity=".5"
            ></path>
            <circle
              cx="390"
              cy="252"
              r="3"
              fill="#0fd296"
              opacity=".6"
            ></circle>
            <circle cx="122" cy="174" r="2" fill="#6ee7b7"></circle>
          </symbol>
        </defs>
      </svg>
      <div className="faq">
        <div className="section-head">
          <div className="eyebrow">{"پاسخ‌های روشن، انتخاب‌های ساده‌تر"}</div>
          <h2 id="walwelFaqTitle" className="faq-headline">
            {"سؤالات "}
            <em>{"متداول"}</em>
          </h2>
          <p>{"پاسخ سؤال‌های پرتکرار دربارهٔ شروع کار و استفاده از وال‌ول."}</p>
        </div>
        <div className="cards-layout">
          <div className="column">
            <details className="faq-item">
              <summary>
                <span className="num" aria-hidden="true">
                  {"۰۱"}
                </span>
                <span className="qtext">{"چطور در وال‌ول ثبت‌نام کنم؟"}</span>
                <span className="plus" aria-hidden="true"></span>
              </summary>
              <div className="answer">
                <p>
                  {
                    "از دکمهٔ «شروع معامله» یا «ثبت‌نام» بالای صفحه وارد بخش حساب کاربری شوید و مراحل نمایش‌داده‌شده را دنبال کنید."
                  }
                </p>
              </div>
            </details>
            <details className="faq-item" open>
              <summary>
                <span className="num" aria-hidden="true">
                  {"۰۲"}
                </span>
                <span className="qtext">
                  {"قیمت و نمودار ارزها را کجا ببینم؟"}
                </span>
                <span className="plus" aria-hidden="true"></span>
              </summary>
              <div className="answer">
                <p>
                  {
                    "در بخش قیمت ارزهای دیجیتال، ارز موردنظر را انتخاب کنید تا اطلاعات و نمودار آن نمایش داده شود."
                  }
                </p>
              </div>
            </details>
          </div>
          <div className="art" aria-hidden="true">
            <div className="orbit-line"></div>
            <svg className="faq-illustration" viewBox="0 0 500 500">
              <use href="#wwFaqObject"></use>
            </svg>
            <span className="symbol"></span>
            <span className="label">{"ANSWERS, MADE SIMPLE."}</span>
          </div>
          <div className="column">
            <details className="faq-item">
              <summary>
                <span className="num" aria-hidden="true">
                  {"۰۳"}
                </span>
                <span className="qtext">
                  {"چطور بازهٔ زمانی نمودار را تغییر دهم؟"}
                </span>
                <span className="plus" aria-hidden="true"></span>
              </summary>
              <div className="answer">
                <p>
                  {
                    "بعد از انتخاب ارز، از گزینه‌های بالای نمودار برای تغییر بازهٔ زمانی استفاده کنید."
                  }
                </p>
              </div>
            </details>
            <details className="faq-item">
              <summary>
                <span className="num" aria-hidden="true">
                  {"۰۴"}
                </span>
                <span className="qtext">
                  {"از کجا به کیف پولم دسترسی دارم؟"}
                </span>
                <span className="plus" aria-hidden="true"></span>
              </summary>
              <div className="answer">
                <p>
                  {
                    "گزینهٔ «کیف پول» در منوی بالای سایت، شما را به بخش مربوط در حساب کاربری هدایت می‌کند."
                  }
                </p>
              </div>
            </details>
          </div>
        </div>
        <div className="last-row">
          <details className="faq-item">
            <summary>
              <span className="num" aria-hidden="true">
                {"۰۵"}
              </span>
              <span className="qtext">{"چطور با پشتیبانی تماس بگیرم؟"}</span>
              <span className="plus" aria-hidden="true"></span>
            </summary>
            <div className="answer">
              <p>
                {
                  "از دکمهٔ پشتیبانی در بالای صفحه یا اطلاعات بخش «ارتباط با ما» در پایین سایت استفاده کنید."
                }
              </p>
            </div>
          </details>
        </div>
        <div className="help-line">
          <span>{"هنوز سؤالت بی‌پاسخ مانده؟"}</span>
          <button type="button" className="help-link" data-faq-support="">
            {"ارتباط با ما "}
            <span aria-hidden="true">{"↖"}</span>
          </button>
        </div>
      </div>
    </section>
  );
}
