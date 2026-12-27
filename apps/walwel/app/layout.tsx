import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { ThemeProvider } from './theme';
import {LanguageProvider} from './i18n';
import './globals.css';
export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Walwel — A calmer way to crypto', description: 'Your wallets, beautifully together. Secure server-custodied Solana wallets with two-step verification.', robots: { index: false, follow: false } };
export default async function RootLayout({ children }: {
    children: React.ReactNode;
}) {
    const nonce = (await headers()).get('x-nonce') ?? undefined;
    return <html lang="en" suppressHydrationWarning><head>
        <meta name="theme-color" content="#303238" />
        <script nonce={nonce} src="/theme-init.js" />
    </head><body><ThemeProvider><LanguageProvider>{children}</LanguageProvider></ThemeProvider></body></html>;
}
