import "server-only";
import referenceArticles from "./reference-posts.json";
import type {
  Article,
  ContentProvider,
  HomepageContent,
} from "@/types/content";
import { plainText, publicUrl } from "./normalize";

const reference: ContentProvider = {
  async homepage() {
    return { articles: referenceArticles, source: "reference" };
  },
};
function endpoint(value: string | undefined, name: string) {
  if (!value) throw new Error(`${name} is required`);
  const url = new URL(value.endsWith("/") ? value : value + "/");
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error(`Invalid ${name}`);
  return url;
}
const wordpress: ContentProvider = {
  async homepage() {
    const base = endpoint(process.env.WORDPRESS_API_URL, "WORDPRESS_API_URL");
    const url = new URL("posts", base);
    url.searchParams.set("per_page", "4");
    url.searchParams.set("_embed", "wp:featuredmedia");
    url.searchParams.set("status", "publish");
    if (process.env.WORDPRESS_CATEGORY_ID)
      url.searchParams.set("categories", process.env.WORDPRESS_CATEGORY_ID);
    const response = await fetch(url, {
      next: { revalidate: 300, tags: ["homepage-articles"] },
      signal: AbortSignal.timeout(8000),
      redirect: "error",
    });
    if (!response.ok) throw new Error("WordPress content unavailable");
    const rows = await response.json();
    if (!Array.isArray(rows)) throw new Error("Invalid WordPress response");
    const articles: Article[] = rows.slice(0, 4).map((row, i) => {
      const media = row._embedded?.["wp:featuredmedia"]?.[0];
      const date = new Date(row.date_gmt ? row.date_gmt + "Z" : row.date);
      return {
        id: String(row.id),
        title: plainText(row.title?.rendered),
        excerpt: plainText(row.excerpt?.rendered),
        url: publicUrl(row.link, referenceArticles[i].url),
        image: publicUrl(media?.source_url, referenceArticles[i].image),
        imageAlt: plainText(media?.alt_text || row.title?.rendered),
        dateLabel: Number.isFinite(date.getTime())
          ? new Intl.DateTimeFormat("fa-IR", {
              dateStyle: "long",
              timeZone: "Asia/Tehran",
            }).format(date)
          : "",
      };
    });
    return { articles, source: "wordpress" };
  },
};
const backend: ContentProvider = {
  async homepage() {
    const response = await fetch(
      new URL(
        "homepage",
        endpoint(process.env.BACKEND_API_URL, "BACKEND_API_URL"),
      ),
      {
        next: { revalidate: 60 },
        signal: AbortSignal.timeout(8000),
        redirect: "error",
      },
    );
    if (!response.ok) throw new Error("Backend content unavailable");
    const payload = await response.json();
    if (!Array.isArray(payload.articles))
      throw new Error("Invalid backend homepage contract");
    return {
      source: "backend",
      articles: payload.articles.slice(0, 4).map((row: Article, i: number) => ({
        id: String(row.id),
        title: plainText(row.title),
        excerpt: plainText(row.excerpt),
        url: publicUrl(row.url, referenceArticles[i].url),
        image: publicUrl(row.image, referenceArticles[i].image),
        imageAlt: plainText(row.imageAlt),
        dateLabel: plainText(row.dateLabel),
      })),
    };
  },
};
export async function getHomepageContent(): Promise<HomepageContent> {
  const mode = process.env.CONTENT_PROVIDER ?? "reference";
  const provider = { reference, wordpress, backend }[mode];
  if (!provider)
    throw new Error("CONTENT_PROVIDER must be reference, wordpress or backend");
  try {
    return await provider.homepage();
  } catch {
    console.warn(
      `Homepage ${mode} provider unavailable; reference content retained.`,
    );
    return { ...(await reference.homepage()), degraded: true };
  }
}
