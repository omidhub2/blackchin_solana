import "@fontsource-variable/vazirmatn";
import "./styles.css";
export const metadata = {
  title: "Walwel Exchange | صرافی وال‌ول",
  robots: { index: false, follow: false },
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fa" dir="rtl">
      <body>{children}</body>
    </html>
  );
}
