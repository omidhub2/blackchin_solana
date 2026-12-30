/* Markup and artwork faithfully ported from the supplied Walwel reference. */
export function HeroSection() {
  return (
    <section
      id="walwelHero"
      className="wrap hero hero-light hero-dark-art reference-home"
      aria-labelledby="referenceHeroTitle"
    >
      <canvas id="wwLiveNetwork" aria-hidden="true"></canvas>
      <div className="reference-copy pen-market-copy">
        <div className="pen-eyebrow">{"شروع ساده، معامله مطمئن"}</div>
        <h1 id="referenceHeroTitle" className="pen-title">
          {"خریــد و فروش"}
          <br />
          <em>{"آســان"}</em>
          {" ارز دیجیتال"}
        </h1>
        <div className="pen-title-rule"></div>
        <div
          className="pen-features"
          id="heroBenefits"
          role="list"
          aria-label="مزیت‌های وال‌ول"
        >
          <div className="pen-feature" role="listitem">
            <svg
              className=""
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m12 3 8 3v5c0 5-4 8-8 10-4-2-8-5-8-10V6l8-3Z"></path>
              <path d="m8 12 3 3 5-6"></path>
            </svg>
            <span>{"امنیت دارایی‌های شما"}</span>
          </div>
          <div className="pen-feature" role="listitem">
            <svg
              className=""
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="9"></circle>
              <path d="M12 7v5l3 2"></path>
            </svg>
            <span>{"واریز و برداشت سریع"}</span>
          </div>
          <div className="pen-feature" role="listitem">
            <svg
              className=""
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M4 13v-2a8 8 0 0 1 16 0v2M3 12h4v8H3zM17 12h4v8h-4zM19 20c0 2-3 2-5 2"></path>
            </svg>
            <span>{"پشتیبانی ۲۴ ساعته"}</span>
          </div>
          <div className="pen-feature" role="listitem">
            <svg
              className=""
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M3 3v18h18M7 15l4-5 4 3 5-7"></path>
            </svg>
            <span>{"بازار همیشه در دسترس"}</span>
          </div>
        </div>
        <div className="pen-actions">
          <a
            className="pen-primary"
            href="https://app.walwel.net/auth/login?redirectFrom=/dashboard"
          >
            {"شروع معامله "}
            <svg
              className=""
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M19 12H5m6-6-6 6 6 6"></path>
            </svg>
          </a>
          <a className="pen-secondary" href="#market">
            {"مشاهدهٔ بازار"}
          </a>
        </div>
      </div>
      <div className="reference-art ww-exact-network" aria-hidden="true">
        <div className="ww-aura"></div>
        <div className="ww-orbit"></div>
        <div className="ww-orbit ww-o2"></div>
        <img
          className="ww-globe"
          width="630"
          height="624"
          alt=""
          src="/assets/b569ce70a5ca1902.png"
        />
        <div className="ww-chip">
          <small>{"DECENTRALIZED FUTURE"}</small>
          <b>{"BITCOIN / BTC"}</b>
        </div>
      </div>
    </section>
  );
}
