/* Markup and artwork faithfully ported from the supplied Walwel reference. */
export function AboutSection() {
  return (
    <section
      className="wrap walwel-about"
      id="about"
      aria-labelledby="aboutTitle"
    >
      <header className="about-heading">
        <div>
          <span className="about-eyebrow">
            <img
              src="/assets/337d660f08ec80e8.svg"
              width="21"
              height="21"
              alt=""
            />
            {"همراه شما، از اولین قدم"}
          </span>
          <h2 id="aboutTitle">{"معرفی وال‌ول"}</h2>
          <p>{"وال‌ول را بهتر بشناسید."}</p>
        </div>
      </header>
      <div className="about-grid">
        <div className="about-copy about-story-copy" id="aboutCopy">
          <p className="about-story">
            {
              "با بیش از یک دهه فعالیت در حوزه رمز ارز و با عبور از مسیر پرچالش این بازار، امروز به‌عنوان بخشی از هلدینگ نیکان در کنار خدمات رمزارزی، فعالیت‌های فروشگاهی نیز ارائه می‌دهیم؛ هدف ما ایجاد فضایی پایدار، امن و راحت برای کسانی است که تازه وارد این حوزه می‌شوند یا در حال حاضر به‌طور حرفه‌ای در آن فعالیت دارند."
            }
          </p>
          <div className="about-story-actions">
            <a className="about-story-register" href="https://app.walwel.net/">
              {"شروع ثبت‌نام "}
              <span aria-hidden="true">{"↗"}</span>
            </a>
          </div>
        </div>
        <div className="about-media">
          <div className="about-video-shell">
            <div className="about-media-top">
              <span className="about-film-brand" lang="en">
                {"WALWEL"}
                <span>{" / INTRO"}</span>
              </span>
              <span className="about-film-label">
                <i aria-hidden="true"></i>
                {"معرفی تصویری"}
              </span>
            </div>
            <button
              className="about-video-poster"
              type="button"
              aria-label="پخش ویدئوی معرفی وال‌ول"
            >
              <img
                src="/assets/634dae5074c3aba0.webp"
                alt="تصویر ویدئوی معرفی وال‌ول"
                width="1780"
                height="712"
                loading="lazy"
              />
              <span className="about-play-control" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="currentColor">
                  <path d="M9 5.5a1 1 0 0 1 1.5-.86l10 6.5a1 1 0 0 1 0 1.72l-10 6.5A1 1 0 0 1 9 18.5Z"></path>
                </svg>
              </span>
              <span className="about-video-caption">
                {"پخش ویدئوی معرفی وال‌ول "}
                <span aria-hidden="true">{"↗"}</span>
              </span>
            </button>
            <video
              className="about-video-player"
              controls
              playsInline
              preload="none"
              hidden
              aria-label="ویدئوی معرفی وال‌ول"
            >
              <source
                src="https://walwel.net/wp-content/uploads/2026/10/walwel-intro.mp4"
                type="video/mp4"
              />
              {"مرورگر شما از پخش ویدئو پشتیبانی نمی‌کند. "}
              <a href="https://walwel.net/wp-content/uploads/2026/10/walwel-intro.mp4">
                {"مشاهدهٔ ویدئو"}
              </a>
            </video>
          </div>
          <div className="about-media-footer">
            <span>{"وال‌ول را از نزدیک بشناسید."}</span>
            <a className="about-contact" href="#footer">
              {"ارتباط با ما "}
              <span aria-hidden="true">{"↗"}</span>
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}
