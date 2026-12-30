import type { Article } from "@/types/content";
function Calendar() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="4" y="5" width="16" height="16" rx="4" />
      <path d="M8 3v4m8-4v4M4 11h16m-11 4h2m2 0h2m-6 3h2" />
    </svg>
  );
}
export function ArticlesSection({ articles }: { articles: Article[] }) {
  return (
    <section
      className="wrap walwel-articles"
      id="articles"
      aria-labelledby="articlesTitle"
    >
      <header className="ha-source-heading">
        <div>
          <h2 id="articlesTitle">
            <svg viewBox="0 0 20 30" fill="currentColor" aria-hidden="true">
              <path d="m10 0 10 15-10-5L0 15 10 0Zm0 12 10 5-10 13L0 17l10-5Z" />
            </svg>
            <span>مقالات وال‌ول</span>
          </h2>
          <p>جدیدترین مطالب و نکات دنیای دیجیتال...</p>
        </div>
        <a className="ha-source-more" href="https://walwel.net/blog/">
          همه مقالات
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="4" y="3" width="16" height="18" rx="5" />
            <path d="m14 8-4 4 4 4" />
          </svg>
        </a>
      </header>
      <div className="ha-source-grid">
        {articles.map((article) => (
          <article className="ha-source-card" key={article.id}>
            <a href={article.url}>
              <img
                className="ha-source-thumb"
                src={article.image}
                alt={article.imageAlt}
                width="768"
                height="432"
                loading="lazy"
                decoding="async"
              />
              <div className="ha-source-body">
                <div className="ha-source-copy">
                  <h3 title={article.title}>{article.title}</h3>
                  <p>{article.excerpt}</p>
                </div>
                <div className="ha-source-footer">
                  <span className="ha-source-date">
                    <Calendar />
                    <span>{article.dateLabel}</span>
                  </span>
                  <span className="ha-source-arrow">
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <rect x="4" y="3" width="16" height="18" rx="5" />
                      <path d="m14 8-4 4 4 4" />
                    </svg>
                  </span>
                </div>
              </div>
            </a>
          </article>
        ))}
      </div>
    </section>
  );
}
