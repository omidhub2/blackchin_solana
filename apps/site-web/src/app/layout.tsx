import type { Metadata, Viewport } from "next";
import "./globals.css";
import {SiteLaunch} from "@/components/ui/SiteLaunch";
export const metadata: Metadata = {
  title: "وال‌ول | خرید و فروش ارز دیجیتال",
  description:
    "خرید و فروش سریع و امن ارزهای دیجیتال در صرافی وال‌ول؛ قیمت لحظه‌ای رمزارزها و معامله آسان با تومان.",
};
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#090d0c",
};
export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="fa" dir="rtl" suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html:
              'try{if(localStorage.getItem("walwel-theme")==="light")document.documentElement.dataset.theme="light"}catch{}',
          }}
        />
      </head>
      <body><SiteLaunch>{children}</SiteLaunch></body>
    </html>
  );
}
