export interface Article {
  id: string;
  title: string;
  excerpt: string;
  url: string;
  image: string;
  imageAlt: string;
  dateLabel: string;
}
export interface HomepageContent {
  articles: Article[];
  source: "reference" | "wordpress" | "backend";
  degraded?: boolean;
}
export interface ContentProvider {
  homepage(): Promise<HomepageContent>;
}
