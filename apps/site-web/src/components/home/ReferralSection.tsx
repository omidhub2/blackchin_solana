/* Markup and artwork faithfully ported from the supplied Walwel reference. */
export function ReferralSection() {
  return (
    <section
      id="invite"
      className="wrap in-showcase"
      aria-label="دعوت از دوستان"
    >
      <div className="in-panels">
        <article
          className="in-panel in-v4"
          data-in-panel="3"
          aria-labelledby="in-title-3"
        >
          <div className="in-copy">
            <span className="in-kicker">
              <i></i>
              {" دعوت از دوستان"}
            </span>
            <h2 id="in-title-3">{"با دعوت از دوستات، درآمدتو بالا ببر!"}</h2>
            <p>
              {"با دعوت از دوستات تا سقف "}
              <strong>{"۴۰ درصد"}</strong>
              {" از کارمزد معاملات آنها را برای خودت کسب کن!"}
            </p>
            <div className="in-actions">
              <button type="button" className="in-cta" data-focus-email="">
                {"دریافت لینک دعوت "}
                <span aria-hidden="true">{"↗"}</span>
              </button>
              <button type="button" className="in-terms">
                {"شرایط دعوت "}
                <span aria-hidden="true">{"←"}</span>
              </button>
            </div>
            <small>{"پاداش دعوت، مطابق شرایط فعال طرح"}</small>
          </div>
          <div className="in-visual">
            <svg
              viewBox="0 0 540 330"
              role="img"
              aria-label="نمودار دعوت از دوستان، طرح 4"
              className="in-art"
            >
              <defs>
                <pattern
                  id="in-grid-4"
                  width="12"
                  height="12"
                  patternUnits="userSpaceOnUse"
                >
                  <path
                    d="M12 0H0V12"
                    fill="none"
                    stroke="currentColor"
                    strokeOpacity=".035"
                  ></path>
                </pattern>
              </defs>
              <path
                className="in-edge"
                d="M100 226C100 60 270 280 270 116S440 40 440 186"
              ></path>
              <g transform="translate(100 226)" className="in-node">
                <circle r="43" className="in-halo"></circle>
                <circle r="26" className="in-disc"></circle>
                <g className="in-icon">
                  <path d="M-6 0H6M0-6V6"></path>
                </g>
              </g>
              <text x="100" y="291" textAnchor="middle" className="in-label">
                {"لینکت را بگیر"}
              </text>
              <g transform="translate(270 116)" className="in-node">
                <circle r="43" className="in-halo"></circle>
                <circle r="26" className="in-disc"></circle>
                <g className="in-icon">
                  <circle cy="-4" r="5"></circle>
                  <path d="M-9 10Q-9 2 0 2T9 10"></path>
                </g>
              </g>
              <text x="270" y="181" textAnchor="middle" className="in-label">
                {"دوستت را دعوت کن"}
              </text>
              <g transform="translate(440 186)" className="in-node">
                <circle r="43" className="in-halo"></circle>
                <circle r="26" className="in-disc"></circle>
                <g className="in-icon">
                  <rect x="-10" y="-3" width="20" height="14" rx="2"></rect>
                  <path d="M0-3V11M-12-3H12V-8H-12Z M0-8Q-12-8-7-13Q-2-17 0-8Q2-17 7-13Q12-8 0-8"></path>
                </g>
              </g>
              <text x="440" y="251" textAnchor="middle" className="in-label">
                {"پاداشت را پیگیری کن"}
              </text>
              <text x="100" y="160" textAnchor="middle" className="in-step">
                {"01"}
              </text>
              <text x="270" y="51" textAnchor="middle" className="in-step">
                {"02"}
              </text>
              <text x="440" y="120" textAnchor="middle" className="in-step">
                {"03"}
              </text>
            </svg>
            <span className="in-caption">
              {"WALWEL "}
              <b>{" / "}</b>
              {" CONNECTED TOGETHER"}
            </span>
          </div>
        </article>
      </div>
      <dialog className="in-dialog">
        <div>
          <h3>{"شرایط دعوت از دوستان"}</h3>
          <button type="button" className="in-close" aria-label="بستن">
            {"×"}
          </button>
        </div>
        <p>
          {
            "برای مشاهدهٔ شرایط فعال طرح، میزان پاداش و وضعیت دعوت‌ها، وارد حساب کاربری وال‌ول شوید."
          }
        </p>
        <button type="button" className="in-cta" data-focus-email="">
          {"ورود به حساب کاربری"}
        </button>
      </dialog>
    </section>
  );
}

