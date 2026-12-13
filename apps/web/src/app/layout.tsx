import type { Metadata, Viewport } from 'next';
import { Geist } from 'next/font/google';
import type { ReactNode } from 'react';
import { Providers } from '@/lib/providers';
import './globals.css';

// Self-hosted at build time by next/font: no runtime requests to font CDNs.
const geist = Geist({ subsets: ['latin'], variable: '--font-geist', display: 'swap' });

export const metadata: Metadata = {
  title: { default: 'DocLens', template: '%s – DocLens' },
  description: 'Answers from your own PDF documents, with the exact passages they come from.',
};

export const viewport: Viewport = { themeColor: '#f7f8fa' };

// Pages render per request so every response carries a fresh CSP nonce (see src/proxy.ts).
export const dynamic = 'force-dynamic';

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en" className={geist.variable}>
      <body className="min-h-screen bg-canvas font-sans text-ink antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
