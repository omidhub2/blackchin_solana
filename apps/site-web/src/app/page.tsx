import { SiteHeader } from "@/components/layout/SiteHeader";
import { SiteFooter } from "@/components/layout/SiteFooter";
import { HeroSection } from "@/components/home/HeroSection";
import { AboutSection } from "@/components/home/AboutSection";
import { ReferralSection } from "@/components/home/ReferralSection";
import { FaqSection } from "@/components/home/FaqSection";
import { ArticlesSection } from "@/components/home/ArticlesSection";
import { MarketSection } from "@/components/market/MarketSection";
import { SiteInteractions } from "@/components/ui/SiteInteractions";
import { ReferenceOverlays } from "@/components/ui/ReferenceOverlays";
import { getHomepageContent } from "@/lib/data/providers";
export const dynamic = "force-dynamic";
export default async function HomePage() {
  const content = await getHomepageContent();
  return (
    <>
      <a className="skip-link" href="#top">
        رفتن به محتوای اصلی
      </a>
      <SiteHeader />
      <main id="top">
        <HeroSection />
        <div
          id="heroMarketBridge"
          className="hero-market-bridge"
          aria-hidden="true"
          hidden
        />
        <MarketSection />
        <AboutSection />
        <ReferralSection />
        <FaqSection />
        <ArticlesSection articles={content.articles} />
      </main>
      <SiteFooter />
      <ReferenceOverlays />
      <SiteInteractions />
    </>
  );
}
