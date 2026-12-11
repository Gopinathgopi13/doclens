import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'DocLens',
  description: 'Grounded answers from your own PDF documents.',
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <body className="bg-canvas text-ink min-h-screen antialiased">{children}</body>
    </html>
  );
}
