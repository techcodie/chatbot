import '@fontsource-variable/fraunces';
import '@fontsource-variable/manrope';
import './globals.css';
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { PRODUCT_DESCRIPTION, PRODUCT_NAME, PRODUCT_TAGLINE } from '@sutra/shared';
import { publicBase } from '@/lib/public-url';
import { Providers } from './providers';

export const metadata: Metadata = {
  // Absolute links in link previews (the chat page's picture) point at PUBLIC_URL, not at this server's own address.
  metadataBase: publicBase(),
  title: { default: `${PRODUCT_NAME} · ${PRODUCT_TAGLINE}`, template: `%s · ${PRODUCT_NAME}` },
  description: PRODUCT_DESCRIPTION,
  icons: { icon: '/favicon.svg' },
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#120d16' },
    { media: '(prefers-color-scheme: light)', color: '#f6f0e5' },
  ],
};

// Applied before paint so the page never flashes the wrong theme.
const themeScript = `try{var t=localStorage.getItem('sutra-theme');if(t!=='light'&&t!=='dark'){t=matchMedia('(prefers-color-scheme: light)').matches?'light':'dark'}document.documentElement.dataset.theme=t}catch(e){}`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
